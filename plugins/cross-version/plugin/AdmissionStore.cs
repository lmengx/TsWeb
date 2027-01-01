using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace TsWebCrossVersion;

internal sealed class CrossVersionException(int status, string message) : Exception(message) { public int Status => status; }
internal sealed record AdmissionConfig(bool AllowAnyVersion = false, int MinimumProtocol = 319)
{
    internal void Validate() { if (MinimumProtocol < 1) throw new CrossVersionException(400, "最低协议号须为 1–2147483647 的整数"); }
}
internal sealed record CompatibilityPackage(int Schema, string Id, string Version, string ServerVersion, int ServerProtocol,
    string ClientVersion, int ClientProtocol, string Codec, string EngineVersion);
internal sealed record AdmissionState(long Revision, AdmissionConfig Config, string[] Installed, string[]? Enabled = null);
internal sealed class AdmissionStore
{
    internal static readonly JsonSerializerSettings Json = new() { ContractResolver = new Newtonsoft.Json.Serialization.CamelCasePropertyNamesContractResolver(), MissingMemberHandling = MissingMemberHandling.Error };
    private readonly string directory;
    private AdmissionState state = new(0, new(), [], []);
    internal AdmissionState State => Volatile.Read(ref state);
    internal readonly Dictionary<string, (CompatibilityPackage Package, byte[] Bytes, string Hash)> Catalog = new();
    internal AdmissionStore(string directory)
    {
        this.directory = directory;
        foreach (string id in new[] { "326-319", "326-329", "319-326", "319-329" })
        {
            using var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream($"packages/{id}.json") ?? throw new InvalidDataException("缺少内置兼容包");
            using var buffer = new MemoryStream(); stream.CopyTo(buffer); byte[] bytes = buffer.ToArray();
            var package = JsonConvert.DeserializeObject<CompatibilityPackage>(Encoding.UTF8.GetString(bytes), Json)!;
            Catalog.Add(id, (package, bytes, Convert.ToHexStringLower(SHA256.HashData(bytes))));
        }
        string file = Path.Combine(directory, "state.json");
        if (File.Exists(file))
        {
            var loaded = JsonConvert.DeserializeObject<AdmissionState>(File.ReadAllText(file), Json) ?? throw new InvalidDataException("跨版本配置为空");
            if (loaded.Revision < 0 || loaded.Config == null || loaded.Installed == null || loaded.Installed.Distinct().Count() != loaded.Installed.Length) throw new InvalidDataException("跨版本配置无效");
            loaded.Config.Validate();
            foreach (string id in loaded.Installed)
                if (!Catalog.TryGetValue(id, out var entry) || !File.Exists(PackagePath(id)) || !File.ReadAllBytes(PackagePath(id)).SequenceEqual(entry.Bytes))
                    throw new InvalidDataException("兼容包缺失或校验失败：" + id);
            // Upgrade the original download-and-enable format without changing its active intent.
            loaded = loaded with { Enabled = loaded.Enabled ?? [..loaded.Installed] };
            if (loaded.Enabled!.Distinct().Count() != loaded.Enabled.Length || loaded.Enabled.Any(id => !loaded.Installed.Contains(id))) throw new InvalidDataException("兼容包启用记录无效");
            state = loaded;
        }
    }
    private string PackagePath(string id) => Path.Combine(directory, "packages", id + ".json");
    internal object[] Packages(int protocol, string version, bool adaptersReady) => Catalog.Values.Select(entry => {
        var p = entry.Package; bool installed = State.Installed.Contains(p.Id), enabled = State.Enabled!.Contains(p.Id);
        return (object)new { id = p.Id, version = p.Version, serverVersion = p.ServerVersion, serverProtocol = p.ServerProtocol, clientVersion = p.ClientVersion, clientProtocol = p.ClientProtocol, codec = p.Codec,
            sha256 = entry.Hash, installed, enabled, effective = installed && enabled && adaptersReady && p.ServerProtocol == protocol && p.ServerVersion == version };
    }).ToArray();
    internal bool IsAdapted(int clientProtocol, int serverProtocol, string serverVersion) => State.Enabled!.Any(id => {
        var p = Catalog[id].Package; return p.ClientProtocol == clientProtocol && p.ServerProtocol == serverProtocol && p.ServerVersion == serverVersion;
    });
    internal string Decide(int clientProtocol, int serverProtocol, string serverVersion, bool adaptersReady)
    {
        if (clientProtocol < 1) return "invalid";
        var config = State.Config;
        if (config.AllowAnyVersion && clientProtocol < config.MinimumProtocol) return "below-minimum";
        if (clientProtocol == serverProtocol) return "native";
        if (adaptersReady && IsAdapted(clientProtocol, serverProtocol, serverVersion)) return "adapted";
        return config.AllowAnyVersion ? "unadapted" : "unsupported";
    }
    internal void Save(long expectedRevision, AdmissionConfig config)
    {
        CheckRevision(expectedRevision); config.Validate(); Commit(State with { Revision = checked(State.Revision + 1), Config = config });
    }
    internal void Install(long expectedRevision, string id, string payload, string hash)
    {
        CheckRevision(expectedRevision);
        if (!Catalog.TryGetValue(id, out var entry) || payload.Length > 8192 || hash != entry.Hash) throw new CrossVersionException(400, "兼容包身份或 SHA-256 无效");
        byte[] bytes;
        try { bytes = Convert.FromBase64String(payload); } catch (FormatException) { throw new CrossVersionException(400, "兼容包编码无效"); }
        if (!bytes.SequenceEqual(entry.Bytes)) throw new CrossVersionException(400, "兼容包内容校验失败");
        if (State.Installed.Contains(id)) return;
        Directory.CreateDirectory(Path.GetDirectoryName(PackagePath(id))!);
        AtomicWrite(PackagePath(id), Encoding.UTF8.GetString(bytes));
        Commit(State with { Revision = checked(State.Revision + 1), Installed = [..State.Installed, id] });
    }
    internal void SetEnabled(long expectedRevision, string id, bool enabled, int serverProtocol, string serverVersion, bool adaptersReady)
    {
        CheckRevision(expectedRevision);
        if (!Catalog.TryGetValue(id, out var entry) || !State.Installed.Contains(id)) throw new CrossVersionException(400, "请先下载该兼容包");
        if (enabled)
        {
            if (entry.Package.ServerProtocol != serverProtocol || entry.Package.ServerVersion != serverVersion)
                throw new CrossVersionException(409, "兼容包的基础服务端版本与当前服务端不匹配，不能启用");
            if (!adaptersReady) throw new CrossVersionException(409, "游戏服转换器尚未就绪，不能启用");
            if (!File.Exists(PackagePath(id)) || !File.ReadAllBytes(PackagePath(id)).SequenceEqual(entry.Bytes))
                throw new CrossVersionException(409, "兼容包文件缺失或校验失败，请删除后重新下载");
        }
        if (State.Enabled!.Contains(id) == enabled) return;
        Commit(State with { Revision = checked(State.Revision + 1), Enabled = enabled ? [..State.Enabled!, id] : State.Enabled!.Where(value => value != id).ToArray() });
    }
    internal void Delete(long expectedRevision, string id)
    {
        CheckRevision(expectedRevision);
        if (!Catalog.ContainsKey(id) || !State.Installed.Contains(id)) throw new CrossVersionException(400, "该兼容包尚未下载");
        // Persist deactivation first: a crash may leave an unused file, never an
        // enabled registration pointing at a deleted file that prevents startup.
        var before = State;
        Commit(before with { Revision = checked(before.Revision + 1), Installed = before.Installed.Where(value => value != id).ToArray(), Enabled = before.Enabled!.Where(value => value != id).ToArray() });
        try { File.Delete(PackagePath(id)); }
        catch { Commit(before with { Revision = checked(State.Revision + 1) }); throw; }
    }
    private void CheckRevision(long expected) { if (expected != State.Revision) throw new CrossVersionException(409, "游戏服配置已被修改，请刷新后重试"); }
    private void Commit(AdmissionState next)
    {
        Directory.CreateDirectory(directory);
        AtomicWrite(Path.Combine(directory, "state.json"), JsonConvert.SerializeObject(next, Formatting.Indented, Json));
        Volatile.Write(ref state, next);
    }
    private static void AtomicWrite(string file, string content)
    {
        string temporary = file + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try { File.WriteAllText(temporary, content, new UTF8Encoding(false)); File.Move(temporary, file, true); }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }
    internal static int ReadHello(ReadOnlySpan<byte> message)
    {
        // Bounded canonical ASCII version; reject tails, leading zeros and malformed strings.
        if (message.Length is < 11 or > 20 || message[0] != 1 || message[1] != message.Length - 2 || !message.Slice(2, 8).SequenceEqual("Terraria"u8) || message[10] == '0') return -1;
        int number = 0;
        foreach (byte b in message[10..]) { if (b < '0' || b > '9') return -1; int digit = b - '0'; if (number > (int.MaxValue - digit) / 10) return -1; number = number * 10 + digit; }
        return number >= 1 ? number : -1;
    }
}
