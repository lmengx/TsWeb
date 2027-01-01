using System;
using System.Collections.Generic;
using TShockAPI;
using TShockAPI.DB;

namespace TsWebPromotion
{
    /// <summary>
    /// 权限提升的**核心判定与动作**（两种依据共用：QQ 绑定登录识别、游玩时长达标）。
    ///
    /// 全部语义逐行照搬旧版：
    ///   TryPromote            ← 旧版 TsWeb/plugin/PromotionConfig.cs:244-307
    ///   IsGroupAtOrAbove      ← 旧版 TsWeb/plugin/PromotionConfig.cs:309-326
    ///   ParseMode             ← 旧版 TsWeb/plugin/PromotionConfig.cs:328-333
    ///   TryPromoteOnLogin     ← 旧版 TsWeb/plugin/QQ.cs:172-195（触发点见 AccountSync.cs:279-293）
    ///
    /// 判定顺序（**不许调整**，两边共用同一入口所以顺序一致性只在这一处保证）：
    ///   1. account == null || targetGroupName 为空 → false
    ///   2. 目标组不存在 → false（旧版这里**故意不记日志**，保持）
    ///   3. 当前组名命中 ignoreGroups（序数忽略大小写，**只比当前组名、不查父链**）→ false
    ///   4. mode 为 auto（忽略大小写）且当前组沿父组链已达目标组 → false
    ///   5. TShock.UserAccounts.SetUserGroup(account, targetGroupName)
    ///   6. 玩家非空、已登录、且正是同一账号 → 发"恭喜！…"成功提示
    ///   7. 异常 → false
    ///
    /// 第 3 步与 PromotionThresholds.IsInIgnoreGroup（查父链）**故意重叠**：这是旧版原样
    /// （旧版 PromotionConfig.cs:262-273 只比当前组名，OnlineData.cs:203-227 才查父链）。
    /// 重叠的影响是"保护更严"：时长晋升在进入 TryPromote 之前就会把父链命中者挡掉，
    /// 而 QQ 绑定晋升没有前置检查，靠第 3 步只挡"当前组就是忽略组"这一种。
    /// 本件**照搬不做收敛**（不把第 3 步改成查父链，也不删时长晋升的前置检查）。
    ///
    /// 日志口径（相对旧版的差异，交付报告里已说明）：旧版把晋升成功/失败的日志**注释掉了**
    /// （PromotionConfig.cs:258、269、281-282、291-292、303-304），本件**保留一条成功 info**
    /// （运维需要知道"谁被改组了"），其余仍保持静默——特别是"目标组不存在"这条，旧版有意不记，继续不记。
    ///
    /// 本类不引用 QqBind.dll：绑定关系只从 PromotionBindings（只读快照文件）来。
    /// </summary>
    public static class Promotion
    {
        /// <summary>日志前缀（本件自己的，不要写成 TSWeb/QqPromotion）</summary>
        public const string LogPrefix = "[Promotion]";

        /// <summary>QQ 绑定登录识别的晋升原因文案（旧版 QQ.cs:194 的 8 个字，一字不改）</summary>
        public const string QqBindLoginReason = "QQ绑定登录识别";

        /// <summary>
        /// 解析晋升模式：mode == "auto"（忽略大小写）→ Auto，否则 Force。
        /// 照搬旧版 PromotionConfig.cs:328-333（任何非 auto 值都是强制）。
        /// </summary>
        public static PromotionMode ParseMode(string? mode)
        {
            return string.Equals(mode, "auto", StringComparison.OrdinalIgnoreCase)
                ? PromotionMode.Auto
                : PromotionMode.Force;
        }

