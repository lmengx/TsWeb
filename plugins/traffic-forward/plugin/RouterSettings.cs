using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace TrafficForward;

public sealed record RouterSettings
{
    public bool Enabled { get; init; } = true;
    public bool HttpEnabled { get; init; } = true;
    public int HttpPort { get; init; }
    public bool SshEnabled { get; init; }
    public bool TerminalEnabled { get; init; }
    public int SshPort { get; init; } = 22;
    public int DetectTimeoutMs { get; init; } = 1500;
    public int HandshakeTimeoutMs { get; init; } = 8000;
    public int MaxSshSessions { get; init; } = 4;
    public int IdleTimeoutSeconds { get; init; } = 900;
    public void Validate()
    {
        if (HttpPort is < 0 or > 65535 || SshPort is < 1 or > 65535) throw new ArgumentException("端口须在 1–65535；HTTP 的 0 表示自动使用 REST 端口");
        if (DetectTimeoutMs is < 100 or > 10000 || HandshakeTimeoutMs is < 1000 or > 30000) throw new ArgumentException("嗅探超时须为 100–10000ms，认证超时须为 1000–30000ms");
        if (MaxSshSessions is < 1 or > 64 || IdleTimeoutSeconds is < 30 or > 86400) throw new ArgumentException("SSH 并发须为 1–64，空闲超时须为 30–86400 秒");
    }
}

public sealed record StoredSettings(RouterSettings Config, string CredentialKey = "");

public sealed class RouterStore
{
    public static readonly JsonSerializerOptions Json = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase, PropertyNameCaseInsensitive = false, WriteIndented = true, UnmappedMemberHandling = System.Text.Json.Serialization.JsonUnmappedMemberHandling.Disallow };
    private readonly string path;
    public string DataDirectory => Path.GetDirectoryName(Path.GetFullPath(path))!;
    private readonly object gate = new();
    private StoredSettings state = new(new());
    public StoredSettings Current { get { lock (gate) return state; } }
    public string Revision { get { lock (gate) return Hash(JsonSerializer.Serialize(state, Json)); } }
    public RouterStore(string path)
    {
        this.path = path;
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(path))!);
        if (File.Exists(path))
        {
            state = JsonSerializer.Deserialize<StoredSettings>(File.ReadAllText(path), Json) ?? throw new InvalidDataException("配置为空");
            state.Config.Validate();
            if (state.CredentialKey.Length != 0 && (state.CredentialKey.Length != 64 || !state.CredentialKey.All(char.IsAsciiHexDigit))) throw new InvalidDataException("凭据摘要损坏");
            if ((state.Config.SshEnabled || state.Config.TerminalEnabled) && state.CredentialKey.Length == 0) throw new InvalidDataException("运维入口已开启但未设置凭据");
            RestrictFile(path);
        }
        else Persist(state);
    }
    public void Save(RouterSettings config, string revision)
    {
        config.Validate();
        lock (gate)
        {
            CheckRevision(revision);
            if ((config.SshEnabled || config.TerminalEnabled) && state.CredentialKey.Length == 0) throw new ArgumentException("请先生成接入凭据，再开启运维入口");
            Persist(state with { Config = config });
        }
    }
    public string Rotate(string revision)
    {
        lock (gate)
        {
            CheckRevision(revision);
            var secret = Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();
            Persist(state with { CredentialKey = Hash(secret) });
            return secret;
        }
    }
    private void CheckRevision(string revision)
    {
        if (revision != Revision) throw new InvalidOperationException("配置已被其他管理员修改，请重新读取后再操作");
    }
    private static void RestrictFile(string file)
    {
        if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(file, UnixFileMode.UserRead | UnixFileMode.UserWrite);
    }
    private void Persist(StoredSettings next)
    {
        var temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            var options = new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write };
            if (!OperatingSystem.IsWindows()) options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
            using (var stream = new FileStream(temp, options))
            {
                var bytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(next, Json));
                stream.Write(bytes); stream.Flush(true);
            }
            File.Move(temp, path, true); state = next;
        }
        finally { if (File.Exists(temp)) File.Delete(temp); }
    }
    public static string Hash(string text) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(text))).ToLowerInvariant();
}
