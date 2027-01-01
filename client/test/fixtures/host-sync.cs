using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Newtonsoft.Json.Linq;
using TsWebHost;

public static class FixtureState
{
    public static readonly List<string> Active = new();
    public static int Initializations;
    public static int Thread;
}

public static class Checks
{
    private static void Check(bool condition, string message) { if (!condition) throw new Exception(message); }
    public static async Task Main(string[] args)
    {
        var root = args[0];
        TShockAPI.TShock.SavePath = Path.Combine(root, "game", "tshock");
        Directory.CreateDirectory(TShockAPI.TShock.SavePath);
        var data = Path.Combine(TShockAPI.TShock.SavePath, "tsweb");
        Directory.CreateDirectory(data);
        // Bind an ephemeral fixture port; never touch a running user's game listener.
        var host = new TsWebHostPlugin(new Terraria.Main());
        if (args.Length > 4) TShockAPI.TShock.RestApi.Start();
        host.Initialize();
        T Pump<T>(Task<T> task)
        {
            var deadline = DateTime.UtcNow.AddSeconds(10);
            while (!task.IsCompleted)
            {
                if (DateTime.UtcNow > deadline) throw new Exception("game-thread queue timeout");
                // No GameUpdate: reproduce the actual empty-server loop in 1.4.5.
                Terraria.Main.TickWithoutPlayers();
                Thread.Sleep(1);
            }
            return task.GetAwaiter().GetResult();
        }
        JArray Payload(string file) => new(new JObject {
            ["fileName"] = "Business.dll", ["base64"] = Convert.ToBase64String(File.ReadAllBytes(file)),
            ["sha256"] = PluginReleaseStore.FileHash(file)
        });
        string Hash(string file) => PluginReleaseStore.Hash(new[] { ("Business.dll", PluginReleaseStore.FileHash(file)) });
        (bool ok, string error) Install(string file, string version, string? hash = null) =>
            Pump(Task.Run(() => host.InstallPluginAsync("business", version, Payload(file), hash ?? Hash(file))));

        // Real cold startup exposes REST before world selection and has no ticks.
        var emptyInventory = Task.Run(host.InventoryAsync);
        Check(emptyInventory.Wait(1000) && emptyInventory.Result.Length == 0, "inventory never waits for world startup");
        var stagedInstall = Task.Run(() => host.InstallPluginAsync("business", "9.0.0", Payload(args[1]), Hash(args[1])));
        Check(stagedInstall.Wait(2000) && stagedInstall.Result.ok, "upload commits without a game tick");
        var staged = JArray.FromObject(host.InventoryAsync().GetAwaiter().GetResult()).Single();
        Check((string?)staged["installedHash"] == Hash(args[1]) && staged["runningHash"]!.Type == JTokenType.Null,
            "staged release reports verified disk hash without inventing a running hash");
        Check((string?)staged["activation"] == "waiting-for-world" && FixtureState.Active.Count == 0,
            "staged install does not Initialize on a worker thread");
        Check(Task.Run(() => host.UnloadPluginAsync("business")).GetAwaiter().GetResult().ok,
            "staged release can be withdrawn before world startup");
        Check(host.InventoryAsync().GetAwaiter().GetResult().Length == 0, "withdrawal removes staged manifest");
        Check(Task.Run(() => host.InstallPluginAsync("business", "9.0.0", Payload(args[1]), Hash(args[1])))
            .GetAwaiter().GetResult().ok, "staged release can be installed again");

        // Before a world is selected neither server tick runs. Expire queued work
        // without executing it on the REST thread or replaying it after startup.
        var executedAfterTimeout = false;
        var queued = Task.Run(() => (Task<int>)typeof(TsWebHostPlugin)
            .GetMethod("OnGameThread", BindingFlags.NonPublic | BindingFlags.Instance)!
            .MakeGenericMethod(typeof(int)).Invoke(host, new object?[] {
                (Func<int>)(() => { executedAfterTimeout = true; return 1; }), TimeSpan.FromMilliseconds(50)
            })!);
        try { queued.GetAwaiter().GetResult(); throw new Exception("missing queue timeout"); }
        catch (TimeoutException error) { Check(error.Message.Contains("世界选择"), "timeout explains world startup"); }
        Terraria.Main.TickWithoutPlayers();
        Check(!executedAfterTimeout, "expired queued action must not execute when ticks resume");
        Check(FixtureState.Active.SequenceEqual(new[] { "first" }), "first real tick activates the staged plugin");
        Check(FixtureState.Thread == Environment.CurrentManagedThreadId, "staged plugin Initialize runs on game thread");

        var first = Install(args[1], "9.0.0");
        Check(first.ok, first.error);
        Check(FixtureState.Active.SequenceEqual(new[] { "first" }), "first plugin initialized");
        var config = Path.Combine(data, "business", "config.json");
        File.WriteAllText(config, "user settings");
        int initialized = FixtureState.Initializations;
        var originalContainer = typeof(TerrariaApi.Server.ServerApi).GetField("plugins", BindingFlags.NonPublic | BindingFlags.Static)!
            .GetValue(null) is List<TerrariaApi.Server.PluginContainer> plugins ? plugins.Single() : throw new Exception("missing container");
        // Simulate /hr load of the receiver while a business DLL on disk has drifted.
        // Adoption must report the old *running* bytes, not pretend the new disk is running.
        File.Copy(args[2], Path.Combine(root, "game", "ServerPlugins", "tsweb", "Business.dll"), true);
        host.Dispose();
        Check(Terraria.Main.TickSubscribers == 0, "old receiver releases idle hook before replacement");
        host = new TsWebHostPlugin(new Terraria.Main());
        host.Initialize();
        var adopted = JArray.FromObject(Pump(host.InventoryAsync()));
        Check((string?)adopted[0]["runningHash"] == Hash(args[1]), "receiver hot reload adopts actual running bytes");
        Check((string?)adopted[0]["installedHash"] == Hash(args[2]), "receiver hot reload preserves disk/running distinction");
        Check(FixtureState.Initializations == initialized && TerrariaApi.Server.ServerApi.Count == 1,
            "receiver hot reload does not initialize duplicate business instances");
        Check(((List<TerrariaApi.Server.PluginContainer>)typeof(TerrariaApi.Server.ServerApi)
            .GetField("plugins", BindingFlags.NonPublic | BindingFlags.Static)!.GetValue(null)!).Single() == originalContainer,
            "receiver replacement keeps the exact existing container");
        Check(Install(args[1], "9.0.0").ok, "adopted plugin remains replaceable through the normal install path");
        initialized = FixtureState.Initializations;
        Check(Install(args[1], "0.0.1").ok && FixtureState.Initializations == initialized, "same hash does not reload");
        if (OperatingSystem.IsWindows())
        {
            // A legacy configuration directory may use different case from the package name.
            // On Windows this is the same owner, so its next DLL release must remain replaceable.
            Directory.Move(Path.Combine(data, "business"), Path.Combine(data, ".business-case-fix"));
            Directory.Move(Path.Combine(data, ".business-case-fix"), Path.Combine(data, "Business"));
        }
        var second = Install(args[2], "0.0.1");
        Check(second.ok, second.error);
        Check(FixtureState.Active.SequenceEqual(new[] { "second" }), "lower version replaced running first instance");
        Check(TerrariaApi.Server.ServerApi.Count == 1, "old API container removed");
        Check(FixtureState.Thread == Environment.CurrentManagedThreadId, "initialization runs on pumped game thread");
        Check(File.ReadAllText(config) == "user settings", "config preserved");
        var snapshot = JArray.FromObject(Pump(host.InventoryAsync()));
        Check((string?)snapshot[0]["runningHash"] == Hash(args[2]), "running hash reports actual loaded release");
        Check((string?)snapshot[0]["installedHash"] == Hash(args[2]), "disk hash matches loaded release");

        initialized = FixtureState.Initializations;
        var invalid = Install(args[1], "10.0.0", new string('f', 64));
        Check(!invalid.ok && FixtureState.Initializations == initialized, "bad hash must not stop old instance");
        var broken = Install(args[3], "10.0.0");
        Check(!broken.ok, "initialization failure reported");
        Check(FixtureState.Active.SequenceEqual(new[] { "second" }), "failed new instance cleaned and previous plugin restored");
        Check(TerrariaApi.Server.ServerApi.Count == 1, "failed initialization leaves no extra container");
        Check(PluginReleaseStore.FileHash(Path.Combine(root, "game", "ServerPlugins", "tsweb", "Business.dll")) == PluginReleaseStore.FileHash(args[2]), "old DLL restored");
        for (int cycle = 0; cycle < 8; cycle++)
        {
            Check(Install(args[cycle % 2 + 1], "1.0.0").ok, "repeated replacement");
            Check(FixtureState.Active.Count == 1 && TerrariaApi.Server.ServerApi.Count == 1, "repeated replacements never duplicate hooks/containers");
        }
        Check(Pump(host.UnloadPluginAsync("business")).ok, "business removal succeeds");
        Check(FixtureState.Active.Count == 0 && TerrariaApi.Server.ServerApi.Count == 0, "removed instance cleaned");
        Check(File.ReadAllText(config) == "user settings", "removal preserves configuration");

        DiskChecks(Path.Combine(root, "disk"));
        Check(typeof(TsWebHostPlugin).GetMethod("PublishBusinessEventAsync") == null, "Host has no business event bridge");
        Check(typeof(TsWebHostPlugin).GetMethod("GetBackendConnection") == null, "Host does not expose backend secrets to business plugins");
        Console.WriteLine("receiver sync checks passed");
        if (args.Length > 4)
        {
            Console.WriteLine("protocol-ready:" + TShockAPI.TShock.RestApi.Port);
            var deadline = DateTime.UtcNow.AddSeconds(90);
            while (!File.Exists(Path.Combine(root, "protocol-stop")) && DateTime.UtcNow < deadline)
            {
                Terraria.Main.TickWithoutPlayers();
                Thread.Sleep(2);
            }
        }
        host.Dispose();
        TShockAPI.TShock.RestApi.Stop();
        Check(Terraria.Main.TickSubscribers == 0, "dispose removes the idle server tick callback");
        await Task.CompletedTask;
    }