        /// <summary>是否按 auto 语义解析（与 ParseMode 同一判据，供调用方做分支时读得更清楚）</summary>
        public static bool IsAutoMode(string? mode)
        {
            return string.Equals(mode, "auto", StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>
        /// 玩家登录时识别一次：该账号在**绑定快照**里有 QQ（快照由 qq-bind 落盘，见 PromotionBindings）
        /// 且 qqBind.Enabled → 按配置晋升。触发点是 PlayerHooks.PlayerPostLogin
        /// （旧版经 AccountSync.cs:279-293 调用；本件在 PromotionPlugin 里自行注册钩子）。
        /// </summary>
        public static void TryPromoteOnLogin(TSPlayer? player)
        {
            // 旧版 QQ.cs:178：玩家非空、已登录、有 Account，三者缺一即返回
            if (player == null || !player.IsLoggedIn || player.Account == null) return;

            var account = player.Account;

            // 旧版 QQ.cs:183：快照里没有该账号的绑定 → 跳过（未绑定玩家不受任何影响）
            if (!PromotionBindings.IsBound(account.Name)) return;

            var cfg = PromotionConfigStore.Current.Config;
            var qq = cfg.QqBind;
            // 旧版 QQ.cs:185-186：未启用不打扰
            if (qq == null || !qq.Enabled) return;

            // 旧版 QQ.cs:189-194：reason 就是这 8 个字
            TryPromote(account, qq.TargetGroup, qq.Mode, player, QqBindLoginReason);
        }

        /// <summary>
        /// 晋升（等价旧版 PromotionManager.TryPromote，逐行照搬）。幂等：
        /// auto 模式沿父组链检查，已达目标组或命中忽略组都会自动跳过。
        /// </summary>
        /// <param name="account">目标账号</param>
        /// <param name="targetGroupName">目标组名</param>
        /// <param name="mode">"auto" = 父组链判断；其它任何值一律按 force 直接改组</param>
        /// <param name="player">登录中的玩家（用于发送成功提示；可为空）</param>
        /// <param name="reason">成功提示与日志里的原因文案</param>
        /// <returns>是否真的执行了改组</returns>
        public static bool TryPromote(
            UserAccount? account,
            string? targetGroupName,
            string? mode,
            TSPlayer? player = null,
            string reason = "")
        {
            // 1. 旧版 PromotionConfig.cs:251-252
            if (account == null || string.IsNullOrEmpty(targetGroupName))
                return false;

            // 目标组名两侧空白不构成"有效组名"：旧版没 trim（组名里本来不会有空白），
            // 但宿主侧可能从表单带进空白，这里 trim 一次以免 GroupExists 永远为假
            var target = targetGroupName!.Trim();
            if (target.Length == 0) return false;

            try
            {
                // 2. 旧版 PromotionConfig.cs:256-260：目标组不存在 → false，**故意不记日志**
                if (!TShock.Groups.GroupExists(target))
                    return false;

                // 忽略组名单取"当前这一份配置"的引用（配置是整体替换的，这里读到的一定自洽）
                var ignoreGroups = PromotionConfigStore.Current.Config.IgnoreGroups ?? new List<string>();

                var currentGroup = TShock.Groups.GetGroupByName(account.Group);

                // 3. 旧版 PromotionConfig.cs:262-273：**只比当前组名**（不查父链；父链检查在
                //    PromotionThresholds.IsInIgnoreGroup 里，两处重叠是旧版原样）
                if (currentGroup != null)
                {
                    foreach (var ignore in ignoreGroups)
                    {
                        if (string.Equals(currentGroup.Name, ignore, StringComparison.OrdinalIgnoreCase))
                            return false;
                    }
                }

                // 4. 旧版 PromotionConfig.cs:275-286：auto 模式且已达目标组 → 跳过
                if (IsAutoMode(mode) && currentGroup != null && IsGroupAtOrAbove(currentGroup, target))
                    return false;

                // 5. 旧版 PromotionConfig.cs:290：改组
                TShock.UserAccounts.SetUserGroup(account, target);

                // 6. 旧版 PromotionConfig.cs:294-297：正是这个在线玩家才发提示
                if (player != null && player.IsLoggedIn && player.Account?.ID == account.ID)
                {
                    player.SendSuccessMessage($"恭喜！{reason}，已自动晋升为 {target}！");
                }

                // 旧版此处日志是注释掉的（PromotionConfig.cs:291-292）；本件保留一条 info，理由见类注释
                TShock.Log.ConsoleInfo($"{LogPrefix} 晋升成功: {account.Name} → {target}（{reason}）");
                return true;
            }
            catch (Exception)
            {
                // 7. 旧版 PromotionConfig.cs:301-306：异常 → false，且日志同样是注释掉的
                return false;
            }
        }

        /// <summary>
        /// 当前组是否已是目标组、或沿父组链向上能到达目标组。
        /// visited 集合防止配置错误造成父组成环时死循环；**成环且链上没有目标组 → false**
        /// （不是"到达"，于是 auto 模式会改组）。照搬旧版 PromotionConfig.cs:309-326。
        /// </summary>
        public static bool IsGroupAtOrAbove(Group? group, string targetGroupName)
        {
            var visited = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var current = group;

            while (current != null)
            {
                if (!visited.Add(current.Name))
                    break; // 成环：立即退出（不是"到达目标组"）

                if (string.Equals(current.Name, targetGroupName, StringComparison.OrdinalIgnoreCase))
                    return true;

                current = current.Parent;
            }

            return false;
        }
    }
}
