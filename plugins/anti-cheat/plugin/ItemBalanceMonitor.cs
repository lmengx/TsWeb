using System.Runtime.CompilerServices;
using Terraria;
using TsWeb.Balance;
using Terraria.ID;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.Hooks;
using static TShockData.ItemAudit;
using Stack = TShockData.ItemAudit.Stack;

namespace TShockData;

// The game thread only observes changes. Inventory and its supporting receipts
// are different evidence streams; no recipe search or speculative credits.
internal static partial class ItemBalanceMonitor
{
    private const long PickupLifetimeMs = 15000;
    internal static Func<long> Clock = () => Environment.TickCount64;
    private static readonly Dictionary<int, State> States = new();
    private static IDisposable? shopListener;
    private static bool initialized;
    private static long tick;
    private sealed class State(TSPlayer owner)
    {
        internal readonly TSPlayer Owner = owner;
        internal readonly Session Session = new(Main.worldID, owner.Account?.ID ?? 0, owner.Name, Guid.NewGuid().ToString("N"));
        internal readonly ConditionalWeakTable<GetDataHandlers.PlayerSlotEventArgs, object> Purchases = new();
        internal readonly List<(GetDataHandledEventArgs? Packet, Entry Event)> Pending = new();
        internal readonly Dictionary<int, int> LastSlot = new();
        internal readonly ItemAuditWindow Window = new(ItemAudit.Add);
        private readonly List<Entry> accepted = new();
        internal long Sequence;
        private bool baseline;

        internal void BeginInventory()
        {
            if (baseline || Owner.IgnoreSSCPackets || !Owner.HasSentInventory) return;
            // The baseline also feeds in-memory totals when the optional trace is off.
            // Baseline rows never enter the findings database.
            baseline = true;
            Record(new("session"));
            for (int i=0;i<PlayerItemSlotID.Count;i++) {
                if (!Available(Owner.TPlayer,i)) continue;
                var item=ReadSlot(i);
                if (item.Count>0) Record(new("baseline",i,After:item));
            }
        }

        internal void Record(Fact fact, GetDataHandledEventArgs? packet = null)
        {
            if (Pending.Count >= 2048) { Miss(); return; }
            Pending.Add((packet, new(Session, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), tick, ++Sequence, fact)));
        }

        private Stack ReadSlot(int slot) =>
            Snapshot(new PlayerItemSlotID.SlotReference(Owner.TPlayer, slot).Item);

        internal void Flush(bool verify = true)
        {
            // Later packet handlers can still reject a request. Only the last
            // accepted update of a slot can be compared with the frame end.
            for (int i = 0; i < Pending.Count; ++i)
            {
                var (packet, entry) = Pending[i];
                if (entry.Fact.Kind == "slot" && packet?.Handled == false)
                    LastSlot[entry.Fact.Slot] = i;
            }
            for (int i = 0; i < Pending.Count; ++i)
            {
                var (packet, entry) = Pending[i];
                if (packet?.Handled == true) continue;
                var fact = entry.Fact;
                if (packet != null) fact = fact with { Result = "accepted" };
                if (verify && fact.Kind == "slot" && LastSlot[fact.Slot] == i && Available(Owner.TPlayer, fact.Slot))
                {
                    var actual = ReadSlot(fact.Slot);
                    if (actual == fact.After) fact = fact with { Result = "verified" };
                    else fact = fact with { Result = "unverified", Actual = actual };
                }
                accepted.Add(entry with { Fact = fact });
            }
            if (ItemCoverage.Enabled)
                foreach (var entry in accepted) ItemCoverage.Add("input",entry);
            Window.Flush(accepted, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            accepted.Clear();
            Pending.Clear();
            LastSlot.Clear();
        }
    }
    // Terraria reserves 200 IDs for each bank, but the player may only have
    // 40 physical slots. SlotReference directly indexes the current array.
    private static bool Available(Player player, int slot)
    {
        if ((uint)slot >= PlayerItemSlotID.Count) return false;
        if (slot >= PlayerItemSlotID.Loadout1_Armor_0) return true;
        if (slot >= PlayerItemSlotID.Bank4_0) return slot - PlayerItemSlotID.Bank4_0 < player.bank4.item.Length;
        if (slot >= PlayerItemSlotID.Bank3_0) return slot - PlayerItemSlotID.Bank3_0 < player.bank3.item.Length;
        if (slot == PlayerItemSlotID.TrashItem) return true;
        if (slot >= PlayerItemSlotID.Bank2_0) return slot - PlayerItemSlotID.Bank2_0 < player.bank2.item.Length;
        return slot < PlayerItemSlotID.Bank1_0 || slot - PlayerItemSlotID.Bank1_0 < player.bank.item.Length;
    }

