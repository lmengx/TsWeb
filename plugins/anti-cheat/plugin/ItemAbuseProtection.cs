using System.Diagnostics;
using System.IO;
using Microsoft.Xna.Framework;
using Newtonsoft.Json;
using Rests;
using Terraria;
using Terraria.ID;
using Terraria.GameContent;
using Terraria.DataStructures;
using TerrariaApi.Server;
using TShockAPI;

namespace TShockData;

public sealed class ItemAbuseConfig
{
    public bool MultiChest { get; set; } = true;
    public bool ItemFlood { get; set; } = true;
    public int RangeViolationThreshold { get; set; } = 9;
    public int RangeDistanceTiles { get; set; } = 3;
    public bool DropRateLimit { get; set; } = true;
    public int DropsPerSecond { get; set; } = 10;
    public int LuckyCoinDropsPerSecond { get; set; } = 60;
    public bool FishingReelLimit { get; set; } = true;
    public int FishingReelIntervalMs { get; set; } = 500;

    public bool IsValid() => RangeViolationThreshold is >= 1 and <= 10000
        && RangeDistanceTiles is >= 1 and <= 1000 && DropsPerSecond is >= 1 and <= 10000
        && LuckyCoinDropsPerSecond is >= 1 and <= 10000
        && FishingReelIntervalMs is >= 1 and <= 60000;
}

public static class ItemAbuseProtection
{
    private static readonly object Sync = new();
    private sealed class PlayerState
    {
        public TSPlayer Owner = null!;
        public readonly AutomaticDrops Automatic = new();
        public readonly ItemAbuseWindow Range = new();
        public readonly ItemAbuseWindow Drops = new();
        public readonly Dictionary<(int X, int Y), long> Harvests = new();
        public readonly ItemAbuseWindow LuckyCoinDrops = new();
        public readonly FishingCatchWindow Fishing = new();
        public readonly HashSet<int> RejectedCatchTypes = new();
        public bool Kicked;
    }
    private static readonly Dictionary<int, PlayerState> States = new();
    private static ItemAbuseConfig Config = new();
    private static bool initialized;
    private static string ConfigPath => Path.Combine(TShock.SavePath, "TSWeb", "ItemAbuse.json");

    public static void Initialize(TerrariaPlugin plugin)
    {
        if (initialized) return;
        try
        {
            var value = File.Exists(ConfigPath)
                ? JsonConvert.DeserializeObject<ItemAbuseConfig>(File.ReadAllText(ConfigPath)) : new();
            Config = value != null && value.IsValid() ? value : new();
            Save(Config);
        }
        catch (Exception ex)
        {
            Config = new();
            TShock.Log.ConsoleError($"[TSWeb] 加载物品与多箱保护配置失败: {ex.Message}");
        }
        GetDataHandlers.ItemDrop.Register(OnItemDrop);
        GetDataHandlers.NewProjectile.Register(OnFishingProjectile);
        GetDataHandlers.ProjectileKill.Register(OnFishingKill);
        GetDataHandlers.PlayerSlot.Register(OnFishingSlot);
        // Before TShock changes ActiveChest, and before vanilla changes Player.chest.
        ServerApi.Hooks.NetGetData.Register(plugin, OnGetData, int.MaxValue);
        ServerApi.Hooks.ServerJoin.Register(plugin, OnJoin);
        ServerApi.Hooks.ServerLeave.Register(plugin, OnLeave);
        initialized = true;
    }

    public static void Dispose(TerrariaPlugin plugin)
    {
        if (!initialized) return;
        GetDataHandlers.ItemDrop.UnRegister(OnItemDrop);
        GetDataHandlers.NewProjectile.UnRegister(OnFishingProjectile);
        GetDataHandlers.ProjectileKill.UnRegister(OnFishingKill);
        GetDataHandlers.PlayerSlot.UnRegister(OnFishingSlot);
        ServerApi.Hooks.NetGetData.Deregister(plugin, OnGetData);
        ServerApi.Hooks.ServerJoin.Deregister(plugin, OnJoin);
        ServerApi.Hooks.ServerLeave.Deregister(plugin, OnLeave);
        lock (Sync) States.Clear();
        initialized = false;
    }

