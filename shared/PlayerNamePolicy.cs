using System.Globalization;

namespace TsWeb.Names;

public static class PlayerNamePolicy
{
    public static string? Rejection(string? name)
    {
        if (name is null || name.Length < 1 || name.Length > 20)
            return "玩家名必须为 1–20 个 UTF-16 字符";
        for (var i = 0; i < name.Length; i++)
        {
            if (char.IsSurrogate(name[i]) && !(char.IsHighSurrogate(name[i]) && i + 1 < name.Length && char.IsLowSurrogate(name[i + 1])))
                return "玩家名包含控制符、换行或不可见格式字符";
            var category = CharUnicodeInfo.GetUnicodeCategory(name, i);
            if (category is UnicodeCategory.Control or UnicodeCategory.Format or UnicodeCategory.LineSeparator or UnicodeCategory.ParagraphSeparator)
                return "玩家名包含控制符、换行或不可见格式字符";
            if (char.IsHighSurrogate(name[i])) i++;
        }
        if (name != name.Trim() || string.IsNullOrWhiteSpace(name))
            return "玩家名不能有首尾空白或全部为空白";
        if (name == "*") return "玩家名不能使用 *";
        if (new[] { "all", "help", "me", "server" }.Contains(name, StringComparer.OrdinalIgnoreCase))
            return "玩家名不能使用保留名称 all、help、me、server";
        return null;
    }
}
