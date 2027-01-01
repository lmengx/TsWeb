using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace TsWebEmoteCommand;

public sealed class EmoteException(int status, string message) : Exception(message)
{
    public int Status { get; } = status;
}
public sealed record EmoteRule(
    [property: JsonProperty("emojiId")] int EmojiId,
    [property: JsonProperty("enabled")] bool Enabled,
    [property: JsonProperty("commands")] string[] Commands,
    [property: JsonProperty("remark")] string Remark,
    [property: JsonProperty("ignorePermission")] bool IgnorePermission);
public sealed record EmoteConfig(
    [property: JsonProperty("cooldownMs")] long CooldownMs,
    [property: JsonProperty("emotes")] EmoteRule[] Emotes)
{
    public static EmoteConfig Empty => new(2000, []);
    public static EmoteConfig Parse(string json)
    {
        JObject value;
        try { value = JObject.Parse(json); }
        catch (JsonException) { throw new EmoteException(400, "配置不是有效的 JSON 对象"); }
        var cooldown = value["cooldownMs"];
        if (cooldown != null && (cooldown.Type != JTokenType.Integer || !long.TryParse(cooldown.ToString(), out var cd) || cd < 0 || cd > 9007199254740991))
            throw new EmoteException(400, "触发间隔须为非负安全整数");
        var list = value["emotes"];
        if (list != null && list.Type != JTokenType.Null && list is not JArray) throw new EmoteException(400, "表情规则须为列表");
        var rules = new List<EmoteRule>();
        foreach (var item in list as JArray ?? [])
        {
            if (item is not JObject rule) throw new EmoteException(400, "表情规则无效");
            var id = rule["emojiId"];
            if (id != null && (id.Type != JTokenType.Integer || !int.TryParse(id.ToString(), out var number) || number < 0 || number > 255))
                throw new EmoteException(400, "表情 ID 须为 0–255 的整数");
            foreach (var key in new[] { "enabled", "ignorePermission" })
                if (rule[key] != null && rule[key]!.Type != JTokenType.Boolean) throw new EmoteException(400, "规则开关须为布尔值");
            if (rule["remark"] != null && rule["remark"]!.Type is not (JTokenType.String or JTokenType.Null)) throw new EmoteException(400, "备注须为文本");
            var commands = rule["commands"];
            if (commands != null && commands.Type != JTokenType.Null && commands is not JArray) throw new EmoteException(400, "指令须为列表");
            if (commands is JArray array && array.Any(c => c.Type is not (JTokenType.String or JTokenType.Null))) throw new EmoteException(400, "指令须为文本");
            rules.Add(new(id?.Value<int>() ?? 0, rule.Value<bool?>("enabled") ?? true,
                (commands as JArray ?? []).Where(c => c.Type == JTokenType.String).Select(c => c.Value<string>()!.Trim()).Where(c => c.Length > 0).ToArray(),
                rule.Value<string>("remark")?.Trim() ?? "", rule.Value<bool?>("ignorePermission") ?? false));
        }
        return new(cooldown?.Value<long>() ?? 2000, rules.ToArray());
    }
}
public sealed record EmoteSnapshot(EmoteConfig Config, string Revision);

/// <summary>只读取本插件配置；旧版数据只能通过导入插件转换。</summary>
public sealed class EmoteConfigStore(string savePath)
{
    private readonly object gate = new();
    private EmoteSnapshot current = Snapshot(EmoteConfig.Empty);
    public string FilePath { get; } = Path.Combine(savePath, "TSWeb", "EmoteCommand", "config.json");
    public EmoteSnapshot Current => Volatile.Read(ref current);
    private static EmoteSnapshot Snapshot(EmoteConfig config) => new(config,
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(JsonConvert.SerializeObject(config)))).ToLowerInvariant());
    public void Load()
    {
        lock (gate)
        {
            if (File.Exists(FilePath)) { Volatile.Write(ref current, Snapshot(EmoteConfig.Parse(File.ReadAllText(FilePath)))); return; }
            Persist(EmoteConfig.Empty);
        }
    }
    public EmoteSnapshot Save(string json, string expectedRevision)
    {
        var next = EmoteConfig.Parse(json);
        lock (gate)
        {
            // 手工编辑与 /reload 也参与冲突检查，禁止悄悄覆盖其他管理员的修改。
            if (File.Exists(FilePath)) Volatile.Write(ref current, Snapshot(EmoteConfig.Parse(File.ReadAllText(FilePath))));
            if (!string.Equals(expectedRevision, Current.Revision, StringComparison.Ordinal))
                throw new EmoteException(409, "配置已被修改，请重新读取后再保存；当前草稿仍保留");
            Persist(next); return Current;
        }
    }
    private void Persist(EmoteConfig config)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(FilePath)!);
        var temporary = FilePath + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write))
            {
                var bytes = Encoding.UTF8.GetBytes(JsonConvert.SerializeObject(config, Formatting.Indented));
                stream.Write(bytes); stream.Flush(true);
            }
            File.Move(temporary, FilePath, true);
            Volatile.Write(ref current, Snapshot(config));
        }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }
}