    private static void DiskChecks(string root)
    {
        var dlls = Path.Combine(root, "dll");
        var data = Path.Combine(root, "data");
        Directory.CreateDirectory(dlls);
        Directory.CreateDirectory(data);
        var store = new PluginReleaseStore(dlls, data);
        PluginReleaseStore.Blob Blob(string name, string text) {
            var bytes = Encoding.UTF8.GetBytes(text);
            return new(name, bytes, Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant());
        }
        var fresh = Blob("Fresh.dll", "fresh");
        bool freshRestored = false;
        try { store.Apply("fresh", Hash(fresh), new[] { fresh }, "{}", () => {}, () => throw new Exception("first install failed"), () => freshRestored = true); }
        catch (Exception error) { Check(error.Message == "first install failed", "first install retains original failure when manifest directory does not exist"); }
        Check(freshRestored && !File.Exists(Path.Combine(dlls, "Fresh.dll")) && !Directory.Exists(Path.Combine(data, ".transactions", "fresh")), "first install rollback cleans files and journal");
        var a = Blob("A.dll", "old");
        var b = Blob("B.dll", "dependency");
        string Hash(params PluginReleaseStore.Blob[] files) => PluginReleaseStore.Hash(files.Select(f => (f.FileName, f.Sha256)));
        string Manifest(params PluginReleaseStore.Blob[] files) => JsonSerializer.Serialize(new { Name = "demo", Dlls = files.Select(f => f.FileName) });
        store.Apply("demo", Hash(a, b), new[] { a, b }, Manifest(a, b), () => {}, () => {}, () => {});
        var next = Blob("A.dll", "new");
        bool stopped = false;
        try { store.Apply("demo", Hash(next), new[] { next with { Sha256 = new string('0', 64) } }, Manifest(next), () => stopped = true, () => {}, () => {}); }
        catch (InvalidDataException) { }
        Check(!stopped, "all hashes validated before stopping");
        bool restored = false;
        try { store.Apply("demo", Hash(next), new[] { next }, Manifest(next), () => {}, () => throw new Exception("activation failed"), () => restored = true); }
        catch (Exception error) { Check(error.Message == "activation failed", "original failure retained"); }
        Check(restored && File.ReadAllText(Path.Combine(dlls, "A.dll")) == "old" && File.Exists(Path.Combine(dlls, "B.dll")), "whole release restored");
        store.Apply("demo", Hash(next), new[] { next }, Manifest(next), () => {}, () => {}, () => {});
        Check(!File.Exists(Path.Combine(dlls, "B.dll")), "removed DLL is deleted on successful update");
        var tx = Path.Combine(data, ".transactions", "demo");
        Directory.CreateDirectory(Path.Combine(tx, "old"));
        File.Copy(Path.Combine(dlls, "A.dll"), Path.Combine(tx, "old", "A.dll"));
        var oldManifest = File.ReadAllText(Path.Combine(data, "demo", "manifest.json"));
        File.WriteAllText(Path.Combine(tx, "journal.json"), JsonSerializer.Serialize(new { Name = "demo", OldFiles = new[] { "A.dll" }, NewFiles = new[] { "A.dll", "C.dll" }, OldManifest = oldManifest }));
        File.WriteAllText(Path.Combine(dlls, "A.dll"), "interrupted");
        File.WriteAllText(Path.Combine(dlls, "C.dll"), "partial");
        store.Recover();
        Check(File.ReadAllText(Path.Combine(dlls, "A.dll")) == "new" && !File.Exists(Path.Combine(dlls, "C.dll")), "crash journal restores previous release on startup");
    }
}

