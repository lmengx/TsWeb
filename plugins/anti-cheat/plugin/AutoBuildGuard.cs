using System.Buffers.Binary;
using System.Diagnostics;
using System.Threading.Channels;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;
using static TShockAPI.GetDataHandlers;

namespace TShockData;

/// <summary>关联 Hero 的换槽物品→建造→恢复链；行为推断仅审计，大区域直写按 TShock 尺寸上限拦截。</summary>
internal static class AutoBuildGuard
{
    private static TerrariaPlugin? plugin;
    private static readonly object Sync = new();
    private static readonly Dictionary<int, State> States = new();
    private static Channel<Audit>? audits;
    internal static Task AuditCompletion { get; private set; } = Task.CompletedTask;
    private sealed record Audit(string Name, int AccountId, string WorldId, string Method, string Detail);
    internal readonly record struct Material(int Kind, int Type, int Style);
    internal readonly record struct Operation(long Time, int X, int Y, Material Material);
    private sealed record Swap(int Slot, int OldType, int OldStack, byte OldPrefix, int NewType, long Time)
    {
        internal Operation? Build;
    }

    internal sealed class State
    {
        internal TSPlayer? Owner;
        internal int Account, World, Width, Height;
        private Swap? swap;
        internal readonly Queue<Operation> Operations = new();
        internal readonly Queue<Operation> Cycles = new();
        private bool reported;
        private long lastReport;

        internal bool TakeReport(long now)
        {
            if (reported && now - lastReport < 10000) return false;
            reported = true; lastReport = now; return true;
        }

        internal string? ObserveSlot(int slot, int oldType, int oldStack, byte oldPrefix,
            int type, int stack, byte prefix, long now)
        {
            if (swap != null && (now - swap.Time > 250 || swap.Slot != slot)) swap = null;
            if (swap is { Build: { } build } pending && type == pending.OldType
                && stack == pending.OldStack && prefix == pending.OldPrefix && oldType == pending.NewType)
            {
                swap = null;
                Trim(Cycles, now, 10000, 16);
                Cycles.Enqueue(build with { Time = now });
                int positions = Cycles.Select(op => (op.X, op.Y)).Distinct().Count();
                if (Cycles.Count >= 8 && positions >= 8)
                    return $"10 秒内 {Cycles.Count} 次在 250 毫秒内完成同一手持槽换物→建造→原样恢复，涉及 {positions} 个不同坐标";
                return null;
            }
            // Stack decrements, prefix/favorite updates and repeated same-type sync are not material swaps.
            if (oldType == type) return null;
            // Hero also restores an initially empty hand; that is still a correlated build cycle.
            swap = oldType >= 0 && oldStack >= 0 && (oldType == 0 || oldStack > 0) && type > 0 && stack > 0
                ? new Swap(slot, oldType, oldStack, oldPrefix, type, now) : null;
            return null;
        }

        internal string? ObserveBuild(int slot, int heldType, int x, int y, Material material, long now)
        {
            var op = new Operation(now, x, y, material);
            if (swap != null)
            {
                if (now - swap.Time <= 250 && swap.Slot == slot && swap.NewType == heldType) swap.Build = op;
                else swap = null;
            }
            Trim(Operations, now, 2000, 64);
            Operations.Enqueue(op);
            if (Operations.Count < 24) return null;
            int positions = Operations.Select(o => (o.X, o.Y)).Distinct().Count();
            int materials = Operations.Select(o => o.Material).Distinct().Count();
            int switches = 0; Material? previous = null;
            foreach (var item in Operations)
            {
                if (previous.HasValue && previous.Value != item.Material) switches++;
                previous = item.Material;
            }
            if (positions >= 16 && materials >= 6 && switches >= 16)
                return $"2 秒内 {Operations.Count} 次放置/刷漆请求、{positions} 个不同坐标、{materials} 种块/墙/漆样式、{switches} 次材料切换";
            return null;
        }

        private static void Trim(Queue<Operation> queue, long now, long window, int capacity)
        {
            while (queue.Count > 0 && (now - queue.Peek().Time >= window || queue.Count >= capacity)) queue.Dequeue();
        }
    }

    internal static void Initialize(TerrariaPlugin owner)
    {
        if (plugin != null) return;
        plugin = owner;
        audits = Channel.CreateBounded<Audit>(new BoundedChannelOptions(32)
        { SingleReader = true, FullMode = BoundedChannelFullMode.Wait });
        var reader = audits.Reader;
        AuditCompletion = Task.Run(async () =>
        {
            await foreach (var entry in reader.ReadAllAsync())
                AntiCheatLog.Record(entry.Name, entry.AccountId, "auto-build", entry.Method, entry.Detail, worldId: entry.WorldId);
        });
        // Typed events run after Bouncer; rejected actions do not provide behavioral evidence.
        PlayerSlot.Register(OnSlot, HandlerPriority.Lowest);
        TileEdit.Register(OnTile, HandlerPriority.Lowest);
        PaintTile.Register(OnPaintTile, HandlerPriority.Lowest);
        PaintWall.Register(OnPaintWall, HandlerPriority.Lowest);
        PlaceObject.Register(OnObject, HandlerPriority.Lowest);
        ServerApi.Hooks.NetGetData.Register(owner, OnNetData, int.MaxValue);
        ServerApi.Hooks.ServerLeave.Register(owner, OnLeave);
    }

