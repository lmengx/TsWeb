using System;
using System.Collections.Generic;
using System.Linq;
using Terraria;
using Terraria.GameContent;
using Terraria.ID;
using Terraria.Net;
using TShockAPI;

namespace TsWebShopUI;

public static partial class ShopUICore
{
    private static TsWeb.Balance.ShopPurchaseBridge.Registration? _purchaseRegistration;

    private sealed class InventoryLock(TSPlayer owner)
    {
        internal readonly TSPlayer Owner = owner;
        internal long ReleaseAt;
        internal int PurchasedOnCursor;
        internal int RejectedMoveType;
        internal long RejectedMoveUntil;
        internal readonly HashSet<int> PendingSlots = new();
        internal long FirstSyncAt, SyncAfter;
    }

    private static readonly Dictionary<int, InventoryLock> InventoryLocks = new();
    private static long InventoryNow => Environment.TickCount64;

    private static bool TryInventoryLock(int who, out InventoryLock state)
    {
        if (InventoryLocks.TryGetValue(who, out state!) && who >= 0 && who < TShock.Players.Length
            && ReferenceEquals(state.Owner, TShock.Players[who])) return true;
        return false;
    }

    private static bool BeginInventoryLock(int who)
    {
        if (TryInventoryLock(who, out var previous) && previous.ReleaseAt == 0) return true;
        var player = TShock.Players[who];
        if (player == null || !player.Active || !player.HasSentInventory || player.IgnoreSSCPackets
            || player.IsBeingDisabled() || player.TPlayer.dead) return false;
        // Non-SSC vanilla clients ignore slot corrections. Never pretend that they are locked.
        if (!Main.ServerSideCharacter)
        {
            player.SendErrorMessage("[ShopUI] 背包锁定需要开启 SSC（服务端角色），当前不能使用虚拟商店");
            return false;
        }
        // Mobile ChestOpen(-1) selects the chest UI and clears npcShop/talkNPC,
        // even when no chest is open. Finish real storage interaction before entry.
        if (player.ActiveChest != -1 || player.TPlayer.chest != -1)
        {
            player.SendErrorMessage("[ShopUI] 请先关闭箱子或个人仓库，再与旅商对话");
            return false;
        }
        if (!player.TPlayer.inventory[PlayerItemSlotID.InventoryMouseItem].IsAir)
        {
            player.SendErrorMessage("[ShopUI] 请先将鼠标上手持的物品放回背包，再打开商店");
            return false;
        }
        InventoryLocks[who] = new InventoryLock(player);
        SyncInventory(player);
        // Hide items only from this viewer. World items and other players are untouched.
        for (int i = 0; i < Main.maxItems; i++)
            if (!Main.item[i].IsAir) HideWorldItem(who, i);
        player.SendInfoMessage("[ShopUI] 购物期间背包已锁定：可购买并将已购物品放回背包，禁止整理、出售、丢弃和拾取；关店后恢复");
        return true;
    }

    private static void EndInventoryLock(int who, bool immediate = false)
    {
        if (!TryInventoryLock(who, out var state)) { InventoryLocks.Remove(who); return; }
        if (!immediate)
        {
            // Drain already queued slot/drop packets before allowing ordinary inventory moves.
            if (state.ReleaseAt == 0) state.ReleaseAt = InventoryNow + 500;
            return;
        }
        SyncInventory(state.Owner);
        InventoryLocks.Remove(who);
        for (int i = 0; i < Main.maxItems; i++)
        {
            if (Main.item[i].IsAir) continue;
            state.Owner.SendData(PacketTypes.ItemDrop, "", i);
            state.Owner.SendData(PacketTypes.ItemOwner, "", i);
        }
    }

