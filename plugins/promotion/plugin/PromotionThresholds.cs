using System;
using System.Collections.Generic;
using System.Linq;
using System.Data;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.DB; // IDbConnection 的 Query/QueryReader 扩展方法均在此命名空间

namespace TsWebPromotion
{
    /// <summary>
    /// 游玩时长晋升（第二类晋升依据）。
    ///
    /// 语义逐行照搬旧版 TsWeb/plugin/OnlineData.cs：
    ///   计时节拍   OnGameUpdate   ← :71-84（3600 tick = 1 分钟；先 UpdatePlayerDailyMin → EnsureHourlyRecord → CheckAutoPromotion）
    ///   晋升算法   CheckAutoPromotion ← :127-198
    ///   忽略组     IsInIgnoreGroup ← :203-227（**沿父组链**逐个比对，visited 防环，大小写不敏感）
    ///
    /// ★★ 本件**只读** player_daily_stat，绝不写入 ★★
    ///   旧版的 UpdatePlayerDailyMin（OnlineData.cs:229-261）在同一个 3600 tick 里对
    ///   player_daily_stat 每分钟 +1；新宿主里这件**事已经由 online-stats 插件的 DLL 做了**
    ///   （plugins/online-stats/plugin/OnlineStatsData.cs:22,127-153，同样的 3600 tick 节拍、
    ///   同样的 `daily_min = daily_min + 1`）。本件若再累加一次就是**双倍计时长**，
    ///   会让所有玩家的时长阈值提前一半触发。所以：
    ///     - 本文件对 player_daily_stat 只有一条 SELECT（见 QueryTotalMinutes）
    ///     - 不建表、不 UPSERT、不触碰 hourly_online_snapshot（那是 online-stats 的职责）
    ///   test/dll-content.test.mjs 里有对应的字节层断言（DLL 里不得出现 INSERT INTO player_daily_stat
    ///   与 `daily_min + 1`），test/promotion-source.test.mjs 里有源码层 grep 断言。
    ///
    /// ★ 与旧版的**一处必然差异（多服语义）**：旧版读的是**本服** TShock 数据库里的
    ///   player_daily_stat（单机单库）。新宿主是**多服**架构，每台游戏服各有自己的 TShock 库，
    ///   而 online-stats 也把分钟数记在各自服的库里。所以本件在三服上分别判定时，
    ///   用的是"该玩家在这台服上的累计时长"，不是"所有服之和"。
    ///   这是本架构下唯一可行的口径（本件不经宿主聚合，也不该去读宿主的数据），
    ///   交付报告里已如实列出。若将来需要"跨服总时长"，正确做法是在宿主侧聚合后下发，
    ///   而不是让本件去猜别的服的数据。
    /// </summary>
    public static class PromotionThresholds
    {
        /// <summary>60 tick/秒 → 3600 tick ≈ 1 分钟（旧版 OnlineData.cs:74）</summary>
        private const int TicksPerMinute = 3600;

        /// <summary>日志前缀（与 Promotion.LogPrefix 同值，独立常量免得两处引用互相牵制）</summary>
        public const string LogPrefix = "[Promotion]";

        private static long _tickCounter;
        private static bool _initialized;
        private static TerrariaPlugin? _plugin;

        /// <summary>
        /// 挂 GameUpdate 钩子并开始按分钟节拍检查时长晋升。
        /// 热重载（本仓 AGENTS.md：TsHost 反射加载后**直接调用 Initialize()**）下会重复调用，
        /// 因此这里先反注册旧实例的钩子再注册，保证"只挂一次且挂的是当前实例"。
        /// </summary>
        public static void Initialize(TerrariaPlugin plugin)
        {
            if (_initialized && _plugin != null)
            {
                try { ServerApi.Hooks.GameUpdate.Deregister(_plugin, OnGameUpdate); }
                catch (Exception ex) { TShock.Log.ConsoleWarn($"{LogPrefix} 反注册时长晋升钩子失败: {ex.Message}"); }
            }

            _initialized = true;
            _plugin = plugin;
            _tickCounter = 0;
            ServerApi.Hooks.GameUpdate.Register(_plugin, OnGameUpdate);
            TShock.Log.ConsoleInfo($"{LogPrefix} 游玩时长晋升已启动（每 3600 tick 检查一次；只读 player_daily_stat，不累加时长）");
        }

        public static void Dispose()
        {
            if (!_initialized) return;
            try
            {
                if (_plugin != null) ServerApi.Hooks.GameUpdate.Deregister(_plugin, OnGameUpdate);
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"{LogPrefix} 注销时长晋升钩子失败: {ex.Message}");
            }
            _tickCounter = 0;
            _initialized = false;
            _plugin = null;
            TShock.Log.ConsoleInfo($"{LogPrefix} 游玩时长晋升已停止");
        }

        /// <summary>
        /// 计时节拍：旧版 OnlineData.cs:71-84 里同一个 3600 tick 分支做了三件事
        /// （UpdatePlayerDailyMin → EnsureHourlyRecord → CheckAutoPromotion），
        /// 本件**只保留第三件**：前两件是 online-stats 插件的职责（重复做会让时长翻倍、快照被两方覆写）。
        /// </summary>
        private static void OnGameUpdate(EventArgs args)
        {
            _tickCounter++;
            if (_tickCounter % TicksPerMinute == 0)
            {
                CheckAutoPromotion();
            }
        }

