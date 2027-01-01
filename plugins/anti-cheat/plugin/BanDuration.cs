using Newtonsoft.Json;

namespace TShockData;

internal static class BanDuration
{
    // Stored in whole minutes. Zero preserves the permanent behavior of existing rules.
    internal const int MaxMinutes = 5256000;

    internal static int Validate(int minutes) => minutes is >= 0 and <= MaxMinutes
        ? minutes : throw new ArgumentOutOfRangeException(nameof(minutes), "封禁时长须为 0（永久）或 1–5256000 分钟的整数");

    internal static int Longest(IEnumerable<int> durations)
    {
        var values = durations.Select(Validate).ToArray();
        return values.Length == 0 || values.Contains(0) ? 0 : values.Max();
    }

    internal static T? StrongestBan<T>(IEnumerable<T> rules, Func<T, string> method, Func<T, int> minutes) where T : class
        => rules.Where(rule => string.Equals(method(rule), "ban", StringComparison.OrdinalIgnoreCase))
            .OrderByDescending(rule => Validate(minutes(rule)) == 0 ? int.MaxValue : minutes(rule))
            .FirstOrDefault();

    internal static string Label(int minutes) => minutes == 0 ? "永久"
        : minutes % 1440 == 0 ? $"{minutes / 1440}天"
        : minutes % 60 == 0 ? $"{minutes / 60}小时" : $"{minutes}分钟";
}

// Do not coerce fractional, null or string values into a permanent/rounded punishment.
internal sealed class BanDurationConverter : JsonConverter<int>
{
    public override int ReadJson(JsonReader reader, Type objectType, int existingValue, bool hasExistingValue, JsonSerializer serializer)
    {
        if (reader.TokenType != JsonToken.Integer || !long.TryParse(reader.Value?.ToString(), out long minutes)
            || minutes < 0 || minutes > BanDuration.MaxMinutes)
            throw new JsonSerializationException("封禁时长须为 0（永久）或 1–5256000 分钟的整数");
        return (int)minutes;
    }

    public override void WriteJson(JsonWriter writer, int value, JsonSerializer serializer) => writer.WriteValue(BanDuration.Validate(value));
}
