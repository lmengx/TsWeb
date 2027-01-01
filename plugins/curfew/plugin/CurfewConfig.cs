using System.Globalization;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace TsWebCurfew;

public sealed class CurfewException(int status, string message) : Exception(message) { public int Status { get; } = status; }
public sealed record CurfewEntry(
    [property: JsonProperty("id")] string Id,
    [property: JsonProperty("name")] string Name,
    [property: JsonProperty("enabled")] bool Enabled,
    [property: JsonProperty("repeatDaily")] bool RepeatDaily,
    [property: JsonProperty("startTime")] string StartTime,
    [property: JsonProperty("endTime")] string EndTime,
    [property: JsonProperty("startDate")] string StartDate,
    [property: JsonProperty("endDate")] string EndDate,
    [property: JsonProperty("message")] string Message,
    [property: JsonProperty("exemptGroups")] string[] ExemptGroups);
public sealed record CurfewConfig(
    [property: JsonProperty("version")] int Version,
    [property: JsonProperty("defaultMessage")] string DefaultMessage,
    [property: JsonProperty("exemptGroups")] string[] ExemptGroups,
    [property: JsonProperty("entries")] CurfewEntry[] Entries)
{
    public const string Message = "当前为宵禁时段，服务器暂时禁止进服！\n[当前时间] {now}\n[预计恢复] {endTime}（还剩 {timeLeft}）\n[可进服组] {allowedGroups}";
    public static CurfewConfig Empty => new(1, Message, ["owner", "superadmin"], []);
    private static string Text(JToken? token, string fallback = "") => token == null || token.Type == JTokenType.Null ? fallback
        : token.Type == JTokenType.String ? token.Value<string>()! : throw new CurfewException(400, "名称和消息须为文本");
    private static bool Flag(JToken? token, bool fallback) => token == null ? fallback : token.Type == JTokenType.Boolean ? token.Value<bool>() : throw new CurfewException(400, "规则开关须为布尔值");
    private static string[] Groups(JToken? token, string[]? fallback = null)
    {
        if (token == null || token.Type == JTokenType.Null) return fallback ?? [];
        if (token is not JArray a || a.Any(x => x.Type != JTokenType.String)) throw new CurfewException(400, "豁免组须为文本列表");
        return a.Select(x => x.Value<string>()!.Trim()).Where(x => x.Length > 0).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
    }
    public static TimeSpan Time(string value)
    {
        if (!TimeSpan.TryParseExact(value, [@"h\:mm", @"hh\:mm"], CultureInfo.InvariantCulture, out var result) || result.TotalDays >= 1)
            throw new CurfewException(400, "时间须为 HH:mm，范围 00:00 至 23:59");
        return result;
    }
    public static DateTime Date(string value)
    {
        if (!DateTime.TryParseExact(value, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var result) || result.Year > 9998)
            throw new CurfewException(400, "日期无效");
        return result;
    }
    public static CurfewConfig Parse(string json)
    {
        JObject value;
        try { value = JObject.Parse(json); } catch (JsonException) { throw new CurfewException(400, "配置不是有效 JSON 对象"); }
        if (value["version"] != null && (value["version"]!.Type != JTokenType.Integer || value.Value<int>("version") != 1)) throw new CurfewException(400, "不支持此配置版本");
        if (value["entries"] is not JArray list || list.Count > 200) throw new CurfewException(400, "规则须为列表，最多 200 条");
        var entries = new List<CurfewEntry>(); var ids = new HashSet<string>(StringComparer.Ordinal);
        foreach (var token in list)
        {
            if (token is not JObject e) throw new CurfewException(400, "规则须为对象");
            var id = Text(e["id"]);
            if (string.IsNullOrWhiteSpace(id) || !ids.Add(id)) throw new CurfewException(400, "规则 ID 为空或重复");
            var daily = Flag(e["repeatDaily"], true);
            var start = Time(Text(e["startTime"])); var end = Time(Text(e["endTime"]));
            var startDate = daily ? "" : Text(e["startDate"]); var endDate = daily ? "" : Text(e["endDate"]);
            if (!daily && Date(endDate) + end <= Date(startDate) + start) throw new CurfewException(400, "指定日期排期的结束须晚于开始");
            entries.Add(new(id, Text(e["name"]).Trim(), Flag(e["enabled"], true), daily,
                start.ToString(@"hh\:mm"), end.ToString(@"hh\:mm"), startDate, endDate, Text(e["message"]), Groups(e["exemptGroups"])));
        }
        return new(1, Text(value["defaultMessage"], Message), Groups(value["exemptGroups"], ["owner", "superadmin"]), entries.ToArray());
    }
}