    private static void OnJoin(JoinEventArgs e) { lock (Sync) States.Remove(e.Who); }
    private static void OnLeave(LeaveEventArgs e) { lock (Sync) States.Remove(e.Who); }
    private static long Now => (long)(Stopwatch.GetTimestamp() * (1000.0 / Stopwatch.Frequency));

    private static PlayerState StateOf(TSPlayer player)
    {
        if (!States.TryGetValue(player.Index, out var state) || state.Owner != player)
            States[player.Index] = state = new PlayerState { Owner = player };
        return state;
    }

    private static bool FishingBlocked(TSPlayer player) => Config.FishingReelLimit
        && States.TryGetValue(player.Index, out var state) && state.Owner == player
        && Now < state.Fishing.BlockedUntil;

    private static void OnFishingProjectile(object? sender, GetDataHandlers.NewProjectileEventArgs e)
    {
        if (e.Handled || !e.Player.Active || e.Owner != e.Player.Index
            || e.Identity < 0 || e.Identity >= 1000 || e.Ai.Length < 2 || !float.IsFinite(e.Ai[0])
            || !ContentSamples.ProjectilesByType.TryGetValue(e.Type, out var sample)
            || !sample.bobber) return;
        if (e.Ai[0] == 0)
        {
            CheckMultipleFishingLines(e.Player, e.Type);
            return;
        }
        e.Handled = RejectCatch(e.Player, e.Identity, e.Generation, e.Index, (int)e.Ai[1]);
    }

    private static void CheckMultipleFishingLines(TSPlayer player, int type)
    {
        lock (Sync)
        {
            if (!Config.FishingReelLimit) return;
        }
        // Follow ServerTools' multi-line bug mitigation: count the existing same-type
        // bobbers and apply three seconds of Stoned when the count exceeds two.
        // The incoming projectile has not been applied by vanilla at this point.
        if (Main.projectile.Count(projectile => projectile.active && projectile.bobber
            && projectile.owner == player.Index && projectile.type == type) <= 2) return;
        player.SendErrorMessage("你因多鱼线被石化3秒钟!");
        player.SetBuff(BuffID.Stoned, 180, bypass: true);
    }

    private static void OnFishingKill(object? sender, GetDataHandlers.ProjectileKillEventArgs e)
    {
        if (e.Handled || !e.Player.Active || e.ProjectileOwner != e.Player.Index
            || e.ProjectileIndex < 0 || e.ProjectileIndex >= Main.projectile.Length) return;
        var projectile = Main.projectile[e.ProjectileIndex];
        if (projectile.active && projectile.owner == e.Player.Index && AutomaticDrops.Relevant(projectile.type)
            && projectile.key.Index == e.ProjectileIdentity && projectile.key.Generation == e.ProjectileGeneration)
        {
            lock (Sync) StateOf(e.Player).Automatic.Ending(projectile, Now);
        }
        if (!projectile.active || !projectile.bobber || projectile.owner != e.Player.Index
            || projectile.key.Index != e.ProjectileIdentity || projectile.key.Generation != e.ProjectileGeneration
            || (projectile.ai[0] == 0 && projectile.ai[1] <= 0)) return;
        e.Handled = RejectCatch(e.Player, e.ProjectileIdentity, e.ProjectileGeneration, e.ProjectileIndex, (int)projectile.ai[1]);
    }

    private static bool RejectCatch(TSPlayer player, int identity, int generation, int index, int catchType)
    {
        // Only a returning bobber carrying an item is a catch. Empty returns,
        // broken lines and NPC catches must not advance the interval or consume dedup keys.
        if (catchType <= 0 || catchType >= ItemID.Count) return false;
        bool violation;
        lock (Sync)
        {
            if (!Config.FishingReelLimit) return false;
            var state = StateOf(player);
            if (state.Fishing.Observe(identity, generation, Now, Config.FishingReelIntervalMs, out violation)) return false;
            if (violation) state.RejectedCatchTypes.Clear();
            state.RejectedCatchTypes.Add(catchType);
        }
        if (violation)
        {
            player.Disable("渔获频率过高"); // TShock's LastThreat throttle lasts 5000 ms.
            AntiCheatLog.Record(player.Name, player.Account?.ID ?? 0, "item", "drop", "渔获频率过高，阻止本次渔获并禁用 5 秒", 0);
        }
        // Clear the catch before removing the server projectile. A client removal can itself
        // produce an item packet, so ItemDrop and inventory gains are also guarded below.
        RemoveFishingProjectile(player, identity, generation, index);
        return true;
    }