    private static Stack Snapshot(Item? item) => item == null || item.IsAir ? default : new(item.type, item.prefix, item.stack);
    private static Stack StackOf(int type, int prefix, int count) => type <= 0 || count <= 0 ? default : new(type, prefix, count);

    internal static void Initialize(TerrariaPlugin plugin)
    {
        if (initialized) return;
        ItemAudit.Start();
        try { ItemBalanceNativeHooks.Initialize(OnGroundPickup, OnInstanceIssued, OnObservationFailure); }
        catch (Exception ex) { OnObservationFailure(ex); }
        PlayerHooks.PlayerPostLogin += OnLogin;
        PlayerHooks.PlayerLogout += OnLogout;
        GetDataHandlers.PlayerSlot.Register(OnSlot);
        GetDataHandlers.NewProjectile.Register(OnProjectile);
        GetDataHandlers.ChestItemChange.Register(OnChest);
        GetDataHandlers.ItemDrop.Register(OnDrop);
        GetDataHandlers.PlaceItemFrame.Register(OnFrame);
        GetDataHandlers.DisplayDollItemSync.Register(OnDoll);
        GetDataHandlers.TileEdit.Register(OnTile);
        ItemBalanceCraftingHook.Initialize(OnRemoteCraftConsumption);
        ServerApi.Hooks.GamePostUpdate.Register(plugin, OnUpdate);
        ServerApi.Hooks.ServerLeave.Register(plugin, OnLeave);
        ItemBalanceGiveHook.Initialize();
        shopListener = ShopPurchaseBridge.Listen(OnShopPurchase);
        challengerListener = ChallengerBalanceBridge.Listen(ObserveChallenger);
        initialized = true;
        TShock.Log.ConsoleInfo("[物品审计] 已启动物品收支复核，仅保存待核对事件");
        // Hot reload has no login event for players already connected.
        foreach (var player in TShock.Players)
            if (player != null && player.Active && player.IsLoggedIn) For(player);
    }

    internal static void Dispose(TerrariaPlugin plugin)
    {
        if (!initialized) return;
        DrainGives();
        ItemBalanceGiveHook.Dispose();
        StopChallenger();
        shopListener?.Dispose();
        shopListener = null;
        PlayerHooks.PlayerPostLogin -= OnLogin;
        PlayerHooks.PlayerLogout -= OnLogout;
        GetDataHandlers.PlayerSlot.UnRegister(OnSlot);
        GetDataHandlers.NewProjectile.UnRegister(OnProjectile);
        GetDataHandlers.ChestItemChange.UnRegister(OnChest);
        GetDataHandlers.ItemDrop.UnRegister(OnDrop);
        GetDataHandlers.PlaceItemFrame.UnRegister(OnFrame);
        GetDataHandlers.DisplayDollItemSync.UnRegister(OnDoll);
        GetDataHandlers.TileEdit.UnRegister(OnTile);
        ItemBalanceNativeHooks.Dispose();
        ItemBalanceCraftingHook.Dispose();
        ServerApi.Hooks.GamePostUpdate.Deregister(plugin, OnUpdate);
        ServerApi.Hooks.ServerLeave.Deregister(plugin, OnLeave);
        foreach (int index in States.Keys.ToArray()) End(index);
        initialized = false;
        ItemAudit.Stop();
    }

