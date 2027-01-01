using System;
using System.Linq;
using TShockAPI;

namespace TsWebStatusPanel
{
    /// <summary>
    /// /st 与 /statustext 命令（玩家自行开关/切换面板）。
    ///
    /// **逐字照搬**旧版 TsWeb/plugin/StatusPanel.cs:385-434（提示文案一字不改），包括：
    ///   /st                       → 「可用面板：A、B。当前：default。用法：/st on|off|&lt;面板名&gt;」
    ///   /st on | /st show         → 「已开启状态面板显示」
    ///   /st off | /st hide        → 「已关闭状态面板显示」
    ///   /st &lt;面板名&gt;             → 「已切换到面板：X」；不存在则「面板「X」不存在。可用面板：…。用法：…」
    ///
    /// 权限：旧版注册为 `new Command("", StatusPanel.ToggleCommand, "statustext", "st")`
    /// （TsWeb/plugin/Main.cs:176-177），也就是**所有玩家都能用**。
    /// TShock 对空权限串的处理是 `Group.HasPermission("")` → true（参考源码 TShockAPI/Group.cs:211
    /// `if (String.IsNullOrEmpty(permission) || …) return true;`），所以空串 = 人人可用，而不是"没人可用"。
    /// 本件改用 TShock 的"无权限"重载 `new Command(handler, names)`（参考源码 TShockAPI/Commands.cs:136-149，
    /// Permissions 为空列表 → CanRun 直接 true），语义与旧版完全一致，但不依赖"空串即通过"这个隐式约定。
    ///
    /// 开关状态的存储位置与重启后是否保留（照旧版 = **不保留**）：
    ///   - 开关（_isVisible）、当前面板名（_playerPanel）都在**进程内存**里，按玩家下标存数组；
    ///   - 不写任何文件、不进数据库，服务器重启或插件重载后回到默认：**显示开启 + default 面板**；
    ///   - 玩家自己 /st 的选择是"这一次上线的会话状态"，换服/重连都会回到默认（旧版即如此）。
    ///   连带上线时会重置（OnServerJoin 里 默认开 + default 面板），所以"重启后是否保留"对玩家而言等价于"重登即回到默认"。
    /// </summary>
    public static class StatusPanelCommands
    {
        /// <summary>命令处理器（/st 与 /statustext 共用）</summary>
        public static void Toggle(CommandArgs args)
        {
            var player = args.Player;
            if (player == null) return;
            var idx = player.Index;

            // /st：查看所有面板 + 当前选中
            if (args.Parameters.Count == 0)
            {
                var current = StatusPanelRenderer.GetPlayerPanel(idx);
                var names = string.Join("、", StatusPanelRenderer.PanelNames());
                player.SendInfoMessage($"可用面板：{names}。当前：{current}。用法：/st on|off|<面板名>");
                return;
            }

            var arg = args.Parameters[0];

            // /st on|show：开启面板
            if (arg.Equals("on", StringComparison.OrdinalIgnoreCase) || arg.Equals("show", StringComparison.OrdinalIgnoreCase))
            {
                if (!StatusPanelRenderer.IsVisible(idx))
                    StatusPanelRenderer.SetVisible(idx, true, player);
                player.SendSuccessMessage("已开启状态面板显示");
                return;
            }

            // /st off|hide：关闭面板（**并清屏**：SetVisible 内部补发空文本）
            if (arg.Equals("off", StringComparison.OrdinalIgnoreCase) || arg.Equals("hide", StringComparison.OrdinalIgnoreCase))
            {
                if (StatusPanelRenderer.IsVisible(idx))
                    StatusPanelRenderer.SetVisible(idx, false, player);
                player.SendSuccessMessage("已关闭状态面板显示");
                return;
            }

            // /st <面板名>：切换面板（忽略大小写匹配，仅内存态）
            if (StatusPanelRenderer.TrySwitchPanel(idx, arg))
            {
                player.SendSuccessMessage($"已切换到面板：{StatusPanelRenderer.GetPlayerPanel(idx)}");
            }
            else
            {
                player.SendInfoMessage(
                    $"面板「{arg}」不存在。可用面板：{string.Join("、", StatusPanelRenderer.PanelNames())}。用法：/st on|off|<面板名>");
            }
        }

        /// <summary>命令名（注册与反注册共用同一份清单）</summary>
        public static readonly string[] Names = { "statustext", "st" };

        /// <summary>
        /// 是否是本插件注册的命令（用于热重载时"先摘再注册"）。
        ///
        /// 判据 = 命令名命中 **且** 处理器的声明类型命名空间是本件的命名空间。
        /// 加上命名空间判断的原因：热重载会换一个 Assembly 实例，此时静态状态是新的，
        /// 光看名字无法区分"我上一次注册的那个"与"别的插件也叫 /st 的命令"；
        /// 而命名空间是元数据里的字符串，跨 Assembly 实例依然相同 —— 既能摘掉自己上一次注册的，
        /// 又不会误删别的插件的同名命令。
        /// </summary>
        public static bool IsOwnCommand(Command command)
        {
            try
            {
                var names = command.Names ?? new System.Collections.Generic.List<string>();
                if (!names.Any(n => Names.Any(own => own.Equals(n, StringComparison.OrdinalIgnoreCase))))
                    return false;

                var declaring = command.CommandDelegate?.Method?.DeclaringType;
                return declaring != null && declaring.Namespace == typeof(StatusPanelCommands).Namespace;
            }
            catch (Exception ex)
            {
                PanelLog.Debug($"判断命令归属失败（按「非本件命令」处理）：{ex.Message}");
                return false;
            }
        }
    }
}
