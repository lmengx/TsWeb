using System.Reflection;
using System.Runtime.Loader;
using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json.Linq;
using TerrariaApi.Server;
using TsWebHost;

public static class FixtureState
{
    public static int ProviderStarts;
    public static int Starts;
    public static readonly Dictionary<string, object> Tokens = new();
    public static string? Constructing;
    public static bool FailNextStart;
    public static bool CheckConstruction(string type) => Constructing == type ? true : throw new Exception("constructor observer started too late: " + type);
}

public sealed class ConstructionObserver
{
    public object BeginConstruction(Type type) { var previous = FixtureState.Constructing ?? ""; FixtureState.Constructing = type.Name; return previous; }
    public void EndConstruction(object scope, bool success) => FixtureState.Constructing = (string)scope == "" ? null : (string)scope;
}

public static class SharedChecks
{
    private static void Check(bool value, string message) { if (!value) throw new Exception(message); }
    private static string Key(string assembly) => "external-" + Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(assembly))).ToLowerInvariant()[..20];
    public static void Main(string[] args)
    {
        TShockAPI.TShock.SavePath = Path.Combine(args[0], "game", "tshock");
        Directory.CreateDirectory(TShockAPI.TShock.SavePath);
        AppDomain.CurrentDomain.SetData("tsweb.config-anything.observer", new ConstructionObserver());
        var host = new TsWebHostPlugin(new Terraria.Main());
        host.Initialize();
        // This suite covers a running game and its live dependency leases.
        Terraria.Main.TickWithoutPlayers();
        var provider = Key("Provider"); var consumer = Key("Consumer");
        var data = Path.Combine(TShockAPI.TShock.SavePath, "tsweb");
        var dllRoot = Path.Combine(args[0], "game", "ServerPlugins", "tsweb");
        var plugins = (List<PluginContainer>)typeof(ServerApi).GetField("plugins", BindingFlags.NonPublic | BindingFlags.Static)!.GetValue(null)!;
        T Pump<T>(Task<T> task)
        {
            var deadline = DateTime.UtcNow.AddSeconds(10);
            while (!task.IsCompleted) {
                if (DateTime.UtcNow > deadline) throw new Exception("game queue timeout");
                Terraria.Main.TickWithoutPlayers(); Thread.Sleep(1);
            }
            return task.GetAwaiter().GetResult();
        }
        JArray Blobs(params (string Name, string Path)[] files) => new(files.Select(f => new JObject {
            ["fileName"] = f.Name, ["base64"] = Convert.ToBase64String(File.ReadAllBytes(f.Path)),
            ["sha256"] = PluginReleaseStore.FileHash(f.Path)
        }));
        string Hash(JArray blobs) => PluginReleaseStore.Hash(blobs.Select(f => ((string)f["fileName"]!, (string)f["sha256"]!)));
        JArray Shared(string version = "1.2.0.0") => new(new JObject { ["assemblyName"] = "Shared", ["minimumVersion"] = version });
        (bool ok, string error) Install(string key, JArray files, JArray? shared = null) =>
            Pump(Task.Run(() => host.InstallExternalPluginAsync(key, "1.0", files, Hash(files), shared ?? new())));
        (bool ok, string error) Unload(string key) => Pump(host.UnloadPluginAsync(key));
        JArray ProviderFiles() => Blobs(("Provider.dll", args[1]), ("Shared.dll", args[4]), ("Helper.dll", args[5]));
        JArray ConsumerFiles(string? main = null, string? helper = null) => Blobs(("Consumer.dll", main ?? args[2]), ("Helper.dll", helper ?? args[5]));
        void SameIdentity() => Check(ReferenceEquals(FixtureState.Tokens["Provider"], FixtureState.Tokens["Consumer"]), "consumers must share the same static object/type identity");
        void LazySameIdentity()
        {
            object Get(string name) { var p = plugins.Single(c => c.Plugin.Name == name).Plugin; return p.GetType().GetMethod("LazyHelper")!.Invoke(p, null)!; }
            Check(ReferenceEquals(Get("Provider"), Get("Consumer")), "lazy library reference uses exact provider assembly after host adoption/restart");
        }
        if (args.Contains("restart"))
        {
            Check(ServerApi.Count == 3 && FixtureState.ProviderStarts == 1, "restart restores provider before consumer without duplicate dependency initialization");
            SameIdentity(); LazySameIdentity();
            Check(!Unload(provider).ok, "persisted consumer prevents provider unload after restart");
            host.Dispose();
            Console.WriteLine("shared dependency restart checks passed");
            return;
        }
        // Legacy APM bundled its dependency plugin into the first consumer package.
        var legacyFiles = ProviderFiles();
        var result = Pump(host.InstallPluginAsync(provider, "1.0", legacyFiles, Hash(legacyFiles))); Check(result.ok, result.error);
        Check(ServerApi.Count == 2 && FixtureState.ProviderStarts == 1, "first package initializes dependency once");
        result = Install(consumer, ConsumerFiles(), Shared("2.0"));
        Check(!result.ok && result.error.Contains("版本过旧"), "insufficient plugin version rejected before activation");
        result = Install(consumer, ConsumerFiles(helper: args[6]), Shared());
        Check(!result.ok && result.error.Contains("内容不一致"), "different helper binaries rejected even with identical assembly version");
        result = Install(consumer, ConsumerFiles(), Shared()); Check(result.ok, result.error);
        SameIdentity();
        Check(FixtureState.ProviderStarts == 1 && ServerApi.Count == 3, "sharing never reinitializes dependency plugin");
        var manifest = JObject.Parse(File.ReadAllText(Path.Combine(data, consumer, "manifest.json")));
        Check(((JArray)manifest["Dlls"]!).Values<string>().SequenceEqual(new[] { "Consumer.dll" }), "consumer owns only its own physical DLL");
        Check(((JArray)manifest["Shared"]!).Count == 2, "explicit plugin and implicit helper references persisted");
        var before = FixtureState.Starts;
        result = Install(consumer, ConsumerFiles(), Shared()); Check(result.ok && FixtureState.Starts == before, "identical install is idempotent after deduplication");
        result = Install(provider, ProviderFiles()); Check(result.ok && FixtureState.Starts == before, "unchanged provider may be verified while shared");
        var providerHash = PluginReleaseStore.FileHash(Path.Combine(dllRoot, "Helper.dll"));
        var changedProvider = Blobs(("Provider.dll", args[1]), ("Shared.dll", args[4]), ("Helper.dll", args[6]));
        result = Install(provider, changedProvider);
        Check(!result.ok && result.error.Contains("Consumer"), "provider update reports active consumers");
        Check(PluginReleaseStore.FileHash(Path.Combine(dllRoot, "Helper.dll")) == providerHash, "blocked update leaves provider disk untouched");
        Check(!Unload(provider).ok && FixtureState.Tokens.ContainsKey("Provider"), "unload guard leaves provider active");
        var oldManifest = File.ReadAllText(Path.Combine(data, consumer, "manifest.json"));
        var previousConsumer = plugins.Single(c => c.Plugin.Name == "Consumer");
        var previousStarts = FixtureState.Starts;
        var legacyManifest = JObject.Parse(oldManifest); legacyManifest.Property("Hash")!.Remove();
        File.WriteAllText(Path.Combine(data, consumer, "manifest.json"), legacyManifest.ToString());
        Check(host.RestartBlockReason(consumer) == null, "legacy manifests without a stored hash may restart when disk matches actual running bytes");
        result = Pump(host.RestartPluginAsync(consumer)); Check(result.ok, result.error);
        Check(!plugins.Contains(previousConsumer) && FixtureState.Starts == previousStarts + 1 && FixtureState.ProviderStarts == 1,
            "explicit restart must recreate only the selected consumer while preserving provider identity");
        SameIdentity();
        Check(host.RestartBlockReason(consumer) == null, "restart retained a valid manifest and running hash");
        Check(!Pump(host.RestartPluginAsync(provider)).ok, "restart honors consumer lease protection");
        oldManifest = File.ReadAllText(Path.Combine(data, consumer, "manifest.json"));
        FixtureState.FailNextStart = true;
        result = Pump(host.RestartPluginAsync(consumer));
        Check(!result.ok && result.error.Contains("restart failure"), "restart initialization failure is reported");
        SameIdentity();
        Check(File.ReadAllText(Path.Combine(data, consumer, "manifest.json")) == oldManifest && host.RestartBlockReason(consumer) == null,
            "failed restart restores the previous release and lease metadata");
        result = Install(consumer, ConsumerFiles(args[3]), Shared());
        Check(!result.ok && result.error.Contains("broken consumer"), "consumer initialization failure returned");
        SameIdentity();
        Check(File.ReadAllText(Path.Combine(data, consumer, "manifest.json")) == oldManifest, "failed consumer update restores shared manifest");
        Check(!Unload(provider).ok && FixtureState.ProviderStarts == 1, "failed update preserves provider and restores consumer lease");
        var container = plugins.Single(c => c.Plugin.Name == "Consumer");
        before = FixtureState.Starts;
        var orphan = Path.Combine(data, "orphaned-demo"); Directory.CreateDirectory(orphan);
        File.WriteAllText(Path.Combine(orphan, "manifest.json"), "{\"Name\":\"orphaned-demo\",\"Dlls\":[\"Demo.Module.dll\"]}");
        host.Dispose(); host = new TsWebHostPlugin(new Terraria.Main()); host.Initialize();
        Check(FixtureState.Starts == before && plugins.Contains(container), "host reload adopts exact consumer and provider instances");
        File.Delete(Path.Combine(orphan, "manifest.json"));
        SameIdentity(); LazySameIdentity();
        Check(!Unload(provider).ok, "host reload adopts dependency leases");
        var owners = (System.Collections.Concurrent.ConcurrentDictionary<Assembly, string>)AppDomain.CurrentDomain.GetData("tsweb.plugin-owners")!;
        var sharedAssembly = plugins.Single(c => c.Plugin.Name == "Shared").Plugin.GetType().Assembly;
        Check(owners[sharedAssembly] == Key("Shared"), "legacy dependency ownership migrated without recreating the assembly");
        var sharedContainer = plugins.Single(c => c.Plugin.Name == "Shared");
        var migrated = JObject.Parse(File.ReadAllText(Path.Combine(data, consumer, "manifest.json")));
        Check(((JArray)migrated["Shared"]!).Any(d => (string?)d["AssemblyName"] == "Shared" && (string?)d["Provider"] == Key("Shared")), "consumer lease must follow migrated dependency");
        var consumerManifestPath = Path.Combine(data, consumer, "manifest.json");
        var sharedManifestPath = Path.Combine(data, Key("Shared"), "manifest.json");
        var ownershipJournal = Path.Combine(data, ".ownership.json");
        var consumerBefore = File.ReadAllText(consumerManifestPath);
        var sharedBefore = File.ReadAllText(sharedManifestPath);
        File.WriteAllText(ownershipJournal, System.Text.Json.JsonSerializer.Serialize(new Dictionary<string, string?> {
            [consumer] = consumerBefore, [Key("Shared")] = sharedBefore
        }));
        File.WriteAllText(consumerManifestPath, "{}"); File.Delete(sharedManifestPath);
        host.Dispose(); host = new TsWebHostPlugin(new Terraria.Main()); host.Initialize();
        Check(File.ReadAllText(consumerManifestPath) == consumerBefore && File.ReadAllText(sharedManifestPath) == sharedBefore
            && !File.Exists(ownershipJournal), "interrupted ownership transaction restores every manifest before adoption");
        Check(plugins.Contains(sharedContainer) && plugins.Contains(container) && FixtureState.Starts == before, "a second host reload adopts split logical owners in the same ALC");
        Check(Unload(consumer).ok && File.Exists(Path.Combine(dllRoot, "Shared.dll")), "consumer unload preserves shared physical files");
        Check(Unload(provider).ok && ServerApi.Count == 1 && plugins.Contains(sharedContainer), "first consumer unload preserves its non-reloadable dependency instance");
        Check(Unload(Key("Shared")).ok && ServerApi.Count == 0, "dependency releases after final logical owner");
        // Existing backend SSE callers do not send a release hash or use the async unload API.
        var legacyPayload = ProviderFiles();
        result = Pump(Task.Run(() => host.InstallPluginAsync(provider, "1.0", legacyPayload)));
        Check(result.ok, "legacy three-argument installation remains compatible: " + result.error);
        Check(host.UnloadPlugin(provider).ok && ServerApi.Count == 0, "legacy synchronous unload remains compatible");
        var nativeAssembly = AssemblyLoadContext.Default.LoadFromAssemblyPath(args[4]);
        var nativePlugin = (TerrariaPlugin)Activator.CreateInstance(nativeAssembly.GetType("SharedPlugin")!, new Terraria.Main())!;
        var nativeContainer = new PluginContainer(nativePlugin);
        plugins.Add(nativeContainer); nativeContainer.Initialize();
        var nativeStarts = FixtureState.ProviderStarts;
        result = Install(consumer, ConsumerFiles(), Shared()); Check(result.ok, result.error);
        Check(ReferenceEquals(FixtureState.Tokens["Consumer"], nativeAssembly.GetType("SharedApi")!.GetField("Token")!.GetValue(null)),
            "native default-context provider shares the exact same static object");
        Check(FixtureState.ProviderStarts == nativeStarts, "native provider is not reinitialized");
        Check(host.NativeRestartBlockReason("Shared")?.Contains("Consumer") == true, "managed consumer blocks native provider restart");
        Check(Unload(consumer).ok, "remove native consumer");
        Check(host.NativeRestartBlockReason("Shared") == null, "native provider unblocked after managed consumer removal");
        // A TShock-loaded consumer has no host release or Shared lease to consult.
        var nativeConsumerAssembly = AssemblyLoadContext.Default.LoadFromAssemblyPath(args[2]);
        FixtureState.Constructing = "ConsumerPlugin";
        var nativeConsumer = (TerrariaPlugin)Activator.CreateInstance(nativeConsumerAssembly.GetType("ConsumerPlugin")!, new Terraria.Main())!;
        FixtureState.Constructing = null;
        var nativeConsumerContainer = new PluginContainer(nativeConsumer);
        plugins.Add(nativeConsumerContainer); nativeConsumerContainer.Initialize();
        Check(host.NativeRestartBlockReason("Shared")?.Contains("Consumer") == true, "native consumer blocks native provider restart without a host lease");
        nativeConsumer.Dispose(); plugins.Remove(nativeConsumerContainer);
        Check(host.NativeRestartBlockReason("Shared") == null, "native provider unblocked after native consumer removal");
        nativePlugin.Dispose(); plugins.Remove(nativeContainer);
        result = Install(consumer, ConsumerFiles(), Shared());
        Check(!result.ok && result.error.Contains("不存在"), "disposed default-context plugin cannot provide dependencies");
        // Real framework pattern: first consumer owns framework + its ordinary library,
        // and a second package leases both from that first consumer before migration.
        var first = Key("First"); var second = Key("Second"); var framework = Key("Framework");
        var mixed = Blobs(("First.dll", args[8]), ("Framework.dll", args[7]), ("Helper.dll", args[5]));
        result = Pump(host.InstallPluginAsync(first, "1", mixed, Hash(mixed))); Check(result.ok, result.error);
        var secondFiles = Blobs(("Second.dll", args[9]), ("Helper.dll", args[5]));
        result = Install(second, secondFiles, new JArray(new JObject { ["assemblyName"] = "Framework" })); Check(result.ok, result.error);
        var frameworkInstance = plugins.Single(c => c.Plugin.Name == "Framework");
        Check(Unload(first).ok && plugins.Contains(frameworkInstance) && FixtureState.Tokens.ContainsKey("Second"),
            "first framework consumer uninstalls while preserving framework and second consumer");
        var secondPlugin = plugins.Single(c => c.Plugin.Name == "Second").Plugin;
        Check(ReferenceEquals(secondPlugin.GetType().GetMethod("LazyHelper")!.Invoke(secondPlugin, null), FixtureState.Tokens["Second"]),
            "framework library stays usable after original consumer unload");
        Check(File.Exists(Path.Combine(dllRoot, "Helper.dll")) && !Unload(framework).ok, "framework owns library and retains consumer lease guard");
        Check(Unload(second).ok && Unload(framework).ok && ServerApi.Count == 0, "framework cycle cleanup");
        // Identical uploaded plugin dependencies are deduplicated too, without an explicit declaration.
        result = Install(provider, ProviderFiles()); Check(result.ok, result.error);
        var all = Blobs(("Consumer.dll", args[2]), ("Shared.dll", args[4]), ("Helper.dll", args[5]));
        result = Install(consumer, all); Check(result.ok, result.error); SameIdentity();
        Check(Unload(consumer).ok, "consumer lease cleanup");
        // Simulate a second independent loader with the same assembly under another filename.
        var duplicate = Blobs(("SharedCopy.dll", args[4]));
        result = Pump(host.InstallPluginAsync("duplicate", "1", duplicate, Hash(duplicate))); Check(result.ok, result.error);
        result = Install(consumer, ConsumerFiles(), Shared());
        Check(!result.ok && result.error.Contains("不唯一"), "ambiguous provider rejected");
        Check(Unload("duplicate").ok, "remove duplicate provider");
        result = Install(consumer, ConsumerFiles(), Shared()); Check(result.ok, result.error); SameIdentity();
        // Make consumer enumerate first in a fresh process to exercise dependency ordering.
        var temporary = Path.Combine(data, "provider-temporary");
        Directory.Move(Path.Combine(data, provider), temporary); Directory.Move(temporary, Path.Combine(data, provider));
        host.Dispose();
        Console.WriteLine("shared dependency checks passed");
    }
}
