using System.Globalization;

namespace TsWebBossLimit;

public static class UnlockSchedule
{
    public static DateTime? Compute(DateTime? start, TimeScheduleItem? item)
    {
        if (!start.HasValue || item == null || item.Day is < 1 or > 3650 ||
            !TimeSpan.TryParseExact(item.Time, @"hh\:mm", CultureInfo.InvariantCulture, out var time)) return null;
        var candidate = start.Value.Date.AddDays(item.Day - 1).Add(time);
        return candidate <= start.Value ? candidate.AddDays(1) : candidate;
    }
}
