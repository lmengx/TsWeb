using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace TsWebStatusPanel;

internal static class StatusPanelGradient
{
    private const int StatusByteBudget = 60_000;
    // Only match operators from the configured template. Player-supplied values are data.
    private static readonly Regex Tag = new(
        """\\?<gradient\s+color\s*=\s*"\s*(#?[0-9a-f]{6}(?:\s+#?[0-9a-f]{6})*)\s*"\s*>(.*?)\\?</gradient>""",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.Singleline | RegexOptions.NonBacktracking);

    private static readonly Regex FixedColor = new(@"\[c/[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?:([^\[\]]*)\]");
    private static readonly Regex RichTag = new(@"\[[a-zA-Z]+(?:/[^\[\]:]*)?:[^\[\]]*\]");

    public static string Render(string template, Func<string, string>? resolve = null)
    {
        string Expand(string text) => resolve == null ? text : resolve(text);
        if (!template.Contains("<gradient", StringComparison.OrdinalIgnoreCase)) return Expand(template);

        var output = new StringBuilder();
        int offset = 0;
        foreach (Match match in Tag.Matches(template))
        {
            if (match.Index > offset) output.Append(Expand(template[offset..match.Index]));
            var colors = match.Groups[1].Value.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries)
                .Select(s => Convert.ToInt32(s.TrimStart('#'), 16)).ToArray();
            var body = Expand(match.Groups[2].Value);
            AppendGradient(output, body, colors);
            offset = match.Index + match.Length;
        }
        if (offset == 0) return Expand(template);
        return output.Append(Expand(template[offset..])).ToString();
    }

    // Per-character [c/...] tags can push a previously valid panel past the
    // 16-bit packet length. Leave room for the status packet header and metadata.
    public static string FitStatusText(string text)
    {
        if (text.Length <= StatusByteBudget / 3 || Encoding.UTF8.GetByteCount(text) <= StatusByteBudget) return text;
        var plain = FixedColor.Replace(text, "$1");
        if (Encoding.UTF8.GetByteCount(plain) <= StatusByteBudget) return plain;

        // A repeated, long variable can exceed the packet limit even without colors.
        int offset = 0, remaining = StatusByteBudget - 3;
        while (offset < plain.Length)
        {
            int size = StringInfo.GetNextTextElementLength(plain.AsSpan(offset));
            remaining -= Encoding.UTF8.GetByteCount(plain.AsSpan(offset, size));
            if (remaining < 0) break;
            offset += size;
        }
        var prefix = plain.AsSpan(0, offset);
        int tag = prefix.LastIndexOf('[');
        if (tag > prefix.LastIndexOf(']')) offset = tag;
        return plain[..offset] + "…";
    }

    private static void AppendGradient(StringBuilder output, string body, int[] colors)
    {
        // Replace existing text colors (e.g. CurrentBiomes), never split item tags.
        var text = FixedColor.Replace(body, "$1").Replace(@"\:", ":");
        if (text.Length > StatusByteBudget)
        {
            output.Append(text);
            return;
        }
        var parts = new List<(int Start, int Length, bool Paint)>();
        int offset = 0, count = 0;
        void AddText(int end)
        {
            while (offset < end)
            {
                int length = StringInfo.GetNextTextElementLength(text.AsSpan(offset, end - offset));
                bool paint = text[offset] is not ('[' or ']' or '\n' or '\r' or '\\');
                if (paint) count++;
                parts.Add((offset, length, paint));
                offset += length;
            }
        }
        foreach (var tag in RichTag.EnumerateMatches(text))
        {
            AddText(tag.Index);
            parts.Add((tag.Index, tag.Length, false));
            offset += tag.Length;
        }
        AddText(text.Length);

        int index = 0;
        foreach (var part in parts)
        {
            if (part.Paint)
            {
                var rgb = ColorAt(colors, index++, count);
                output.Append($"[c/{rgb:x6}:");
            }
            output.Append(text, part.Start, part.Length);
            if (part.Paint) output.Append(']');
        }
    }

    private static int ColorAt(int[] colors, int index, int count)
    {
        if (count <= 1 || colors.Length == 1) return colors[0];
        int span = count - 1;
        int left = Math.DivRem(index * (colors.Length - 1), span, out int weight);
        if (weight == 0) return colors[left];
        int Channel(int shift)
        {
            int a = (colors[left] >> shift) & 255, b = (colors[left + 1] >> shift) & 255;
            return (a * (span - weight) + b * weight + span / 2) / span;
        }
        return (Channel(16) << 16) | (Channel(8) << 8) | Channel(0);
    }
}
