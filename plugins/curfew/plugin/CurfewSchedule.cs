using System.Globalization;

namespace TsWebCurfew;

public sealed record CurfewSpan(CurfewEntry Entry, DateTime Start, DateTime End);
public sealed record CurfewState(CurfewSpan[] Active, string[] AllowedGroups, DateTime? Recovery)
{
    public bool Restricted => Active.Length > 0;
    public bool Allows(string? group) => group != null && AllowedGroups.Contains(group, StringComparer.OrdinalIgnoreCase);
}
public static class CurfewSchedule
{
    public static CurfewSpan Span(CurfewEntry e, DateTime date)
    {
        var start = (e.RepeatDaily ? date.Date : CurfewConfig.Date(e.StartDate)) + CurfewConfig.Time(e.StartTime);
        var end = (e.RepeatDaily ? date.Date : CurfewConfig.Date(e.EndDate)) + CurfewConfig.Time(e.EndTime);
        if (e.RepeatDaily && end <= start) end = end.AddDays(1);
        return new(e, start, end);
    }
    public static bool Expired(CurfewEntry e, DateTime now) => !e.RepeatDaily && Span(e, now).End <= now;
    private static bool CoversWholeDay(CurfewEntry[] entries)
    {
        var spans = new List<(double Start, double End)>();
        foreach (var e in entries.Where(e => e.Enabled && e.RepeatDaily))
        {
            var start = CurfewConfig.Time(e.StartTime).TotalMinutes; var end = CurfewConfig.Time(e.EndTime).TotalMinutes;
            if (start == end) return true;
            if (end > start) spans.Add((start, end)); else { spans.Add((start, 1440)); spans.Add((0, end)); }
        }
        double cursor = 0;
        foreach (var s in spans.OrderBy(s => s.Start)) { if (s.Start > cursor) return false; cursor = Math.Max(cursor, s.End); }
        return cursor >= 1440;
    }
    public static CurfewState Evaluate(CurfewConfig config, DateTime now)
    {
        var enabled = config.Entries.Where(e => e.Enabled).ToArray();
        var active = enabled.SelectMany(e => e.RepeatDaily ? new[] { Span(e, now.AddDays(-1)), Span(e, now) } : new[] { Span(e, now) })
            .Where(s => s.Start <= now && now < s.End).ToArray();
        var groups = active.SelectMany(s => s.Entry.ExemptGroups.Length > 0 ? s.Entry.ExemptGroups : config.ExemptGroups).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        if (active.Length == 0 || CoversWholeDay(enabled)) return new(active, groups, null);
        // Follow all touching/overlapping intervals, including future rules that extend the current restriction.
        var recovery = active.Max(s => s.End);
        while (true)
        {
            var next = recovery;
            foreach (var e in enabled)
            {
                foreach (var s in e.RepeatDaily ? new[] { Span(e, recovery.AddDays(-1)), Span(e, recovery) } : new[] { Span(e, now) })
                    if (s.Start <= recovery && s.End > next) next = s.End;
            }
            if (next == recovery) return new(active, groups, recovery);
            recovery = next;
        }
    }
    public static string FormatMessage(CurfewConfig config, CurfewState state, DateTime now, string serverName)
    {
        var entry = state.Active[0].Entry;
        var template = string.IsNullOrWhiteSpace(entry.Message) ? config.DefaultMessage : entry.Message;
        if (string.IsNullOrWhiteSpace(template)) template = CurfewConfig.Message;
        var left = state.Recovery.HasValue ? state.Recovery.Value - now : (TimeSpan?)null;
        var values = new Dictionary<string, string> {
            ["now"] = now.ToString("yyyy-MM-dd HH:mm:ss"), ["date"] = now.ToString("yyyy-MM-dd"),
            ["weekday"] = now.ToString("dddd", CultureInfo.GetCultureInfo("zh-CN")),
            ["startTime"] = state.Active.Min(s => s.Start).ToString("yyyy-MM-dd HH:mm"),
            ["endTime"] = state.Recovery?.ToString("yyyy-MM-dd HH:mm") ?? "持续限制，暂无恢复时间",
            ["timeLeft"] = left.HasValue ? $"{(int)left.Value.TotalDays}天 {left.Value.Hours}小时 {left.Value.Minutes}分" : "持续限制",
            ["allowedGroups"] = string.Join("、", state.AllowedGroups.DefaultIfEmpty("无")),
            ["curfewName"] = string.Join("、", state.Active.Select(s => s.Entry.Name)), ["serverName"] = serverName,
        };
        return System.Text.RegularExpressions.Regex.Replace(template, @"\{(now|date|weekday|startTime|endTime|timeLeft|allowedGroups|curfewName|serverName)\}", m => values[m.Groups[1].Value]);
    }
}