    private static void RemoveFishingProjectile(TSPlayer player, int identity, int generation, int index)
    {
        if (index >= 0 && index < Main.projectile.Length)
        {
            var projectile = Main.projectile[index];
            if (projectile.owner == player.Index && projectile.key.Index == identity && projectile.key.Generation == generation)
            {
                projectile.ai[1] = 0;
                projectile.active = false;
            }
        }
        TSPlayer.All.RemoveProjectile(identity, player.Index, generation);
    }

    private static void OnFishingSlot(object? sender, GetDataHandlers.PlayerSlotEventArgs e)
    {
        if (e.Handled || !e.Player.Active || e.PlayerId != e.Player.Index
            || e.Slot < 0 || e.Slot >= PlayerItemSlotID.Count) return;
        lock (Sync)
        {
            if (!FishingBlocked(e.Player) || !States[e.Player.Index].RejectedCatchTypes.Contains(e.Type)) return;
        }
        var current = new PlayerItemSlotID.SlotReference(e.Player.TPlayer, e.Slot).Item;
        if (e.Type <= 0 || e.Stack <= 0 || (e.Type == current.type && e.Stack <= current.stack)) return;
        e.Handled = true;
        e.Player.SendData(PacketTypes.PlayerSlot, "", e.Player.Index, e.Slot, current.prefix);
    }

    private static void OnItemDrop(object? sender, GetDataHandlers.ItemDropEventArgs e)
    {
        if (e.Handled || !e.Player.Active
            || !ItemAbusePolicy.IsNewDrop(e.ID, Main.maxItems, e.Type, e.Stacks)) return;
        var center = e.Player.TPlayer.Center;
        var origin = center + e.Player.TPlayer.velocity;
        float distance = Vector2.DistanceSquared(e.Position, origin);
        int rangeCount = 0, rateCount = 0;
        string? reason = null, block = null;
        ItemAbuseConfig cfg;
        lock (Sync)
        {
            cfg = Config;
            var state = StateOf(e.Player);
            long now = Now;
            if (FishingBlocked(e.Player)) block = "fishing";
            else if (!cfg.ItemFlood && !cfg.DropRateLimit) return;
            else if (state.Kicked) block = "disconnecting";
            else if (ItemAbusePolicy.IsCoin(e.Type) && HasLuckyCoinAccessory(e.Player.TPlayer))
            {
                if (!float.IsFinite(distance) || !state.LuckyCoinDrops.TryAdd(now, 1000, cfg.LuckyCoinDropsPerSecond))
                    block = "lucky_coin";
            }
            else
            {
                bool harvest = false;
                if (HayHarvest.TryLocate(e, out var cell))
                {
                    foreach (var key in state.Harvests.Where(p => now - p.Value >= 1000).Select(p => p.Key).ToArray())
                        state.Harvests.Remove(key);
                    harvest = state.Harvests.Count < 64 && state.Harvests.TryAdd(cell, now);
                }
                if (!harvest && cfg.DropRateLimit && (rateCount = state.Drops.Add(now, 1000)) > cfg.DropsPerSecond)
                {
                    reason = "物品丢出频率过高";
                    block = "rate";
                }
                float limit = cfg.RangeDistanceTiles * 16f;
                if (cfg.ItemFlood && (!float.IsFinite(distance) || distance >= limit * limit))
                {
                    bool? automatic = float.IsFinite(distance) ? state.Automatic.Match(e, now) : null;
                    if (automatic == false) block ??= "combat_unverified_or_excess";
                    else if (automatic != true && (!float.IsFinite(distance)
                        || e.Prefix != 0 || !IsExtractinatorProduct(e.Player, e.Type, e.Stacks)))
                    {
                        block ??= "range";
                        rangeCount = state.Range.Add(now, 5000);
                        if (rangeCount >= cfg.RangeViolationThreshold) reason ??= "物品丢出范围不合法";
                    }
                }
            }
            if (block == null) return;
            e.Handled = true;
            if (reason != null) state.Kicked = true;
        }
        float tiles = MathF.Sqrt(distance) / 16f;
        ItemBalanceMonitor.RecordBlockedDrop(e.Player, e.Type, e.Stacks, e.Prefix, block, reason != null,
            center.X, center.Y, origin.X, origin.Y, e.Position.X, e.Position.Y, tiles,
            rangeCount, cfg.RangeViolationThreshold, cfg.RangeDistanceTiles, rateCount, cfg.DropsPerSecond);
        if (reason == null) return;
        string name = e.Type == 4143 ? "魔力斗篷星星" : AntiCheat.GetItemName(e.Type);
        string Point(Vector2 p) => $"({p.X / 16f:0.##}, {p.Y / 16f:0.##})";
        string detail = $"{reason}，{name} #{e.Type} ×{e.Stacks}，玩家 {Point(center)}，预期位置 {Point(origin)}，生成位置 {Point(e.Position)}（格），"
            + $"距离 {tiles:0.##} 格，限制 {cfg.RangeDistanceTiles} 格，5 秒内越界 {rangeCount}/{cfg.RangeViolationThreshold} 次"
            + (cfg.DropRateLimit ? $"，1 秒内丢出 {rateCount}/{cfg.DropsPerSecond} 堆" : "");
        AntiCheatLog.Record(e.Player.Name, e.Player.Account?.ID ?? 0, "item", "kick", detail, e.Type, name);
        e.Player.Kick(reason, true, true);
    }

