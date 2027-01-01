using System;
using System.Collections.Generic;
using System.Globalization;
using Newtonsoft.Json;
using TShockAPI;
using TShockAPI.DB;

namespace TsWebTaskScheduler
{
    /// <summary>
    /// 执行记录落库（表 <c>task_execution_logs</c>）。
    ///
    /// ★ 表名与列结构**逐字沿用旧版**（旧版 TaskScheduler.cs:542-558），
    ///   目的是让"旧版跑过的历史执行记录在新插件里继续可见"——
    ///   CREATE TABLE IF NOT EXISTS 在存量库上是 no-op，旧表与其数据原样保留（迁移成本为 0）。
    ///   新增的逐命令 status/statusText/errorKind 三个字段放在 CommandResults 的 JSON 里，
    ///   属于 TEXT 列的内容，**不需要改表结构**。
    ///
    /// 与旧版的三处有意差异（都在交付报告里给了理由）：
    ///   1. **补建索引**（旧版一个都没建，规格 §12 D12）：TaskId 与 Id。
    ///   2. **执行开始时先落一条 Status='running' 的记录**（旧版只在结束/跳过时写，
    ///      崩溃或强杀后不留任何痕迹，D26）；结束时按 (TaskId, TriggeredAt) 更新同一条，
    ///      更新不到就补插（保证记录永不丢）。
    ///   3. 启动时把遗留的 Status='running' 记录标成 interrupted（D26 的收尾）。
    ///      旧版本就只写 success/failed/skipped，所以这个 UPDATE 只会命中本件自己写的行，
    ///      对历史数据是安全的 no-op。（若库里恰好有 'running' 的历史行——旧版不可能产生，
    ///      因为它的 InsertLog 只在结束时调用——标成 interrupted 也是正确结论。）
    ///
    /// Postgres 方言：见 SqlCompat.AutoIncrementIdColumn（旧版在 Postgres 下建表会失败，D28）。
    /// </summary>
    public static class TaskLogStore
    {
        /// <summary>表名（旧版同名，勿改：改了历史记录就"看不见"了）</summary>
        public const string Table = "task_execution_logs";

        /// <summary>时间列格式（旧版逐字："yyyy-MM-dd HH:mm:ss"）</summary>
        private const string TimeFormat = "yyyy-MM-dd HH:mm:ss";

        /// <summary>建表 + 建索引（幂等；每次启动都执行，照旧版 CreateLogTable 的做法）</summary>
        public static void CreateTable()
        {
            // Id 用 SqlCompat.AutoIncrementIdColumn：SQLite AUTOINCREMENT / MySQL AUTO_INCREMENT / Postgres SERIAL。
            // CreatedAt 不用 SQLite 专属的 datetime('now','localtime') 默认值，由写入方从 C# 传（两库通用）。
            // 其余列用 VARCHAR：MySQL 的 TEXT 列不能直接作索引，VARCHAR 两库通用；
            // 存量库已存在表时本语句为 no-op，不破坏旧表。
            TShock.DB.Query($@"
                CREATE TABLE IF NOT EXISTS {Table} (
                    Id {SqlCompat.AutoIncrementIdColumn},
                    TaskId VARCHAR(64) NOT NULL,
                    TaskName VARCHAR(255) NOT NULL,
                    TriggeredAt VARCHAR(19) NOT NULL,
                    TriggerMode VARCHAR(16) NOT NULL,
                    ConditionResult INTEGER NOT NULL,
                    Skipped INTEGER NOT NULL DEFAULT 0,
                    Status VARCHAR(16) NOT NULL,
                    StartedAt VARCHAR(19),
                    CompletedAt VARCHAR(19),
                    DurationMs INTEGER DEFAULT 0,
                    CommandResults TEXT,
                    ErrorSummary TEXT,
                    CreatedAt TEXT
                )");

            // 旧版没建任何索引（D12）：`WHERE TaskId = ?` 与 `ORDER BY Id DESC` 全是全表扫，
            // 记录表又永不清理（D12 的另一半），跑几个月后列表页会明显变慢。
            SqlCompat.CreateIndexIfNotExists("idx_tel_taskid", Table, "TaskId");
            SqlCompat.CreateIndexIfNotExists("idx_tel_triggered", Table, "TriggeredAt");
        }

        /// <summary>
        /// 把上次进程遗留的 Status='running' 记录标记为 interrupted。
        /// 返回被标记的行数（调用方记日志；0 是常态，不必刷屏）。
        ///
        /// 为什么需要：本件在**执行开始时**就先落一条 running 记录（为了"进程被杀也留痕"），
        /// 那么进程被强杀时这条记录会永久停在 running。启动时收尾是它的配套动作。
        /// </summary>
        public static int SweepInterrupted()
        {
            try
            {
                return TShock.DB.Query(
                    $"UPDATE {Table} SET Status = @0, ErrorSummary = @1, CompletedAt = @2 WHERE Status = @3",
                    "interrupted",
                    "进程在本次执行完成前退出（记录由启动收尾标记）",
                    DateTime.Now.ToString(TimeFormat),
                    "running");
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleWarn($"{TaskSchedulerEngine.LogPrefix} 收尾遗留执行记录失败：{ex.Message}");
                return 0;
            }
        }

        /// <summary>
        /// 执行开始时落一条 running 记录；返回是否成功。
        /// **失败不抛**，但调用方会把失败原因记进控制台（旧版只写一行日志就继续，见规格 §8.5）。
        /// </summary>
        public static bool InsertStart(TaskExecutionLog log)
        {
            try
            {
                TShock.DB.Query(
                    $@"INSERT INTO {Table}
                      (TaskId, TaskName, TriggeredAt, TriggerMode, ConditionResult, Skipped, Status, StartedAt, CompletedAt, DurationMs, CommandResults, ErrorSummary, CreatedAt)
                      VALUES (@0, @1, @2, @3, @4, @5, @6, @7, @8, @9, @10, @11, @12)",
                    log.TaskId, log.TaskName,
                    log.TriggeredAt.ToString(TimeFormat),
                    log.TriggerMode,
                    log.ConditionResult ? 1 : 0,
                    log.Skipped ? 1 : 0,
                    log.Status,
                    log.StartedAt?.ToString(TimeFormat),
                    log.CompletedAt?.ToString(TimeFormat),
                    log.DurationMs,
                    JsonConvert.SerializeObject(log.Commands),
                    log.ErrorSummary ?? "",
                    DateTime.Now.ToString(TimeFormat));
                return true;
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"{TaskSchedulerEngine.LogPrefix} 写入任务执行记录失败: {ex.Message}");
                return false;
            }
        }

