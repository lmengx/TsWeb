using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Rests;
using TShockAPI;

namespace TsWebBase;

// Only the SSC enabled flag is exposed. No caller-supplied paths or arbitrary JSON writes.
public static class SscSettings
{
    private static readonly object Gate = new();
    public static object Read(RestRequestArgs _) => Handle(() => ReadFile(ConfigPath, RuntimeEnabled));
    public static object Save(RestRequestArgs args, Func<bool, Action> prepare) => Handle(() =>
    {
        var enabled = BasePlugin.Param(args, "enabled");
        if (enabled is not ("true" or "false")) throw new SettingsError(400, "enabled 必须为布尔值");
        var target = enabled == "true";
        var version = BasePlugin.Param(args, "version");
        var current = ReadFile(ConfigPath, RuntimeEnabled);
        if (string.IsNullOrEmpty(version) || (string?)current["version"] != version)
            throw new SettingsError(409, "SSC 配置已变化，请重新读取后再保存");
        // Prepare database reads/saves before changing the file or either runtime flag.
        var apply = prepare(target);
        SaveFile(ConfigPath, target, version, RuntimeEnabled);
        apply();
        return ReadFile(ConfigPath, RuntimeEnabled);
    });
    private static string ConfigPath => Path.Combine(TShock.SavePath, "sscconfig.json");
    private static bool RuntimeEnabled => Terraria.Main.ServerSideCharacter;
    private static object Handle(Func<JObject> operation)
    {
        try { lock (Gate) return operation(); }
        catch (SettingsError error) { return new RestObject(error.Status.ToString()) { { "error", error.Message } }; }
        catch (Exception error) { TShock.Log.ConsoleError("[Base] SSC 配置操作失败: " + error); return new RestObject("500") { { "error", "SSC 配置读写失败，请检查游戏服日志" } }; }
    }
    private static (byte[] bytes, JObject document) ReadDocument(string path)
    {
        if (!File.Exists(path)) throw new SettingsError(404, "SSC 配置文件不存在");
        var bytes = File.ReadAllBytes(path);
        var document = JObject.Parse(Encoding.UTF8.GetString(bytes).TrimStart('\uFEFF'));
        if (document["Settings"]?["Enabled"]?.Type != JTokenType.Boolean) throw new SettingsError(422, "SSC 配置缺少有效的 Settings.Enabled");
        return (bytes, document);
    }
    private static string Version(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
    private static JObject Result(byte[] bytes, JObject document, bool runtime) => new()
    {
        ["status"] = "200", ["enabled"] = (bool)document["Settings"]!["Enabled"]!,
        ["runtimeEnabled"] = runtime, ["version"] = Version(bytes),
        ["needsRestart"] = (bool)document["Settings"]!["Enabled"]! != runtime,
        ["applied"] = (bool)document["Settings"]!["Enabled"]! == runtime,
    };
    internal static JObject ReadFile(string path, bool runtime)
    {
        var (bytes, document) = ReadDocument(path);
        return Result(bytes, document, runtime);
    }
    internal static JObject SaveFile(string path, bool enabled, string? version, bool runtime)
    {
        var (bytes, document) = ReadDocument(path);
        if (string.IsNullOrEmpty(version) || Version(bytes) != version) throw new SettingsError(409, "SSC 配置已变化，请重新读取后再保存");
        if ((bool)document["Settings"]!["Enabled"]! == enabled) return Result(bytes, document, runtime);
        document["Settings"]!["Enabled"] = enabled;
        var updated = new UTF8Encoding(false).GetBytes(document.ToString(Formatting.Indented));
        var temporary = path + ".tsweb-" + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.WriteAllBytes(temporary, updated);
            // Check again immediately before replacement; reject concurrent administrator edits.
            if (Version(File.ReadAllBytes(path)) != version) throw new SettingsError(409, "SSC 配置已变化，请重新读取后再保存");
            File.Move(temporary, path, true);
        }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
        return Result(updated, document, runtime);
    }
    internal sealed class SettingsError(int status, string message) : Exception(message) { internal int Status { get; } = status; }
}
