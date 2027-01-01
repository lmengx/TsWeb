using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using TsWeb.FileManagement;
using TShockAPI;

internal static class Program
{
    private static void Check(bool ok, string message) { if (!ok) throw new Exception(message); }
    private static JsonElement Json(object value) => JsonSerializer.SerializeToElement(value);
    private static void Reject(Action work, string message)
    {
        try { work(); } catch (ArgumentException) { return; } catch (InvalidOperationException) { return; }
        throw new Exception(message);
    }
    private static void DirectoryLink(string link, string target)
    {
        if (!OperatingSystem.IsWindows()) { Directory.CreateSymbolicLink(link, target); return; }
        var info = new System.Diagnostics.ProcessStartInfo("cmd.exe") {
            Arguments = $"/c mklink /J \"{link}\" \"{target}\"", UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = true, RedirectStandardError = true
        };
        using var process = System.Diagnostics.Process.Start(info)!;
        process.WaitForExit(); Check(process.ExitCode == 0, "could not create test junction");
    }
    public static async Task Main(string[] args)
    {
        var root = Path.Combine(args[0], "root");
        Directory.CreateDirectory(root);
        using (var store = new FileStore(root))
        {
            Check(Json(store.List("")).GetProperty("entries").GetArrayLength() == 0, "empty root list");
            Check(Json(store.Tree("")).GetProperty("children").GetArrayLength() == 0, "root tree");
            foreach (var bad in new[] { "../escape", "..\\escape", "/absolute", "C:\\absolute", "x:y", "a/./b", "a//b", "a/../b", "a.", "a ", ".tsweb-upload-x" })
                Reject(() => store.Resolve(bad), "unsafe path accepted: " + bad);
            var outside = Path.Combine(args[0], "outside"); Directory.CreateDirectory(outside);
            DirectoryLink(Path.Combine(root, "linked"), outside);
            Reject(() => store.Begin("linked/escape.txt", 0, false, null), "linked ancestor accepted");
            Check(Json(store.List("")).GetProperty("entries").GetArrayLength() == 0, "directory links hidden");
            var absent = Path.Combine(outside, "absent"); Directory.CreateDirectory(absent);
            DirectoryLink(Path.Combine(root, "dangling"), absent); Directory.Delete(absent);
            Reject(() => store.Begin("dangling", 0, false, null), "dangling link accepted");
            var id = store.Begin("sub/empty.txt", 0, false, null);
            store.Finish(id);
            Check(new FileInfo(Path.Combine(root, "sub/empty.txt")).Length == 0, "empty upload commits");
            var bytes = new byte[FileStore.ChunkSize + 17]; Random.Shared.NextBytes(bytes);
            id = store.Begin("sub/data.bin", bytes.Length, false, null);
            Reject(() => store.Append(id, 1, "AA=="), "out of order upload accepted");
            Reject(() => store.Finish(id), "partial upload committed");
            store.Append(id, 0, Convert.ToBase64String(bytes[..FileStore.ChunkSize]));
            Check(!File.Exists(Path.Combine(root, "sub/data.bin")), "partial upload became visible");
            store.Append(id, FileStore.ChunkSize, Convert.ToBase64String(bytes[FileStore.ChunkSize..]));
            var version = Json(store.Finish(id)).GetProperty("version").GetString()!;
            var downloaded = Json(store.Download("sub/data.bin", 0, FileStore.ChunkSize, version));
            Check(downloaded.GetProperty("sha256").GetString() == Convert.ToHexString(SHA256.HashData(bytes[..FileStore.ChunkSize])).ToLowerInvariant(), "download checksum");
            Check(downloaded.GetProperty("total").GetInt64() == bytes.Length, "download total");
            File.WriteAllText(Path.Combine(root, "edit.txt"), "original");
            version = Json(store.Read("edit.txt")).GetProperty("version").GetString()!;
            id = store.Begin("edit.txt", 3, true, version);
            store.Append(id, 0, "bmV3"); store.Cancel(id);
            Check(File.ReadAllText(Path.Combine(root, "edit.txt")) == "original", "cancel overwrote original");
            id = store.Begin("edit.txt", 0, true, version);
            File.WriteAllText(Path.Combine(root, "edit.txt"), "changed externally");
            Reject(() => store.Finish(id), "concurrent change overwritten"); store.Cancel(id);
            Reject(() => store.Delete("edit.txt", version), "stale delete accepted");
            version = Json(store.Read("edit.txt")).GetProperty("version").GetString()!;
            store.Write("edit.txt", "百分比 %2f + 中文\n", version);
            Check(File.ReadAllText(Path.Combine(root, "edit.txt")) == "百分比 %2f + 中文\n", "text round trip");
            store.Create("created", true);
            store.Create("created/new.json", false);
            Reject(() => store.Create("created/new.json", false), "create overwrote a file");
            var createdVersion = Json(store.Read("created/new.json")).GetProperty("version").GetString()!;
            Reject(() => store.Relocate("created/new.json", "../escape", createdVersion, true), "copy escaped root");
            store.Relocate("created/new.json", "created/copied.json", createdVersion, true);
            Check(File.Exists(Path.Combine(root,"created/new.json")) && File.Exists(Path.Combine(root,"created/copied.json")), "copy lost source or target");
            Reject(() => store.Relocate("created/new.json", "created/copied.json", createdVersion, false), "move overwrote target");
            store.Relocate("created/new.json", "created/renamed.json", createdVersion, false);
            Check(!File.Exists(Path.Combine(root,"created/new.json")) && File.Exists(Path.Combine(root,"created/renamed.json")), "rename failed");
            Reject(() => store.Relocate("created/renamed.json", "created/stale.json", "stale", false), "stale move accepted");
            var directoryVersion = Json(store.List("")).GetProperty("entries").EnumerateArray().First(row => row.GetProperty("name").GetString() == "created").GetProperty("version").GetString()!;
            Reject(() => store.Relocate("created", "created/inside", directoryVersion, false), "directory moved into itself");
            store.Relocate("created", "renamed-directory", directoryVersion, false);
            Check(File.Exists(Path.Combine(root,"renamed-directory/renamed.json")), "directory rename lost contents");
            var huge = Path.Combine(root, "large.txt");
            using (var stream = File.Create(huge)) stream.SetLength(FileStore.MaxText + 1);
            Reject(() => store.Read("large.txt"), "oversized text accepted");
            id = store.Begin("sub/abandoned.bin", 1, false, null); store.Dispose();
            Check(!new[] { root, Path.Combine(root, "sub") }.SelectMany(d => Directory.EnumerateFiles(d, ".tsweb-upload-*")).Any(), "dispose left temporary files");
        }

        // Exercise the actual plugin handlers over the exact HttpServer listener used by native TShock.
        // No AntiCheat or replacement REST listener participates.
        using var plugin = new FileManagerPlugin(null!); plugin.Initialize();
        var foreign = new Rests.RestCommand("/data/file-manager/list"); TShock.RestApi.Register(foreign);
        Check(TShock.RestApi.Commands.Where(c => c.Handler != null).All(c => c.Permission == "tsweb.files.manage"), "route permission");
        var probe = new TcpListener(IPAddress.Loopback, 0); probe.Start();
        var port = ((IPEndPoint)probe.LocalEndpoint).Port; probe.Stop();
        var listener = HttpServer.HttpListener.Create(IPAddress.Loopback, port);
        listener.RequestReceived += (_, e) => {
            var route = TShock.RestApi.Commands.First(c => c.Path == e.Request.Uri.AbsolutePath);
            var result = route.Handler!(new() { Request = e.Request });
            var data = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(result));
            e.Response.ContentType = new("application/json");
            e.Response.Body.Write(data); e.Response.Status = HttpStatusCode.OK;
        };
        listener.Start(16);
        try
        {
            using var client = new HttpClient { BaseAddress = new Uri($"http://127.0.0.1:{port}"), Timeout = TimeSpan.FromSeconds(10) };
            async Task<JsonElement> Post(string action, Dictionary<string, string> fields)
            {
                var response = await client.PostAsync("/data/file-manager/" + action, new FormUrlEncodedContent(fields));
                return JsonDocument.Parse(await response.Content.ReadAsStringAsync()).RootElement.Clone();
            }
            var relative = "native-form-" + Guid.NewGuid().ToString("N") + "-%2f-中文.txt";
            var full = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, relative);
            try
            {
                var bytes = Encoding.UTF8.GetBytes(new string('a', 200_000) + "原样 %2f + 中文");
                var start = await Post("upload/start", new() { ["path"] = relative, ["total"] = bytes.Length.ToString() });
                Check(start.GetProperty("status").GetString() == "200", "native form start: " + start);
                var session = start.GetProperty("result").GetProperty("id").GetString()!;
                var chunk = await Post("upload/chunk", new() { ["id"] = session, ["offset"] = "0", ["data"] = Convert.ToBase64String(bytes) });
                Check(chunk.GetProperty("status").GetString() == "200", "large native form chunk: " + chunk);
                var finish = await Post("upload/finish", new() { ["id"] = session });
                Check(File.ReadAllBytes(full).SequenceEqual(bytes), "native form corrupted file name/data");
                var version = finish.GetProperty("result").GetProperty("version").GetString()!;
                var text = "原样 %2f %25 + & = 中文";
                var write = await Post("write", new() { ["path"] = relative, ["version"] = version, ["content"] = text });
                Check(write.GetProperty("status").GetString() == "200" && File.ReadAllText(full) == text, "native form text escaped twice");
            }
            finally { File.Delete(full); }
        }
        finally { listener.Stop(); }
        plugin.Dispose();
        Check(TShock.RestApi.Commands.Count == 1 && ReferenceEquals(TShock.RestApi.Commands[0], foreign), "unload removed another owner's route");
        Console.WriteLine("file manager checks passed");
    }
}