namespace Terraria
{
    public class Main
    {
        public static event Action? OnTickForThirdPartySoftwareOnly;
        public static int TickSubscribers => OnTickForThirdPartySoftwareOnly?.GetInvocationList().Length ?? 0;
        public static void TickWithoutPlayers() => OnTickForThirdPartySoftwareOnly?.Invoke();
    }
}
namespace TerrariaApi.Server
{
    [AttributeUsage(AttributeTargets.Class)] public class ApiVersionAttribute(int major, int minor) : Attribute { }
    public abstract class TerrariaPlugin(Terraria.Main game) : IDisposable
    {
        public virtual string Author => "";
        public virtual string Description => "";
        public virtual string Name => "";
        public virtual Version Version => new(1, 0);
        public virtual void Initialize() { }
        protected virtual void Dispose(bool disposing) { }
        public void Dispose() => Dispose(true);
    }
    public class PluginContainer(TerrariaPlugin plugin)
    {
        public TerrariaPlugin Plugin => plugin;
        public void Initialize() => plugin.Initialize();
    }
    public class Hook
    {
        public void Register(TerrariaPlugin plugin, Action<EventArgs> handler) { }
        public void Deregister(TerrariaPlugin plugin, Action<EventArgs> handler) { }
    }
    public static class ServerApi
    {
        private static List<PluginContainer> plugins = new();
        private static Terraria.Main game = new();
        public static int Count => plugins.Count;
        public static class Hooks { public static Hook GameUpdate = new(); }
    }
}
namespace TShockAPI
{
    public static class TShock { public static string SavePath = ""; public static Logger Log = new(); public static Rests.Rest RestApi = new(); }
    public class Logger
    {
        public void ConsoleInfo(string text) { }
        public void ConsoleDebug(string text) { }
        public void ConsoleWarn(string text) { }
        public void ConsoleError(string text) { }
    }
}