    internal static void Dispose(TerrariaPlugin owner)
    {
        if (plugin != owner) return;
        PlayerSlot.UnRegister(OnSlot); TileEdit.UnRegister(OnTile);
        PaintTile.UnRegister(OnPaintTile); PaintWall.UnRegister(OnPaintWall); PlaceObject.UnRegister(OnObject);
        ServerApi.Hooks.NetGetData.Deregister(owner, OnNetData);
        ServerApi.Hooks.ServerLeave.Deregister(owner, OnLeave);
        lock (Sync) { States.Clear(); audits?.Writer.TryComplete(); audits = null; }
        plugin = null;
    }

    private static void OnLeave(LeaveEventArgs e) { lock (Sync) States.Remove(e.Who); }
    private static long Now => (long)Stopwatch.GetElapsedTime(0).TotalMilliseconds;

    // Called only under Sync. Initial inventory and SSC restores must not look like instant swaps.
    private static State? For(TSPlayer? player)
    {
        if (player == null || player.Index < 0 || player.Index >= TShock.Players.Length
            || !ReferenceEquals(TShock.Players[player.Index], player)) return null;
        int index = player.Index;
        if (!player.Active || !player.HasSentInventory || player.IgnoreSSCPackets)
        { States.Remove(index); return null; }
        if (!States.TryGetValue(index, out var state) || !ReferenceEquals(state.Owner, player)
            || state.Account != (player.Account?.ID ?? 0) || state.World != Main.worldID
            || state.Width != Main.maxTilesX || state.Height != Main.maxTilesY)
            States[index] = state = new State { Owner = player, Account = player.Account?.ID ?? 0,
                World = Main.worldID, Width = Main.maxTilesX, Height = Main.maxTilesY };
        return state;
    }

    private static void Report(TSPlayer player, State state, string? reason, long now, string method = "log")
    {
        if (reason == null || !state.TakeReport(now)) return;
        audits?.Writer.TryWrite(new Audit(player.Name, player.Account?.ID ?? 0, state.World.ToString(), method,
            $"疑似地图画/蓝图自动建造：{reason}。" + (method == "log"
                ? "行为特征仅记录待核查，不自动回滚、踢出或封禁。" : "已拒绝大区域客户端直写，不自动踢出或封禁。")));
    }

    private static void OnSlot(object? sender, PlayerSlotEventArgs e)
    {
        if (e.Handled || e.PlayerId != e.Player.Index || e.BlockedSlot) return;
        var p = e.Player.TPlayer;
        if (e.Slot < 0 || e.Slot >= 50 || e.Slot >= p.inventory.Length || e.Slot != p.selectedItem) return;
        lock (Sync)
        {
            var state = For(e.Player); if (state == null) return;
            var old = p.inventory[e.Slot]; long now = Now;
            Report(e.Player, state, state.ObserveSlot(e.Slot, old.type, old.stack, old.prefix,
                e.Type, e.Stack, e.Prefix, now), now);
        }
    }

    private static void Build(GetDataHandledEventArgs e, int x, int y, Material material)
    {
        if (e.Handled || x < 0 || y < 0 || x >= Main.maxTilesX || y >= Main.maxTilesY) return;
        lock (Sync)
        {
            var state = For(e.Player); if (state == null) return;
            var p = e.Player.TPlayer;
            if (p.selectedItem < 0 || p.selectedItem >= p.inventory.Length) return;
            long now = Now;
            Report(e.Player, state, state.ObserveBuild(p.selectedItem, p.inventory[p.selectedItem].type,
                x, y, material, now), now);
        }
    }

    private static void OnTile(object? sender, TileEditEventArgs e)
    {
        // Exclude mining/explosions, wiring/actuators, slopes and track hammering.
        if (e.Action is EditAction.PlaceTile or EditAction.ReplaceTile) Build(e, e.X, e.Y, new(0, e.EditData, e.Style));
        else if (e.Action is EditAction.PlaceWall or EditAction.ReplaceWall) Build(e, e.X, e.Y, new(1, e.EditData, 0));
    }
    private static void OnPaintTile(object? sender, PaintTileEventArgs e) => Build(e, e.X, e.Y, new(2, e.type, e.coatTile));
    private static void OnPaintWall(object? sender, PaintWallEventArgs e) => Build(e, e.X, e.Y, new(3, e.type, e.coatWall));
    private static void OnObject(object? sender, PlaceObjectEventArgs e) => Build(e, e.X, e.Y, new(4, e.Type, e.Style));

    private static void OnNetData(GetDataEventArgs e)
    {
        if (e.Handled || (int)e.MsgID != 20) return;
        // 1.4.5 TileSquare: int16 x/y, byte width/height/changeType, then tile payload.
        if (e.Length < 8 || e.Index < 0 || e.Index > e.Msg.readBuffer.Length - (e.Length - 1))
        { e.Handled = true; return; }
        var data = e.Msg.readBuffer.AsSpan(e.Index, 7);
        int x = BinaryPrimitives.ReadInt16LittleEndian(data), y = BinaryPrimitives.ReadInt16LittleEndian(data[2..]);
        int width = data[4], height = data[5];
        if (width == 0 || height == 0 || x < 0 || y < 0 || x > Main.maxTilesX - width || y > Main.maxTilesY - height)
        { e.Handled = true; return; }
        // Matches TShock SendTileRectHandler's existing 4x4 maximum, not a new speed limit.
        if (width <= 4 && height <= 4) return;
        e.Handled = true;
        int index = e.Msg.whoAmI;
        if (index < 0 || index >= TShock.Players.Length) return;
        lock (Sync)
        {
            var player = TShock.Players[index]; var state = For(player);
            if (player == null || state == null) return;
            Report(player, state, $"客户端提交 {width}×{height} 大区域直写包，起点 ({x},{y})，超过 TShock 允许的 4×4 尺寸", Now, "drop");
        }
    }
}
