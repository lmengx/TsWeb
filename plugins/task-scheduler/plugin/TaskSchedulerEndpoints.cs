using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Rests;
using TShockAPI;

namespace TsWebTaskScheduler
{
    /// <summary>
    /// 游戏服侧 REST 端点。
    ///
    /// 注册方式：SecureRestCommand —— TShock 里语义是"带 token 的 GET"，插件侧只读 args.Parameters
    /// （即 query 与 form body 合并后的集合）。因此本件所有参数都走 **query**
    /// （与 plugins/promotion/plugin/PromotionEndpoints.cs:15-17、base、online-stats 的既有做法一致）。
    ///
    /// 两类端点：
    ///
    /// 一、**旧版契约的 7 个端点**（前缀与路径、参数名、返回结构、中文文案**逐字沿用**旧版
    ///     TsWeb/plugin/Main.cs:252-258 注册 + TaskScheduler.cs:592-866 的实现），
    ///     目的是"完整覆盖旧版功能"——任何按旧版契约写的调用方不需要改：
    ///       GET /data/tasks/list         任务列表（**不含 commands**，含 commandCount 与运行期状态）
    ///       GET /data/tasks/get?id=      单个任务完整定义（含 commands）
    ///       GET /data/tasks/save?task=   创建/更新（task 是 JSON 串）
    ///       GET /data/tasks/delete?id=   删除
    ///       GET /data/tasks/run?id=&force=  手动执行
    ///       GET /data/tasks/log?taskId=&page=&pageSize=  执行记录分页
    ///       GET /data/tasks/log/detail?id=  执行记录详情
    ///     （旧版前端用的是 POST，TShock 侧两者等价——都落进 args.Parameters；
    ///      本件同时不限制动词，SecureRestCommand 对 GET/POST 都路由。）
    ///
    /// 二、**本件新增的两个端点**（"下发 + 自证"协议，照 plugins/promotion 的做法）：
    ///       GET /data/tasks/snapshot?version=&tasks=&ts=&allowEmpty=
    ///           接收宿主下发的整份任务配置（幂等，带单调版本号，拒绝旧载荷）
    ///       GET /data/tasks/status
    ///           服端当前生效的整份配置 + 调度器状态 + 迁移来源 + 本地改动计数（排障/自证）
    ///
    /// ★ 失败返回**真实失败**（本件必改缺陷之四：静默失败）★
    ///   旧版的 7 个端点全部返回匿名对象（`new { status = 404, error = "任务不存在" }`），
    ///   而 TShock 只把 **RestObject** 的 Status 映射成 HTTP 状态码
    ///   （TShock 源码 Rest/Rest.cs:359-361：`if (obj is RestObject rObj && Enum.TryParse(rObj.Status, out ...))`），
    ///   匿名对象一律以 **HTTP 200** 返回。于是"任务不存在"和"成功"在 HTTP 层长得一模一样，
    ///   调用方只要看 res.ok 就永远看不到失败。本件改为返回 RestObject：
    ///     - HTTP 状态码与业务结论一致（404/400/409/500）
    ///     - body 里的 "status" 键仍是旧版的形态（RestObject.Status 是 string，值为 "404" 等），
    ///       旧前端那句 `data.status === 200 || data.status === '200'` 因此照旧成立
    ///       （TasksView.vue:342 之所以同时判断数字与字符串，正是为这种情况留的余地）。
    /// </summary>
    public static class TaskSchedulerEndpoints
    {
        /// <summary>时间输出格式（旧版 /list 与日志列都是这个格式）</summary>
        private const string TimeFormat = "yyyy-MM-dd HH:mm:ss";

        /// <summary>从 query 参数安全取值（缺省返回 null；不同 TShock 版本对缺失键的行为不一致，故用 try）</summary>
        private static string? Param(RestRequestArgs args, string key)
        {
            try { return args.Parameters[key]; }
            catch { return null; }
        }

