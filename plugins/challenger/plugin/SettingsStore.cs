using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using System.Security.Cryptography;
using System.Text;

namespace Challenger;

// Keep the original Chinese disk keys. Only the panel uses stable field IDs.
internal sealed class SettingsStore(string path)
{
    private sealed record Field(string Id, string Key, string Kind, double Min, double Max);
    private static readonly Field[] Fields = LoadFields();
    private static Field[] LoadFields()
    {
        using var reader = new StreamReader(typeof(SettingsStore).Assembly.GetManifestResourceStream("Challenger.Fields")!);
        return JsonConvert.DeserializeObject<Field[]>(reader.ReadToEnd())!;
    }

    private JObject original = new();
    internal Config Current { get; private set; } = new();
    internal string Revision { get; private set; } = "";
    private static string Digest(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
    private static JObject Parse(string json)
    {
        if (json.Length > 262144) throw new JsonException("配置内容过长");
        using var reader = new JsonTextReader(new StringReader(json)) { MaxDepth = 12, DateParseHandling = DateParseHandling.None };
        var result = JObject.Load(reader, new JsonLoadSettings { DuplicatePropertyNameHandling = DuplicatePropertyNameHandling.Error });
        if (reader.Read()) throw new JsonException("配置尾部有多余内容");
        return result;
    }

    internal static JObject Export(Config config)
    {
        var data = JObject.FromObject(config);
        return new JObject(Fields.Select(f => new JProperty(f.Id, data[f.Key])));
    }

    internal static Config Validate(JObject values)
    {
        if (values.Count != Fields.Length) throw new JsonException("配置字段数量不匹配");
        var disk = new JObject();
        foreach (var f in Fields)
        {
            var value = values[f.Id];
            bool Number(JToken n)
            {
                if (n.Type is not (JTokenType.Integer or JTokenType.Float)) return false;
                double x = n.Value<double>();
                return double.IsFinite(x) && x >= f.Min && x <= f.Max
                    && (f.Kind == "float" || x == Math.Truncate(x));
            }
            bool valid = f.Kind switch
            {
                "switch" => value?.Type == JTokenType.Boolean,
                "list" => value is JArray list && list.Count <= 256 && list.All(Number)
                    && list.Values<int>().Distinct().Count() == list.Count,
                _ => value != null && Number(value)
            };
            if (!valid) throw new JsonException("请检查配置项「" + f.Key + "」");
            disk[f.Key] = value;
        }
        var result = disk.ToObject<Config>()!;
        if (result.JungleArmorEffect_3 > result.JungleArmorEffect_4)
            throw new JsonException("丛林套弹幕 ID 下界不能大于上界");
        if (result.EyeWays > result.EyeRageWays)
            throw new JsonException("狂暴扫环数量不能低于常规数量");
        return result;
    }

    internal Config Reload()
    {
        if (!File.Exists(path))
        {
            if (Revision != "") throw new IOException("原配置已移除，保留内存配置");
            return Persist(new Config(), null);
        }
        byte[] bytes = File.ReadAllBytes(path);
        var disk = Parse(Encoding.UTF8.GetString(bytes).TrimStart('\ufeff'));
        const string mana = "幽灵面具增加魔力上限";
        const string old = "幽灵套加多少生命和魔力上限";
        if (disk[mana] == null && disk[old] != null) disk[mana] = disk[old]!.DeepClone();
        var values = Export(new Config());
        foreach (var f in Fields)
            if (disk.TryGetValue(f.Key, StringComparison.Ordinal, out var value)) values[f.Id] = value;
        var next = Validate(values);
        original = disk;
        Revision = Digest(bytes);
        return Current = next;
    }

    internal Config Save(string json, string expected) => Persist(Validate(Parse(json)), expected);

    private Config Persist(Config next, string? expected)
    {
        var disk = (JObject)original.DeepClone();
        foreach (var pair in JObject.FromObject(next)) disk[pair.Key] = pair.Value;
        byte[] bytes = Encoding.UTF8.GetBytes(disk.ToString(Formatting.Indented));
        var tmp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.WriteAllBytes(tmp, bytes);
            if (expected != null)
            {
                if (expected != Revision || !File.Exists(path) || Digest(File.ReadAllBytes(path)) != expected)
                    throw new SettingsConflict();
                File.Replace(tmp, path, path + ".bak");
            }
            else File.Move(tmp, path);
        }
        finally { if (File.Exists(tmp)) File.Delete(tmp); }
        original = disk;
        Revision = Digest(bytes);
        return Current = next;
    }
}
internal sealed class SettingsConflict : Exception;

