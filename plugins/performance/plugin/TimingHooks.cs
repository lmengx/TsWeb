using System.Diagnostics;
using System.Linq.Expressions;
using System.Reflection;
using System.Reflection.Emit;
using MonoMod.RuntimeDetour;
using Terraria;

namespace TsWebPerformance;

// Generated signatures avoid referencing a second copy of XNA/FNA GameTime.
internal sealed class TimingHooks : IDisposable
{
    private readonly List<Hook> hooks = new();
    private readonly List<FieldInfo> targets = new();
    private readonly Recorder recorder;
    private readonly ModuleBuilder module = AssemblyBuilder.DefineDynamicAssembly(new("TsWebPerformanceTiming" + Guid.NewGuid().ToString("N")), AssemblyBuilderAccess.RunAndCollect).DefineDynamicModule("Timing");
    public readonly List<string> Coverage = new();
    public readonly List<string> Failures = new();
    public TimingHooks(Recorder recorder, bool deepOnly = false)
    {
        this.recorder = recorder;
        var update = deepOnly ? null : typeof(Main).GetMethods(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic)
            .FirstOrDefault(m => m.Name == "Update" && m.ReturnType == typeof(void) && m.GetParameters().Length == 1);
        if (update != null) recorder.UpdateTimingAvailable = Install(update, true);
        else if (!deepOnly) Failures.Add("Main.Update 不可用，无法测量完整更新耗时");
        var stages = deepOnly ? new[] { (typeof(NPC), "UpdateNPC"), (typeof(Projectile), "Update"), (typeof(WorldGen), "UpdateWorld"), (typeof(Wiring), "UpdateMech") } : new[] { (typeof(Terraria.IO.WorldFile), "InternalSaveWorld") };
        foreach (var (type, name) in stages)
        {
            var methods = type.GetMethods(BindingFlags.Instance | BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic);
            // OTAPI's small public forwarders may already be inlined in hot callers.
            // Its mfwh_ implementation retains the actual work and is not the forwarder.
            bool Usable(MethodInfo m) => m.ReturnType == typeof(void) && !m.ContainsGenericParameters && m.GetParameters().All(p => !p.ParameterType.IsByRef && !p.ParameterType.IsByRefLike);
            var method = methods.FirstOrDefault(m => m.Name == "mfwh_" + name && Usable(m)) ?? methods.FirstOrDefault(m => m.Name == name && Usable(m));
            if (method != null) Install(method, false, type.Name + "." + name);
            else Failures.Add(type.Name + "." + name + " 不可用");
        }
    }
    private bool Install(MethodInfo method, bool update, string? label = null)
    {
        try
        {
            var types = (method.IsStatic ? Array.Empty<Type>() : new[] { method.DeclaringType! }).Concat(method.GetParameters().Select(p => p.ParameterType)).ToArray();
            var originalType = Expression.GetDelegateType(types.Append(typeof(void)).ToArray());
            var signature = new[] { originalType }.Concat(types).ToArray();
            var builder = module.DefineType("Timer" + hooks.Count, TypeAttributes.Public | TypeAttributes.Abstract | TypeAttributes.Sealed);
            var begin = builder.DefineField("Begin", typeof(Action), FieldAttributes.Public | FieldAttributes.Static);
            var done = builder.DefineField("Done", typeof(Action<long>), FieldAttributes.Public | FieldAttributes.Static);
            var forward = builder.DefineMethod("Invoke", MethodAttributes.Public | MethodAttributes.Static, typeof(void), signature);
            var il = forward.GetILGenerator(); var stamp = il.DeclareLocal(typeof(long));
            il.Emit(OpCodes.Call, typeof(Stopwatch).GetMethod(nameof(Stopwatch.GetTimestamp))!); il.Emit(OpCodes.Stloc, stamp);
            il.Emit(OpCodes.Ldsfld, begin); il.Emit(OpCodes.Callvirt, typeof(Action).GetMethod("Invoke")!);
            il.BeginExceptionBlock();
            for (int i = 0; i < signature.Length; i++) il.Emit(OpCodes.Ldarg, i);
            il.Emit(OpCodes.Callvirt, originalType.GetMethod("Invoke")!);
            il.BeginFinallyBlock(); il.Emit(OpCodes.Ldsfld, done); il.Emit(OpCodes.Ldloc, stamp);
            il.Emit(OpCodes.Callvirt, typeof(Action<long>).GetMethod("Invoke")!); il.EndExceptionBlock(); il.Emit(OpCodes.Ret);
            var generated = builder.CreateType()!; var name = label ?? method.DeclaringType!.Name + "." + method.Name;
            generated.GetField("Begin")!.SetValue(null, (Action)(() => { if (update) recorder.Alive(); }));
            generated.GetField("Done")!.SetValue(null, (Action<long>)(start => {
                var duration = (Stopwatch.GetTimestamp() - start) * 1000d / Stopwatch.Frequency;
                if (update) recorder.Update(duration, start); else recorder.Span(name, duration);
                if (name == "WorldFile.InternalSaveWorld") recorder.Mark("世界保存调用结束，耗时 " + duration.ToString("F1") + " ms");
            }));
            var hook = new Hook(method, generated.GetMethod("Invoke")!); hooks.Add(hook);
            targets.Add(generated.GetField("Begin")!); targets.Add(generated.GetField("Done")!);
            Coverage.Add(name); return true;
        }
        catch (Exception e) { Failures.Add(method.DeclaringType!.Name + "." + method.Name + ": " + e.Message); return false; }
    }
    public void Dispose()
    {
        foreach (var hook in hooks.AsEnumerable().Reverse()) hook.Dispose();
        hooks.Clear();
        // A hot unload can run inside the very Main.Update currently being observed.
        // Leave no-op callbacks for its finally block, while releasing the recorder closure.
        foreach (var field in targets) field.SetValue(null, field.FieldType == typeof(Action) ? (Delegate)(Action)(static () => { }) : (Action<long>)(static _ => { }));
        targets.Clear();
    }
}