        private static int IntParam(RestRequestArgs args, string key, int fallback)
        {
            var raw = Param(args, key);
            return int.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var v) ? v : fallback;
        }

        /// <summary>
        /// 旧版的 force 解析（TaskScheduler.cs:748-754 **逐字照搬**）：
        ///   `if (!bool.TryParse(forceRaw, out force)) force = forceRaw == "1";`
        /// 注意 `bool.TryParse("1")` 是 **false** 且会把 force 置为 false，随后才由 `== "1"` 纠正为 true；
        /// 于是 "1"/"true" → true，"0"/"false"/空 → false，其它（如 "yes"）→ **false**（旧版语义，保留）。
        /// 宿主侧对非法取值会明确报错（不再静默当 false），但位于旧契约的这条端点保持旧行为，
        /// 以免破坏按旧版契约调用的脚本。
        /// </summary>
        private static bool ParseForceOld(string? raw)
        {
            bool force = false;
            if (!string.IsNullOrEmpty(raw))
            {
                if (!bool.TryParse(raw, out force))
                    force = raw == "1";
            }
            return force;
        }

        /// <summary>时间 → 旧版输出形态：MinValue 输出 null，否则 "yyyy-MM-dd HH:mm:ss"</summary>
        private static string? FmtTime(DateTime t)
        {
            return t == DateTime.MinValue ? null : t.ToString(TimeFormat);
        }

        /// <summary>失败回包（HTTP 状态码与业务结论一致）</summary>
        private static RestObject Fail(int status, string error, params (string Key, object Value)[] extra)
        {
            var body = new RestObject(status.ToString(CultureInfo.InvariantCulture))
            {
                { "error", error },
            };
            foreach (var (key, value) in extra) body[key] = value;
            return body;
        }

        private static RestObject Ok(params (string Key, object Value)[] fields)
        {
            var body = new RestObject("200") { { "ok", true } };
            foreach (var (key, value) in fields) body[key] = value;
            return body;
        }

        /// <summary>
        /// 任务对象 → 本件对外统一的形状（含运行期状态与 commands）。
        /// 不用 JObject.FromObject(AutoTask)：那样会把 [JsonIgnore] 的 Running 丢掉，
        /// 而 Running 正是界面"执行中..."标记与"无法删除"判断的依据。
        /// </summary>
        private static object TaskShape(AutoTask t)
        {
            return new
            {
                id = t.Id,
                name = t.Name,
                enabled = t.Enabled,
                triggerMode = t.TriggerMode,
                intervalSeconds = t.IntervalSeconds,
                dailyTime = t.DailyTime,
                condition = new
                {
                    type = t.Condition?.Type ?? "always",
                    not = t.Condition?.Not ?? false,
                    @params = new
                    {
                        min = t.Condition?.Params?.Min ?? 0,
                        max = t.Condition?.Params?.Max ?? 9999,
                        bossNames = (t.Condition?.Params?.BossNames ?? new List<string>()).ToArray(),
                        playerNames = (t.Condition?.Params?.PlayerNames ?? new List<string>()).ToArray(),
                    },
                },
                execMode = t.ExecMode,
                commands = (t.Commands ?? new List<string>()).ToArray(),
                commandCount = (t.Commands ?? new List<string>()).Count,
                // 运行期状态（旧版 /list 也返回这几个；/status 额外带 commands 供宿主对账）
                lastRunAt = FmtTime(t.LastRunAt),
                lastDailyRunAt = FmtTime(t.LastDailyRunAt),
                lastRunStatus = t.LastRunStatus,
                runCount = t.RunCount,
                running = t.Running,
                lastForced = t.LastForced,
            };
        }

        // ═══════════════════════════════════════════════════
        // 新增：配置接收（宿主 → 服端）
        // ═══════════════════════════════════════════════════

