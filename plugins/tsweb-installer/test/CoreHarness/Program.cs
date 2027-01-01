using System.Formats.Tar;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using TSWebInstaller;
using TrafficForward;

static void Check(bool value, string label) { if (!value) throw new Exception(label); Console.WriteLine("PASS " + label); }
static MemoryStream Archive(string name, TarEntryType kind = TarEntryType.RegularFile)
{
    var stream = new MemoryStream();
    using (var gzip = new GZipStream(stream, CompressionMode.Compress, true))
    using (var writer = new TarWriter(gzip))
    {
        var entry = new PaxTarEntry(kind, name);
        if (kind == TarEntryType.SymbolicLink) entry.LinkName = "outside";
        else entry.DataStream = new MemoryStream(Encoding.UTF8.GetBytes("test"));
        writer.WriteEntry(entry);
    }
    stream.Position = 0; return stream;
}
var baseDir = Path.GetFullPath(Path.Combine("tmp", "tsweb-installer-core-" + Guid.NewGuid().ToString("N")));
Directory.CreateDirectory(baseDir);
Check(InstallOptions.Parse("").HttpPort == 0, "omitted HTTP port keeps the game-port route");
Check(InstallOptions.Parse("  -HTTPPORT\t1234 ").HttpPort == 1234, "parse explicit HTTP port with console whitespace");
Check(InstallOptions.Parse("-manual -httpport 1234").ManualRestart &&
    InstallOptions.Parse("-httpport 1234 -manual").HttpPort == 1234 && !InstallOptions.Parse("").ManualRestart,
    "explicit manual restart with both HTTP option orders");
