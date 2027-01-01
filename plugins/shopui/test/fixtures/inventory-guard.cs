using Terraria;
using Terraria.ID;
using TShockAPI;

internal static class Program
{
    private static void Main() => TsWebShopUI.ShopUICore.RunInventoryChecks();
}

namespace TsWebShopUI
{
    public static partial class ShopUICore
    {
        private const int TravelingMerchantType = 368;
        private static readonly Dictionary<int, int> _active = new(), _currentShop = new();
        private static readonly Dictionary<int, bool> _talkingWithMerchant = new(), _refreshing = new();
        private static readonly Dictionary<int, double> _refreshAccum = new();
        private static readonly Action<object?> _emptySendCallback = _ => { };
        private static List<(int slot, int itemId, int stack, int price)> Goods = new();
        private static List<(int slot, int itemId, int stack, int price)> BuildGoods(int shop) => Goods;
        private static void RefreshShop(int who) { }
        private static int ShopPackets;
        private static bool FailShopSend;
        private static bool SendShopOverride(int who, byte slot, short type, short stack, byte prefix, int value, bool buyOnce)
        { ShopPackets++; return !FailShopSend; }
        private static void RemoveMerchant(int who, bool closeChat)
        { _active.Remove(who); _talkingWithMerchant.Remove(who); EndInventoryLock(who); }
        private static TSPlayer P => TShock.Players[0]!;
        private static Item Cursor => P.TPlayer.inventory[58];
        private static int Checks;
        private static void Check(bool ok, string message) { if (!ok) throw new Exception(message); }
        private static void Scenario(string name, Action body)
        { Reset(); body(); Checks++; Console.WriteLine("passed: " + name); }
        private static Item Make(int type, int stack, byte prefix = 0) { var item = new Item(); item.SetDefaults(type); item.stack = stack; item.prefix = prefix; return item; }
        private static void Reset()
        {
            InventoryLocks.Clear(); _active.Clear(); _currentShop.Clear(); _talkingWithMerchant.Clear();
            _refreshing.Clear(); _refreshAccum.Clear();
            ShopSnapshots.Clear(); ShopPackets = 0; Item.CloneCalls = 0; FailShopSend = false;
            Terraria.Main.ServerSideCharacter = true;
            Terraria.Main.npc = [new() { active = true, type = TravelingMerchantType }];
            Terraria.Main.item = [new(), new()];
            Terraria.Main.ShopHelper = new();
            Terraria.Net.NetManager.Instance.Responses.Clear();
            Terraria.Net.NetManager.Instance.ThrowOnSend = false;
            TShock.Players = [new(0), new(1)];
            Terraria.Netplay.Clients = [new(), new()];
            ShopUIConfigManager.Current = new();
            ShopUIConfigManager.Allowed = true;
            Goods = [(0, 100, 1, 100)];
            _active[0] = 0; _talkingWithMerchant[0] = true;
            P.TPlayer.inventory[50] = Make(71, 1000);
        }
        private static void Open() => Check(BeginInventoryLock(0), "open rejected");
        private static GetDataHandlers.PlayerSlotEventArgs Slot(int slot, int type, int stack, byte prefix = 0, bool handled = false, byte playerId = 0)
        {
            var args = new GetDataHandlers.PlayerSlotEventArgs { Player = P, PlayerId = playerId, Slot = (short)slot, Type = (short)type, Stack = (short)stack, Prefix = prefix, Handled = handled };
            ProtectPlayerSlot(args); return args;
        }
        private static bool Packet(byte type, int length = 9, ushort module = 0)
        {
            byte[] bytes = new byte[16]; bytes[1] = (byte)module; bytes[2] = (byte)(module >> 8);
            return ProtectInventoryPacket(new(), 0, type, bytes, 1, length);
        }
        internal static void RunInventoryChecks()
        {
            // The supplied Android 1.4.6.2.1 ARM64 code handles ChestOpen(-1)
            // through OpenUI(Inventory, Chest), resetting npcShop and talkNPC.
            // Assert emitted traffic as well as cancellation, so a close reply
            // cannot regress while the existing inventory checks still pass.
            Scenario("mobile entry keeps merchant open without a chest UI packet", () => {
                Open();
                Check(P.Sent.All(s => s.Type != PacketTypes.ChestOpen), "entry sends mobile shop-closing packet");
                Check(InventoryLocks.ContainsKey(0) && P.ActiveChest == -1 && P.TPlayer.chest == -1, "invalid entry state");
                Check(P.Sent.Any(s => s.Type == PacketTypes.PlayerSlot), "inventory protection not synchronized");
            });
            Scenario("storage must close before merchant entry, including personal banks", () => {
                foreach (int chest in new[] { 0, 10, -2, -3, -4, -5 }) {
                    P.ActiveChest = chest;
                    Check(!BeginInventoryLock(0) && !InventoryLocks.ContainsKey(0), "active storage entered shop: " + chest);
                    Check(P.ActiveChest == chest && P.TPlayer.chest == -1 && P.Sent.Count == 0, "rejected entry changed storage");
                    P.ActiveChest = -1; P.TPlayer.chest = chest;
                    Check(!BeginInventoryLock(0) && !InventoryLocks.ContainsKey(0), "player storage entered shop: " + chest);
                    Check(P.TPlayer.chest == chest && P.Sent.Count == 0, "rejected entry forced a storage close");
                    P.TPlayer.chest = -1;
                }
                Open();
            });
            Scenario("blocked chest packets never reply with a mobile shop-closing packet", () => {
                Open(); P.Sent.Clear();
                foreach (byte id in new byte[] { 31, 33 }) {
                    var args = new OTAPI.Hooks.MessageBuffer.GetDataEventArgs();
                    Check(ProtectInventoryPacket(args, 0, id, new byte[16], 1, 9)
                        && args.Result == OTAPI.HookResult.Cancel, "chest request not cancelled");
                }
                Check(P.Sent.All(s => s.Type != PacketTypes.ChestOpen) && InventoryLocks.ContainsKey(0), "chest denial closes shop");
                Slot(58, 100, 2); Slot(0, 100, 2);
                Check(Cursor.IsAir && P.TPlayer.inventory[0].stack == 2 && P.TPlayer.inventory[50].stack == 800, "purchase after denial failed");
            });
            Scenario("close drain rejects chest packets without reopening mobile storage", () => {
                Open(); EndInventoryLock(0); P.Sent.Clear();
                Check(Packet(31) && Packet(33), "late chest request escaped protection");
                Check(P.Sent.Count == 0, "close drain sends a chest UI packet");
                InventoryLocks[0].ReleaseAt = InventoryNow - 1; UpdateInventoryLocks();
                Check(!Packet(31) && !Packet(33), "ordinary chest access remained blocked");
                Open(); Check(P.Sent.All(s => s.Type != PacketTypes.ChestOpen), "reopen closes mobile merchant");
            });
            Scenario("passive receipts track committed sales once across either load order and hot reload", () => {
                var owner = new object();
                using var first = TsWeb.Balance.ShopPurchaseBridge.Register(owner);
                _purchaseRegistration = first;
                Open();
                Slot(58, 100, 1); // no anti-cheat loaded
                int count = 0;
                using var listener = TsWeb.Balance.ShopPurchaseBridge.Listen((sender, packet, slot, delta, price, snapshot) => {
                    Check(ReferenceEquals(sender, owner) && packet.Handled && delta == 1 && price == 100, "bad purchase receipt");
                    Check(P.PlayerData.Saved[slot].type == 100 && snapshot.Any(v => v.Slot == 50), "receipt before commit");
                    count++;
                });
                Slot(58, 100, 2);
                Slot(58, 100, 2); // repeat prediction
                Slot(3, 100, 2); // cursor transfer
                Slot(58, 100, 500); // insufficient funds
                Slot(58, 125, 1); // unlisted
                P.TPlayer.ThrowAfterDebit = true;
                Slot(58, 100, 1);
                P.TPlayer.ThrowAfterDebit = false;
                Check(count == 1, "rejected attempts and transfers must not issue receipts");
                using var next = TsWeb.Balance.ShopPurchaseBridge.Register(owner);
                first.Dispose();
                _purchaseRegistration = next;
                Slot(4, 100, 1);
                Check(count == 2, "direct delivery to backpack after re-registration");
                using var replacement = TsWeb.Balance.ShopPurchaseBridge.Listen((_, _, _, _, _, _) => count++);
                listener.Dispose();
                Slot(5, 100, 1);
                Check(count == 3, "disposing stale listener must not remove replacement");
                next.Dispose();
                Slot(6, 100, 1);
                Check(count == 3 && P.TPlayer.inventory[6].type == 100, "unregister without blocking sales");
                _purchaseRegistration = null;
            });
            Scenario("matching predictions produce no slot echoes", () => {
                Open(); P.Sent.Clear(); Slot(50, 71, 1000); Slot(58, 0, 0);
                Check(P.Sent.Count == 0 && InventoryLocks[0].PendingSlots.Count == 0, "acknowledgement echoed");
            });
            Scenario("rapid purchases keep prediction and persist only changed SSC slots", () => {
                Goods = [(0, 100, 1, 1)]; Open(); P.Sent.Clear(); P.PlayerData.StoreCalls = 0;
                for (int i = 1; i <= 100; i++) { Slot(50, 71, 1000 - i); Slot(58, 100, i); }
                Check(Cursor.stack == 100 && P.TPlayer.inventory[50].stack == 900 && P.TPlayer.BuyCalls == 100, "rapid purchase lost quantity/payment");
                Check(P.Sent.Count == 0, "predicted cursor overwritten during burst");
                Check(P.PlayerData.CopyCalls == 0 && P.PlayerData.StoreCalls == 200
                    && P.PlayerData.Saved[58].stack == 100 && P.PlayerData.Saved[50].stack == 900, "full or stale SSC save");
                var state = InventoryLocks[0]; FlushSlotCorrections(state, state.SyncAfter);
                Check(P.Sent.Count == 1 && P.Sent[0].Slot == 50, "corrections were not coalesced to one coin slot");
                Slot(50, 71, 900); Slot(58, 100, 100);
                Check(P.Sent.Count == 1 && P.TPlayer.BuyCalls == 100, "echo/double charge after flush");
                Console.WriteLine("rapid-buy metrics: 100 purchases, 1 correction, 0 full SSC copies, 200 slot stores");
            });
            Scenario("matching later reports cancel stale corrections", () => {
                Open(); P.Sent.Clear(); Slot(50, 71, 900); Slot(58, 100, 1); Slot(50, 71, 900);
                Slot(58, 0, 0); Slot(0, 100, 1); Slot(58, 0, 0);
                var state = InventoryLocks[0]; FlushSlotCorrections(state, state.SyncAfter);
                Check(P.Sent.Count == 0 && Cursor.IsAir && P.TPlayer.inventory[0].stack == 1, "stale prediction replayed");
            });
            Scenario("rejected edits stay locked while correction batching has a deadline", () => {
                P.TPlayer.inventory[0] = Make(200, 5); Open(); P.Sent.Clear(); Slot(0, 200, 4);
                var state = InventoryLocks[0];
                Check(P.TPlayer.inventory[0].stack == 5 && state.PendingSlots.SetEquals(new[] {0, 58}), "lock deferred with sync");
                FlushSlotCorrections(state, state.SyncAfter - 1); Check(P.Sent.Count == 0, "early correction");
                state.FirstSyncAt = Environment.TickCount64 - 499; Slot(0, 200, 3);
                Check(state.SyncAfter == state.FirstSyncAt + 500, "continuous spam can postpone sync indefinitely");
                FlushSlotCorrections(state, state.SyncAfter); Check(P.Sent.Count == 2 && state.PendingSlots.Count == 0, "final correction not flushed");
            });
            Scenario("all four banks have correct targeted SSC mapping", () => {
                var arrays = new[] {P.TPlayer.bank.item, P.TPlayer.bank2.item, P.TPlayer.bank3.item, P.TPlayer.bank4.item};
                var starts = new[] {NetItem.PiggyIndex.Item1, NetItem.SafeIndex.Item1, NetItem.ForgeIndex.Item1, NetItem.VoidIndex.Item1};
                for (int i = 0; i < arrays.Length; i++) {
                    P.TPlayer.inventory[50].TurnToAir(); foreach (var bank in arrays) bank[0].TurnToAir();
                    arrays[i][0] = Make(71, 1000); if (i == 0) Open(); Slot(58, 100, i + 1);
                    Check(arrays[i][0].stack == 900 && P.PlayerData.Saved[starts[i]].stack == 900, "wrong bank SSC offset: " + i);
                }
            });
            Scenario("purchase snapshot excludes occupied non-payment slots", () => {
                foreach (var array in new[] { P.TPlayer.inventory, P.TPlayer.bank.item, P.TPlayer.bank2.item, P.TPlayer.bank3.item, P.TPlayer.bank4.item })
                    for (int i = 0; i < array.Length; i++) array[i] = Make(200, 5);
                P.TPlayer.inventory[58].TurnToAir(); P.TPlayer.inventory[50] = Make(71, 1000); Open(); Item.CloneCalls = 0;
                Slot(58, 100, 1);
                Check(Item.CloneCalls < 10 && Cursor.stack == 1 && P.TPlayer.inventory[50].stack == 900, "whole character cloned on purchase");
            });
            Scenario("shop opening retries then sends only changed offers", () => {
                _refreshing[0] = true;
                for (int pass = 0; pass < 3; pass++) for (byte i = 0; i < 40; i++) SyncShopSlot(0, i, 100, 1, 0, 100, false);
                Check(ShopPackets == 120, "opening retry suppressed before panel confirmed");
                ConfirmShopOpen(0);
                for (int pass = 0; pass < 100; pass++) for (byte i = 0; i < 40; i++) SyncShopSlot(0, i, 100, 1, 0, 100, false);
                Check(ShopPackets == 120, "unchanged offers flooded after purchase");
                SyncShopSlot(0, 3, 0, 0, 0, 0, false); SyncShopSlot(0, 4, 100, 1, 0, 200, false);
                Check(ShopPackets == 122, "progression/price changes not synchronized");
                ForgetShopSnapshot(0); SyncShopSlot(0, 4, 100, 1, 0, 200, false);
                Check(ShopPackets == 123, "config/reopen snapshot not invalidated");
                FailShopSend = true; SyncShopSlot(0, 5, 100, 1, 0, 100, false);
                FailShopSend = false; SyncShopSlot(0, 5, 100, 1, 0, 100, false);
                Check(ShopPackets == 125, "failed transmission cached instead of retried");
                Console.WriteLine("shop-refresh metrics: 4000 unchanged offers suppressed, 2 changed offers sent");
            });
            Scenario("SSC required and original cursor preserved", () => {
                Terraria.Main.ServerSideCharacter = false; Check(!BeginInventoryLock(0), "non SSC opened");
                Terraria.Main.ServerSideCharacter = true; P.TPlayer.inventory[58] = Make(200, 2);
                Check(!BeginInventoryLock(0) && Cursor.stack == 2 && InventoryLocks.Count == 0, "occupied cursor lost");
            });
            Scenario("incomplete or disabled character cannot enter", () => {
                P.HasSentInventory = false; Check(!BeginInventoryLock(0), "incomplete opened"); P.HasSentInventory = true;
                P.IgnoreSSCPackets = true; Check(!BeginInventoryLock(0), "ignored character opened"); P.IgnoreSSCPackets = false;
                P.IsDisabledForSSC = true; Check(!BeginInventoryLock(0), "disabled opened");
            });
            Scenario("inventory, armor, banks, trash and loadouts locked", () => {
                foreach (var slot in new[] { 0, 59, 99, 299, 499, 500, 700, 900, 989 })
                { var r = new PlayerItemSlotID.SlotReference(P.TPlayer, slot); r.Item = Make(200, 4); }
                Open();
                foreach (var slot in new[] { 0, 59, 99, 299, 499, 500, 700, 900, 989 })
                { Check(Slot(slot, 0, 0).Handled, "slot not handled"); Check(new PlayerItemSlotID.SlotReference(P.TPlayer, slot).Item.stack == 4, "slot changed"); }
            });
            Scenario("client coin changes rejected; purchase debits exactly once", () => {
                Open(); Slot(50, 71, 700); Check(P.TPlayer.inventory[50].stack == 1000, "untrusted debit applied");
                Slot(58, 100, 3); Check(Cursor.type == 100 && Cursor.stack == 3 && P.TPlayer.inventory[50].stack == 700, "purchase debit wrong");
                Slot(58, 100, 3); Slot(50, 71, 700);
                Check(P.TPlayer.BuyCalls == 1 && P.TPlayer.inventory[50].stack == 700, "double debit");
                Check(P.ItemInHand.stack == 3 && P.PlayerData.Saved[58].stack == 3 && P.PlayerData.Saved[50].stack == 700, "SSC cache stale");
            });
            Scenario("put back with destination packet first conserves quantity", () => {
                Open(); Slot(58, 100, 3); Slot(0, 100, 3); Slot(58, 0, 0);
                Check(Cursor.IsAir && P.TPlayer.inventory[0].stack == 3 && InventoryLocks[0].PurchasedOnCursor == 0, "put back lost or copied items");
                Slot(0, 100, 3);
                Check(P.TPlayer.BuyCalls == 1 && P.TPlayer.inventory[50].stack == 700, "duplicate deposit charged twice");
                Slot(1, 100, 3);
                Check(P.TPlayer.inventory[1].stack == 3 && P.TPlayer.BuyCalls == 2 && P.TPlayer.inventory[50].stack == 400, "new direct purchase not charged");
            });
            Scenario("put back with mouse packet first conserves quantity", () => {
                Open(); Slot(58, 100, 3); Slot(58, 0, 0);
                Check(Cursor.stack == 3, "cursor consumed without destination");
                Slot(0, 100, 3); Check(Cursor.IsAir && P.TPlayer.inventory[0].stack == 3, "reverse order failed");
            });
            Scenario("partial put back and stacking onto owned items", () => {
                P.TPlayer.inventory[0] = Make(100, 10); Open(); Slot(58, 100, 5);
                Slot(0, 100, 12); Check(Cursor.stack == 3 && P.TPlayer.inventory[0].stack == 12, "partial failed");
                Slot(1, 100, 3); Check(Cursor.IsAir && P.TPlayer.inventory[1].stack == 3, "remainder failed");
                Slot(2, 100, 1); Check(P.TPlayer.inventory[2].stack == 1 && P.TPlayer.inventory[50].stack == 400, "new direct purchase reused paid cursor allowance");
            });
            Scenario("direct backpack purchase pays only its increase and preserves favorite", () => {
                Open(); Slot(0, 100, 2);
                Check(P.TPlayer.inventory[0].stack == 2 && P.TPlayer.inventory[50].stack == 800 && Cursor.IsAir, "direct purchase failed");
                Slot(0, 100, 2); Check(P.TPlayer.BuyCalls == 1, "direct acknowledgement charged twice");
                P.TPlayer.inventory[0].favorited = true;
                Slot(0, 100, 5);
                Check(P.TPlayer.inventory[0].stack == 5 && P.TPlayer.inventory[0].favorited && P.TPlayer.inventory[50].stack == 500
                    && Cursor.IsAir && InventoryLocks[0].PurchasedOnCursor == 0, "direct stack increase or provenance wrong");
            });
            Scenario("successive purchases after put back keep normal payment", () => {
                Open(); Slot(58, 100, 2); Slot(0, 100, 2); Slot(58, 0, 0); Slot(58, 100, 3); Slot(1, 100, 3);
                Check(P.TPlayer.inventory[50].stack == 500 && P.TPlayer.inventory[0].stack == 2 && P.TPlayer.inventory[1].stack == 3 && Cursor.IsAir, "successive purchase failed");
            });
            Scenario("native change in direct purchase slot keeps coins and delivers paid goods", () => {
                Open(); P.TPlayer.MakeChangeInFirstSlot = true; Slot(0, 100, 2);
                Check(P.TPlayer.inventory[0].type == 71 && P.TPlayer.inventory[0].stack == 50
                    && P.TPlayer.inventory[50].stack == 750 && Cursor.type == 100 && Cursor.stack == 2
                    && InventoryLocks[0].PurchasedOnCursor == 2, "native change or paid goods lost");
                Slot(1, 100, 2);
                Check(P.TPlayer.inventory[1].stack == 2 && Cursor.IsAir && P.TPlayer.BuyCalls == 1, "paid change-conflict goods could not be put back");
            });
            Scenario("put back cannot enter private bank or change a different item", () => {
                P.TPlayer.inventory[0] = Make(200, 2); Open(); Slot(58, 100, 3); Slot(99, 100, 3); Slot(0, 100, 3);
                Check(Cursor.stack == 3 && P.TPlayer.bank.item[0].IsAir && P.TPlayer.inventory[0].type == 200, "invalid destination accepted");
            });
            Scenario("old inventory cannot be moved or sold for currency", () => {
                P.TPlayer.inventory[0] = Make(200, 10); Open(); Slot(0, 200, 9); Slot(58, 200, 1); Slot(50, 71, 2000);
                Check(P.TPlayer.inventory[0].stack == 10 && Cursor.IsAir && P.TPlayer.inventory[50].stack == 1000, "sell or move accepted");
            });
            Scenario("moving an owned shop product does not charge for a fake purchase", () => {
                P.TPlayer.inventory[0] = Make(100, 10); Open(); Slot(0, 100, 9); Slot(58, 100, 1);
                Check(Cursor.IsAir && P.TPlayer.inventory[50].stack == 1000, "move became paid purchase");
            });
            Scenario("insufficient funds do not grant or charge", () => {
                P.TPlayer.inventory[50].stack = 99; Open(); Slot(58, 100, 1);
                Check(Cursor.IsAir && P.TPlayer.inventory[50].stack == 99 && InventoryLocks[0].PurchasedOnCursor == 0, "unfunded purchase succeeded");
            });
            Scenario("currency may be paid from a bank; client bank packets cannot mint coins", () => {
                P.TPlayer.inventory[50].TurnToAir(); P.TPlayer.bank.item[0] = Make(71, 1000); Open(); Slot(58, 100, 3);
                Check(P.TPlayer.bank.item[0].stack == 700 && P.PlayerData.Saved[99].stack == 700, "bank not charged or saved");
                Slot(99, 71, 2000); Check(P.TPlayer.bank.item[0].stack == 700, "bank coin edit accepted");
            });
            Scenario("payment exception restores money, item and SSC cache", () => {
                Open(); P.TPlayer.ThrowAfterDebit = true; Slot(58, 100, 2);
                Check(Cursor.IsAir && P.TPlayer.inventory[50].stack == 1000 && P.PlayerData.Saved[50].stack == 1000 && InventoryLocks[0].PurchasedOnCursor == 0, "failed transaction not restored");
            });
            Scenario("discounted server quote and ordinary output metadata", () => {
                P.TPlayer.Discount = 80; Open(); Slot(58, 100, 2);
                Check(P.TPlayer.LastPrice == 160 && P.TPlayer.inventory[50].stack == 840, "discount wrong");
                Check(Cursor.value == 7, "shop price leaked onto ordinary inventory item");
            });
            Scenario("free products work without allowing unrelated products", () => {
                Goods = [(0, 100, 1, 0)]; Open(); Slot(58, 100, 2); Check(Cursor.stack == 2 && P.TPlayer.inventory[50].stack == 1000, "free item failed");
                Slot(58, 200, 2); Check(Cursor.type == 100, "unlisted product accepted");
            });
            Scenario("bad prefix, stacks, spoofed player and invalid slots denied", () => {
                Open(); Slot(58, 100, 2, 1); Slot(58, 100, -1); Slot(58, 100, 10000); Slot(-1, 100, 1); Slot(990, 100, 1); Slot(58, 100, 1, playerId: 1);
                Check(Cursor.IsAir && P.TPlayer.BuyCalls == 0, "invalid update reached payment");
            });
            Scenario("another protection handler cannot be bypassed", () => {
                Open(); Slot(58, 100, 1, handled: true); Check(Cursor.IsAir && P.TPlayer.BuyCalls == 0, "handled packet purchased");
            });
            Scenario("relocked products or replaced NPC deny a purchase", () => {
                Open(); ShopUIConfigManager.Allowed = false; Slot(58, 100, 1); Check(Cursor.IsAir, "lock condition bypass");
                ShopUIConfigManager.Allowed = true; Terraria.Main.npc[0].type = 1; Slot(58, 100, 1); Check(Cursor.IsAir, "replaced NPC purchased");
            });
            Scenario("hidden category rejects cursor and backpack navigation", () => {
                ShopUIConfigManager.Current.statueControls.Add(new() { statueItemId = 463, targetShopIndex = 1 });
                ShopUIConfigManager.Current.Hidden = 1;
                Open(); Slot(58, 463, 1); Slot(0, 463, 1);
                Check(!_currentShop.ContainsKey(0) && Cursor.IsAir && P.TPlayer.inventory[0].IsAir && P.TPlayer.BuyCalls == 0, "hidden navigation accepted");
            });
            Scenario("navigation does not delete owned statues or charge", () => {
                ShopUIConfigManager.Current.statueControls.Add(new() { statueItemId = 463, targetShopIndex = 1 });
                P.TPlayer.inventory[0] = Make(463, 5); Open(); Slot(58, 463, 1);
                Check(_currentShop[0] == 1 && Cursor.IsAir && P.TPlayer.inventory[0].stack == 5 && P.TPlayer.BuyCalls == 0, "navigation changed real inventory");
                Slot(58, 100, 1); Slot(58, 463, 1); Check(Cursor.type == 100, "navigation erased paid cursor");
            });
            Scenario("all ground-item variants and transfer side channels blocked", () => {
                Open(); foreach (byte id in new byte[] { 21, 22, 90, 145, 148, 151, 17, 27, 31, 32, 33, 34, 61, 71, 79, 85, 87, 89, 113, 121, 122, 123, 124, 133, 147, 149, 155, 156 })
                    Check(Packet(id), "packet not blocked: " + id);
                Check(!Packet(13) && !Packet(40) && !Packet(5), "movement, talk or valid inventory packet blocked");
                Check(Packet(5, 8), "truncated inventory passed");
            });
            Scenario("direct backpack navigation preserves existing controls and currency", () => {
                ShopUIConfigManager.Current.statueControls.Add(new() { statueItemId = 463, targetShopIndex = 1 });
                P.TPlayer.inventory[0] = Make(463, 5); Open(); Slot(0, 463, 6); Slot(1, 463, 1);
                Check(_currentShop[0] == 1 && P.TPlayer.inventory[0].stack == 5 && P.TPlayer.inventory[1].IsAir
                    && Cursor.IsAir && P.TPlayer.BuyCalls == 0 && P.TPlayer.inventory[50].stack == 1000, "direct navigation created or deleted items");
            });
            Scenario("craft requests rejected without blocking chat modules", () => {
                Open(); Check(Packet(82, 3, 7) && Terraria.Net.NetManager.Instance.Responses.SequenceEqual(new[] { false }), "craft not rejected");
                Check(!Packet(82, 3, 8), "other module blocked");
            });
            Scenario("craft response failure still cancels item consumption", () => {
                Open(); Terraria.Net.NetManager.Instance.ThrowOnSend = true;
                var args = new OTAPI.Hooks.MessageBuffer.GetDataEventArgs();
                try { ProtectInventoryPacket(args, 0, 82, new byte[] { 7, 0 }, 0, 2); }
                catch (IOException) { }
                Check(args.Result == OTAPI.HookResult.Cancel, "response failure allowed crafting");
            });
            Scenario("ground items hidden only from shopper and preserved in world", () => {
                Terraria.Main.item[0] = new() { type = 200, stack = 8 }; Open();
                Check(Terraria.Netplay.Clients[0].Socket.Packets.Any(p => p.SequenceEqual(new byte[] { 5, 0, 151, 0, 0 })), "ground not hidden");
                Check(Terraria.Main.item[0].stack == 8 && Terraria.Netplay.Clients[1].Socket.Packets.Count == 0, "other player/world affected");
                foreach (byte id in new byte[] { 21, 22, 90, 145, 148, 160 }) Check(HideProtectedWorldItemPackets(0, id) && !HideProtectedWorldItemPackets(1, id), "viewer filter wrong");
            });
            Scenario("close drains stale updates then restores items and inventory", () => {
                Terraria.Main.item[0] = new() { type = 200, stack = 8 }; Open(); Slot(58, 100, 2); EndInventoryLock(0);
                Slot(58, 100, 10); Check(Cursor.stack == 2 && Packet(151), "close race accepted");
                InventoryLocks[0].ReleaseAt = InventoryNow - 1; UpdateInventoryLocks();
                Check(!TryInventoryLock(0, out _) && !Packet(151) && !HideProtectedWorldItemPackets(0, 21), "lock persisted");
                Check(P.Sent.Any(s => s.Type == PacketTypes.ItemDrop && s.Number == 0), "ground not restored");
                Check(!Slot(0, 200, 1).Handled, "ordinary inventory remained locked");
            });
            Scenario("death and reused connection slots clear protection safely", () => {
                Open(); P.TPlayer.dead = true; UpdateInventoryLocks(); Check(!_active.ContainsKey(0) && InventoryLocks[0].ReleaseAt > 0, "death kept merchant");
                TShock.Players[0] = new(0); UpdateInventoryLocks(); Check(InventoryLocks.Count == 0, "slot owner leaked");
            });
            Scenario("explicit disposal unlock does not change unrelated items", () => {
                P.TPlayer.inventory[0] = Make(200, 5); Open(); EndInventoryLock(0, immediate: true);
                Check(InventoryLocks.Count == 0 && P.TPlayer.inventory[0].stack == 5, "disposal lost inventory");
            });
            Console.WriteLine($"shopui inventory guard checks passed: {Checks} scenarios");
        }
    }
    public sealed class Control { public int statueItemId, targetShopIndex; }
    public sealed class GuardConfig { public object unlockCondition = new(); public List<Control> statueControls = new(); public int Hidden = -1; public bool IsVisible(int index) => index is 0 or 1 && index != Hidden; }
    public static class ShopUIConfigManager
    {
        public static GuardConfig Current = new();
        public static bool Allowed = true;
        public static bool EvalCondition(object condition) => Allowed;
    }
}