    private static bool HasLuckyCoinAccessory(Player player)
    {
        // Read effective functional equipment instead of a potentially stale hasLuckyCoin flag.
        // Vanilla's shared loadout equipment can qualify; vanity, inventory and locked slots cannot.
        for (int slot = 3; slot < 10; slot++)
        {
            if (!player.IsItemSlotUnlockedAndUsable(slot)) continue;
            var item = player.GetEffectiveArmor(slot);
            if (!item.IsAir && item.type is 855 or 3034 or 3035) return true;
        }
        return false;
    }

    private static bool IsExtractinatorProduct(TSPlayer player, int outputType, int stack)
    {
        var input = player.SelectedItem;
        if (input.stack <= 0) return false;
        bool ordinary = ItemBalanceExtractinatorCatalog.AllowsDrop(input.type, outputType, stack, false, Main.hardMode);
        bool chlorophyte = ItemBalanceExtractinatorCatalog.AllowsDrop(input.type, outputType, stack, true, Main.hardMode);
        if (!ordinary && !chlorophyte) return false;
        // adjTile is a crafting-UI cache, not authoritative on a dedicated server.
        // Match vanilla's extraction interaction region against current world tiles.
        var character = player.TPlayer;
        TileReachCheckSettings.Simple.GetTileRegion(character, out int left, out int top, out int right, out int bottom,
            input.tileBoost + character.blockRange);
        left = Math.Max(0, left); top = Math.Max(0, top);
        right = Math.Min(Main.maxTilesX - 1, right); bottom = Math.Min(Main.maxTilesY - 1, bottom);
        for (int x = left; x <= right; x++)
            for (int y = top; y <= bottom; y++)
            {
                var tile = Main.tile[x, y];
                if (tile != null && tile.active() && ((ordinary && tile.type == 219) || (chlorophyte && tile.type == 642)))
                    return true;
            }
        return false;
    }

