namespace TShockData;

// 只生成公屏文案。私聊、日志和断开连接提示保留阈值等诊断信息。
internal static class BroadcastText
{
    internal static string Player(string name) => $"玩家“{name}”";

    internal static string Item(string tag, bool excess, string? operation = null)
    {
        var verb = operation switch
        {
            "阻止丢出违禁物品" => "尝试丢出",
            "阻止存入箱子违禁物品" => "尝试将",
            _ => "持有"
        };
        string chest = operation == "阻止存入箱子违禁物品" ? "存入箱子" : "";
        return verb + (excess ? "" : "违禁品") + tag + chest +
            (excess ? "，超过当前阶段合理值" : "");
    }

    internal static string Tag(int id, long stack) =>
        $"[i:{id}]" + (stack > 0 ? $"×{stack}" : "");

    internal static string Projectile(string name, bool damage) =>
        damage ? $"发射「{name}」，弹幕伤害异常" : $"发射受限弹幕「{name}」";
}