        /// <summary>
        /// 结束一条记录：优先 UPDATE 开始那条（同一 TaskId + 同一 TriggeredAt + 仍为 running）；
        /// 更新不到（开始时的插入失败/被清理）就**补插**一条，保证"执行过"一定有记录。
        /// </summary>
        public static void Finish(TaskExecutionLog log)
        {
            try
            {
                int rows = TShock.DB.Query(
                    $@"UPDATE {Table} SET Status = @0, ConditionResult = @1, Skipped = @2,
                        CompletedAt = @3, DurationMs = @4, CommandResults = @5, ErrorSummary = @6
                      WHERE TaskId = @7 AND TriggeredAt = @8 AND Status = @9",
                    log.Status,
                    log.ConditionResult ? 1 : 0,
                    log.Skipped ? 1 : 0,
                    log.CompletedAt?.ToString(TimeFormat),
                    log.DurationMs,
                    JsonConvert.SerializeObject(log.Commands),
                    log.ErrorSummary ?? "",
                    log.TaskId,
                    log.TriggeredAt.ToString(TimeFormat),
                    "running");
                if (rows > 0) return;
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"{TaskSchedulerEngine.LogPrefix} 更新任务执行记录失败: {ex.Message}");
            }
            // 兜底：更新不到就补插（同一条记录已经在上面尝试过更新，这里不会产生重复行）
            InsertStart(log);
        }

        /// <summary>每个任务的记录条数（旧版 /list 用它算 runCount）</summary>
        public static Dictionary<string, int> CountByTask()
        {
            var map = new Dictionary<string, int>();
            using var res = TShock.DB.QueryReader($"SELECT TaskId, COUNT(*) AS cnt FROM {Table} GROUP BY TaskId");
            while (res.Read())
            {
                var id = res.Get<string>("TaskId");
                if (!string.IsNullOrEmpty(id)) map[id] = res.Get<int>("cnt");
            }
            return map;
        }