namespace Terraria
{
    public sealed class Item
    {
        public static int CloneCalls;
        public int type, stack, maxStack = 9999, value = 7;
        public byte prefix;
        public bool favorited;
        public bool IsAir => type <= 0 || stack <= 0;
        public bool IsACoin => type >= 71 && type <= 74;
        public Item Clone() { CloneCalls++; return (Item)MemberwiseClone(); }
        public void SetDefaults(int id) { type = id; stack = id == 0 ? 0 : 1; value = 7; prefix = 0; maxStack = 9999; }
        public void TurnToAir() => SetDefaults(0);
    }
    public sealed class Bank { public Item[] item = Player.Items(40); }
    public sealed class Player
    {
        public static Item[] Items(int n) => Enumerable.Range(0, n).Select(_ => new Item()).ToArray();
        public Item[] inventory = Items(59), Other = Items(931);
        public Bank bank = new(), bank2 = new(), bank3 = new(), bank4 = new();
        public bool dead, ThrowAfterDebit, MakeChangeInFirstSlot;
        public int chest = -1, Discount = 100, BuyCalls;
        public long LastPrice;
        public object currentShoppingSettings = new();
        public void GetItemExpectedPrice(Item item, out long sell, out long buy) { sell = item.value; buy = item.value * Discount / 100; }
        public bool BuyItem(long price)
        {
            BuyCalls++; LastPrice = price;
            var coins = new[] { inventory[50], bank.item[0], bank2.item[0], bank3.item[0], bank4.item[0] }.Where(i => i.type == 71).ToArray();
            if (coins.Sum(i => (long)i.stack) < price) return false;
            foreach (var item in coins) { int amount = (int)Math.Min(item.stack, price); item.stack -= amount; price -= amount; }
            if (MakeChangeInFirstSlot && inventory[0].IsAir && inventory[50].stack >= 50)
            { inventory[50].stack -= 50; inventory[0] = new() { type = 71, stack = 50 }; }
            if (ThrowAfterDebit) throw new IOException("injected payment failure");
            return true;
        }
    }
    public sealed class NPC { public bool active; public int type; }
    public sealed class WorldItem { public int type, stack; public bool IsAir => type <= 0 || stack <= 0; }
    public sealed class ShopHelper { public object GetShoppingSettings(Player p, NPC npc) => new(); }
    public static class Main
    {
        public static bool ServerSideCharacter = true;
        public static NPC[] npc = [new()]; public static WorldItem[] item = [new(), new()];
        public static int maxNPCs => npc.Length; public static int maxItems => item.Length;
        public static ShopHelper ShopHelper = new();
    }
    public sealed class Socket
    {
        public List<byte[]> Packets = new();
        public bool IsConnected() => true;
        public void AsyncSend(byte[] packet, int offset, int length, Action<object?> callback) => Packets.Add(packet.Skip(offset).Take(length).ToArray());
    }
    public sealed class Client { public Socket Socket = new(); }
    public static class Netplay { public static Client[] Clients = [new(), new()]; }
}

