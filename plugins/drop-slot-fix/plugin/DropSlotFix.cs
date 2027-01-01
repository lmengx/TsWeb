using Terraria;
using TerrariaApi.Server;
using ItemHooks = HookEvents.Terraria.Item;
using Game = Terraria.Main;

namespace DropSlotFix;

[ApiVersion(2, 1)]
public sealed class DropSlotFixPlugin(Game game) : TerrariaPlugin(game)
{
    public override string Name => "物品消失补丁";
    public override string Author => "TSWeb";
    public override string Description => "地面满槽掉落与异常槽残留修复";
    public override Version Version => typeof(DropSlotFixPlugin).Assembly.GetName().Version!;

    private const int Limit = Game.maxItems;
    private int lastChosen = -1;
    private bool installed;
    private long replacements, exhausted, cleanups;

    public override void Initialize()
    {
        if (installed) return;
        if (typeof(Item).Assembly.GetName().Version != new Version(1, 4, 5, 8))
            throw new NotSupportedException("物品消失补丁仅支持 OTAPI 1.4.5.8");

        ServerApi.Hooks.GameUpdate.Register(this, OnUpdate);
        ItemHooks.PickAnItemSlotToSpawnItemOn += OnPick;
        installed = true;
        Console.WriteLine("[DropSlotFix] 已启用地面物品槽修复");
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing && installed)
        {
            ItemHooks.PickAnItemSlotToSpawnItemOn -= OnPick;
            ServerApi.Hooks.GameUpdate.Deregister(this, OnUpdate);
            installed = false;
            Console.WriteLine($"[DropSlotFix] 已卸载。替换 {replacements}，无可用槽 {exhausted}，清理残留 {cleanups}");
        }
        base.Dispose(disposing);
    }

    private void OnPick(object? sender, ItemHooks.PickAnItemSlotToSpawnItemOnEventArgs args)
    {
        if (!args.ContinueExecution || Game.netMode != 2) return;

        // The original may merge existing stacks. It must run exactly once.
        int slot = args.OriginalMethod();
        if (slot == Limit)
        {
            slot = FindReplacement();
            if (slot == Limit)
            {
                if (++exhausted == 1)
                    Console.WriteLine("[DropSlotFix] 所有地面槽都受保护，无法安全替换，保留原版结果");
            }
            else if (++replacements == 1)
                Console.WriteLine($"[DropSlotFix] 首次修复满槽分配，改用 {slot} 号槽");
        }

        if ((uint)slot < Limit) lastChosen = slot;
        args.HookReturnValue = slot;
        args.ContinueExecution = false;
    }

    private int FindReplacement()
    {
        // Equal-age bursts must not repeatedly destroy the item just created.
        int best = Limit, bestRank = int.MaxValue;
        for (int offset = 0; offset < Limit; offset++)
        {
            int i = (lastChosen + 1 + offset) % Limit;
            if (Game.timeItemSlotCannotBeReusedFor[i] != 0) continue;
            var item = Game.item[i];
            if (item.instanced) continue;
            if (!item.active) return i;
            // A single unowned slot must not win on every drop in the same burst.
            // Avoid an active pickup or a fresh ownership reservation even then.
            int rank = item.beingGrabbed ? 4
                : item.playerIndexTheItemIsReservedFor != 255 && item.timeToKeepReservation > 0 ? 3
                : i == lastChosen ? 2
                : item.playerIndexTheItemIsReservedFor != 255 ? 1 : 0;
            if (rank >= bestRank) continue;
            best = i;
            bestRank = rank;
            if (rank == 0) break;
        }
        return best;
    }

    private void OnUpdate(EventArgs args)
    {
        // The client uses 400 to request a new drop. It is never a server ground slot.
        // Clean stale state on the world thread, without approving any incoming packets.
        if (Game.netMode != 2 || Game.item[Limit] is not { } marker) return;
        var locks = Game.timeItemSlotCannotBeReusedFor;
        if (!marker.active && locks[Limit] == 0) return;
        int type = marker.type, stack = marker.stack, cooldown = locks[Limit];
        // A plugin may have shared the inner Item with an inventory or a real slot.
        // Discard only the sentinel reference, including its stale owner and timers.
        Game.item[Limit] = new WorldItem { whoAmI = Limit };
        locks[Limit] = 0;
        if (++cleanups <= 3)
            Console.WriteLine($"[DropSlotFix] 清理异常槽 {Limit}，原类型 {type}，数量 {stack}，冷却 {cooldown}，未补发");
    }
}