    private static void UpdateInventoryLocks()
    {
        foreach (var who in InventoryLocks.Keys.ToArray())
        {
            if (!TryInventoryLock(who, out var state) || !state.Owner.Active)
            { InventoryLocks.Remove(who); continue; }
            if (state.Owner.TPlayer.dead && _active.ContainsKey(who)) RemoveMerchant(who, closeChat: true);
            if (state.ReleaseAt > 0 && InventoryNow >= state.ReleaseAt) EndInventoryLock(who, immediate: true);
            else FlushSlotCorrections(state, InventoryNow);
        }
    }

    private static bool TrySlot(Player player, int slot, out Item item)
    {
        item = null!;
        if (slot < 0 || slot >= PlayerItemSlotID.Count) return false;
        var reference = new PlayerItemSlotID.SlotReference(player, slot);
        if (slot != PlayerItemSlotID.TrashItem
            && (!reference.TryGetArraySlot(out var array, out var index) || index < 0 || index >= array.Length)) return false;
        item = reference.Item;
        return item != null;
    }

    private static IEnumerable<(int Slot, Item Item)> PlayerSlots(Player player)
    {
        for (int slot = 0; slot < PlayerItemSlotID.Count; slot++)
            if (TrySlot(player, slot, out var item)) yield return (slot, item);
    }

    private static void SyncSlot(TSPlayer player, int slot)
    {
        if (TrySlot(player.TPlayer, slot, out var item))
            player.SendData(PacketTypes.PlayerSlot, "", player.Index, slot, item.prefix);
    }

    // Never send a snapshot for each prediction packet: an older reply can replace a newer
    // cursor stack while the mouse button is held. Send only the final authoritative state.
    private static void QueueSlotCorrection(InventoryLock state, int slot)
    {
        if (!TrySlot(state.Owner.TPlayer, slot, out _)) return;
        long now = InventoryNow;
        if (state.PendingSlots.Count == 0) state.FirstSyncAt = now;
        state.PendingSlots.Add(slot);
        state.SyncAfter = Math.Min(now + 100, state.FirstSyncAt + 500);
    }

    private static void FlushSlotCorrections(InventoryLock state, long now)
    {
        if (state.PendingSlots.Count == 0 || now < state.SyncAfter) return;
        foreach (int slot in state.PendingSlots) SyncSlot(state.Owner, slot);
        state.PendingSlots.Clear();
    }

    private static void SyncInventory(TSPlayer player)
    {
        foreach (var (slot, _) in PlayerSlots(player.TPlayer)) SyncSlot(player, slot);
        player.ItemInHand = player.TPlayer.inventory[PlayerItemSlotID.InventoryMouseItem].Clone();
    }

    private static void HideWorldItem(int who, int index)
    {
        var socket = Netplay.Clients[who]?.Socket;
        if (socket == null || !socket.IsConnected()) return;
        byte[] packet = [5, 0, 151, (byte)index, (byte)(index >> 8)]; // 1.4.5 SyncItemDespawn
        socket.AsyncSend(packet, 0, packet.Length, _emptySendCallback);
    }

    private static bool HideProtectedWorldItemPackets(int who, byte id)
        => TryInventoryLock(who, out _) && id is 21 or 22 or 90 or 145 or 148 or 160;

    private static bool ProtectInventoryPacket(OTAPI.Hooks.MessageBuffer.GetDataEventArgs args,
        int who, byte id, byte[] buffer, int offset, int length)
    {
        if (!TryInventoryLock(who, out var state)) return false;
        bool block = id is 21 or 22 or 90 or 145 or 148 or 151 // drop, pickup, despawn, compatibility variants
            or 17 or 27 or 31 or 32 or 33 or 34 or 61 or 71 or 79 or 85 or 87 or 89
            or 113 or 121 or 122 or 123 or 124 or 133 or 147 or 149 or 155 or 156;
        bool rejectCraft = false;
        // Crafting from nearby chests must not consume items while the personal inventory is locked.
        if (id == 82 && length >= 2 && offset + 2 <= buffer.Length)
        {
            ushort module = (ushort)(buffer[offset] | buffer[offset + 1] << 8);
            if (module == NetManager.Instance.GetId<CraftingRequests.NetCraftingRequestsModule>())
            {
                block = true;
                rejectCraft = true;
            }
        }
        if (id == 5 && (length < 9 || offset + 9 > buffer.Length)) block = true;
        if (!block) return false;
        // Set cancellation before corrections/network I/O: an exception must never let the packet through.
        args.Result = OTAPI.HookResult.Cancel;
        if (rejectCraft) NetManager.Instance.SendToClient(CraftingRequests.NetCraftingRequestsModule.WriteResponse(false), who);
        // A rejected chest request has not opened server storage. Do not send a
        // redundant close: on mobile it would close the active merchant instead.
        if (id == 85) SyncInventory(state.Owner); // release vanilla's quick-stack slot locks
        return true;
    }