        /// <summary>
        /// GET /data/tasks/snapshot — 接收宿主下发的**整份**任务配置。
        ///
        /// 参数：
        ///   version     宿主侧单调版本号（拒绝比当前更旧的载荷）
        ///   tasks       JSON 数组字符串（整份任务定义）
        ///   ts          宿主下发时间（仅记录/排障）
        ///   allowEmpty  "1" 表示宿主明确下发"空任务列表"（见下）
        ///
        /// 三条保证（每条都对应一个真实的静默失效形态）：
        ///   1. **拒绝旧载荷**（version &lt; 当前）：并发/重试会让两份下发乱序到达，
        ///      若不拒绝，后到的旧配置会把新配置覆盖回去，而两侧都以为成功了。
        ///   2. **按 id 保留运行期状态**（旧版 SaveTaskApi:686-691 的语义）：
        ///      一次下发不该把 lastRunAt / lastDailyRunAt / runCount / lastRunStatus 清掉。
        ///   3. **空列表保护**：服端当前有任务、而下发来的列表是空的、且没有 allowEmpty=1 时**拒绝**。
        ///      理由：旧版的 D29 家族缺陷就是"配置被意外清空"，而空列表一旦应用，
        ///      服端任务与调度会全部消失。宿主要在管理员真的把任务全删光时下发空列表，
        ///      它会显式带 allowEmpty=1；没带就说明这是一次非预期的空载荷（例如宿主配置读坏、
        ///      采纳失败后拿到空配置），此时宁可报错让管理员看见。
        /// </summary>
        public static object Snapshot(RestRequestArgs args)
        {
            int version = IntParam(args, "version", 0);
            var raw = Param(args, "tasks");
            var ts = Param(args, "ts") ?? "";
            var allowEmpty = Param(args, "allowEmpty") == "1";

            if (version <= 0)
                return Fail(400, "version 必须是正整数（宿主下发协议要求单调递增的版本号）");

            List<AutoTask>? incoming = null;
            try
            {
                if (raw == null) return Fail(400, "缺少 tasks 参数");
                var token = JToken.Parse(raw);
                if (token.Type != JTokenType.Array)
                    return Fail(400, $"tasks 必须是 JSON 数组（实际 {token.Type}）");
                incoming = token.ToObject<List<AutoTask>>() ?? new List<AutoTask>();
            }
            catch (Exception ex)
            {
                return Fail(400, $"tasks 不是合法 JSON：{ex.Message}");
            }

            var current = TaskConfigStore.Current;
            if (current.Version > 0 && version < current.Version)
            {
                // 旧载荷：忽略但**如实回报**（宿主把它当失败并带新版本重试）
                TShock.Log.ConsoleWarn(
                    $"{TaskSchedulerEngine.LogPrefix} 收到更旧的配置下发（version={version} < 当前 {current.Version}），已忽略");
                return Ok(
                    ("applied", false),
                    ("stale", true),
                    ("version", current.Version),
                    ("updatedAt", current.UpdatedAt),
                    ("reason", $"收到的 version={version} 早于当前 version={current.Version}"),
                    ("localEdits", current.LocalEdits),
                    ("scheduler", TaskSchedulerEngine.Status()));
            }

            var existing = TaskConfigStore.Tasks;
            if (incoming.Count == 0 && existing.Count > 0 && !allowEmpty)
            {
                var msg = $"拒绝应用空任务列表：服端当前有 {existing.Count} 个任务，"
                    + "而本次下发没有带 allowEmpty=1（宿主明确删除全部任务时才会带）。"
                    + "这通常意味着宿主侧配置读取异常或采纳失败，直接应用会让服端任务全部消失。";
                TShock.Log.ConsoleError($"{TaskSchedulerEngine.LogPrefix} {msg}");
                return Fail(409, msg, ("applied", false), ("version", current.Version));
            }