        /// <summary>
        /// 检查所有在线玩家，根据配置的游玩时长阈值自动晋升。
        /// 逐行照搬旧版 OnlineData.cs:127-198：
        ///   1. 阈值列表为空/为 null → 直接返回
        ///   2. 过滤 Minutes > 0 且 TargetGroup 非空，按 Minutes **降序**；结果为空 → 返回
        ///   3. 逐个在线玩家：非空、Active、IsLoggedIn、Account、Group 都要有，否则跳过
        ///   4. 当前组命中忽略组（**沿父组链**）→ 跳过
        ///   5. 查总时长（SELECT SUM(daily_min)），查询抛异常 → 记 warn 并 continue（不影响其他玩家）
        ///   6. 从高到低匹配，第一个 totalMin >= Minutes 的阈值 → TryPromote，然后 **break**
        ///      （每个玩家每轮**最多晋升一次**，只取最高匹配档）
        /// </summary>
        internal static void CheckAutoPromotion()
        {
            try
            {
                var config = PromotionConfigStore.Current.Config;

                // 1. 旧版 OnlineData.cs:133-134
                var thresholds = config.PlaytimeThresholds;
                if (thresholds == null || thresholds.Count == 0)
                    return;

                // 2. 旧版 OnlineData.cs:137-143：按分钟数从大到小排序（优先匹配高门槛）
                var sortedThresholds = thresholds
                    .Where(t => t != null && t.Minutes > 0 && !string.IsNullOrEmpty(t.TargetGroup))
                    .OrderByDescending(t => t.Minutes)
                    .ToList();

                if (sortedThresholds.Count == 0)
                    return;

                foreach (var player in TShock.Players)
                {
                    // 3. 旧版 OnlineData.cs:147-151
                    if (player == null || !player.Active || !player.IsLoggedIn)
                        continue;

                    if (player.Account == null || player.Group == null)
                        continue;

                    // 4. 旧版 OnlineData.cs:154-155：检查是否在忽略组中（含父组链）
                    if (IsInIgnoreGroup(player.Group, config))
                        continue;

                    // 5. 旧版 OnlineData.cs:158-173：查询总游玩分钟数；失败只跳过这一个玩家
                    int totalMin;
                    try
                    {
                        totalMin = QueryTotalMinutes(player.Name);
                    }
                    catch (Exception ex)
                    {
                        TShock.Log.ConsoleWarn($"{LogPrefix} 查询玩家 {player.Name} 游玩时长失败: {ex.Message}");
                        continue;
                    }

                    // 6. 旧版 OnlineData.cs:176-191：从高到低匹配阈值，取第一个达标的
                    foreach (var threshold in sortedThresholds)
                    {
                        if (totalMin < threshold.Minutes)
                            continue;

                        // 旧版用整数除法折算小时数（3000 分钟 → "50 小时"），照搬
                        Promotion.TryPromote(
                            player.Account,
                            threshold.TargetGroup,
                            threshold.Mode,
                            player,
                            $"游玩时长达到 {threshold.Minutes / 60} 小时");

                        // 只要匹配到一个阈值（无论晋升成功还是被跳过）就处理下一位玩家
                        break;
                    }
                }
            }
            catch (Exception ex)
            {
                // 旧版 OnlineData.cs:194-197
                TShock.Log.ConsoleError($"{LogPrefix} CheckAutoPromotion error: {ex.Message}");
            }
        }

        /// <summary>
        /// 读玩家累计游玩分钟数。**本件对 player_daily_stat 的唯一一次访问，且是只读 SELECT**。
        /// 逐字照搬旧版 OnlineData.cs:161-167 的查询与参数（参数是 player.Name，即 daily_min 行的 uid）。
        /// 调用方负责捕获异常（旧版在调用点 try/catch 并 continue）。
        /// </summary>
        internal static int QueryTotalMinutes(string playerName)
        {
            using var reader = TShock.DB.QueryReader(
                "SELECT COALESCE(SUM(daily_min), 0) AS total FROM player_daily_stat WHERE uid = @0",
                playerName);
            if (reader.Read())
                return Convert.ToInt32(reader.Get<long>("total"));
            return 0;
        }

        /// <summary>
        /// 当前组是否命中忽略组列表：先比自身，再**沿父组链**逐个比对（大小写不敏感），visited 防环。
        /// 照搬旧版 OnlineData.cs:203-227 的 IsInIgnoreGroup。
        /// 注意与 Promotion.TryPromote 第 3 步（只比当前组名）**故意重叠**，两处口径都是旧版原样。
        /// </summary>
        internal static bool IsInIgnoreGroup(Group? group, PromotionConfig config)
        {
            if (group == null || config.IgnoreGroups == null)
                return false;

            foreach (var ignore in config.IgnoreGroups)
            {
                if (string.Equals(group.Name, ignore, StringComparison.OrdinalIgnoreCase))
                    return true;

                // 旧版还额外从这里开始沿父组链再走一遍（连同自身一起比，所以上面那行其实是冗余的，
                // 但**照搬不改**：去掉它不改变结果，留着能防止将来有人只改一处）
                var current = group;
                var visited = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                while (current != null)
                {
                    if (!visited.Add(current.Name))
                        break; // 成环：立即退出
                    if (string.Equals(current.Name, ignore, StringComparison.OrdinalIgnoreCase))
                        return true;
                    current = current.Parent;
                }
            }

            return false;
        }
    }
}
