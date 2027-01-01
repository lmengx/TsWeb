using System.Globalization;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace TsWebRiskControl;

public sealed class Rule
{
    [JsonProperty("enabled")] public bool Enabled { get; set; }
    [JsonProperty("targets")] public List<string> Targets { get; set; } = [];
}
public sealed class ProxySettings
{
    [JsonProperty("enabled")] public bool Enabled { get; set; } = true;
    [JsonProperty("cacheTtlHours")] public int CacheTtlHours { get; set; } = 24;
    [JsonProperty("includeUnknown")] public bool IncludeUnknown { get; set; } = true;
    [JsonProperty("allowIsps")] public List<string> AllowIsps { get; set; } = ["中国电信", "中国联通", "中国移动", "中国广电", "China Telecom", "China Unicom", "China Mobile", "CBN", "Chinanet", "CMNET"];
    [JsonProperty("proxyKeywords")] public List<string> ProxyKeywords { get; set; } = ["relay", "vpn", "proxy", "hosting", "datacenter", "cloud", "akamai", "cloudflare", "ovh", "hetzner"];
}
public sealed class RiskConfig
{
    [JsonProperty("version")] public int Version { get; set; } = 3;
    [JsonProperty("revision")] public string Revision { get; set; } = Guid.NewGuid().ToString("N");
    [JsonProperty("blockEnter")] public Rule BlockEnter { get; set; } = new();
    [JsonProperty("blockChat")] public Rule BlockChat { get; set; } = new();
    [JsonProperty("qqBindExempt")] public bool QqBindExempt { get; set; } = true;
    [JsonProperty("exemptGroups")] public List<string> ExemptGroups { get; set; } = ["owner", "superadmin"];
    [JsonProperty("proxy")] public ProxySettings Proxy { get; set; } = new();
}
public sealed record PlayerFacts(bool LoggedIn, string Group, bool? QqBound, double? RegisterMinutes, double? PlayMinutes, string ProxyStatus);
public static class Policy
{
    public static readonly string[] Targets = ["all", "proxy", "register-under-1h", "playtime-under-1h", "not-logged-in"];
    public static bool Match(PlayerFacts p, IEnumerable<string> targets, RiskConfig c) => targets.Any(t => t switch {
        "all" => true,
        "not-logged-in" => !p.LoggedIn,
        "register-under-1h" => p.LoggedIn && p.RegisterMinutes is >= 0 and < 60,
        "playtime-under-1h" => p.LoggedIn && p.PlayMinutes is >= 0 and < 60,
        "proxy" => c.Proxy.Enabled && (p.ProxyStatus == "proxy" || c.Proxy.IncludeUnknown && p.ProxyStatus == "unknown"),
        _ => false,
    });
    // Unknown QQ protection suspends selective enforcement rather than guessing unbound.
    public static bool Protected(PlayerFacts p, RiskConfig c) => c.ExemptGroups.Contains(p.Group, StringComparer.OrdinalIgnoreCase)
        || c.QqBindExempt && p.LoggedIn && p.QqBound != false;
    public static double? RegisteredMinutes(string? value, DateTime utcNow) =>
        DateTime.TryParse(value, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var date)
        && date <= utcNow ? (utcNow - date).TotalMinutes : null;
    public static void Validate(RiskConfig c)
    {
        if (c.BlockEnter == null || c.BlockChat == null || c.Proxy == null || c.ExemptGroups == null ||
            c.Proxy.AllowIsps == null || c.Proxy.ProxyKeywords == null) throw new ArgumentException("配置字段不能为 null");
        foreach (var rule in new[] { c.BlockEnter, c.BlockChat })
        {
            if (rule.Targets == null || rule.Targets.Any(t => !Targets.Contains(t))) throw new ArgumentException("群体参数无效");
            rule.Targets = rule.Targets.Distinct().ToList();
            if (rule.Enabled && rule.Targets.Count == 0) throw new ArgumentException("请先选择玩家群体");
        }
        if (c.BlockEnter.Enabled && c.BlockEnter.Targets.Contains("not-logged-in")) throw new ArgumentException("未登录群体仅支持禁言或踢出，禁入会阻断登录");
        if (c.Proxy.CacheTtlHours is < 1 or > 168) throw new ArgumentException("缓存时长须为 1–168 小时");
        foreach (var list in new[] { c.ExemptGroups, c.Proxy.AllowIsps, c.Proxy.ProxyKeywords })
        {
            if (list.Count > 100 || list.Any(s => string.IsNullOrWhiteSpace(s) || s.Length > 120)) throw new ArgumentException("列表最多 100 项，每项 1–120 字符");
            var clean = list.Select(s => s.Trim()).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
            list.Clear(); list.AddRange(clean);
        }
    }
}