    private static bool SameItem(Item left, Item right)
        => left.type == right.type && left.stack == right.stack && left.prefix == right.prefix && left.favorited == right.favorited;

    private static void ProtectPlayerSlot(GetDataHandlers.PlayerSlotEventArgs args)
    {
        if (args.Player == null || !TryInventoryLock(args.Player.Index, out var state)) return;
        bool alreadyHandled = args.Handled;
        args.Handled = true;
        var player = state.Owner;
        int mouseSlot = PlayerItemSlotID.InventoryMouseItem;
        if (alreadyHandled || args.PlayerId != player.Index || state.ReleaseAt != 0
            || player.IgnoreSSCPackets || player.IsBeingDisabled() || player.TPlayer.dead
            || !TrySlot(player.TPlayer, args.Slot, out var old))
        { QueueSlotCorrection(state, args.Slot); QueueSlotCorrection(state, mouseSlot); return; }

        var mouse = player.TPlayer.inventory[mouseSlot];
        if (args.Type == old.type && args.Stack == old.stack && args.Prefix == old.prefix)
        {
            state.PendingSlots.Remove(args.Slot);
            return; // Matching client prediction needs no correction (and must not echo stale cursor state).
        }

        // Only items purchased in this session may move from the cursor into the backpack.
        // Debit the server cursor in the same operation; packet ordering and duplicate reports cannot mint copies.
        if (args.Slot >= 0 && args.Slot < mouseSlot && state.PurchasedOnCursor > 0
            && !mouse.IsAir && args.Type == mouse.type && args.Prefix == mouse.prefix
            && (old.IsAir || old.type == mouse.type && old.prefix == mouse.prefix))
        {
            int delta = args.Stack - (old.IsAir ? 0 : old.stack);
            if (delta > 0 && delta <= state.PurchasedOnCursor && delta <= mouse.stack && args.Stack <= mouse.maxStack)
            {
                var placed = old.IsAir ? mouse.Clone() : old.Clone();
                placed.stack = args.Stack;
                var reference = new PlayerItemSlotID.SlotReference(player.TPlayer, args.Slot);
                reference.Item = placed;
                mouse.stack -= delta;
                if (mouse.stack <= 0) mouse.TurnToAir();
                state.PurchasedOnCursor -= delta;
                UpdateCharacterInventory(player, [args.Slot, mouseSlot]);
                state.PendingSlots.Remove(args.Slot);
                QueueSlotCorrection(state, mouseSlot); // a later matching cursor report cancels this
                return;
            }
        }

        // Navigation can also arrive directly in a backpack slot. Never create a real control item.
        if (args.Slot >= 0 && args.Slot <= mouseSlot && args.Prefix == 0 && mouse.IsAir
            && (old.IsAir || old.type == args.Type && old.prefix == 0)
            && args.Stack - (old.IsAir ? 0 : old.stack) == 1)
        {
            var control = ShopUIConfigManager.Current.statueControls.FirstOrDefault(c => c.statueItemId == args.Type);
            if (control != null && ShopUIConfigManager.Current.IsVisible(control.targetShopIndex))
            {
                _currentShop[player.Index] = control.targetShopIndex;
                ConfirmShopOpen(player.Index);
                QueueSlotCorrection(state, args.Slot); QueueSlotCorrection(state, mouseSlot); RefreshShop(player.Index);
                return;
            }
        }
        if (args.Slot == mouseSlot && args.Stack > 0 && args.Prefix == 0)
        {
            if (TryPurchase(args, state)) return;
        }
        // Some clients (or a buy and deposit in one network tick) report the final backpack slot only.
        // Treat a valid product increase as a new paid purchase, never as a free inventory edit.
        if (args.Slot >= 0 && args.Slot < mouseSlot && mouse.IsAir && !old.IsACoin
            && args.Type is not (>= ItemID.CopperCoin and <= ItemID.PlatinumCoin)
            && TryPurchase(args, state)) return;
        if (args.Slot != mouseSlot && !old.IsAir && !old.IsACoin && args.Stack < old.stack)
        { state.RejectedMoveType = old.type; state.RejectedMoveUntil = InventoryNow + 500; }
        QueueSlotCorrection(state, args.Slot);
        // A rejected coin prediction does not require overwriting the purchased cursor.
        if (args.Slot == mouseSlot || !old.IsACoin) QueueSlotCorrection(state, mouseSlot);
    }

