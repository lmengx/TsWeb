using System.Linq.Expressions;
using System.Reflection;
using System.Reflection.Emit;
using MonoMod.RuntimeDetour;
using TerrariaApi.Server;

namespace TsWeb.ConfigAnything;

public sealed class ReadHooks : IDisposable
{
    private readonly ReadCatalog catalog;
    private readonly ReloadSubscriptions? subscriptions;
    private readonly List<Hook> hooks = new();
    private readonly List<FieldInfo> targets = new();
    private readonly ModuleBuilder module = AssemblyBuilder.DefineDynamicAssembly(new AssemblyName("ConfigAnythingDetours"), AssemblyBuilderAccess.RunAndCollect).DefineDynamicModule("Hooks");
    public readonly List<string> Failures = new();
    public int Count => hooks.Count;
    public ReadHooks(ReadCatalog catalog, ReloadSubscriptions? subscriptions = null) { this.catalog = catalog; this.subscriptions = subscriptions; }
    public void Install()
    {
        var initialize = typeof(PluginContainer).GetMethod("Initialize", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)
            ?? throw new InvalidOperationException("未找到 PluginContainer.Initialize");
        hooks.Add(new Hook(initialize, Initialize));
        foreach (var method in typeof(File).GetMethods(BindingFlags.Public | BindingFlags.Static)
            .Where(m => new[] { "ReadAllText", "ReadAllBytes", "ReadAllLines", "ReadAllTextAsync", "ReadAllBytesAsync", "ReadAllLinesAsync", "OpenRead", "Open",
                "WriteAllText", "WriteAllBytes", "WriteAllLines", "WriteAllTextAsync", "WriteAllBytesAsync", "WriteAllLinesAsync" }.Contains(m.Name)))
            TryInstall(method);
        foreach (var type in new[] { typeof(StreamReader), typeof(FileStream) })
        foreach (var constructor in type.GetConstructors().Where(c => c.GetParameters().FirstOrDefault()?.ParameterType == typeof(string)))
            TryInstall(constructor);
        if (hooks.Count == 1) throw new InvalidOperationException("未能安装任何文件读取观察点：" + string.Join("; ", Failures));
    }
    private void Initialize(Action<PluginContainer> original, PluginContainer container)
    {
        if (container.Plugin.GetType().Assembly == typeof(ReadHooks).Assembly) { original(container); return; }
        using var attempt = subscriptions?.BeginLoad();
        var scope = catalog.Begin(container.Plugin); var success = false;
        try { original(container); success = true; attempt?.Complete(); }
        finally { catalog.End(scope, success); }
    }
    private void TryInstall(MethodBase method)
    {
        try
        {
            var parameters = method.GetParameters();
            if (parameters.FirstOrDefault()?.ParameterType != typeof(string) || parameters.Any(p => p.ParameterType.IsByRef || p.ParameterType.IsByRefLike)) return;
            var resultType = method is MethodInfo info ? info.ReturnType : typeof(void);
            var types = (method.IsStatic ? Array.Empty<Type>() : new[] { method.DeclaringType! }).Concat(parameters.Select(p => p.ParameterType)).ToArray();
            var originalType = Expression.GetDelegateType(types.Append(resultType).ToArray());
            var original = Expression.Parameter(originalType, "original");
            var args = types.Select((type, index) => Expression.Parameter(type, "arg" + index)).ToArray();
            var ticket = Expression.Variable(typeof(ReadCatalog.Ticket), "ticket");
            var boxed = Expression.NewArrayInit(typeof(object), args.Skip(method.IsStatic ? 0 : 1).Select(a => Expression.Convert(a, typeof(object))));
            var capture = Expression.Assign(ticket, Expression.Call(Expression.Constant(this), nameof(Capture), null,
                args[method.IsStatic ? 0 : 1], boxed, Expression.Constant(method.Name.StartsWith("WriteAll", StringComparison.Ordinal))));
            var invoke = Expression.Invoke(original, args);
            Expression body;
            if (resultType == typeof(void))
                body = Expression.Block(new[] { ticket }, capture, invoke, Expression.Call(Expression.Constant(this), nameof(Complete), null, ticket, Expression.Constant(null, typeof(object))));
            else
            {
                var result = Expression.Variable(resultType, "result");
                body = Expression.Block(new[] { ticket, result }, capture, Expression.Assign(result, invoke),
                    Expression.Call(Expression.Constant(this), nameof(Complete), null, ticket, Expression.Convert(result, typeof(object))), result);
            }
            var target = Expression.Lambda(Expression.GetDelegateType(new[] { originalType }.Concat(types).Append(resultType).ToArray()), body,
                new[] { original }.Concat(args)).Compile();
            // Expression.Compile closes over a runtime Closure on a static DynamicMethod.
            // RuntimeDetour requires an ordinary static entry point for that signature.
            var wrapper = module.DefineType("ReadHook" + targets.Count, TypeAttributes.Public | TypeAttributes.Abstract | TypeAttributes.Sealed);
            var field = wrapper.DefineField("Target", target.GetType(), FieldAttributes.Public | FieldAttributes.Static);
            var signature = target.GetType().GetMethod("Invoke")!;
            var forward = wrapper.DefineMethod("Invoke", MethodAttributes.Public | MethodAttributes.Static,
                resultType, signature.GetParameters().Select(p => p.ParameterType).ToArray());
            var il = forward.GetILGenerator(); il.Emit(OpCodes.Ldsfld, field);
            for (var index = 0; index < signature.GetParameters().Length; index++) il.Emit(OpCodes.Ldarg, index);
            il.Emit(OpCodes.Callvirt, signature); il.Emit(OpCodes.Ret);
            var generated = wrapper.CreateType()!;
            var targetField = generated.GetField("Target")!; targetField.SetValue(null, target); targets.Add(targetField);
            hooks.Add(new Hook(method, generated.GetMethod("Invoke")!));
        }
        catch (Exception error) { Failures.Add(method.DeclaringType?.Name + "." + method.Name + ": " + error.Message); }
    }
    public ReadCatalog.Ticket? Capture(string path, object[] arguments, bool creation = false)
    {
        // A framework may create its defaults without reading a file on the first load.
        // Count only a new JSON/TXT file after a successful high-level write.
        if (creation && (File.Exists(path) || !new[] { ".json", ".txt" }.Contains(Path.GetExtension(path), StringComparer.OrdinalIgnoreCase))) return null;
        // Constructors/open overloads may explicitly request write-only streams.
        foreach (var arg in arguments)
        {
            if (arg is FileAccess access && (access & FileAccess.Read) == 0) return null;
            if (arg is FileMode mode && mode is FileMode.Append or FileMode.Create or FileMode.CreateNew or FileMode.Truncate) return null;
            if (arg is FileStreamOptions options && ((options.Access & FileAccess.Read) == 0 || options.Mode is FileMode.Append or FileMode.Create or FileMode.CreateNew or FileMode.Truncate)) return null;
        }
        return catalog.Capture(path, creation ? "created" : "read");
    }
    public void Complete(ReadCatalog.Ticket? ticket, object? result)
    {
        if (ticket == null) return;
        if (result is Task task)
            _ = task.ContinueWith(completed => { if (completed.IsCompletedSuccessfully) catalog.Complete(ticket); },
                CancellationToken.None, TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
        else catalog.Complete(ticket);
    }
    public void Dispose()
    {
        foreach (var hook in hooks.AsEnumerable().Reverse()) hook.Dispose();
        hooks.Clear();
        foreach (var field in targets) field.SetValue(null, null);
        targets.Clear();
    }
}