    private static State? For(GetDataHandledEventArgs e) => e.Handled ? null : For(e.Player);
    private static State? For(TSPlayer? player)
    {
        if (!initialized || player == null || !player.Active || !player.IsLoggedIn) return null;
        if (!States.TryGetValue(player.Index, out var state) || state.Owner != player
            || state.Session.Account != (player.Account?.ID ?? 0) || state.Session.World != Main.worldID)
        {
            End(player.Index);
            States[player.Index] = state = new(player);
        }
        state.BeginInventory();
        return state;
    }

    private static void Delivery(State state, string source, int slot, Stack before, Stack after,
        int authorized, int delivered, long? price = null, long? paid = null, bool valid = true)
    {
        bool conflict = !valid || delivered != authorized || price != paid;
        state.Record(new("delivery", slot, before, after, Source: source, Authorized: authorized,
            Delivered: delivered, Price: price, Paid: paid, Result: conflict ? "review" : "committed",
            Operation: state.Sequence + 1));
    }

    private static bool Ignored(int type) => type <= 0 || type >= ItemID.Count
        || ItemID.Sets.NebulaPickup[type] || type == ItemID.Heart || type == ItemID.Star
        || type == ItemID.CandyApple || type == ItemID.CandyCane || type == ItemID.SoulCake
        || type == ItemID.SugarPlum || type == ItemID.ManaCloakStar;

    // ShopUI handles the prediction packet and writes the server inventory itself.
    // Only that committed write may be paired with a purchase. Never leave a
    // spendable allowance for a future packet, even for the same player and SKU.
    private static void OnShopPurchase(object provider, GetDataHandlers.PlayerSlotEventArgs packet,
        int deliverySlot, int delta, long price, (int Slot, Item Item)[] before)
    {
        var player = packet.Player;
        if (!initialized || !packet.Handled || player == null || packet.PlayerId != player.Index
            || (uint)player.Index >= TShock.Players.Length || TShock.Players[player.Index] != player
            || provider.GetType().FullName != "TsWebShopUI.ShopUIPlugin"
            || !ServerApi.Plugins.Any(c => ReferenceEquals(c.Plugin, provider))
            || packet.Type <= 0 || packet.Type >= ItemID.Count || packet.Prefix != 0
            || delta <= 0 || price < 0 || (uint)packet.Slot > PlayerItemSlotID.InventoryMouseItem
            || deliverySlot != packet.Slot && deliverySlot != PlayerItemSlotID.InventoryMouseItem) return;

        var state = For(player);
        if (state == null || !state.Purchases.TryAdd(packet, new object())) return;
        Stack original = default, currentSlot = default;
        long paid = 0;
        int delivered = 0;
        bool validOrder = false;
        foreach (var (slot, old) in before)
        {
            if (!Available(player.TPlayer, slot)) { Miss(); return; }
            var current = new PlayerItemSlotID.SlotReference(player.TPlayer, slot).Item;
            if (slot == packet.Slot)
                validOrder = (old.IsAir || old.type == packet.Type && old.prefix == packet.Prefix)
                    && packet.Stack - (old.IsAir ? 0 : old.stack) == delta;
            if (slot == deliverySlot)
            {
                if (current.type != packet.Type || current.prefix != packet.Prefix
                    || !old.IsAir && (old.type != current.type || old.prefix != current.prefix)) return;
                original = Snapshot(old); currentSlot = Snapshot(current);
                delivered = current.stack - (old.IsAir ? 0 : old.stack);
                continue;
            }
            // Includes bank payments and change placed in the requested destination.
            paid += CoinValue(old) - CoinValue(current);
        }
        Delivery(state, "ShopUI", deliverySlot, original, currentSlot, delta, delivered, price, paid, validOrder);
        static long CoinValue(Item item) => item.IsAir ? 0 : item.type switch
        {
            71 => item.stack, 72 => item.stack * 100L, 73 => item.stack * 10000L, 74 => item.stack * 1000000L, _ => 0
        };
    }

