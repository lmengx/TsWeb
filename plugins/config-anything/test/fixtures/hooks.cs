using System.Runtime.CompilerServices;
using System.Text.Json;
using TerrariaApi.Server;
using TsWeb.ConfigAnything;

var game = Path.Combine(args[0], "game"); var root = Path.Combine(game, "tshock");
Directory.CreateDirectory(root);
foreach (var file in new[] { "Probe.json", "Probe-extra.txt", "config.json", "缓存.yaml", "manual.json", "runtime.json" }) File.WriteAllText(Path.Combine(root, file), "{}");
var outside = Path.Combine(game, "outside.json"); File.WriteAllText(outside, "{}");
var catalog = new ReadCatalog(root, game);
var metadataPath = Path.Combine(root, "framework-metadata.json");
File.WriteAllText(metadataPath, "{}");
HintConfig.Seed(new HintConfig(), metadataPath);
ExcludedHintConfig.Seed(new ExcludedHintConfig(), Path.Combine(root, "config.json"));
using var hooks = new ReadHooks(catalog); hooks.Install();
Check(hooks.Count > 2, "file hooks were not installed");
catalog.PrepareAssembly(typeof(Probe).Assembly.GetName().Name!, "RenamedProbe.dll");
var probe = new Probe(root, outside); var container = new PluginContainer(probe);
container.Initialize();
var row = JsonSerializer.SerializeToElement(catalog.Snapshot(new[] { container })).EnumerateArray().Single();
var reads = row.GetProperty("reads").EnumerateArray().Select(value => value.GetProperty("path").GetString()).ToArray();
Console.WriteLine(JsonSerializer.Serialize(new { hooks = hooks.Count, failures = hooks.Failures, row }));
Check(reads.Contains("Probe.json"), "constructor/file API read not observed");
Check(reads.Contains("Probe-extra.txt"), "StreamReader read not observed");
Check(reads.Contains("缓存.yaml"), "async/helper read not observed");
Check(!reads.Contains("config.json") && !reads.Contains("outside.json") && !reads.Contains("missing.json"), "excluded/failed read accepted");
Check(reads.Count(value => value == "Probe.json") == 1, "duplicate reads not merged");
Check(row.GetProperty("fileName").GetString() == "RenamedProbe.dll", "physical file name lost");
Check(row.GetProperty("assemblyName").GetString() == typeof(Probe).Assembly.GetName().Name, "assembly identity lost");
Check(row.GetProperty("assemblyVersion").GetString() == typeof(Probe).Assembly.GetName().Version!.ToString(), "assembly version lost");
Check(row.GetProperty("loadContext").GetString() == "Default", "load context ownership lost");
var hints = row.GetProperty("configurationHints").EnumerateArray().ToArray();
Check(hints.Length == 1 && hints[0].GetProperty("path").GetString() == "framework-metadata.json"
    && hints[0].GetProperty("source").GetString() == "lazyapi", "existing LazyAPI config metadata must be recovered with its own source and confinement");