namespace Terraria.ID
{
    public static class ItemID { public const int Count = 7000, CopperCoin = 71, PlatinumCoin = 74; }
    public static class PlayerItemSlotID
    {
        public const int Count = 990, InventoryMouseItem = 58, TrashItem = 499, Bank1_0 = 99, Bank2_0 = 299, Bank3_0 = 500, Bank4_0 = 700;
        public readonly struct SlotReference(Player player, int slot)
        {
            public Item Item { get { TryGetArraySlot(out var a, out var i); return a[i]; }
                set { TryGetArraySlot(out var a, out var i); a[i] = value; } }
            public bool TryGetArraySlot(out Item[] array, out int index)
            {
                array = player.Other; index = slot - 59;
                if (slot < 59) { array = player.inventory; index = slot; }
                else foreach (var (start, items) in new[] {(99, player.bank.item), (299, player.bank2.item), (500, player.bank3.item), (700, player.bank4.item)})
                    if (slot >= start && slot < start + 200) { array = items; index = slot - start; break; }
                return true;
            }
        }
    }
}

namespace TShockAPI
{
    public enum PacketTypes { PlayerSlot, ChestOpen, ItemDrop, ItemOwner }
    public static class NetItem
    {
        public const int InventorySlots = 59;
        public static readonly Tuple<int, int> PiggyIndex = new(99,139), SafeIndex = new(139,179), ForgeIndex = new(180,220), VoidIndex = new(220,260);
    }
    public sealed class PlayerData
    {
        public Dictionary<int, Item> Saved = new();
        public int CopyCalls, StoreCalls;
        public void StoreSlot(int slot, int id, byte prefix, int stack, bool favorited)
        { StoreCalls++; Saved[slot] = new() { type = id, prefix = prefix, stack = stack, favorited = favorited }; }
        public void CopyCharacter(TSPlayer player)
        { CopyCalls++; }
    }
    public sealed class TSPlayer(int index)
    {
        public readonly int Index = index;
        public bool Active = true, HasSentInventory = true, IgnoreSSCPackets, IsDisabledForSSC;
        public bool IsBeingDisabled() => IsDisabledForSSC;
        public Player TPlayer = new(); public PlayerData PlayerData = new(); public Item ItemInHand = new();
        public int ActiveChest = -1;
        public List<(PacketTypes Type, int Number, float Slot)> Sent = new();
        public void SendData(PacketTypes type, string text = "", int number = 0, float slot = 0, float prefix = 0) => Sent.Add((type, number, slot));
        public void SendErrorMessage(string text) { }
        public void SendInfoMessage(string text) { }
    }
    public static class TShock { public static TSPlayer?[] Players = [new(0), new(1)]; public static Logger Log = new(); }
    public sealed class Logger { public void ConsoleError(string message) { } }
    public static class GetDataHandlers
    {
        public sealed class PlayerSlotEventArgs
        { public TSPlayer Player = null!; public byte PlayerId, Prefix; public short Slot, Type, Stack; public bool Handled; }
    }
}

namespace Terraria.GameContent
{
    public static class CraftingRequests
    { public sealed class NetCraftingRequestsModule { public static bool WriteResponse(bool result) => result; } }
}
namespace Terraria.Net
{
    public sealed class NetManager
    {
        public static readonly NetManager Instance = new(); public readonly List<bool> Responses = new();
        public bool ThrowOnSend;
        public ushort GetId<T>() => 7;
        public void SendToClient(bool result, int who) { if (ThrowOnSend) throw new IOException("injected response failure"); Responses.Add(result); }
    }
}
namespace OTAPI
{
    public enum HookResult { Continue, Cancel }
    public static class Hooks
    { public static class MessageBuffer { public sealed class GetDataEventArgs { public HookResult Result; } } }
}
