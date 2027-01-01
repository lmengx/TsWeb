using System.Buffers.Binary;
using System.Diagnostics;
using System.Threading.Channels;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;

namespace TShockData;

/// <summary>拦截 159 全图区块扫描；不推断客户端本地地图亮度。</summary>
internal static class MapRevealGuard
{
    internal const int RequestSection = 159;
    internal const int ScanThreshold = 8;
    private static TerrariaPlugin? plugin;
    private static readonly object StateLock = new();
    private static readonly Dictionary<int, ScanState> States = new();
    private static Channel<AuditEntry>? auditQueue;
    internal static Task AuditCompletion { get; private set; } = Task.CompletedTask;
    private sealed record AuditEntry(string Name, int AccountId, string WorldId, string Detail);

    internal sealed class ScanState
    {
        internal TSPlayer? Connection;
        internal int World, Width, Height;
        internal readonly HashSet<int> Sections = new();
        internal long WindowStart, LastReport;
        internal bool HasWindow, HasReport;
        internal int Blocked;

        // Fixed window and capped distinct set keep packet storms constant-space.
        internal bool Observe(int section, long now)
        {
            if (!HasWindow || now - WindowStart >= 5000)
            {
                HasWindow = true; WindowStart = now; Sections.Clear(); Blocked = 0;
            }
            if (Blocked < int.MaxValue) Blocked++;
            if (Sections.Count < ScanThreshold) Sections.Add(section);
            if (Sections.Count < ScanThreshold || (HasReport && now - LastReport < 10000)) return false;
            HasReport = true; LastReport = now;
            return true;
        }
    }

    internal static void Initialize(TerrariaPlugin owner)
    {
        if (plugin != null) return;
        plugin = owner;
        auditQueue = Channel.CreateBounded<AuditEntry>(new BoundedChannelOptions(32)
        { SingleReader = true, FullMode = BoundedChannelFullMode.Wait });
        var reader = auditQueue.Reader;
        AuditCompletion = Task.Run(async () =>
        {
            await foreach (var entry in reader.ReadAllAsync())
                AntiCheatLog.Record(entry.Name, entry.AccountId, "map-reveal", "drop", entry.Detail, worldId: entry.WorldId);
        });
        ServerApi.Hooks.NetGetData.Register(owner, OnGetData, int.MaxValue);
        ServerApi.Hooks.ServerLeave.Register(owner, OnLeave);
    }

    internal static void Dispose(TerrariaPlugin owner)
    {
        if (plugin != owner) return;
        ServerApi.Hooks.NetGetData.Deregister(owner, OnGetData);
        ServerApi.Hooks.ServerLeave.Deregister(owner, OnLeave);
        lock (StateLock)
        {
            States.Clear(); auditQueue?.Writer.TryComplete(); auditQueue = null;
        }
        plugin = null;
    }

    private static void OnLeave(LeaveEventArgs args)
    {
        lock (StateLock) States.Remove(args.Who);
    }

    internal static bool IsAllowed(int x, int y, Player player)
    {
        float tileX = player.Center.X / 16f, tileY = player.Center.Y / 16f;
        if (!float.IsFinite(tileX) || !float.IsFinite(tileY) ||
            tileX < 0 || tileY < 0 || tileX >= Main.maxTilesX || tileY >= Main.maxTilesY) return false;
        int sx = (int)tileX / 200, sy = (int)tileY / 150;
        if (Math.Abs(x - sx) <= 2 && Math.Abs(y - sy) <= 2) return true;
        // Vanilla PlaceThing_Tiles_CheckRopeUsability requests the next unloaded
        // section down a rope, potentially far below the player. Keep this path.
        if (Math.Abs(x - sx) > 2 || y < sy || !player.controlUseItem ||
            player.selectedItem < 0 || player.selectedItem >= player.inventory.Length) return false;
        int tile = player.inventory[player.selectedItem].createTile;
        return tile >= 0 && tile < Main.tileRope.Length && Main.tileRope[tile];
    }

    private static void OnGetData(GetDataEventArgs args)
    {
        if (args.Handled || (int)args.MsgID != RequestSection) return;
        // Length includes message ID, while Index points at the four-byte payload.
        if (args.Length != 5 || args.Index < 0 || args.Index > args.Msg.readBuffer.Length - 4)
        { args.Handled = true; return; }
        int sender = args.Msg.whoAmI;
        if (sender < 0 || sender >= TShock.Players.Length || sender >= Main.player.Length)
        { args.Handled = true; return; }
        var connection = TShock.Players[sender];
        if (connection == null || !connection.Active || Main.player[sender] == null)
        { args.Handled = true; return; }
        var data = args.Msg.readBuffer.AsSpan(args.Index, 4);
        int x = BinaryPrimitives.ReadUInt16LittleEndian(data);
        int y = BinaryPrimitives.ReadUInt16LittleEndian(data[2..]);
        if (x >= Main.maxSectionsX || y >= Main.maxSectionsY)
        { args.Handled = true; return; }
        if (IsAllowed(x, y, Main.player[sender])) return;
        args.Handled = true; // Block from the first remote section, before a scan completes.
        lock (StateLock)
        {
            if (!States.TryGetValue(sender, out var state) || !ReferenceEquals(state.Connection, connection) ||
                state.World != Main.worldID || state.Width != Main.maxTilesX || state.Height != Main.maxTilesY)
                States[sender] = state = new ScanState
                { Connection = connection, World = Main.worldID, Width = Main.maxTilesX, Height = Main.maxTilesY };
            long now = (long)Stopwatch.GetElapsedTime(0).TotalMilliseconds;
            if (!state.Observe(y * Main.maxSectionsX + x, now)) return;
            auditQueue?.Writer.TryWrite(new AuditEntry(connection.Name, connection.Account?.ID ?? 0, state.World.ToString(),
                $"疑似点亮全图：5 秒窗口请求至少 {ScanThreshold} 个不同的远处区块；已拦截 {state.Blocked} 包，目标 ({x},{y})。仅拦截并记录，不自动踢出或封禁。"));
        }
    }
}
