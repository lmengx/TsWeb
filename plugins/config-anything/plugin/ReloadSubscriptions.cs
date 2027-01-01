using System.Reflection;
using System.Runtime.CompilerServices;
using MonoMod.RuntimeDetour;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.Hooks;

namespace TsWeb.ConfigAnything;

public sealed class ReloadSubscriptions(ReadCatalog catalog) : IDisposable
{
    private sealed class Owner(Type type) { public WeakReference<Type>? Type = new(type); }
    private readonly ConditionalWeakTable<Delegate, Owner> owners = new();
    private readonly AsyncLocal<LoadAttempt?> loading = new();
    private readonly FieldInfo? field = typeof(GeneralHooks).GetField(nameof(GeneralHooks.ReloadEvent), BindingFlags.Static | BindingFlags.NonPublic);
    private Hook? subscription;
    // Track constructor subscriptions too, including opaque callbacks in shared libraries.
    // On failure retain the pre-existing invocation counts and retract only this attempt's additions.
    public sealed class LoadAttempt : IDisposable
    {
        private readonly ReloadSubscriptions subscriptions;
        internal readonly LoadAttempt? Previous;
        private readonly Dictionary<GeneralHooks.ReloadEventD, int> baseline;
        private readonly List<GeneralHooks.ReloadEventD> added = new();
        private bool complete, disposed;
        internal LoadAttempt(ReloadSubscriptions subscriptions)
        {
            this.subscriptions = subscriptions;
            Previous = subscriptions.loading.Value;
            baseline = subscriptions.AllCallbacks().GroupBy(callback => callback).ToDictionary(group => group.Key, group => group.Count());
            subscriptions.loading.Value = this;
        }
        internal void Record(GeneralHooks.ReloadEventD handler)
        {
            lock (added) added.AddRange(handler.GetInvocationList().Cast<GeneralHooks.ReloadEventD>());
            Previous?.Record(handler);
        }
        public void Complete() => complete = true;
        public void Dispose()
        {
            if (disposed) return;
            disposed = true;
            subscriptions.loading.Value = Previous;
            if (complete) return;
            var current = subscriptions.AllCallbacks().GroupBy(callback => callback).ToDictionary(group => group.Key, group => group.Count());
            lock (added)
            foreach (var group in added.GroupBy(callback => callback))
            {
                var count = Math.Min(group.Count(), current.GetValueOrDefault(group.Key) - baseline.GetValueOrDefault(group.Key));
                for (var index = 0; index < count; index++) GeneralHooks.ReloadEvent -= group.Key;
            }
        }
    }
    public LoadAttempt BeginLoad() => new(this);
    public void Install()
    {
        var add = typeof(GeneralHooks).GetEvent(nameof(GeneralHooks.ReloadEvent))?.GetAddMethod()
            ?? throw new InvalidOperationException("未找到 Reload 事件订阅入口");
        subscription = new Hook(add, Add);
    }
    private void Add(Action<GeneralHooks.ReloadEventD> original, GeneralHooks.ReloadEventD handler)
    {
        var type = catalog.LoadingType();
        original(handler);
        if (handler == null) return;
        loading.Value?.Record(handler);
        if (type == null) return;
        foreach (var callback in handler.GetInvocationList())
        {
            var owner = owners.GetValue(callback, _ => new Owner(type));
            lock (owner)
            {
                if (owner.Type != null && !owner.Type.TryGetTarget(out _)) owner.Type = new(type);
                else if (owner.Type != null && owner.Type.TryGetTarget(out var previous) && previous != type) owner.Type = null;
            }
        }
    }
    private static bool RefersTo(Type? type, Assembly assembly)
    {
        if (type == null) return false;
        return type.Assembly == assembly || type.GetGenericArguments().Any(arg => RefersTo(arg, assembly));
    }
    private bool BelongsTo(Delegate callback, TerrariaPlugin plugin, bool retired)
    {
        if (owners.TryGetValue(callback, out var owner)) return owner.Type != null && owner.Type.TryGetTarget(out var type) && type == plugin.GetType();
        if (ReferenceEquals(callback.Target, plugin)) return true;
        var assembly = plugin.GetType().Assembly;
        var matchingAssembly = RefersTo(callback.Method.DeclaringType, assembly) || RefersTo(callback.Target?.GetType(), assembly);
        if (!matchingAssembly && callback.Target != null)
        {
            // An existing shared helper may capture a concrete plugin/config object.
            // Inspect fields only; never invoke properties or initialize a singleton.
            foreach (var member in callback.Target.GetType().GetFields(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance).Take(32))
            {
                try
                {
                    var value = member.GetValue(callback.Target);
                    if (ReferenceEquals(value, plugin)) return true;
                    if (value != null && RefersTo(value.GetType(), assembly)) matchingAssembly = true;
                }
                catch { }
            }
        }
        // Without a captured loading scope, multiple plugin classes in the same assembly
        // cannot safely share an inferred callback. Prefer no recommendation to a wrong target.
        var instances = ServerApi.Plugins.Count(c => c.Plugin.GetType().Assembly == assembly);
        return matchingAssembly && (instances == 1 || (retired && instances == 0));
    }
    private GeneralHooks.ReloadEventD[] AllCallbacks()
        => ((field?.GetValue(null) as Delegate)?.GetInvocationList() ?? Array.Empty<Delegate>()).Cast<GeneralHooks.ReloadEventD>().ToArray();
    public GeneralHooks.ReloadEventD[] Callbacks(TerrariaPlugin plugin, bool retired = false)
        => AllCallbacks().Where(callback => BelongsTo(callback, plugin, retired)).ToArray();
    public object Status(TerrariaPlugin plugin)
    {
        var count = Callbacks(plugin).Length;
        return new { reloadDetectionAvailable = field != null, reloadSubscribed = field == null ? (bool?)null : count > 0,
            reloadHandlerCount = count, recommendedAction = field == null ? null : count > 0 ? "reload" : "hotReload" };
    }
    public int Reload(TerrariaPlugin plugin)
    {
        if (field == null) throw new InvalidOperationException("当前 TShock 版本无法检查 Reload 事件");
        var callbacks = Callbacks(plugin);
        if (callbacks.Length == 0) throw new InvalidOperationException("目标插件未检测到 Reload 订阅，请使用热重载");
        var errors = new List<Exception>();
        foreach (var callback in callbacks)
        {
            try { callback(new ReloadEventArgs(TSPlayer.Server)); }
            catch (Exception error) { errors.Add(error); }
        }
        if (errors.Count > 0) throw new AggregateException($"目标插件的 {errors.Count} 个 Reload 回调执行失败", errors);
        return callbacks.Length;
    }
    public void Remove(TerrariaPlugin plugin)
    {
        foreach (var callback in Callbacks(plugin, retired: true)) GeneralHooks.ReloadEvent -= callback;
    }
    public void Dispose() { subscription?.Dispose(); subscription = null; }
}