    private static void OnSlot(object? sender, GetDataHandlers.PlayerSlotEventArgs e)
    {
        if (e.PlayerId != e.Player.Index || e.Player.IgnoreSSCPackets || !e.Player.HasSentInventory
            || !Available(e.Player.TPlayer, e.Slot) || e.Stack < 0 || For(e) is not { } state) return;
        var before = Snapshot(new PlayerItemSlotID.SlotReference(e.Player.TPlayer, e.Slot).Item);
        var after = StackOf(e.Type, e.Prefix, e.Stack);
        if (before == after) return;
        int index = e.Player.TPlayer.talkNPC;
        int npc = (uint)index < Main.npc.Length && Main.npc[index] is { active: true } vendor ? vendor.type : 0;
        state.Record(new("slot", e.Slot, before, after, Npc: npc,
            Source: e.Slot == PlayerItemSlotID.TrashItem ? "trash" : "inventory"), e);
    }

    private static void OnProjectile(object? sender, GetDataHandlers.NewProjectileEventArgs e)
    {
        if (e.Owner != e.Player.Index || (uint)e.Index >= Main.projectile.Length || e.Ai == null || e.Ai.Length < 2) return;
        var bobber = Main.projectile[e.Index];
        int type = (int)e.Ai[1];
        if (bobber == null || !bobber.active || !bobber.bobber || bobber.owner != e.Player.Index
            || bobber.type != e.Type || type <= 0 || type >= ItemID.Count || e.Ai[1] != type) return;
        For(e)?.Record(new("fishing", e.Identity, After: new(type, 0, 0), Container: e.Generation), e);
    }

    private static void OnChest(object? sender, GetDataHandlers.ChestItemEventArgs e)
    {
        if ((uint)e.ID >= Main.chest.Length || e.Stacks < 0 || Main.chest[e.ID] is not { } chest
            || (uint)e.Slot >= chest.item.Length) return;
        var before = Snapshot(chest.item[e.Slot]);
        var after = StackOf(e.Type, e.Prefix, e.Stacks);
        if (before != after) For(e)?.Record(new("chest", e.Slot, before, after, e.ID), e);
    }

