using System;
using System.Collections.Generic;
using System.Globalization;
using Rests;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.DB; // IDbConnection 的 Query/QueryReader 扩展方法 + QueryResult 均在此命名空间

namespace TsWebOnlineStats
{
    /// <summary>
    /// 在线统计数据模块（在 TShock 进程内运行，读权威状态并落库）。
    ///
    /// 时长与排行榜保持原有已登录玩家、3600 Tick 一分钟的规则。
    /// 逐时在线人数另按真实时间采样，见 HourlySnapshots。旧小时表只读。
    /// </summary>
    public static class OnlineStatsData
    {
        private const int TicksPerMinute = 3600;
        private static readonly HourlySnapshots Hourly = new();
        private static long _tickCounter;
        private static bool _initialized;
        private static TerrariaPlugin? _plugin;

        public static void Initialize(TerrariaPlugin plugin)
        {
            if (_initialized) return;
            _initialized = true;
            _plugin = plugin;
            _tickCounter = 0;

            CreateTables();
            Hourly.Initialize();
            ServerApi.Hooks.GameUpdate.Register(_plugin, OnGameUpdate);
            Terraria.Main.OnTickForThirdPartySoftwareOnly += SampleIdleHour;
            TShock.Log.ConsoleInfo("[OnlineStats] 在线统计已启动（累计登录时长，每 10 秒采样小时峰值）");
        }

        public static void Dispose()
        {
            if (!_initialized) return;
            try { ServerApi.Hooks.GameUpdate.Deregister(_plugin, OnGameUpdate); } catch { /* 已反注册 */ }
            _tickCounter = 0;
            Terraria.Main.OnTickForThirdPartySoftwareOnly -= SampleIdleHour;
            Hourly.Stop();
            _initialized = false;
            _plugin = null;
            TShock.Log.ConsoleInfo("[OnlineStats] 在线统计已停止");
        }

        // ═══════════════ 建表 ═══════════════