namespace Terraria { public class Main { } }
namespace TerrariaApi.Server
{
    public sealed class ApiVersionAttribute(int major, int minor) : Attribute { }
    public class TerrariaPlugin(Terraria.Main game) : IDisposable
    {
        public virtual string Name => ""; public virtual string Author => ""; public virtual string Description => "";
        public virtual Version Version => new(); public virtual void Initialize() { }
        protected virtual void Dispose(bool disposing) { }
        public void Dispose() => Dispose(true);
    }
}
namespace TShockAPI { public static class TShock { public static Rests.Rest RestApi = new(); } }
namespace Rests
{
    public class Rest
    {
        private readonly List<RestCommand> commands = new();
        public IReadOnlyList<RestCommand> Commands => commands;
        public void Register(RestCommand command) => commands.Add(command);
    }
    public class RestCommand(string path)
    {
        public string Path = path;
        public string Permission = "";
        public Func<RestRequestArgs, object>? Handler;
    }
    public sealed class SecureRestCommand : RestCommand
    {
        public SecureRestCommand(string path, Func<RestRequestArgs, object> handler, string permission) : base(path)
        { Handler = handler; Permission = permission; }
    }
    public class RestRequestArgs { public required HttpServer.IRequest Request { get; init; } }
    public class RestObject : Dictionary<string, object>
    {
        public RestObject(string status) { this["status"] = status; }
    }
}
