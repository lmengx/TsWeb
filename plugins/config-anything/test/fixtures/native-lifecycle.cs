using System.Reflection;
using LifecycleFixture;
using Newtonsoft.Json.Linq;
using TerrariaApi.Server;
using TShockAPI.Hooks;
using TsWeb.ConfigAnything;

var mode = args[2];
Directory.CreateDirectory(args[0]);
ServerApi.PluginsPath = args[0];
var destination = Path.Combine(args[0], "用户重命名的插件.dll");
File.Copy(args[1], destination);
var receiver = new Receiver();
ServerApi.Add(receiver);
ServerApi.Add(new HotReload.LoaderPlugin(new()));
var catalog = new ReadCatalog(args[0], args[0]);
using var subscriptions = new ReloadSubscriptions(catalog);
subscriptions.Install();
var assembly = Assembly.Load(File.ReadAllBytes(destination));
var target = (TerrariaPlugin)Activator.CreateInstance(assembly.GetType("NativePlugin")!, new Terraria.Main())!;
ServerApi.Add(target, Path.GetFileNameWithoutExtension(destination));
target.Initialize();
var foundation = new ConfigAnythingPlugin(subscriptions);
Check(((JObject)foundation.Inspect(target))["hotReloadAvailable"]!.Value<bool>(), "renamed physical DLL must be reloadable");
var initialCallbacks = GeneralHooks.Count;
Check(initialCallbacks == 2, "fixture must subscribe in both constructor and Initialize");
switch (mode)
{
    case "success":
        var result = JObject.FromObject(foundation.Apply(target));
        Check(result["applied"]!.Value<bool>(), "native reload was not confirmed");
        Check(ServerApi.Plugins.Count == 3 && !ServerApi.Plugins.Any(c => ReferenceEquals(c.Plugin, target)), "replace exactly one plugin instance");
        Check(State.Disposed == 1 && GeneralHooks.Count == initialCallbacks, "successful reload retains only the new callbacks");
        GeneralHooks.OnReloadEvent();
        Check(State.Calls == 2, "new callbacks remain callable");
        break;
    case "constructor-failure":
    case "initialize-failure":
        State.FailConstructor = mode == "constructor-failure";
        State.FailInitialize = mode == "initialize-failure";
        // Core logs the full constructor exception but returns only the reflection wrapper's message.
        ExpectFailure(State.FailConstructor ? "加载失败" : "fixture failure");
        Check(ServerApi.Plugins.Count == 2, "failed reload must leave neither old nor partial new plugin containers");
        Check(GeneralHooks.Count == 0, "failed reload must remove both retired and newly added constructor/Initialize callbacks");
        Check(!ServerApi.Tracks("NativeFixture"), "failed assembly must not remain registered for dependency resolution");
        GeneralHooks.OnReloadEvent();
        Check(State.Calls == 0, "no disposed/failed callbacks may run during global reload");
        Check(State.Disposed == (State.FailInitialize ? 2 : 1), "partially initialized instances must be disposed");
        break;
    case "dispose-failure":
        State.FailDispose = true;
        ExpectFailure("dispose failure");
        Check(ServerApi.Plugins.Any(c => ReferenceEquals(c.Plugin, target)) && GeneralHooks.Count == initialCallbacks,
            "keep original callbacks when the loader cannot retire the original instance");
        GeneralHooks.OnReloadEvent();
        Check(State.Calls == 2, "still-active instance remains reloadable");
        break;
    case "late-consumer":
        receiver.AfterAction = () => receiver.BlockReason = "new dependency consumer";
        ExpectFailure("new dependency consumer");
        Check(State.Disposed == 0 && GeneralHooks.Count == initialCallbacks, "dependency protection must be rechecked before disposal");
        break;
    default: throw new Exception("unknown fixture mode");
}
Console.WriteLine($"native lifecycle checks passed: {mode}");
void ExpectFailure(string message)
{
    try { foundation.Apply(target); }
    catch (Exception error) { Check(error.ToString().Contains(message), "original loader error lost: " + error); return; }
    throw new Exception("reload unexpectedly succeeded");
}
static void Check(bool condition, string message) { if (!condition) throw new Exception(message); }