    private static void OnGetData(GetDataEventArgs e)
    {
        if (e.Handled || e.Msg.whoAmI < 0 || e.Msg.whoAmI >= TShock.Players.Length) return;
        ItemAbuseConfig cfg;
        lock (Sync) cfg = Config;
        if (!cfg.MultiChest) return;
        if (e.MsgID != PacketTypes.ChestGetContents && e.MsgID != PacketTypes.ChestOpen) return;
        var player = TShock.Players[e.Msg.whoAmI];
        if (player == null || !player.Active) return;
        using var stream = new MemoryStream(e.Msg.readBuffer, e.Index, Math.Max(e.Length - 1, 0));
        using var reader = new BinaryReader(stream);
        try
        {
            // Vanilla owns the actual chest state; ActiveChest is only TShock's packet mirror.
            int current = player.TPlayer.chest;
            bool allowed;
            if (e.MsgID == PacketTypes.ChestGetContents)
            {
                int x = reader.ReadInt16(), y = reader.ReadInt16();
                int requested = Chest.FindChest(x, y);
                bool occupied = requested >= 0 && TShock.Players.Any(other =>
                    other != null && other != player && other.Active && other.TPlayer.chest == requested);
                allowed = ItemAbusePolicy.CanOpenChest(current, requested, occupied);
            }
            else
            {
                int requested = reader.ReadInt16();
                // -1 includes a vanilla close/rename; allow TShock and existing ChestFix to validate it.
                allowed = ItemAbusePolicy.CanActivateChest(current, requested);
            }
            if (allowed) return;
        }
        catch (EndOfStreamException) { /* Reject truncated chest packets. */ }
        e.Handled = true;
        player.ActiveChest = -1;
        player.TPlayer.chest = -1;
        player.SendData(PacketTypes.ChestOpen, "", -1);
    }

    private static void Save(ItemAbuseConfig value)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(ConfigPath)!);
        string temporary = ConfigPath + ".tmp";
        File.WriteAllText(temporary, JsonConvert.SerializeObject(value, Formatting.Indented));
        File.Move(temporary, ConfigPath, true);
    }

    private static object Snapshot() => new
    {
        status = "200",
        multiChest = Config.MultiChest,
        itemFlood = Config.ItemFlood,
        rangeViolationThreshold = Config.RangeViolationThreshold,
        rangeDistanceTiles = Config.RangeDistanceTiles,
        dropRateLimit = Config.DropRateLimit,
        dropsPerSecond = Config.DropsPerSecond,
        luckyCoinDropsPerSecond = Config.LuckyCoinDropsPerSecond,
        fishingReelLimit = Config.FishingReelLimit,
        fishingReelIntervalMs = Config.FishingReelIntervalMs
    };

    public static object GetConfigApi(RestRequestArgs args) { lock (Sync) return Snapshot(); }

    public static object SetConfigApi(RestRequestArgs args)
    {
        lock (Sync)
        {
            try
            {
                var next = JsonConvert.DeserializeObject<ItemAbuseConfig>(JsonConvert.SerializeObject(Config))!;
                bool ReadBool(string key, bool current) => args.Parameters[key] is not string raw ? current
                    : bool.TryParse(raw, out var value) ? value : throw new ArgumentException($"{key} 必须为布尔值");
                int ReadInt(string key, int current) => args.Parameters[key] is not string raw ? current
                    : int.TryParse(raw, out var value) ? value : throw new ArgumentException($"{key} 必须为整数");
                next.MultiChest = ReadBool("multiChest", next.MultiChest);
                next.ItemFlood = ReadBool("itemFlood", next.ItemFlood);
                next.DropRateLimit = ReadBool("dropRateLimit", next.DropRateLimit);
                next.RangeViolationThreshold = ReadInt("rangeViolationThreshold", next.RangeViolationThreshold);
                next.RangeDistanceTiles = ReadInt("rangeDistanceTiles", next.RangeDistanceTiles);
                next.DropsPerSecond = ReadInt("dropsPerSecond", next.DropsPerSecond);
                next.LuckyCoinDropsPerSecond = ReadInt("luckyCoinDropsPerSecond", next.LuckyCoinDropsPerSecond);
                next.FishingReelLimit = ReadBool("fishingReelLimit", next.FishingReelLimit);
                next.FishingReelIntervalMs = ReadInt("fishingReelIntervalMs", next.FishingReelIntervalMs);
                if (!next.IsValid()) throw new ArgumentException("次数范围为 1–10000，距离范围为 1–1000 格，渔获间隔为 1–60000 毫秒");
                Save(next); // Failed persistence must not report success or change the running config.
                Config = next;
                States.Clear();
                return Snapshot();
            }
            catch (ArgumentException ex) { return new { status = "400", error = ex.Message }; }
            catch (Exception ex) { return new { status = "500", error = ex.Message }; }
        }
    }
}