            try
            {
                // 按 id 保留运行期状态（见方法注释第 2 条）
                TaskSchedulerEngine.ApplySnapshot(incoming);
                var applied = TaskConfigStore.Apply(version, incoming, out var saveError);

                var notes = new List<string>();
                if (!string.IsNullOrEmpty(ts)) notes.Add($"宿主下发时间 {ts}");
                if (incoming.Count == 0) notes.Add("已按宿主要求清空任务列表（allowEmpty=1）");
                var skew = TaskConfigStore.DescribeClockSkew(incoming);
                if (!string.IsNullOrEmpty(skew)) notes.Add(skew);

                return Ok(
                    ("applied", true),
                    ("stale", false),
                    ("version", applied.Version),
                    ("updatedAt", applied.UpdatedAt),
                    ("taskCount", incoming.Count),
                    ("saveError", saveError),
                    ("notes", notes.ToArray()),
                    ("localEdits", applied.LocalEdits),
                    ("tasks", incoming.Select(TaskShape).ToArray()),
                    ("scheduler", TaskSchedulerEngine.Status()));
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"{TaskSchedulerEngine.LogPrefix} 应用宿主下发的配置失败: {ex.Message}");
                return Fail(500, $"应用配置失败：{ex.Message}");
            }
        }

        /// <summary>
        /// GET /data/tasks/status — 服端自证：当前生效配置 + 调度器状态 + 迁移来源 + 本地改动。
        ///
        /// 宿主用它做两件事：
        ///   1. 把"宿主以为的配置"与"服端真正在跑的配置"逐任务对账（probe）；
        ///   2. 取回每个任务的运行期状态（lastRunAt/lastRunStatus/runCount/running）给界面显示。
        /// 因此这里的 tasks 是**完整定义（含 commands）**，与旧版 /list（不含 commands）不同。
        /// </summary>
        public static object Status(RestRequestArgs args)
        {
            try
            {
                var applied = TaskConfigStore.Current;
                var tasks = TaskConfigStore.Tasks;
                var notes = new List<string>(applied.Notes);
                if (applied.LocalEdits > 0)
                {
                    notes.Add($"服端有 {applied.LocalEdits} 次未经宿主下发的本地改动（/data/tasks/save 或 /delete）："
                        + "下一次宿主下发会覆盖它。若这些改动要保留，请在宿主界面里重新保存。");
                }
                var skew = TaskConfigStore.DescribeClockSkew(tasks);
                if (!string.IsNullOrEmpty(skew)) notes.Add(skew);

                // 运行期计数校准：DB 计数是"触发次数"的权威（旧版 /list 同），
                // 内存计数用于 DB 不可用时的降级；两者不等时明说，不掩盖。
                var dbCounts = new Dictionary<string, int>();
                string countError = "";
                try
                {
                    dbCounts = TaskLogStore.CountByTask();
                }
                catch (Exception ex)
                {
                    countError = ex.Message;
                    notes.Add($"读取执行记录表失败，runCount 使用进程内计数：{ex.Message}");
                }

                var shape = tasks.Select(t =>
                {
                    var o = JObject.FromObject(TaskShape(t));
                    o["runCountFromDb"] = dbCounts.TryGetValue(t.Id, out var c) ? c : 0;
                    o["runCountInMemory"] = t.RunCount;
                    return o;
                }).ToArray();

                return Ok(
                    ("version", applied.Version),
                    ("updatedAt", applied.UpdatedAt),
                    ("source", applied.Source),
                    ("file", TaskConfigStore.FilePath),
                    ("saveError", applied.SaveError),
                    ("loadError", applied.LoadError),
                    ("localEdits", applied.LocalEdits),
                    ("notes", notes.ToArray()),
                    ("countError", countError),
                    ("taskCount", tasks.Count),
                    ("tasks", shape),
                    ("knownBossNames", TaskSchedulerEngine.KnownBossNames.ToArray()),
                    ("scheduler", TaskSchedulerEngine.Status()));
            }
            catch (Exception ex)
            {
                return Fail(500, $"读取服端状态失败：{ex.Message}");
            }
        }

        // ═══════════════════════════════════════════════════
        // 旧版 7 个端点
        // ═══════════════════════════════════════════════════

        /// <summary>
        /// GET /data/tasks/list — 任务列表（**不含 commands**，旧版 :592-632 语义）。
        ///
        /// 与旧版唯一的差异（D27 的修法）：runCount 的 DB 计数查询失败时，
        /// 旧版回落成 0（注释写的是"降级为内存计数"但实现是 `: 0`），
        /// 于是列表页在一次数据库抖动后把**所有**任务的执行次数显示成 0（实际上限值丢信息）。
        /// 本件改为回落到该任务的进程内累计计数（RunCount，且它现在**落盘**），
        /// 并用 countSource 字段说明这个数字是从哪来的（"失败永不静默"）。
        /// </summary>
        public static object List(RestRequestArgs args)
        {
            try
            {
                var countMap = new Dictionary<string, int>();
                string countSource = "db";
                try
                {
                    countMap = TaskLogStore.CountByTask();
                }
                catch (Exception ex)
                {
                    countSource = "memory";
                    TShock.Log.ConsoleWarn(
                        $"{TaskSchedulerEngine.LogPrefix} 读取执行记录计数失败，runCount 改用进程内计数：{ex.Message}");
                }

                var tasks = TaskConfigStore.Tasks;
                var list = tasks.Select(t => new
                {
                    id = t.Id,
                    name = t.Name,
                    enabled = t.Enabled,
                    triggerMode = t.TriggerMode,
                    intervalSeconds = t.IntervalSeconds,
                    dailyTime = t.DailyTime,
                    condition = new
                    {
                        type = t.Condition?.Type ?? "always",
                        not = t.Condition?.Not ?? false,
                        @params = new
                        {
                            min = t.Condition?.Params?.Min ?? 0,
                            max = t.Condition?.Params?.Max ?? 9999,
                            bossNames = (t.Condition?.Params?.BossNames ?? new List<string>()).ToArray(),
                            playerNames = (t.Condition?.Params?.PlayerNames ?? new List<string>()).ToArray(),
                        },
                    },
                    execMode = t.ExecMode,
                    commandCount = (t.Commands ?? new List<string>()).Count,
                    lastRunAt = FmtTime(t.LastRunAt),
                    lastRunStatus = t.LastRunStatus,
                    runCount = countSource == "db"
                        ? (countMap.TryGetValue(t.Id, out var cnt) ? cnt : 0)
                        : t.RunCount,
                    running = t.Running,
                    lastForced = t.LastForced,
                }).ToArray();

                return Ok(
                    ("tasks", list),
                    ("count", tasks.Count),
                    ("total", tasks.Count),
                    ("countSource", countSource),
                    ("version", TaskConfigStore.Current.Version));
            }
            catch (Exception ex)
            {
                return Fail(500, ex.Message);
            }
        }

        /// <summary>GET /data/tasks/get?id= — 单个任务完整定义（含 commands，旧版 :634-650）</summary>
        public static object Get(RestRequestArgs args)
        {
            try
            {
                var id = Param(args, "id");
                if (string.IsNullOrEmpty(id)) return Fail(400, "缺少 id 参数");
                var task = TaskConfigStore.Tasks.FirstOrDefault(t => t.Id == id);
                if (task == null) return Fail(404, "任务不存在");

                var o = JObject.FromObject(TaskShape(task));
                // 旧版 /get 返回的是 AutoTask 的序列化结果：含 commands 与 lastDailyRunAt **字符串**形态。
                // 这里把 lastDailyRunAt 补成同样的字符串形态（TaskShape 里已经是字符串），
                // 并把 running/runCount 等运行期字段一并给出（旧版这些带 [JsonIgnore] 不在内，
                // 但本件把它们显式暴露，宿主 /get 也照此回显，界面能直接显示状态）。
                o["running"] = task.Running;
                return Ok(("task", o));
            }
            catch (Exception ex)
            {
                return Fail(500, ex.Message);
            }
        }

        /// <summary>
        /// GET /data/tasks/save?task=JSON — 创建/更新（旧版 :652-706）。
        /// 参数名、校验顺序与中文/英文文案全部逐字照搬。
        ///
        /// 注意：这是**旧契约**端点，它会改服端本地配置（并写本地改动计数）。
        /// 新架构下宿主才是配置权威，宿主的保存走 /snapshot；
        /// 这条端点的存在是为了让按旧版契约写的调用方仍然可用。
        /// </summary>
        public static object Save(RestRequestArgs args)
        {
            try
            {
                var json = Param(args, "task");
                if (string.IsNullOrEmpty(json))
                    return Fail(400, "Missing task parameter");

                AutoTask? task;
                try { task = JsonConvert.DeserializeObject<AutoTask>(json); }
                catch (Exception ex) { return Fail(400, $"Invalid task format（{ex.Message}）"); }
                if (task == null) return Fail(400, "Invalid task format");

                if (string.IsNullOrEmpty(task.Id))
                    task.Id = Guid.NewGuid().ToString("N");

                // 校验（旧版文案逐字）
                if (task.TriggerMode != "manual" && task.TriggerMode != "interval" && task.TriggerMode != "daily")
                    return Fail(400, "Invalid triggerMode");

                if (task.ExecMode != "sequential" && task.ExecMode != "concurrent")
                    return Fail(400, "Invalid execMode");

                if (task.Condition == null)
                    task.Condition = new TaskCondition();
                if (task.Condition.Type != "always" && task.Condition.Type != "online_count" &&
                    task.Condition.Type != "boss_defeated" && task.Condition.Type != "player_online")
                    return Fail(400, "Invalid condition type");

                task.Condition.Params ??= new ConditionParams();
                task.Condition.Params.BossNames ??= new List<string>();
                task.Condition.Params.PlayerNames ??= new List<string>();
                task.Commands ??= new List<string>();

                var tasks = TaskConfigStore.Tasks;
                var existing = tasks.FirstOrDefault(t => t.Id == task.Id);
                var isNew = existing == null;
                if (existing != null)
                {
                    // 保留运行期状态（前端保存不会携带这些字段，旧版 :686-691 同）
                    task.LastRunAt = existing.LastRunAt;
                    task.LastDailyRunAt = existing.LastDailyRunAt;
                    task.LastRunStatus = existing.LastRunStatus;
                    task.RunCount = existing.RunCount;
                    task.LastForced = existing.LastForced;
                    task.Running = existing.Running;
                    tasks[tasks.IndexOf(existing)] = task;
                }
                else
                {
                    // 新任务：以当前时间为起点，避免"刚保存就在下一个 tick 触发一次"（D1 的同一修法）
                    task.LastRunAt = DateTime.Now;
                    tasks.Add(task);
                }

                TaskConfigStore.ReplaceTasks(tasks);
                var applied = TaskConfigStore.SaveLocal();
                TShock.Log.ConsoleInfo($"{TaskSchedulerEngine.LogPrefix} 任务已保存: {task.Name} ({task.TriggerMode})");
                return Ok(
                    ("message", "任务已保存"),
                    ("id", task.Id),
                    ("created", isNew),
                    ("saveError", applied.SaveError),
                    ("localEdits", applied.LocalEdits));
            }
            catch (Exception ex)
            {
                return Fail(500, ex.Message);
            }
        }

        /// <summary>GET /data/tasks/delete?id= — 删除（旧版 :708-730，文案逐字）</summary>
        public static object Delete(RestRequestArgs args)
        {
            try
            {
                var id = Param(args, "id");
                if (string.IsNullOrEmpty(id)) return Fail(400, "缺少 id 参数");
                var tasks = TaskConfigStore.Tasks;
                var task = tasks.FirstOrDefault(t => t.Id == id);
                if (task == null) return Fail(404, "任务不存在");

                if (task.Running)
                    return Fail(400, "任务正在执行中，无法删除");

                tasks.Remove(task);
                TaskConfigStore.ReplaceTasks(tasks);
                var applied = TaskConfigStore.SaveLocal();
                TShock.Log.ConsoleInfo($"{TaskSchedulerEngine.LogPrefix} 任务已删除: {task.Name}");
                return Ok(
                    ("message", "任务已删除"),
                    ("saveError", applied.SaveError),
                    ("localEdits", applied.LocalEdits));
            }
            catch (Exception ex)
            {
                return Fail(500, ex.Message);
            }
        }

        /// <summary>GET /data/tasks/run?id=&amp;force=0/1 — 手动执行（旧版 :736-764，文案逐字）</summary>
        public static object Run(RestRequestArgs args)
        {
            try
            {
                var id = Param(args, "id");
                if (string.IsNullOrEmpty(id)) return Fail(400, "缺少 id 参数");

                bool force = ParseForceOld(Param(args, "force"));
                if (!TaskSchedulerEngine.TryRunManual(id, force, out var error))
                    return Fail(error == "任务不存在" ? 404 : 400, error);

                return Ok(("message", "任务已开始执行"), ("taskId", id), ("force", force));
            }
            catch (Exception ex)
            {
                return Fail(500, ex.Message);
            }
        }

        /// <summary>
        /// GET /data/tasks/log?taskId=&amp;page=&amp;pageSize= — 执行记录分页（旧版 :766-810）。
        /// pageSize 的非法回落规则逐字照搬旧版（`&lt;1 或 &gt;100 → 20`）。
        /// </summary>
        public static object LogList(RestRequestArgs args)
        {
            try
            {
                var taskId = Param(args, "taskId") ?? "";
                int page = IntParam(args, "page", 1);
                int pageSize = IntParam(args, "pageSize", 20);
                if (page < 1) page = 1;
                if (pageSize < 1 || pageSize > 100) pageSize = 20;

                var logs = TaskLogStore.List(taskId, page, pageSize, out var total);
                return Ok(
                    ("logs", logs.ToArray()),
                    ("total", total),
                    ("page", page),
                    ("pageSize", pageSize));
            }
            catch (Exception ex)
            {
                return Fail(500, ex.Message);
            }
        }

        /// <summary>GET /data/tasks/log/detail?id= — 执行记录详情（旧版 :812-867）</summary>
        public static object LogDetail(RestRequestArgs args)
        {
            try
            {
                var id = Param(args, "id");
                if (!long.TryParse(id, NumberStyles.Integer, CultureInfo.InvariantCulture, out var logId))
                    return Fail(400, "缺少 id 参数或 id 不是数字");

                var log = TaskLogStore.Detail(logId);
                if (log == null) return Fail(404, "记录不存在");

                var logObj = new
                {
                    id = log.Id,
                    taskId = log.TaskId,
                    taskName = log.TaskName,
                    triggeredAt = log.TriggeredAt == DateTime.MinValue ? null : log.TriggeredAt.ToString(TimeFormat),
                    triggerMode = log.TriggerMode,
                    conditionResult = log.ConditionResult,
                    skipped = log.Skipped,
                    status = log.Status,
                    startedAt = log.StartedAt?.ToString(TimeFormat),
                    completedAt = log.CompletedAt?.ToString(TimeFormat),
                    durationMs = log.DurationMs,
                    commands = log.Commands,
                    errorSummary = log.ErrorSummary,
                };
                return Ok(("log", logObj));
            }
            catch (Exception ex)
            {
                return Fail(500, ex.Message);
            }
        }
    }
}