    private static bool TryPurchase(GetDataHandlers.PlayerSlotEventArgs args, InventoryLock state)
    {
        var player = state.Owner;
        int destinationSlot = args.Slot, type = args.Type, stack = args.Stack;
        byte prefix = args.Prefix;
        if (!_talkingWithMerchant.GetValueOrDefault(player.Index) || !_active.TryGetValue(player.Index, out var npcIndex)
            || npcIndex < 0 || npcIndex >= Main.maxNPCs || !Main.npc[npcIndex].active
            || Main.npc[npcIndex].type != TravelingMerchantType
            || !ShopUIConfigManager.EvalCondition(ShopUIConfigManager.Current.unlockCondition)
            || type <= 0 || type >= ItemID.Count || prefix != 0
            || state.RejectedMoveType == type && InventoryNow < state.RejectedMoveUntil) return false;
        var destination = player.TPlayer.inventory[destinationSlot];
        if (!destination.IsAir && (destination.type != type || destination.prefix != prefix)) return false;
        int delta = stack - (destination.IsAir ? 0 : destination.stack);
        if (delta <= 0) return false;
        int shopIndex = _currentShop.GetValueOrDefault(player.Index);
        var goods = BuildGoods(shopIndex).Where(g => g.itemId == type).ToArray();
        if (goods.Length == 0) return false;
        var product = new Item(); product.SetDefaults(type);
        if (stack > product.maxStack) return false;
        var quote = product.Clone();
        quote.value = goods.Min(g => g.price);
        player.TPlayer.currentShoppingSettings = Main.ShopHelper.GetShoppingSettings(player.TPlayer, Main.npc[npcIndex]);
        player.TPlayer.GetItemExpectedPrice(quote, out _, out long unitPrice);
        if (unitPrice < 0 || unitPrice > long.MaxValue / delta) return false;
        ConfirmShopOpen(player.Index);
        // Native BuyItem only mutates coins/empty slots in inventory and the four banks.
        // Equipment, loadouts and occupied non-coin slots cannot participate in payment.
        var before = PaymentSlots(player.TPlayer)
            .Where(s => s.Item.IsAir || s.Item.IsACoin || s.Slot == destinationSlot)
            .Select(s => (s.Slot, Item: s.Item.Clone())).ToArray();
        var originalDestination = before.First(s => s.Slot == destinationSlot).Item;
        int deliverySlot = destinationSlot;
        try
        {
            if (!player.TPlayer.BuyItem(unitPrice * delta))
            {
                RestorePurchase(player, before);
                QueueSlotCorrection(state, destinationSlot);
                return true; // insufficient funds is a rejected purchase, never a slot update
            }
            // Native payment can place change in an empty backpack slot. Keep that change and
            // deliver to the empty cursor instead, so a successful payment never loses coins or goods.
            if (!SameItem(originalDestination, player.TPlayer.inventory[destinationSlot]))
            {
                if (destinationSlot == PlayerItemSlotID.InventoryMouseItem
                    || !player.TPlayer.inventory[PlayerItemSlotID.InventoryMouseItem].IsAir)
                {
                    RestorePurchase(player, before);
                    QueueSlotCorrection(state, destinationSlot);
                    QueueSlotCorrection(state, PlayerItemSlotID.InventoryMouseItem);
                    return true;
                }
                deliverySlot = PlayerItemSlotID.InventoryMouseItem;
            }
            product.stack = deliverySlot == destinationSlot ? stack : delta;
            product.favorited = originalDestination.favorited;
            player.TPlayer.inventory[deliverySlot] = product;
            var changed = before.Where(s => TrySlot(player.TPlayer, s.Slot, out var current) && !SameItem(s.Item, current))
                .Select(s => s.Slot).ToArray();
            UpdateCharacterInventory(player, changed);
            if (deliverySlot == PlayerItemSlotID.InventoryMouseItem) state.PurchasedOnCursor += delta;
            state.PendingSlots.Remove(destinationSlot);
            foreach (int slot in changed)
                if (slot != destinationSlot) QueueSlotCorrection(state, slot);
            if (deliverySlot != destinationSlot) QueueSlotCorrection(state, destinationSlot);
        }
        catch (Exception ex)
        {
            RestorePurchase(player, before);
            foreach (var (slot, _) in before) QueueSlotCorrection(state, slot);
            TShock.Log.ConsoleError("[ShopUI] 购买失败，背包及扣款已回滚：" + ex.Message);
            return true;
        }
        _purchaseRegistration?.Commit(args, deliverySlot, delta, unitPrice * delta, before);
        return true;
    }