    // A rejected packet is evidence only. Never pass it to the balance window.
    internal static void RecordBlockedDrop(TSPlayer player, int type, int stack, int prefix, string reason, bool kick,
        float px, float py, float ox, float oy, float x, float y, float tiles,
        int rangeCount, int rangeLimit, int distanceLimit, int rateCount, int rateLimit)
    {
        if (!ItemCoverage.Enabled || For(player) is not { } state) return;
        static float? Finite(float v) => float.IsFinite(v) ? v : null;
        var evidence = new DropEvidence(Finite(px), Finite(py), Finite(ox), Finite(oy),
            Finite(x), Finite(y), Finite(tiles), rangeCount, rangeLimit, distanceLimit, rateCount, rateLimit);
        ItemCoverage.Add("blocked", new(state.Session, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), tick, ++state.Sequence,
            new("drop", After:new(type,prefix,stack), Source:reason, Result:kick?"kick":"rejected", Rejection:evidence)));
    }

    private static void OnDrop(object? sender, GetDataHandlers.ItemDropEventArgs e)
    {
        if ((uint)e.ID > Main.maxItems || e.Stacks < 0) return;
        bool fresh = e.ID == Main.maxItems;
        Stack before = default;
        if (!fresh)
        {
            var item = Main.item[e.ID];
            if (item.IsAir || item.playerIndexTheItemIsReservedFor != e.Player.Index || Main.timeItemSlotCannotBeReusedFor[e.ID] > 0) return;
            before = StackOf(item.type, item.prefix, item.stack);
        }
        For(e)?.Record(new("drop", fresh ? -1 : e.ID, before, StackOf(e.Type, e.Prefix, e.Stacks)), e);
    }

    private static void DrainGives()
    {
        while (ItemBalanceGiveHook.TryRead(out var receipt))
        {
            if (receipt == null || Ignored(receipt.Type)) continue;
            var player = receipt.Owner;
            if ((uint)player.Index >= TShock.Players.Length || TShock.Players[player.Index] != player
                || receipt.Account != (player.Account?.ID ?? 0) || receipt.World != Main.worldID
                || For(player) is not { } state) { Miss(); continue; }
            if (receipt.Ground != null)
                state.Record(new("reserved", receipt.GroundSlot, After: new(receipt.Type, receipt.Prefix, receipt.Delivered),
                    Source: receipt.Command, Authorized: receipt.Authorized));
            else Delivery(state, receipt.Command, receipt.Slot, StackOf(receipt.Type, receipt.Prefix, receipt.Before),
                new(receipt.Type, receipt.Prefix, receipt.Before + receipt.Delivered), receipt.Authorized, receipt.Delivered);
        }
    }

    private static State? Recipient(int who) => (uint)who < TShock.Players.Length ? For(TShock.Players[who]) : null;

    private static void OnGroundPickup(int who, int id, int type, int prefix, int quantity)
    {
        if (Ignored(type) || quantity <= 0) return;
        DrainGives();
        Recipient(who)?.Record(new("pickup", id, Before: new(type, prefix, quantity),
            Source: PickupOrigin(id, type, prefix, quantity).Trim()));
    }

    private static void OnInstanceIssued(int who, int id, int type, int prefix, int quantity)
    {
        if (!Ignored(type)) Recipient(who)?.Record(new("instance", id, After: new(type, prefix, quantity),
            Source: instanceOrigin == null ? "" : "挑战者 " + instanceOrigin));
    }

    private static void OnRemoteCraftConsumption(int who, int type, int prefix, int quantity) =>
        Recipient(who)?.Record(new("craft_material", Before: new(type, prefix, quantity)));

    private static void OnFrame(object? sender, GetDataHandlers.PlaceItemFrameEventArgs e) =>
        For(e)?.Record(new("frame", After: StackOf(e.ItemID, e.Prefix, e.Stack)), e);

    private static void OnDoll(object? sender, GetDataHandlers.DisplayDollItemSyncEventArgs e) =>
        For(e)?.Record(new("doll", Before: Snapshot(e.OldItem), After: Snapshot(e.NewItem)), e);

    private static void OnTile(object? sender, GetDataHandlers.TileEditEventArgs e)
    {
        var item = e.Player.SelectedItem;
        if (!Ignored(item.type) && ((e.Action is GetDataHandlers.EditAction.PlaceTile or GetDataHandlers.EditAction.ReplaceTile)
            && e.EditData == item.createTile || (e.Action is GetDataHandlers.EditAction.PlaceWall or GetDataHandlers.EditAction.ReplaceWall)
            && e.EditData == item.createWall))
            For(e)?.Record(new("placement", Before: new(item.type, item.prefix, 1)), e);
    }

    private static void OnUpdate(EventArgs e)
    {
        tick++;
        DrainGives();
        ExpireChallengerDrops();
        foreach (var (index, state) in States.ToArray())
        {
            if ((uint)index >= TShock.Players.Length || TShock.Players[index] != state.Owner || !state.Owner.Active
                || !state.Owner.IsLoggedIn || state.Session.Account != (state.Owner.Account?.ID ?? 0)
                || state.Session.World != Main.worldID) { End(index); continue; }
            state.BeginInventory();
            state.Flush();
        }
    }

    private static void OnObservationFailure(Exception error)
    {
        Miss();
        TShock.Log.ConsoleError("[物品审计] 拾取或专属掉落观测中断：" + error.Message);
    }
    private static void OnLogin(PlayerPostLoginEventArgs e) { End(e.Player.Index); For(e.Player); }
    private static void OnLogout(PlayerLogoutEventArgs e) { DrainGives(); End(e.Player.Index); }
    private static void OnLeave(LeaveEventArgs e) { DrainGives(); End(e.Who); }
    private static void End(int index)
    {
        if (!States.Remove(index, out var state)) return;
        if (ItemCoverage.Enabled) state.Record(new("end"));
        state.Flush(false);
        state.Window.Finish();
    }
}