        private static void CreateTables()
        {
            // uid/date 用 VARCHAR：MySQL 的 TEXT 列不能直接作主键/索引（需前缀长度），
            // VARCHAR 在 SQLite/MySQL 均可用，且现有库已存在表时本语句为 no-op，不破坏存量。
            TShock.DB.Query(@"
                CREATE TABLE IF NOT EXISTS player_daily_stat (
                    uid VARCHAR(64) NOT NULL,
                    date VARCHAR(10) NOT NULL,
                    daily_min INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY (uid, date)
                );
            ");
            SqlCompat.CreateIndexIfNotExists("idx_pds_uid", "player_daily_stat", "uid");
            SqlCompat.CreateIndexIfNotExists("idx_pds_date", "player_daily_stat", "date");

            // online_names 用 VARCHAR(2048)：MySQL 8.0.13 之前 TEXT 列不允许 DEFAULT，
            // VARCHAR 两库通用且无需前缀长度即可建索引。
            TShock.DB.Query(@"
                CREATE TABLE IF NOT EXISTS hourly_online_snapshot (
                    hour_ts INTEGER PRIMARY KEY,
                    online_names VARCHAR(2048) NOT NULL DEFAULT ''
                );
            ");
            SqlCompat.CreateIndexIfNotExists("idx_hour_ts", "hourly_online_snapshot", "hour_ts");

            TShock.Log.ConsoleInfo("[OnlineStats] 在线统计表已创建/确认");
        }

        /// <summary>当前小时时间戳：YYYYMMDDHH（如 2026092714）</summary>
        public static int CurrentHourTs()
        {
            var now = DateTime.Now;
            return now.Year * 1000000 + now.Month * 10000 + now.Day * 100 + now.Hour;
        }

        // ═══════════════ 周期采样 ═══════════════

        // TShock 空服暂停时不触发 GameUpdate。两个回调共用采样节拍，只有原回调累计时长。
        private static void SampleIdleHour()
        {
            if (!Terraria.Main.gameMenu && Terraria.Main.ActiveWorldFileData != null)
                Hourly.SampleIfDue(Environment.TickCount64);
        }

        private static void OnGameUpdate(EventArgs args)
        {
            _tickCounter++;
            if (_tickCounter % TicksPerMinute == 0)
                UpdatePlayerDailyMin();
            Hourly.SampleIfDue(Environment.TickCount64);
        }

        /// <summary>取当前"已登录且活跃"的玩家名列表（权威在线判定）。</summary>
        private static List<string> ActiveLoggedInNames()
        {
            var names = new List<string>();
            foreach (var player in TShock.Players)
            {
                if (player != null && player.Active && player.IsLoggedIn)
                    names.Add(player.Name);
            }
            return names;
        }

        /// <summary>
        /// 逐玩家逐天累计在线分钟（每分钟对所有在线玩家 daily_min + 1）。
        /// 这是"累计游玩时长/排行榜/玩家日历"的数据源，精度到分钟且落库可 SQL 聚合。
        /// </summary>
        private static void UpdatePlayerDailyMin()
        {
            try
            {
                string today = DateTime.Now.ToString("yyyy-MM-dd");
                var activePlayers = ActiveLoggedInNames();
                if (activePlayers.Count == 0) return;

                foreach (var name in activePlayers)
                {
                    TShock.DB.Query(
                        "INSERT INTO player_daily_stat (uid, date, daily_min) VALUES (@0, @1, 1) " +
                        SqlCompat.UpsertClause(
                            "uid, date",
                            "daily_min = daily_min + 1",
                            "daily_min = daily_min + 1"),
                        name, today);
                }
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[OnlineStats] UpdatePlayerDailyMin error: {ex.Message}");
            }
        }

        /// <summary>
        /// GET /data/online/hourly?date=yyyy-MM-dd
        /// 返回该日已采样的小时峰值名单、最新名单和登录活动。无记录的小时不填零。
        /// </summary>
        public static object GetHourlyOnline(RestRequestArgs args)
        {
            try
            {
                string? date = Param(args, "date");
                if (string.IsNullOrEmpty(date))
                    return new RestObject("400") { { "error", "date parameter is required (yyyy-MM-dd)" } };

                if (!DateTime.TryParseExact(date, "yyyy-MM-dd", null,
                    DateTimeStyles.None, out var parsedDate))
                    return new RestObject("400") { { "error", "Invalid date format, use yyyy-MM-dd" } };

                int startTs = parsedDate.Year * 1000000 + parsedDate.Month * 10000 + parsedDate.Day * 100;
                int endTs = startTs + 23;

                return new RestObject
                {
                    { "date", date },
                    { "server_hour_ts", CurrentHourTs() },
                    { "hours", Hourly.Read(startTs, endTs) }
                };
            }
            catch (Exception ex)
            {
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        /// <summary>
        /// GET /data/online/ranking?mode=today|24h|7d|30d|all
        /// 返回 player_daily_stat 累计时长排行（取前 100）：{ mode, since, ranking: [{ uid, total_min }] }
        /// </summary>
        public static object GetRanking(RestRequestArgs args)
        {
            try
            {
                string mode = Param(args, "mode") ?? "today";
                if (string.IsNullOrEmpty(mode)) mode = "today";

                string today = DateTime.Now.ToString("yyyy-MM-dd");
                string since;
                switch (mode)
                {
                    case "today":
                        since = today;
                        break;
                    case "24h":
                        since = DateTime.Now.AddDays(-1).ToString("yyyy-MM-dd");
                        break;
                    case "7d":
                        since = DateTime.Now.AddDays(-7).ToString("yyyy-MM-dd");
                        break;
                    case "30d":
                        since = DateTime.Now.AddDays(-30).ToString("yyyy-MM-dd");
                        break;
                    case "all":
                        since = "2000-01-01";
                        break;
                    default:
                        since = today;
                        mode = "today";
                        break;
                }

                var ranking = new List<Dictionary<string, object>>();
                using (var reader = TShock.DB.QueryReader(
                    "SELECT uid, SUM(daily_min) AS total_min FROM player_daily_stat " +
                    "WHERE date >= @0 GROUP BY uid ORDER BY total_min DESC LIMIT 100",
                    since))
                {
                    while (reader.Read())
                    {
                        string uid = reader.Get<string>("uid");
                        long totalMin = 0;
                        try { totalMin = Convert.ToInt64(reader.Get<long>("total_min")); } catch { }

                        ranking.Add(new Dictionary<string, object>
                        {
                            { "uid", uid },
                            { "total_min", totalMin }
                        });
                    }
                }

                return new RestObject
                {
                    { "mode", mode },
                    { "since", since },
                    { "ranking", ranking }
                };
            }
            catch (Exception ex)
            {
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        /// <summary>
        /// GET /data/online/player?name=&amp;year=
        /// 返回某玩家某年每日在线分钟（日历）：{ player, year, days: [{ date, daily_min }], total_min }
        /// </summary>
        public static object GetPlayerCalendar(RestRequestArgs args)
        {
            try
            {
                string? name = Param(args, "name");
                if (string.IsNullOrEmpty(name))
                    return new RestObject("400") { { "error", "name parameter is required" } };

                int year = GetOptionalIntParam(args, "year", DateTime.Now.Year);

                string since = $"{year}-01-01";
                string until = $"{year}-12-31";

                var days = new List<Dictionary<string, object>>();
                long totalMin = 0;

                using (var reader = TShock.DB.QueryReader(
                    "SELECT date, daily_min FROM player_daily_stat " +
                    "WHERE uid = @0 AND date >= @1 AND date <= @2 ORDER BY date",
                    name, since, until))
                {
                    while (reader.Read())
                    {
                        string date = reader.Get<string>("date");
                        int dailyMin = 0;
                        try { dailyMin = reader.Get<int>("daily_min"); } catch { }

                        totalMin += dailyMin;
                        days.Add(new Dictionary<string, object>
                        {
                            { "date", date },
                            { "daily_min", dailyMin }
                        });
                    }
                }

                return new RestObject
                {
                    { "player", name },
                    { "year", year },
                    { "days", days },
                    { "total_min", totalMin }
                };
            }
            catch (Exception ex)
            {
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        /// <summary>
        /// GET /data/online/ranking/stats?type=online|deaths|fishing&amp;page=&amp;pageSize=
        /// 通用排行榜：在线时长（player_daily_stat）/ PVE 死亡数 / 钓鱼任务数（tsCharacter）
        /// 过滤值为 0 的记录，支持分页，返回 total 总数：
        /// { type, page, pageSize, total, ranking: [{ name, value, unit }] }
        /// </summary>
        public static object GetRankingStats(RestRequestArgs args)
        {
            try
            {
                string type = (Param(args, "type") ?? "online").ToLowerInvariant();

                int page = GetOptionalIntParam(args, "page", 1);
                int pageSize = GetOptionalIntParam(args, "pageSize", 10);
                if (page < 1) page = 1;
                if (pageSize < 1) pageSize = 1;
                if (pageSize > 1000) pageSize = 1000;

                int offset = (page - 1) * pageSize;
                var ranking = new List<Dictionary<string, object>>();
                int total = 0;

                if (type == "online")
                {
                    using (var cntReader = TShock.DB.QueryReader(
                        "SELECT COUNT(*) AS cnt FROM (SELECT uid FROM player_daily_stat " +
                        "GROUP BY uid HAVING SUM(daily_min) > 0) sub"))
                    {
                        if (cntReader.Read()) total = cntReader.Get<int>("cnt");
                    }

                    using (var reader = TShock.DB.QueryReader(
                        "SELECT uid, SUM(daily_min) AS total_min FROM player_daily_stat " +
                        "GROUP BY uid HAVING total_min > 0 ORDER BY total_min DESC LIMIT @0 OFFSET @1",
                        pageSize, offset))
                    {
                        while (reader.Read())
                        {
                            string uid = reader.Get<string>("uid");
                            long totalMin = 0;
                            try { totalMin = Convert.ToInt64(reader.Get<long>("total_min")); } catch { }
                            ranking.Add(new Dictionary<string, object>
                            {
                                { "name", uid },
                                { "value", totalMin },
                                { "unit", "min" }
                            });
                        }
                    }
                }
                else if (type == "deaths")
                {
                    using (var cntReader = TShock.DB.QueryReader(
                        "SELECT COUNT(*) AS cnt FROM " + TsWeb.Identity.DimensionAccountDirectory.Characters + " c " +
                        "JOIN " + TsWeb.Identity.DimensionAccountDirectory.Users + " u ON c.Account = u.ID WHERE c.deathsPVE > 0"))
                    {
                        if (cntReader.Read()) total = cntReader.Get<int>("cnt");
                    }

                    using (var reader = TShock.DB.QueryReader(
                        "SELECT u.Username, c.deathsPVE FROM " + TsWeb.Identity.DimensionAccountDirectory.Characters + " c " +
                        "JOIN " + TsWeb.Identity.DimensionAccountDirectory.Users + " u ON c.Account = u.ID " +
                        "WHERE c.deathsPVE > 0 ORDER BY c.deathsPVE DESC LIMIT @0 OFFSET @1",
                        pageSize, offset))
                    {
                        while (reader.Read())
                        {
                            string name = reader.Get<string>("Username");
                            int deaths = 0;
                            try { deaths = reader.Get<int>("deathsPVE"); } catch { }
                            ranking.Add(new Dictionary<string, object>
                            {
                                { "name", name },
                                { "value", deaths },
                                { "unit", "次" }
                            });
                        }
                    }
                }
                else if (type == "fishing")
                {
                    using (var cntReader = TShock.DB.QueryReader(
                        "SELECT COUNT(*) AS cnt FROM " + TsWeb.Identity.DimensionAccountDirectory.Characters + " c " +
                        "JOIN " + TsWeb.Identity.DimensionAccountDirectory.Users + " u ON c.Account = u.ID WHERE c.questsCompleted > 0"))
                    {
                        if (cntReader.Read()) total = cntReader.Get<int>("cnt");
                    }

                    using (var reader = TShock.DB.QueryReader(
                        "SELECT u.Username, c.questsCompleted FROM " + TsWeb.Identity.DimensionAccountDirectory.Characters + " c " +
                        "JOIN " + TsWeb.Identity.DimensionAccountDirectory.Users + " u ON c.Account = u.ID " +
                        "WHERE c.questsCompleted > 0 ORDER BY c.questsCompleted DESC LIMIT @0 OFFSET @1",
                        pageSize, offset))
                    {
                        while (reader.Read())
                        {
                            string name = reader.Get<string>("Username");
                            int quests = 0;
                            try { quests = reader.Get<int>("questsCompleted"); } catch { }
                            ranking.Add(new Dictionary<string, object>
                            {
                                { "name", name },
                                { "value", quests },
                                { "unit", "个" }
                            });
                        }
                    }
                }
                else
                {
                    return new RestObject("400") { { "error", $"Unknown type: {type}" } };
                }

                return new RestObject
                {
                    { "type", type },
                    { "page", page },
                    { "pageSize", pageSize },
                    { "total", total },
                    { "ranking", ranking }
                };
            }
            catch (Exception ex)
            {
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        /// <summary>
        /// GET /data/online/all-stat
        /// 返回 player_daily_stat 全量累计时长 { stats: { 玩家名: 分钟 } }
        /// 供后端多服游玩时长聚合器定时拉取（历史全量累计，非逐时快照）。
        /// </summary>
        public static object GetAllStat(RestRequestArgs args)
        {
            try
            {
                var stats = new Dictionary<string, long>();
                using (var reader = TShock.DB.QueryReader(
                    "SELECT uid, SUM(daily_min) AS total_min FROM player_daily_stat GROUP BY uid"))
                {
                    while (reader.Read())
                    {
                        string uid = reader.Get<string>("uid");
                        if (string.IsNullOrEmpty(uid)) continue;
                        long totalMin = 0;
                        try { totalMin = Convert.ToInt64(reader.Get<long>("total_min")); } catch { }
                        stats[uid] = totalMin;
                    }
                }

                return new RestObject
                {
                    { "stats", stats }
                };
            }
            catch (Exception ex)
            {
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        // ═══════════════ 参数工具 ═══════════════

        /// <summary>从 query/form 参数安全取值（缺省返回 null，不抛 KeyNotFoundException）。</summary>
        internal static string? Param(RestRequestArgs args, string key)
        {
            try { return args.Parameters[key]; }
            catch { return null; }
        }

        /// <summary>安全获取可选整型参数，缺失或解析失败返回默认值。</summary>
        private static int GetOptionalIntParam(RestRequestArgs args, string key, int defaultValue)
        {
            var val = Param(args, key);
            return int.TryParse(val, out int result) ? result : defaultValue;
        }
    }
}
