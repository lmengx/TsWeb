using System.Runtime.CompilerServices;
using System.Text.Json;
using TerrariaApi.Server;
using TShockAPI.Hooks;
using TsWeb.ConfigAnything;

var root = args[0];
var catalog = new ReadCatalog(root, root);
var first = new First(); var second = new Second();
ServerApi.Plugins.Add(new PluginContainer(first));
ServerApi.Plugins.Add(new PluginContainer(second));
// Existing instance handlers must be detected even when installed before the observer.
second.Subscribe();
using var subscriptions = new ReloadSubscriptions(catalog);
subscriptions.Install();
Check(subscriptions.Callbacks(second).Length == 1, "existing instance subscriber lost");
var scope = catalog.Begin(first);
first.Subscribe(); SharedFramework.ReloadHelper.Subscribe();
catalog.End(scope, true);
Check(subscriptions.Callbacks(first).Length == 2, "shared helper subscription was not attributed to the loading plugin");
// Both plugin classes share one assembly and one base implementation.
Check(subscriptions.Reload(first) == 2 && first.Count == 1 && second.Count == 0 && SharedFramework.ReloadHelper.Count == 1,
    "targeted Reload must not invoke another plugin instance or global dispatch");
Check(subscriptions.Reload(second) == 1 && second.Count == 1, "second instance targeting failed");
subscriptions.Remove(first);
Check(subscriptions.Callbacks(first).Length == 0, "disposed subscriptions retained");
GeneralHooks.OnReloadEvent();
Check(first.Count == 1 && second.Count == 2 && SharedFramework.ReloadHelper.Count == 1, "cleanup affected wrong instance or left stale shared callback");
second.Unsubscribe();
var status = JsonSerializer.SerializeToElement(subscriptions.Status(second));
Check(!status.GetProperty("reloadSubscribed").GetBoolean() && status.GetProperty("recommendedAction").GetString() == "hotReload", "unsubscription must update recommendation");
try { subscriptions.Reload(second); throw new Exception("unsubscribed Reload unexpectedly succeeded"); } catch (InvalidOperationException) { }
// Equal static delegates may already belong to another live plugin; retract only new occurrences.
SharedFramework.ReloadHelper.Subscribe();
var previousCount = SharedFramework.ReloadHelper.Count;
using (subscriptions.BeginLoad()) SharedFramework.ReloadHelper.Subscribe();
GeneralHooks.OnReloadEvent();
Check(SharedFramework.ReloadHelper.Count == previousCount + 1, "failed load removed an existing equal shared callback or retained an extra occurrence");
using (subscriptions.BeginLoad())
{
    using var inner = subscriptions.BeginLoad();
    SharedFramework.ReloadHelper.Subscribe(); inner.Complete();
}
previousCount = SharedFramework.ReloadHelper.Count;
GeneralHooks.OnReloadEvent();
Check(SharedFramework.ReloadHelper.Count == previousCount + 1, "outer failure must clean a completed nested load");
using (var successful = subscriptions.BeginLoad()) { SharedFramework.ReloadHelper.Subscribe(); successful.Complete(); }
previousCount = SharedFramework.ReloadHelper.Count;
GeneralHooks.OnReloadEvent();
Check(SharedFramework.ReloadHelper.Count == previousCount + 2, "successful load must retain its subscriptions");
SharedFramework.ReloadHelper.Unsubscribe();
using var reads = new ReadHooks(catalog, subscriptions); reads.Install();
var failed = new Failed();
try { new PluginContainer(failed).Initialize(); throw new Exception("failed init unexpectedly succeeded"); }
catch (InvalidOperationException) { }
previousCount = SharedFramework.ReloadHelper.Count;
GeneralHooks.OnReloadEvent();
Check(failed.Count == 0 && SharedFramework.ReloadHelper.Count == previousCount + 1,
    "failed PluginContainer.Initialize must remove only its own instance and shared subscriptions");
Check(catalog.LoadingType() == null, "failed initialization must close its attribution scope");
SharedFramework.ReloadHelper.Unsubscribe();
Console.WriteLine("reload subscription checks passed");
static void Check(bool condition, string message) { if (!condition) throw new Exception(message); }
abstract class Probe : TerrariaPlugin
{
    public int Count;
    public override void Initialize() { }
    [MethodImpl(MethodImplOptions.NoInlining)] public void Subscribe() => GeneralHooks.ReloadEvent += Callback;
    public void Unsubscribe() => GeneralHooks.ReloadEvent -= Callback;
    private void Callback(ReloadEventArgs args) => Count++;
}
sealed class First : Probe { }
sealed class Second : Probe { }
sealed class Failed : Probe
{
    public override void Initialize()
    {
        Subscribe(); SharedFramework.ReloadHelper.Subscribe();
        throw new InvalidOperationException("fixture initialization failure");
    }
}