    private static IEnumerable<(int Slot, Item Item)> PaymentSlots(Player player)
    {
        foreach (var (start, items) in new[] { (0, player.inventory), (PlayerItemSlotID.Bank1_0, player.bank.item),
            (PlayerItemSlotID.Bank2_0, player.bank2.item), (PlayerItemSlotID.Bank3_0, player.bank3.item),
            (PlayerItemSlotID.Bank4_0, player.bank4.item) })
            for (int i = 0; i < items.Length; i++) yield return (start + i, items[i]);
    }

    private static void UpdateCharacterInventory(TSPlayer player, IEnumerable<int> slots)
    {
        player.ItemInHand = player.TPlayer.inventory[PlayerItemSlotID.InventoryMouseItem].Clone();
        foreach (int slot in slots)
        {
            int saved = slot < NetItem.InventorySlots ? slot
                : slot >= PlayerItemSlotID.Bank4_0 ? NetItem.VoidIndex.Item1 + slot - PlayerItemSlotID.Bank4_0
                : slot >= PlayerItemSlotID.Bank3_0 ? NetItem.ForgeIndex.Item1 + slot - PlayerItemSlotID.Bank3_0
                : slot >= PlayerItemSlotID.Bank2_0 ? NetItem.SafeIndex.Item1 + slot - PlayerItemSlotID.Bank2_0
                : NetItem.PiggyIndex.Item1 + slot - PlayerItemSlotID.Bank1_0;
            if (TrySlot(player.TPlayer, slot, out var item))
                player.PlayerData.StoreSlot(saved, item.type, item.prefix, item.stack, item.favorited);
        }
    }

    private static void RestorePurchase(TSPlayer player, IEnumerable<(int Slot, Item Item)> before)
    {
        foreach (var (slot, item) in before)
        {
            var reference = new PlayerItemSlotID.SlotReference(player.TPlayer, slot);
            reference.Item = item;
        }
        UpdateCharacterInventory(player, before.Select(s => s.Slot));
    }
}