        /// <summary>
        /// 分页查询（旧版语义：pageSize 非法时**回落到 20**，不是夹到边界值——
        /// 旧版写的是 `if (pageSize &lt; 1 || pageSize &gt; 100) pageSize = 20;`，逐字照搬）。
        /// </summary>
        public static List<object> List(string taskId, int page, int pageSize, out long total)
        {
            total = 0;
            using (var res = string.IsNullOrEmpty(taskId)
                ? TShock.DB.QueryReader($"SELECT COUNT(*) AS cnt FROM {Table}")
                : TShock.DB.QueryReader($"SELECT COUNT(*) AS cnt FROM {Table} WHERE TaskId = @0", taskId))
            {
                if (res.Read()) total = res.Get<long>("cnt");
            }

            var list = new List<object>();
            using (var res = string.IsNullOrEmpty(taskId)
                ? TShock.DB.QueryReader($"SELECT * FROM {Table} ORDER BY Id DESC LIMIT @0 OFFSET @1", pageSize, (page - 1) * pageSize)
                : TShock.DB.QueryReader($"SELECT * FROM {Table} WHERE TaskId = @0 ORDER BY Id DESC LIMIT @1 OFFSET @2", taskId, pageSize, (page - 1) * pageSize))
            {
                while (res.Read())
                {
                    list.Add(new
                    {
                        id = Col<long>(res, "Id", 0),
                        taskId = Col<string>(res, "TaskId", ""),
                        taskName = Col<string>(res, "TaskName", ""),
                        triggeredAt = Col<string>(res, "TriggeredAt", ""),
                        triggerMode = Col<string>(res, "TriggerMode", ""),
                        conditionResult = Col<int>(res, "ConditionResult", 0) == 1,
                        skipped = Col<int>(res, "Skipped", 0) == 1,
                        status = Col<string>(res, "Status", ""),
                        durationMs = Col<long>(res, "DurationMs", 0),
                        errorSummary = Col<string>(res, "ErrorSummary", ""),
                    });
                }
            }
            return list;
        }

        /// <summary>单条记录详情（含逐命令明细）；不存在返回 null</summary>
        public static TaskExecutionLog? Detail(long id)
        {
            using var res = TShock.DB.QueryReader($"SELECT * FROM {Table} WHERE Id = @0", id);
            if (!res.Read()) return null;

            var commands = new List<TaskCommandLog>();
            var raw = Col<string>(res, "CommandResults", "");
            if (!string.IsNullOrEmpty(raw))
            {
                try { commands = JsonConvert.DeserializeObject<List<TaskCommandLog>>(raw) ?? new(); }
                catch (Exception ex)
                {
                    // 旧记录里 CommandResults 若是别的东西（人工改库、旧格式），
                    // 不能让整条详情打不开：降级成"一条解析失败的说明"，并如实显示。
                    commands = new List<TaskCommandLog>
                    {
                        new TaskCommandLog
                        {
                            Index = 0,
                            Command = "(CommandResults 解析失败)",
                            Success = false,
                            Status = "failed",
                            StatusText = "失败",
                            ErrorKind = "parse_error",
                            Error = ex.Message,
                            Output = raw!.Length > 2000 ? raw.Substring(0, 2000) : raw,
                        },
                    };
                }
            }

            return new TaskExecutionLog
            {
                Id = Col<long>(res, "Id", 0),
                TaskId = Col<string>(res, "TaskId", ""),
                TaskName = Col<string>(res, "TaskName", ""),
                TriggeredAt = ParseTime(Col<string>(res, "TriggeredAt", "")),
                TriggerMode = Col<string>(res, "TriggerMode", ""),
                ConditionResult = Col<int>(res, "ConditionResult", 0) == 1,
                Skipped = Col<int>(res, "Skipped", 0) == 1,
                Status = Col<string>(res, "Status", ""),
                StartedAt = ParseTimeOrNull(Col<string>(res, "StartedAt", "")),
                CompletedAt = ParseTimeOrNull(Col<string>(res, "CompletedAt", "")),
                DurationMs = Col<long>(res, "DurationMs", 0),
                Commands = commands,
                ErrorSummary = Col<string>(res, "ErrorSummary", ""),
            };
        }

        /// <summary>
        /// 读一列并容错：NULL / DBNull / 类型不符都回落默认值。
        /// 旧版直接 res.Get&lt;t&gt;(列名)：任意一列是 NULL（例如旧记录的 ErrorSummary）
        /// 就会让整条详情接口 500（规格 §8.5 的读取路径没有 null 容错）。
        /// </summary>
        private static T Col<T>(QueryResult reader, string column, T fallback)
        {
            try
            {
                var v = reader.Get<T>(column);
                return v == null ? fallback : v;
            }
            catch
            {
                return fallback;
            }
        }

        private static DateTime ParseTime(string s)
        {
            return DateTime.TryParseExact(s, TimeFormat, CultureInfo.InvariantCulture, DateTimeStyles.None, out var t)
                ? t
                : DateTime.MinValue;
        }

        private static DateTime? ParseTimeOrNull(string s)
        {
            if (string.IsNullOrEmpty(s)) return null;
            return DateTime.TryParseExact(s, TimeFormat, CultureInfo.InvariantCulture, DateTimeStyles.None, out var t)
                ? t
                : (DateTime?)null;
        }
    }
}