public sealed class ConfigStore(string file)
{
    public RiskConfig Current { get; private set; } = new();
    public void Load()
    {
        if (!File.Exists(file)) { Persist(Current); return; }
        var doc = JObject.Parse(File.ReadAllText(file));
        if (doc.Value<int?>("version") != 3) throw new ArgumentException("不支持此风控配置版本，请使用本版本配置格式");
        var next = doc.ToObject<RiskConfig>() ?? throw new ArgumentException("配置无法读取");
        Policy.Validate(next);
        Current = next;
    }
    public RiskConfig Update(string expected, JObject patch)
    {
        if (expected != Current.Revision) throw new ConflictException();
        var root = JObject.FromObject(Current);
        foreach (var p in patch.Properties())
        {
            if (!new[] { "blockEnter", "blockChat", "qqBindExempt", "exemptGroups", "proxy" }.Contains(p.Name)) throw new ArgumentException("未知配置字段：" + p.Name);
            ValidateType(p.Name, p.Value);
            root[p.Name] = p.Value.DeepClone();
        }
        var next = root.ToObject<RiskConfig>() ?? throw new ArgumentException("配置无效");
        Policy.Validate(next);
        next.Revision = Guid.NewGuid().ToString("N");
        Persist(next); // Publish only after the atomic replacement succeeds.
        Current = next;
        return next;
    }
    private static void ValidateType(string key, JToken value)
    {
        static bool Strings(JToken t) => t is JArray a && a.All(v => v.Type == JTokenType.String);
        if (key == "qqBindExempt") { if (value.Type != JTokenType.Boolean) throw new ArgumentException("QQ 豁免须为布尔值"); return; }
        if (key == "exemptGroups") { if (!Strings(value)) throw new ArgumentException("豁免组须为字符串列表"); return; }
        if (value is not JObject obj) throw new ArgumentException(key + " 须为对象");
        var fields = key == "proxy" ? new[] { "enabled", "cacheTtlHours", "includeUnknown", "allowIsps", "proxyKeywords" } : new[] { "enabled", "targets" };
        if (obj.Properties().Any(p => !fields.Contains(p.Name)) || fields.Any(f => obj[f] == null)) throw new ArgumentException(key + " 字段不完整或含未知项");
        foreach (var p in obj.Properties())
            if (p.Name is "targets" or "allowIsps" or "proxyKeywords" ? !Strings(p.Value)
                : p.Name == "cacheTtlHours" ? p.Value.Type != JTokenType.Integer : p.Value.Type != JTokenType.Boolean)
                throw new ArgumentException(p.Name + " 类型错误");
    }
    private void Persist(RiskConfig config)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(file))!);
        var temp = file + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try { File.WriteAllText(temp, JsonConvert.SerializeObject(config, Formatting.Indented)); File.Move(temp, file, true); }
        finally { if (File.Exists(temp)) File.Delete(temp); }
    }
}
public sealed class ConflictException() : Exception("配置已被其他管理员修改，请刷新后重新操作");