Check(!reads.Contains("framework-metadata.json"), "metadata hints must not invent historical reads");
probe.RuntimeRead();
row = JsonSerializer.SerializeToElement(catalog.Snapshot(new[] { container })).EnumerateArray().Single();
Check(!row.GetProperty("reads").EnumerateArray().Any(value => value.GetProperty("path").GetString() == "runtime.json"), "runtime read recorded");
var id = row.GetProperty("id").GetString()!;
Check(JsonSerializer.SerializeToElement(catalog.Resolve(id, "manual.json")).GetProperty("filePath").GetString() == "tshock/manual.json", "manual path resolution");
Reject(() => catalog.Resolve(id, "config.json")); Reject(() => catalog.Resolve(id, "../outside.json"));
Reject(() => catalog.Resolve(id, outside));
Reject(() => catalog.Resolve(id, "linked/outside.json"));
Check(row.GetProperty("state").GetString() == "loaded", "initialization not closed");
var scope = catalog.Begin(probe);
var oldTicket = catalog.Capture(Path.Combine(root, "runtime.json"));
Check(oldTicket != null, "test ticket was not issued");
catalog.End(scope, true);
catalog.PrepareAssembly(typeof(Probe).Assembly.GetName().Name!, "RenamedProbe.dll");
catalog.Complete(oldTicket);
row = JsonSerializer.SerializeToElement(catalog.Snapshot(new[] { container })).EnumerateArray().Single();
Check(row.GetProperty("reads").GetArrayLength() == 0, "old async completion polluted a new loading window");
File.WriteAllText(Path.Combine(root, "shared-constructor.json"), "{}");
var constructing = catalog.BeginType(typeof(FrameworkProbe));
var framework = new FrameworkProbe(root);
var frameworkContainer = new PluginContainer(framework);
frameworkContainer.Initialize();
catalog.End(constructing, true);
var frameworkRow = JsonSerializer.SerializeToElement(catalog.Snapshot(new[] { frameworkContainer })).EnumerateArray().Single();
var frameworkReads = frameworkRow.GetProperty("reads").EnumerateArray().ToArray();
Check(frameworkReads.Length == 2, "shared base constructor must capture only successful config reads/first writes");
Check(frameworkReads.Any(r => r.GetProperty("path").GetString() == "shared-constructor.json"), "shared base constructor read lost");
Check(frameworkReads.Any(r => r.GetProperty("path").GetString() == "first-created.json" && r.GetProperty("source").GetString() == "created"), "first-created config lost");
framework.RuntimeWrite(root);
frameworkRow = JsonSerializer.SerializeToElement(catalog.Snapshot(new[] { frameworkContainer })).EnumerateArray().Single();
Check(frameworkRow.GetProperty("reads").GetArrayLength() == 2, "runtime config creation must not be recorded");
hooks.Dispose(); Check(hooks.Count == 0, "hooks not released");
Console.WriteLine($"config anything hook checks passed ({reads.Length} reads)");
static void Check(bool condition, string message) { if (!condition) throw new Exception(message); }
static void Reject(Action action) { try { action(); } catch (ArgumentException) { return; } throw new Exception("unsafe path accepted"); }

sealed class Probe : TerrariaPlugin
{
    private readonly string root, outside;
    [MethodImpl(MethodImplOptions.NoInlining)]
    public Probe(string root, string outside) { this.root = root; this.outside = outside; _ = File.ReadAllText(Path.Combine(root, "Probe.json")); }
    [MethodImpl(MethodImplOptions.NoInlining)]
    public override void Initialize()
    {
        _ = File.ReadAllText(Path.Combine(root, "Probe.json"));
        using var reader = new StreamReader(Path.Combine(root, "Probe-extra.txt")); _ = reader.ReadToEnd();
        SharedRead(Path.Combine(root, "缓存.yaml")).GetAwaiter().GetResult();
        _ = File.ReadAllText(Path.Combine(root, "config.json")); _ = File.ReadAllText(outside);
        try { _ = File.ReadAllText(Path.Combine(root, "missing.json")); } catch (FileNotFoundException) { }
    }
    [MethodImpl(MethodImplOptions.NoInlining)]
    private static async Task SharedRead(string file) { await Task.Yield(); _ = await File.ReadAllTextAsync(file); }
    [MethodImpl(MethodImplOptions.NoInlining)]
    public void RuntimeRead() { _ = File.ReadAllText(Path.Combine(root, "runtime.json")); }
}
sealed class FrameworkProbe(string root) : SharedConfigurationPlugin(root)
{
    public override void Initialize() { }
    public void RuntimeWrite(string directory) => File.WriteAllText(Path.Combine(directory, "runtime-created.json"), "{}");
}
sealed class HintConfig : LazyAPI.ConfigFiles.JsonConfigBase<HintConfig> { }
sealed class ExcludedHintConfig : LazyAPI.ConfigFiles.JsonConfigBase<ExcludedHintConfig> { }