foreach (var invalid in new[] { "-manual 1", "-manual -manual", "-httpport", "-httpport 0", "-httpport -1", "-httpport 65536", "-httpport text", "-httpport +1234", "-unknown 1234", "-httpport 1234 extra", "-httpport 1234 -httpport 1235" })
{
    bool rejected = false;
    try { InstallOptions.Parse(invalid); } catch (ArgumentException) { rejected = true; }
    Check(rejected, "reject invalid HTTP option: " + invalid);
}
var fixtureGame = ManagedPanel.FreePort(29777);
var sharedPorts = new InstallOptions().Resolve(fixtureGame, false, 0);
Check(sharedPorts.HttpPort == 0 && sharedPorts.PanelPort != fixtureGame && sharedPorts.RestPort != sharedPorts.PanelPort, "shared route isolates panel, REST and game listeners");
Check(new InstallOptions(fixtureGame).Resolve(fixtureGame, false, 0).HttpPort == 0, "explicit game port retains shared routing without a bind conflict");
var explicitPort = ManagedPanel.FreePort(29778, fixtureGame);
var dedicatedPorts = new InstallOptions(explicitPort).Resolve(fixtureGame, true, explicitPort);
Check(dedicatedPorts.PanelPort == explicitPort && dedicatedPorts.HttpPort == explicitPort && dedicatedPorts.RestPort != explicitPort, "dedicated port is exact and REST moves away from collisions");
using (var occupied = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Any, 0))
{
    occupied.Start();
    var port = ((System.Net.IPEndPoint)occupied.LocalEndpoint).Port;
    bool rejected = false;
    try { new InstallOptions(port).Resolve(fixtureGame, false, 0); } catch (IOException) { rejected = true; }
    Check(rejected, "occupied explicit HTTP port fails before installation instead of silently changing ports");
}
var legacy = System.Text.Json.JsonSerializer.Deserialize<Installation>("{\"root\":\"legacy\",\"node\":\"node\",\"panelPort\":7878,\"restPort\":7879,\"restToken\":\"token\",\"serverId\":\"id\"}", InstallerFiles.Json)!;
Check(legacy.HttpPort == 0, "1.0.0 install records remain on the game-port route");
foreach (var name in new[] { "../escape", "/absolute", "a/../../escape", "C:/escape", "a\\..\\..\\escape" })
{
    using var archive = Archive(name); bool rejected = false;
    try { InstallerFiles.ExtractTar(archive, Path.Combine(baseDir, "invalid-" + Guid.NewGuid().ToString("N"))); } catch (InvalidDataException) { rejected = true; }
    Check(rejected, "reject archive path " + name);
}
using (var archive = Archive("link", TarEntryType.SymbolicLink))
{
    bool rejected = false; try { InstallerFiles.ExtractTar(archive, Path.Combine(baseDir, "link")); } catch (InvalidDataException) { rejected = true; }
    Check(rejected, "reject archive symlinks");
}
using (var invalidUpdate = new MemoryStream())
{
    using (var zip = new ZipArchive(invalidUpdate, ZipArchiveMode.Create, leaveOpen: true))
        zip.CreateEntry("ServerPlugins/../tshock/config.json");
    invalidUpdate.Position = 0;
    bool rejected = false;
    try { TShockUpdate.Extract(invalidUpdate, Path.Combine(baseDir, "invalid-update"), "win-x64"); }
    catch (InvalidDataException) { rejected = true; }
    Check(rejected, "reject a TShock update archive that writes outside release files");
}
var archiveOption = Array.IndexOf(args, "--tshock-archives");
if (archiveOption >= 0)
{
    foreach (var platform in new[] { "win-x64", "linux-x64", "linux-arm64", "linux-arm" })
    {
        var asset = TShockUpdate.Asset(platform);
        using var archive = File.OpenRead(Path.Combine(args[archiveOption + 1], asset.Name));
        Check(Convert.ToHexString(SHA256.HashData(archive)).Equals(asset.Digest, StringComparison.OrdinalIgnoreCase),
            $"pinned GitHub digest matches {platform}");
        archive.Position = 0;
        var payload = Path.Combine(baseDir, platform);
        TShockUpdate.Extract(archive, payload, platform);
        Check(System.Reflection.AssemblyName.GetAssemblyName(Path.Combine(payload, "ServerPlugins/TShockAPI.dll")).Version
            == new Version(6, 2, 1, 0), $"official TShock 6.2.1 payload extracts for {platform}");
    }
}
var patched = JsonNode.Parse(InstallerFiles.PatchRest("\uFEFF{\"Settings\":{\"Unknown\":42,\"ApplicationRestTokens\":{\"old\":{\"Username\":\"existing\"}}},\"Other\":true}", 33333, "new"))!;
Check(patched["Settings"]!["Unknown"]!.GetValue<int>() == 42 && patched["Other"]!.GetValue<bool>() && patched["Settings"]!["ApplicationRestTokens"]!["old"] != null && patched["Settings"]!["ApplicationRestTokens"]!["new"] != null, "REST patch preserves unrelated settings and existing tokens");
var stage = Path.Combine(baseDir, "stage"); InstallerFiles.ExtractPayload(stage);
Check(File.Exists(Path.Combine(stage, "resources/TsWebHost.dll")) && File.Exists(Path.Combine(stage, "plugins/web/public/index.html")), "embedded production payload hash and extraction");
var config = Path.Combine(baseDir, "tshock/config.json"); InstallerFiles.WritePrivate(config, "{\"Settings\":{\"Unknown\":42}}");
var routerPath = Path.Combine(baseDir, "tshock/TrafficForward/config.json");
var store = new RouterStore(routerPath); var secret = store.Rotate(store.Revision); store.Save(store.Current.Config with { TerminalEnabled = true, SshEnabled = true, MaxSshSessions = 7 }, store.Revision);
var oldRouter = File.ReadAllText(routerPath);
var statePath = Path.Combine(baseDir, "tshock/TSWebInstaller/installation.json");
var receiverPath = Path.Combine(baseDir, "ServerPlugins/TsWebHost.dll");
var state = new Installation(Path.Combine(baseDir, "installed"), "node", 33331, 33332, "token", "id");
var plan = new PreparedInstallation(state, stage, "password");
// Force a failure AFTER moving the runtime and writing live config/router.
Directory.CreateDirectory(receiverPath);
bool failed = false; try { Activation.Apply(plan, config, receiverPath, routerPath, statePath); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { failed = true; }
Check(failed && Directory.Exists(stage) && !Directory.Exists(state.Root) && !File.Exists(statePath), "failed activation restores staged runtime and leaves no install state");
Check(File.ReadAllText(routerPath) == oldRouter && !File.ReadAllText(config).Contains("RestApiEnabled"), "failed activation restores exact REST and router config");
Directory.Delete(receiverPath);
state = Activation.Apply(plan, config, receiverPath, routerPath, statePath);
var updatedStore = new RouterStore(routerPath);
Check(updatedStore.Current.CredentialKey == RouterStore.Hash(secret) && updatedStore.Current.Config.TerminalEnabled && updatedStore.Current.Config.SshEnabled && updatedStore.Current.Config.MaxSshSessions == 7 && updatedStore.Current.Config.HttpPort == state.PanelPort, "activation preserves SSH and terminal settings and credential");
Check(File.Exists(receiverPath) && File.Exists(statePath) && Directory.Exists(state.ActivationBackup), "successful activation writes receiver, install state and backups");
var dedicatedStage = Path.Combine(baseDir, "dedicated-stage"); InstallerFiles.ExtractPayload(dedicatedStage);
var routerBeforeDedicated = File.ReadAllText(routerPath);
var dedicatedState = new Installation(Path.Combine(baseDir, "dedicated-installed"), "node", explicitPort, 33332, "dedicated-token", "dedicated-id") { HttpPort = explicitPort };
dedicatedState = Activation.Apply(new PreparedInstallation(dedicatedState, dedicatedStage, "password"), config, receiverPath, routerPath, statePath);
Check(File.ReadAllText(routerPath) == routerBeforeDedicated && dedicatedState.HttpPort == explicitPort, "dedicated HTTP activation preserves existing router, SSH, terminal and credential settings");
Check(System.Text.Json.JsonSerializer.Deserialize<Installation>(File.ReadAllText(statePath), InstallerFiles.Json)!.HttpPort == explicitPort, "explicit HTTP port persists across restarts");
await EngineTests.Download(baseDir, Check);
if (args.Contains("--prepare"))
{
    using var cancel = new CancellationTokenSource(TimeSpan.FromMinutes(18));
    var pkg = PrivateRuntime.Current();
    var source = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "../../../../../../../output/tsweb-installer/engines"));
    Environment.CurrentDirectory = baseDir;
    Environment.SetEnvironmentVariable("PATH", OperatingSystem.IsWindows() ? Environment.SystemDirectory : "/nonexistent");
    var offline = Path.Combine(baseDir, "tsweb-runtime", pkg.File);
    Directory.CreateDirectory(Path.GetDirectoryName(offline)!);
    var destination = Path.Combine(baseDir, "prepared-runtime");
    if (!args.Contains("--online"))
    {
        File.WriteAllText(offline, "broken");
        try
        {
            await RuntimeInstaller.Prepare(destination, 28901, 28902, Console.WriteLine, cancel.Token);
            throw new Exception("corrupt file accepted");
        }
        catch (InvalidDataException) { Check(!Directory.Exists(destination), "reject invalid offline runtime without activation"); }
        File.Copy(Path.Combine(source, pkg.File), offline, true);
    }
    var webPort = ManagedPanel.FreePort(28778);
    var dedicated = args.Contains("--dedicated-http");
    var prepared = await RuntimeInstaller.Prepare(destination, webPort, ManagedPanel.FreePort(28779, webPort), Console.WriteLine, cancel.Token, dedicated ? webPort : 0);
    Check(File.Exists(Path.Combine(prepared.Stage, "credentials.json")), "Node-free host, admin seed and panel health probe");
    var live = Activation.Apply(prepared, config, receiverPath, routerPath, statePath);
    Check(live.Node == PrivateRuntime.Node(live.Root) && File.Exists(live.Node) && !Directory.Exists(prepared.Stage),
        "private Node path survives committing stage");
    using (var runtime = new ManagedPanel())
    {
        runtime.Start(live);
        await runtime.WaitHealthy(webPort, cancel.Token);
        var expected = dedicated ? System.Net.IPAddress.Any : System.Net.IPAddress.Loopback;
        Check(System.Net.NetworkInformation.IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners().Any(endpoint => endpoint.Port == webPort && endpoint.Address.Equals(expected)), "real Node listener binds " + expected + ":" + webPort);
        var pid = runtime.Pid;
        if (!args.Contains("--online")) File.Move(offline, offline + ".held");
        var same = await RuntimeInstaller.Maintain(live, statePath, runtime, true, Console.WriteLine, cancel.Token);
        Check(same == live && pid == runtime.Pid, "healthy runtime reused without restart");
        if (!args.Contains("--online"))
        {
            File.Move(offline + ".held", offline);
            await EngineTests.Repair(live, statePath, runtime, cancel.Token, Check);
        }
        await runtime.Stop();
    }
    Console.WriteLine("TEST_RUNTIME=" + live.Root);
}
Console.WriteLine("CORE_TEST_DIRECTORY=" + baseDir);
