using Terraria;
using Terraria.ID;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.DB;
using TShockAPI.Hooks;

namespace TShockData;

/// <summary>按本次客户端上报检查选中物品与鼠标手持栏，不扫描整份背包。</summary>
internal static class HeldItemReview
{
    // 本地 TShock 的 PlayerSlot 将背包第 58 格同时同步到 ItemInHand。
    private static readonly int MouseSlot = NetItem.InventorySlots - 1;
    private const long RepeatIntervalMs = 3000;
    private sealed record Observation(TSPlayer Owner, int AccountId, string Key, long ReportedAt, bool Take)
    {
        internal RestrictedItem[] Held { get; init; } = [];
    }
    private static readonly Dictionary<(int Player, int Slot), Observation> Observations = new();
    private static bool initialized;

    internal static void Initialize(TerrariaPlugin plugin)
    {
        if (initialized) return;
        // 在 TShock 校验及其他常规拦截器之后运行，不审查已拒绝的包。
        GetDataHandlers.PlayerUpdate.Register(OnPlayerUpdate, HandlerPriority.Lowest);
        GetDataHandlers.PlayerSlot.Register(OnPlayerSlot, HandlerPriority.Lowest);
        PlayerHooks.PlayerLogout += OnLogout;
        GeneralHooks.ReloadEvent += OnReload;
        ServerApi.Hooks.ServerLeave.Register(plugin, OnLeave);
        initialized = true;
    }

    internal static void Dispose(TerrariaPlugin plugin)
    {
        if (!initialized) return;
        GetDataHandlers.PlayerUpdate.UnRegister(OnPlayerUpdate);
        GetDataHandlers.PlayerSlot.UnRegister(OnPlayerSlot);
        PlayerHooks.PlayerLogout -= OnLogout;
        GeneralHooks.ReloadEvent -= OnReload;
        ServerApi.Hooks.ServerLeave.Deregister(plugin, OnLeave);
        Observations.Clear();
        initialized = false;
    }

    private static bool CanReview(TSPlayer? player)
    {
        var config = AntiCheat.GetConfig();
        if (player == null) return false;
        if (!player.Active || !player.IsLoggedIn || !player.HasSentInventory || player.IgnoreSSCPackets
            || config?.Enabled != true || !config.ReviewHeldItems)
        {
            Forget(player.Index);
            return false;
        }
        return true;
    }

    private static void OnPlayerUpdate(object? sender, GetDataHandlers.PlayerUpdateEventArgs e)
    {
        if (e.Handled || !CanReview(e.Player) || e.PlayerId != e.Player.Index) return;
        int slot = e.SelectedItem; // 事件发生在原版应用本次 selectedItem 之前。
        if (slot < 0 || slot > MouseSlot || slot >= e.Player.TPlayer.inventory.Length) return;
        var item = e.Player.TPlayer.inventory[slot];
        if (Review(e.Player, slot, item.type, item.stack, item.prefix)) e.Handled = true;
    }

    private static void OnPlayerSlot(object? sender, GetDataHandlers.PlayerSlotEventArgs e)
    {
        if (e.Handled || !CanReview(e.Player) || e.PlayerId != e.Player.Index) return;
        if (e.Slot < 0 || e.Slot > MouseSlot || e.Slot >= e.Player.TPlayer.inventory.Length) return;
        ReleaseChanged(e.Player, e.Slot, e.Type, e.Stack);
        if (e.Slot != MouseSlot && e.Slot != e.Player.TPlayer.selectedItem) return;
        // 使用上报的新内容，不能从尚未更新的服务端槽位读取旧物品。
        if (Review(e.Player, e.Slot, e.Type, e.Stack, e.Prefix)) e.Handled = true;
    }

    private static void ReleaseChanged(TSPlayer player, int slot, int type, int stack)
    {
        if (!Observations.TryGetValue((player.Index, slot), out var old) || old.Owner != player ||
            old.AccountId != player.Account?.ID || old.Held.Length == 0) return;
        if (old.Held.All(rule => type == rule.ID && stack >= rule.Stack)) return;
        Penalties.ReleaseHeld(player, slot, old.Held.Where(rule => type != rule.ID || stack < rule.Stack).ToArray());
        Observations.Remove((player.Index, slot));
    }

