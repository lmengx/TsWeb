using System.Buffers.Binary;
using Terraria;
using Terraria.DataStructures;
using Terraria.GameContent;
using TerrariaApi.Server;
using TShockAPI;

namespace TsWebRewardChest;

public sealed partial class RewardChestPlugin
{
    private bool Protected(Chest? c)
    {
        if (c == null || c.bankChest || stopping || Main.gameMenu) return false;
        lock (gate)
        {
            try { EnsureWorld(); return rewards.ContainsKey((c.x, c.y)); }
            catch (Exception ex) { TShock.Log.ConsoleError("[RewardChest] " + ex); return true; }
        }
    }

    // Direct slot changes and chest activation do not go through ChestOpen.
    private void Guard(GetDataEventArgs e)
    {
        if (e.Handled || e.MsgID is not (PacketTypes.ChestOpen or PacketTypes.ChestItem) || e.Length < 3) return;
        int index = BinaryPrimitives.ReadInt16LittleEndian(e.Msg.readBuffer.AsSpan(e.Index, 2));
        if (index >= 0 && index < Main.chest.Length && Protected(Main.chest[index])) e.Handled = true;
    }

    private void QuickStack(object? sender, OTAPI.Hooks.Chest.QuickStackEventArgs e)
    {
        if (e.ChestIndex >= 0 && e.ChestIndex < Main.chest.Length && Protected(Main.chest[e.ChestIndex]))
            e.Result = OTAPI.HookResult.Cancel;
    }

    // 1.4.5 uses both multi-chest transfer and remote crafting, neither requires opening the chest.
    private delegate void StackOriginal(QuickStacking.SourceInventory source, List<PositionedChest> targets,
        out List<int> blocked, bool smart);
    private void Transfer(StackOriginal orig, QuickStacking.SourceInventory source, List<PositionedChest> targets,
        out List<int> blocked, bool smart)
    {
        orig(source, targets.Where(t => !Protected(t.chest)).ToList(), out blocked, smart);
    }

    private delegate void CraftOriginal(int who, List<Recipe.RequiredItemEntry> items, List<Chest> chests);
    private void Craft(CraftOriginal orig, int who, List<Recipe.RequiredItemEntry> items, List<Chest> chests) =>
        orig(who, items, chests.Where(c => !Protected(c)).ToList());

    private void Open(object? sender, GetDataHandlers.ChestOpenEventArgs e)
    {
        if (e.Handled || stopping || Main.gameMenu) return;
        var p = e.Player;
        lock (gate)
        {
            try
            {
                EnsureWorld();
                if (!rewards.TryGetValue((e.X, e.Y), out var reward)) return;
                e.Handled = true;
                p.ActiveChest = -1;
                if (!p.Active || p.Dead || p.IsBeingDisabled() || !p.IsInRange(e.X, e.Y)) return;
                if (!p.IsLoggedIn || p.Account == null || p.Account.ID <= 0)
                {
                    p.SendErrorMessage("请先登录，再领取奖励箱。");
                    return;
                }
                int drop = Drop(e.X, e.Y);
                if (drop <= 0 || Chest.FindChest(e.X, e.Y) < 0 || Chest.IsLocked(e.X, e.Y))
                {
                    p.SendErrorMessage("箱子已失效或尚未解锁。");
                    return;
                }
                Give(p, p.Account.ID, reward, drop);
            }
            catch (Exception ex)
            {
                e.Handled = true;
                TShock.Log.ConsoleError($"[RewardChest] ({e.X},{e.Y}) {ex}");
                p.SendErrorMessage("奖励发放异常，请联系管理员核查。");
            }
        }
    }

    private void Give(TSPlayer player, int account, Reward reward, int drop)
    {
        var items = reward.Items.Append(new Loot(drop, 1, 0)).ToArray();
        int available = 0;
        for (int i = 0; i < Main.maxItems; i++)
            if (!Main.item[i].active && Main.timeItemSlotCannotBeReusedFor[i] == 0) available++;
        if (available < items.Length)
        {
            player.SendErrorMessage("地面物品过多，请稍后再领。");
            return;
        }
        if (!store.Claim(reward.Id, account))
        {
            player.SendWarningMessage($"[i:{drop}] 你已经领取过这个奖励箱。");
            return;
        }

        // Stage the entire drop before sending any packets. Once visible, never
        // automatically repeat a claim if a connection fails mid-delivery.
        var staged = new List<int>();
        try
        {
            foreach (var item in items)
            {
                int slot = Item.NewItem(new EntitySource_DebugCommand(), player.TPlayer.Center,
                    item.id, item.stack, item.prefix, NewItemOwnership.None, null, null, true);
                if (slot < 0 || slot >= Main.maxItems || !Main.item[slot].active)
                    throw new InvalidOperationException("没有可用的掉落物槽位");
                staged.Add(slot);
                Main.item[slot].playerIndexTheItemIsReservedFor = player.Index;
                Main.item[slot].timeSinceTheItemHasBeenReservedForSomeone = 0;
            }
        }
        catch
        {
            foreach (int slot in staged) Main.item[slot].TurnToAir();
            store.Claim(reward.Id, account, undo: true);
            throw;
        }
        rewards[(reward.X, reward.Y)] = reward with { Claims = reward.Claims + 1 };
        foreach (int slot in staged)
        {
            player.SendData(PacketTypes.ItemDrop, "", slot, 1f);
            player.SendData(PacketTypes.ItemOwner, "", slot, 15f);
        }
        player.SendSuccessMessage($"[i:{drop}] 已领取 {reward.Items.Length} 组奖励及箱子，请拾取脚下的物品。");
    }
}

