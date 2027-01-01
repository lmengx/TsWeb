using System.Reflection;
using Mono.Cecil;
using Mono.Cecil.Cil;
using MonoMod.Cil;
using MonoMod.RuntimeDetour;
using Terraria;
using TerrariaApi.Server;
using Game = Terraria.Main;

namespace WalkerBoundaryFix;

[ApiVersion(2, 1)]
public sealed class WalkerBoundaryPlugin(Game game) : TerrariaPlugin(game)
{
    public override string Name => "NPC 边界卡死补丁";
    public override string Author => "TSWeb";
    public override string Description => "修复 AI 107 脚下方块扫描越界引起的死循环";
    public override Version Version => typeof(WalkerBoundaryPlugin).Assembly.GetName().Version!;
    private ILHook? hook;

    public override void Initialize()
    {
        if (hook != null) return;
        if (typeof(NPC).Assembly.GetName().Version != new Version(1, 4, 5, 8))
            throw new NotSupportedException("NPC 边界卡死补丁仅支持 OTAPI 1.4.5.8");
        var target = typeof(NPC).GetMethod("mfwh_AI_107_ImprovedWalkers",
            BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance, Type.EmptyTypes)
            ?? throw new MissingMethodException("未找到 OTAPI AI 107 原始实现");
        var pending = new ILHook(target, BoundScan, applyByDefault: false);
        try
        {
            pending.Apply();
            hook = pending;
        }
        catch
        {
            pending.Dispose();
            throw;
        }
        Console.WriteLine("[WalkerBoundaryFix] 已启用 AI 107 边界保护");
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing && hook != null)
        {
            hook.Dispose();
            hook = null;
            Console.WriteLine("[WalkerBoundaryFix] 已卸载 AI 107 边界保护");
        }
        base.Dispose(disposing);
    }

    private static bool IsClamp(Instruction i) =>
        i.OpCode == OpCodes.Call && i.Operand is GenericInstanceMethod method &&
        method.DeclaringType.FullName == "Terraria.Utils" && method.Name == "Clamp" &&
        method.GenericArguments.Count == 1 && method.GenericArguments[0].MetadataType == MetadataType.Int32;

    private static void BoundScan(ILContext il)
    {
        // Identify the initial stores, both clamps, tile access and loop back edge.
        // Reject ambiguous or modified layouts before emitting any instructions.
        var c = new ILCursor(il);
        int end = -1, x = -1, y = -1;
        ILLabel? test = null;
        if (!c.TryGotoNext(MoveType.Before,
                i => i.MatchStloc(out end), i => i.MatchStloc(out x), i => i.MatchBr(out test),
                i => i.MatchLdloc(x), i => i.MatchLdcI4(0), i => i.MatchLdsfld<Game>("maxTilesX"),
                IsClamp, i => i.MatchStloc(x),
                i => i.MatchLdloc(out y), i => i.MatchLdcI4(0), i => i.MatchLdsfld<Game>("maxTilesY"),
                IsClamp, i => i.MatchStloc(y),
                i => i.MatchLdsfld<Game>("tile"), i => i.MatchLdloc(x), i => i.MatchLdloc(y),
                i => i.OpCode == OpCodes.Callvirt && i.Operand is MethodReference { Name: "get_Item" })
            || x == end || x == y || end == y || test?.Target is not { } condition
            || !condition.MatchLdloc(x) || !condition.Next.MatchLdloc(end)
            || !condition.Next.Next.MatchBle(il.Instrs[c.Index + 3])
            || il.Instrs.Count(i => i.MatchLdsfld<Game>("maxTilesX")) != 1)
            throw new NotSupportedException("AI 107 地面扫描结构不匹配，未应用补丁");

        // Intersect the inclusive scan with [0,width-1] once, before the initial
        // branch. The existing clamps are identities on every remaining iteration.
        // Skip only this scan for invalid rows. No plugin callbacks in the game loop.
        c.Index += 2;
        c.EmitLdloc(y);
        c.EmitLdsfld(typeof(Game).GetField(nameof(Game.maxTilesY))!);
        c.EmitBgeUn(condition.Next.Next.Next);
        c.EmitLdloc(x);
        c.EmitLdcI4(0);
        c.EmitCall(typeof(Math).GetMethod(nameof(Math.Max), [typeof(int), typeof(int)])!);
        c.EmitStloc(x);
        c.EmitLdloc(end);
        c.EmitLdsfld(typeof(Game).GetField(nameof(Game.maxTilesX))!);
        c.EmitLdcI4(1);
        c.EmitSub();
        c.EmitCall(typeof(Math).GetMethod(nameof(Math.Min), [typeof(int), typeof(int)])!);
        c.EmitStloc(end);
    }
}