    private static bool Review(TSPlayer player, int slot, int type, int stack, int prefix)
    {
        ReleaseChanged(player, slot, type, stack);
        if (type <= 0 || type >= ItemID.Count || stack <= 0)
        {
            Observations.Remove((player.Index, slot));
            return false;
        }
        var matches = ItemDetection.CheckItem(player, type, stack);
        if (matches.Count == 0)
        {
            Observations.Remove((player.Index, slot));
            return false;
        }

        var config = AntiCheat.GetConfig();
        int accountId = player.Account?.ID ?? 0;
        string key = $"{Penalties.Generation}:{slot}:{type}:{stack}:{prefix}:{config.ConfiscateItems}:"
            + string.Join("|", matches.Select(rule => $"{rule.ID}:{rule.Stack}:{rule.Method}:{rule.BanDurationMinutes}"));
        long now = Environment.TickCount64;
        bool report = !Observations.TryGetValue((player.Index, slot), out var previous)
            || previous.Owner != player || previous.AccountId != accountId
            || previous.Key != key || now - previous.ReportedAt >= RepeatIntervalMs;

        // 没收独立于日志节流；连续重发也必须拒绝，防止原版重新写回该物品。
        bool take = previous?.Take ?? false;
        if (report)
        {

            var results = new List<CheatResult>();
            string name = AntiCheat.GetItemName(type);
            foreach (var rule in matches)
            {
                if (!Penalties.Tier(rule.Method)) AntiCheatLog.Record(player.Name, accountId, "item", rule.Method,
                    $"实时审查手持物品命中违禁规则，槽位 {slot}，持有 {stack} 个，限制 {rule.Stack} 个",
                    type, name);
                results.Add(new CheatResult
                {
                    PlayerName = player.Name,
                    PlayerID = accountId,
                    ItemID = type,
                    ItemName = name,
                    FoundStack = stack,
                    AllowedStack = rule.Stack,
                    Method = rule.Method,
                    BanDurationMinutes = rule.BanDurationMinutes,
                    Slot = slot,
                    Progress = "当前进度"
                });
            }
            take = Penalties.Items(player, accountId, results, config.ConfiscateItems, false, _ => Confiscate(player, slot));
            Observations[(player.Index, slot)] = new(player, accountId, key, now, take) { Held = take ? [] : matches.Where(rule => Penalties.Tier(rule.Method)).ToArray() };
            if (results.Count > 0) ItemDetection.ExecuteAggregatedViolations(player, results);
        }
        else if (take) Confiscate(player, slot);
        // 仅记录时不拦截移动或正常槽位同步；没收时阻止当前包再次落盘。
        return take;
    }

    private static void Confiscate(TSPlayer player, int slot)
    {
        bool changed = !player.TPlayer.inventory[slot].IsAir;
        player.TPlayer.inventory[slot].TurnToAir();
        if (slot == MouseSlot) player.ItemInHand.TurnToAir();
        if (slot < player.PlayerData.inventory.Length)
        {
            var saved = player.PlayerData.inventory[slot];
            changed |= saved.NetId != 0 || saved.Stack != 0;
            player.PlayerData.inventory[slot] = new NetItem();
        }
        if (changed) TShock.CharacterDB.InsertPlayerData(player);
        TSPlayer.All.SendData(PacketTypes.PlayerSlot, "", player.Index, slot);
    }

    private static void Forget(int index)
    {
        foreach (var key in Observations.Keys.Where(key => key.Player == index).ToArray())
            Observations.Remove(key);
    }

    private static void OnLeave(LeaveEventArgs e) => Forget(e.Who);
    private static void OnLogout(PlayerLogoutEventArgs e) => Forget(e.Player.Index);
    private static void OnReload(ReloadEventArgs e) => Observations.Clear();
}
