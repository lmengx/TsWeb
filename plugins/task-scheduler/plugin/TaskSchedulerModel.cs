using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using TShockAPI;

namespace TsWebTaskScheduler
{
    // ═══════════════════════════════════════════════════
    // 模型定义
    // 字段名与默认值**逐字照搬**旧版 TsWeb/plugin/TaskScheduler.cs:21-124。
    // 唯一有意的属性差异见 AutoTask.LastRunAt / LastRunStatus / RunCount 的注释（D1 / D27 的修法）。
    // ═══════════════════════════════════════════════════

    /// <summary>任务配置文件根（旧版 TaskScheduler.cs:22-26）</summary>
    public class TaskConfig
    {
        [JsonProperty("tasks")]
        public List<AutoTask> Tasks { get; set; } = new();
    }

    /// <summary>
    /// 单个自动任务（旧版 TaskScheduler.cs:29-74）。
    ///
    /// 运行期状态与"定义"放在同一个类里（照旧版结构），但**落盘策略改了**：
    ///   旧版 lastRunAt / lastRunStatus / runCount 是 [JsonIgnore]（不落盘），只有 lastDailyRunAt 落盘。
    ///   本件把 lastRunAt / lastRunStatus / runCount 也落盘——这正是 D1 的修法：
    ///     旧版 lastRunAt 恒为 DateTime.MinValue → 每次开服第一个 tick（1 秒内）必然触发全部
    ///     interval 任务一次。配置里有 `/off` 就是"开服即关服"。
    ///   落盘之后仍要保证"没有历史的任务不会立刻触发"，见 TaskSchedulerEngine.ApplySnapshot
    ///   与 TaskConfigStore.Load 里"以当前时间为起点"的处理。
    ///
    /// running 保持 [JsonIgnore]：它是**进程内**标志，落盘会让崩溃后的任务永久卡在"正在执行"
    ///   （无法自愈），与旧版语义一致。
    /// </summary>
    public class AutoTask
    {
        [JsonProperty("id")]
        public string Id { get; set; } = Guid.NewGuid().ToString("N");

        [JsonProperty("name")]
        public string Name { get; set; } = "";

        [JsonProperty("enabled")]
        public bool Enabled { get; set; } = true;

        /// <summary>manual / interval / daily</summary>
        [JsonProperty("triggerMode")]
        public string TriggerMode { get; set; } = "manual";

        [JsonProperty("intervalSeconds")]
        public int IntervalSeconds { get; set; } = 0;

        /// <summary>格式 "HH:mm"</summary>
        [JsonProperty("dailyTime")]
        public string DailyTime { get; set; } = "00:00";

        [JsonProperty("condition")]
        public TaskCondition Condition { get; set; } = new();

        /// <summary>sequential / concurrent</summary>
        [JsonProperty("execMode")]
        public string ExecMode { get; set; } = "sequential";

        [JsonProperty("commands")]
        public List<string> Commands { get; set; } = new();

        // ===== 运行期状态 =====
        // 上次任意触发（手动/间隔/每日均更新），用于 interval 判断与前端显示。
        // **旧版是 [JsonIgnore]（D1 的根因），本件落盘。**
        [JsonProperty("lastRunAt")]
        public DateTime LastRunAt { get; set; } = DateTime.MinValue;

        // 上次每日定时触发的日期（落盘：重启后仍能记住当天已执行），仅 daily 模式使用。
        // 旧版就落盘（TaskScheduler.cs:66-67），语义不变。
        [JsonProperty("lastDailyRunAt")]
        public DateTime LastDailyRunAt { get; set; } = DateTime.MinValue;

        // 上次执行结果（success/failed/skipped/running）。**旧版是 [JsonIgnore]**，
        // 重启后界面一律显示"未执行"——那是界面在说假话（规格 §8.2 记了这一点）。本件落盘。
        [JsonProperty("lastRunStatus")]
        public string LastRunStatus { get; set; } = "";

        // 触发次数（进程内累计）。**旧版是 [JsonIgnore]**，且 /list 用的是 DB 计数，
        // 这个字段等同死字段（D27/D29）。本件落盘，并在 DB 计数查询失败时作为降级值，
        // 让旧版注释里承诺的"降级为内存计数"真的成立（旧版实现是直接归零，见规格 §12 D27）。
        [JsonProperty("runCount")]
        public int RunCount { get; set; } = 0;

        /// <summary>上一次触发是否绕过条件（force 手动执行）；供界面区分"强制执行"与"按条件执行"</summary>
        [JsonProperty("lastForced")]
        public bool LastForced { get; set; } = false;

        /// <summary>是否正在执行（进程内标志，**不落盘**：崩溃后必须能自愈）</summary>
        [JsonIgnore]
        public bool Running { get; set; } = false;
    }

    /// <summary>执行前提（单一条件 + 取否，旧版 TaskScheduler.cs:76-88）</summary>
    public class TaskCondition
    {
        /// <summary>always / online_count / boss_defeated / player_online</summary>
        [JsonProperty("type")]
        public string Type { get; set; } = "always";

        [JsonProperty("not")]
        public bool Not { get; set; } = false;

        [JsonProperty("params")]
        public ConditionParams Params { get; set; } = new();
    }

    /// <summary>条件参数（旧版 TaskScheduler.cs:90-96；min=0 / max=9999 闭区间）</summary>
    public class ConditionParams
    {
        [JsonProperty("min")] public int Min { get; set; } = 0;
        [JsonProperty("max")] public int Max { get; set; } = 9999;
        [JsonProperty("bossNames")] public List<string> BossNames { get; set; } = new();
        [JsonProperty("playerNames")] public List<string> PlayerNames { get; set; } = new();
    }

    /// <summary>
    /// 单条命令执行结果（旧版 TaskScheduler.cs:98-106 的 4 个字段 + 本件新增的 3 个）。
    ///
    /// 新增字段是本件必改缺陷之二（失败检测）的落点。旧版**忽略 HandleCommand 的返回值、
    /// 且 HandleCommand 在任何路径都返回 true**（TShock 源码 Commands.cs:715-732），
    /// 于是两类命令全被记成成功：
    ///   - 不存在的命令（"Invalid command entered"）
    ///   - `AllowServer=false` 的仅游戏内命令（"You must use this command in-game."，TShock 内置共 24 处）
    /// 新增：
    ///   status      success / failed / not_applicable / timeout —— 界面按它显示"成功/失败/不适用"
    ///   statusText  上面的中文说明（界面直接显示，不需要前端再映射一遍）
    ///   errorKind   机器可读的分类（unknown_command / permission_denied / not_applicable /
    ///              server_not_ready / wait_overflow / exception），供排障与统计
    ///   success     保留旧字段，语义收紧为"真的执行成功"（status == "success"）
    /// 旧记录（本字段缺失）反序列化后 Status 为空，界面按 success 字段回退显示，
    /// 所以沿用旧表**不需要迁移历史数据**。
    /// </summary>
    public class TaskCommandLog
    {
        [JsonProperty("index")] public int Index { get; set; }
        [JsonProperty("command")] public string Command { get; set; } = "";
        [JsonProperty("success")] public bool Success { get; set; }
        [JsonProperty("output")] public string Output { get; set; } = "";
        [JsonProperty("error")] public string Error { get; set; } = "";
        [JsonProperty("status")] public string Status { get; set; } = "";
        [JsonProperty("statusText")] public string StatusText { get; set; } = "";
        [JsonProperty("errorKind")] public string ErrorKind { get; set; } = "";
    }

    /// <summary>
    /// 一次任务执行记录（旧版 TaskScheduler.cs:108-124）。
    /// 字段名不动（表结构沿用旧版同名同结构，历史日志不丢）。
    /// </summary>
    public class TaskExecutionLog
    {
        public long Id { get; set; }
        public string TaskId { get; set; } = "";
        public string TaskName { get; set; } = "";
        public DateTime TriggeredAt { get; set; }
        public string TriggerMode { get; set; } = "";
        public bool ConditionResult { get; set; }
        public bool Skipped { get; set; }
        public string Status { get; set; } = "";
        public DateTime? StartedAt { get; set; }
        public DateTime? CompletedAt { get; set; }
        public long DurationMs { get; set; }
        public List<TaskCommandLog> Commands { get; set; } = new();
        public string ErrorSummary { get; set; } = "";
    }

    /// <summary>
    /// 任务配置的**服端存储**（游戏服侧）。
    ///
    /// 只接收宿主下发或读取本件自己的配置，不读取旧版文件。
    ///
    /// 为什么必须落盘：宿主不可达、下发失败、游戏服重启这三种情况下，任务配置一旦只在内存里，
    /// 重启后到"下一次下发成功"之前所有自动任务都不会执行（静默失效）。
    /// 旧版把 lastDailyRunAt 落盘也正是同一个理由。
    ///
    /// 文件结构 = 旧版 TaskConfig 的 `tasks` 数组原样，外加三个**协议字段**：
    ///   version    宿主侧单调版本号（服端据此拒绝乱序到达的旧载荷）
    ///   updatedAt  最后一次生效时间（排障用）
    ///   source     这份配置从哪来（rest / file / default），排障用
    /// version 也写进文件：游戏服重启后内存里的版本号会归零，若文件里不记，
    /// "重启后收到一个更旧的载荷"就会重新变成可覆盖（陈旧配置顶掉新配置的同一形态）。
    /// </summary>
    public static class TaskConfigStore
    {
        /// <summary>本件自己的配置文件（TShock.SavePath 就是 tshock 目录）</summary>
        public static string FilePath => Path.Combine(TShock.SavePath, "task-scheduler-config.json");

        /// <summary>文件格式（本件自己的；旧版文件是它的子集，可互相反序列化）</summary>
        public sealed class FileModel
        {
            [JsonProperty("version")] public int Version { get; set; }
            [JsonProperty("updatedAt")] public string UpdatedAt { get; set; } = "";
            [JsonProperty("source")] public string Source { get; set; } = "";
            [JsonProperty("tasks")] public List<AutoTask> Tasks { get; set; } = new();
        }

        /// <summary>一次完整生效的配置状态（整体替换保证"原子应用"）</summary>
        public sealed class Applied
        {
            public int Version { get; set; }
            public string UpdatedAt { get; set; } = "";
            /// <summary>rest / file / default</summary>
            public string Source { get; set; } = "default";
            /// <summary>落盘失败原因（空 = 成功）；非空必须让管理员看见</summary>
            public string SaveError { get; set; } = "";
            /// <summary>读取阶段的错误（损坏/权限等），与 SaveError 分开：一个进、一个出</summary>
            public string LoadError { get; set; } = "";
            /// <summary>迁移/载入过程中的说明性备注（进 /status 的 notes）</summary>
            public List<string> Notes { get; set; } = new();
            /// <summary>本地改动计数（服端 /save、/delete 造成，未经宿主下发）</summary>
            public int LocalEdits { get; set; }
        }

        private static readonly object Gate = new object();
        private static Applied _applied = new();

        /// <summary>当前生效状态（只读快照）</summary>
        public static Applied Current
        {
            get { lock (Gate) return _applied; }
        }

        /// <summary>当前任务列表（深拷贝：调用方改动不会污染存储）</summary>
        public static List<AutoTask> Tasks
        {
            get
            {
                lock (Gate)
                {
                    return _appliedTasks.Select(Clone).ToList();
                }
            }
        }

        private static List<AutoTask> _appliedTasks = new();

        /// <summary>克隆一个任务（含条件与命令列表；照旧版 SaveTaskApi 的"整体替换"语义）</summary>
        public static AutoTask Clone(AutoTask t)
        {
            return new AutoTask
            {
                Id = t.Id,
                Name = t.Name,
                Enabled = t.Enabled,
                TriggerMode = t.TriggerMode,
                IntervalSeconds = t.IntervalSeconds,
                DailyTime = t.DailyTime,
                Condition = new TaskCondition
                {
                    Type = t.Condition?.Type ?? "always",
                    Not = t.Condition?.Not ?? false,
                    Params = new ConditionParams
                    {
                        Min = t.Condition?.Params?.Min ?? 0,
                        Max = t.Condition?.Params?.Max ?? 9999,
                        BossNames = new List<string>(t.Condition?.Params?.BossNames ?? new List<string>()),
                        PlayerNames = new List<string>(t.Condition?.Params?.PlayerNames ?? new List<string>()),
                    },
                },
                ExecMode = t.ExecMode,
                Commands = new List<string>(t.Commands ?? new List<string>()),
                LastRunAt = t.LastRunAt,
                LastDailyRunAt = t.LastDailyRunAt,
                LastRunStatus = t.LastRunStatus,
                RunCount = t.RunCount,
                LastForced = t.LastForced,
                Running = t.Running,
            };
        }

        /// <summary>只读取当前配置路径；不存在时使用默认值，不读取旧版文件。绝不在读取失败后自动写盘。</summary>
        public static void Load()
        {
            lock (Gate)
            {
                var applied = new Applied { Source = "default" };
                List<AutoTask> tasks;

                if (File.Exists(FilePath))
                {
                    if (TryReadFile(FilePath, out var model, out var err))
                    {
                        tasks = model.Tasks;
                        applied.Version = model.Version;
                        applied.UpdatedAt = model.UpdatedAt;
                        applied.Source = "file";
                        NormalizeAll(tasks);
                        // 起点修正（D1）：没有历史第一次运行时间的任务，以"现在"为起点，
                        // 它在启动后的一个完整间隔内不会触发（旧版是立刻触发）。
                        var seeded = SeedMissingLastRunAt(tasks);
                        if (seeded > 0)
                        {
                            applied.Notes.Add(
                                $"{seeded} 个任务没有历史执行时间，已以当前时间为起点（不会在开服后立即触发一次）");
                        }
                    }
                    else
                    {
                        var backup = BackupCorrupt(FilePath);
                        applied.LoadError = $"任务配置文件无法解析（{err}）"
                            + (backup != null ? $"；已另存为 {backup}" : "")
                            + "；当前以空配置运行，且不会覆盖磁盘上的原文件";
                        TShock.Log.ConsoleError($"{TaskSchedulerEngine.LogPrefix} {applied.LoadError}");
                        tasks = new List<AutoTask>();
                    }
                }
                else
                {
                    tasks = new List<AutoTask>();
                }

                _appliedTasks = tasks;
                _applied = applied;
            }
        }

        /// <summary>原子应用一份来自宿主的整份配置</summary>
        public static Applied Apply(int version, List<AutoTask> tasks, out string error)
        {
            error = "";
            lock (Gate)
            {
                NormalizeAll(tasks);
                var applied = new Applied
                {
                    Version = version,
                    UpdatedAt = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss"),
                    Source = "rest",
                    LocalEdits = 0,
                };
                SaveUnlocked(tasks, applied, out var saveErr);
                applied.SaveError = saveErr;
                _appliedTasks = tasks;
                _applied = applied;
                if (saveErr != "")
                {
                    TShock.Log.ConsoleError($"{TaskSchedulerEngine.LogPrefix} 宿主下发的配置落盘失败：{saveErr}");
                }
                return applied;
            }
        }

        /// <summary>服端本地改动（/save、/delete）后的落盘</summary>
        public static Applied SaveLocal()
        {
            lock (Gate)
            {
                var applied = new Applied
                {
                    Version = _applied.Version,
                    UpdatedAt = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss"),
                    Source = _applied.Source,
                    LocalEdits = _applied.LocalEdits + 1,
                    Notes = _applied.Notes,
                };
                SaveUnlocked(_appliedTasks, applied, out var saveErr);
                applied.SaveError = saveErr;
                _applied = applied;
                return applied;
            }
        }

        /// <summary>替换内存里的任务列表（供 /save、/delete 与调度器写回运行期字段用）</summary>
        public static void ReplaceTasks(List<AutoTask> tasks)
        {
            lock (Gate)
            {
                _appliedTasks = tasks;
            }
        }

        /// <summary>某任务此刻是否正在执行</summary>
        public static bool IsRunning(string id)
        {
            lock (Gate)
            {
                var t = _appliedTasks.FirstOrDefault(x => x.Id == id);
                return t != null && t.Running;
            }
        }

        /// <summary>
        /// **原子占位**：判断"没在执行"并置位，顺便更新触发时刻的运行期字段。
        ///
        /// 旧版把这三件事拆在三个地方、且跨线程：
        ///   tick 线程读 `task.Running`（旧版 :254）→ 另一个线程里 `task.Running = true`（:358）
        ///   → `task.LastRunAt = DateTime.Now`（:267）
        /// 检查与置位之间的窗口里，下一次 tick（1 秒后）可能再次判定"到点且没在跑"，
        /// 于是同一个任务被触发两次（D2）。本件把判断+置位放进同一把锁里。
        ///
        /// @param isDaily true 时同时写 LastDailyRunAt（旧版 :270；daily 的"当天已跑"以**触发时刻**为准，
        ///                所以即使条件不满足、执行被跳过，当天也不会再试一次——这是旧版既定语义）
        /// </summary>
        public static bool TryBeginRun(string id, DateTime now, bool isDaily)
        {
            lock (Gate)
            {
                var t = _appliedTasks.FirstOrDefault(x => x.Id == id);
                if (t == null) return false;
                if (t.Running) return false;

                t.Running = true;
                t.RunCount++;
                t.LastRunAt = now;
                if (isDaily) t.LastDailyRunAt = now;

                // 先把"新的触发时刻"落盘，再把内存状态标成 running。
                // 顺序很关键：落盘时 LastRunStatus 仍是上一次的**终态**，
                // 这样进程若在执行中被强杀，重启后不会看到一条永远停在 "running" 的状态
                // （Running 本身不落盘，重启即 false，能自愈）。
                PersistRuntimeUnlocked();
                t.LastRunStatus = "running";
                return true;
            }
        }

        /// <summary>
        /// 执行收尾：释放占位 + 写回终态并落盘（旧版 finally :437-438 的等价物 + 落盘）。
        ///
        /// 旧版的 LastRunAt 在这里**再写一次**（:437）：所以对于执行耗时超过间隔的任务，
        /// 实际间隔是"上一次执行结束 + 间隔"；快任务则以触发时刻起算。本件保持这一语义。
        /// </summary>
        public static void EndRun(string id, DateTime now, string status, bool force)
        {
            lock (Gate)
            {
                var t = _appliedTasks.FirstOrDefault(x => x.Id == id);
                if (t == null) return;
                t.Running = false;
                t.LastRunAt = now;
                t.LastRunStatus = status;
                t.LastForced = force;
                PersistRuntimeUnlocked();
            }
        }

        /// <summary>上次运行期落盘时间（节流用）</summary>
        private static DateTime _lastRuntimePersist = DateTime.MinValue;

        /// <summary>
        /// 落盘运行期状态（调用方必须已持 Gate）。
        ///
        /// 为什么要单独做一次落盘：lastRunAt 必须跨重启保留（D1），否则每次开服都会
        /// 立刻触发一次全部 interval 任务。旧版压根不落盘这个字段，正因如此才有 D1。
        ///
        /// 节流：同一秒内不重复写（interval 最小粒度是秒，1 秒一次写盘可以接受；
        /// 且这里跳过 .bak 备份——备份是给"配置改动"用的，运行期时间戳丢了代价极小）。
        /// </summary>
        private static void PersistRuntimeUnlocked()
        {
            var now = DateTime.Now;
            if ((now - _lastRuntimePersist).TotalMilliseconds < 1000) return;
            _lastRuntimePersist = now;
            var applied = new Applied
            {
                Version = _applied.Version,
                UpdatedAt = now.ToString("yyyy-MM-dd HH:mm:ss"),
                Source = _applied.Source,
                LocalEdits = _applied.LocalEdits,
                Notes = _applied.Notes,
            };
            SaveUnlocked(_appliedTasks, applied, out var err, backup: false);
            applied.SaveError = err;
            _applied = applied;
        }

        /// <summary>
        /// 写盘（调用方必须已持 Gate 或走 Apply/SaveLocal）。
        /// 失败**不抛**，把原因回给调用方——它必须一路带到 /status 与宿主 probe 上，
        /// 否则"配置只活在内存里、重启就没了"这件事没人知道。
        /// </summary>
        private static void SaveUnlocked(List<AutoTask> tasks, Applied applied, out string error, bool backup = true)
        {
            error = "";
            try
            {
                var dir = Path.GetDirectoryName(FilePath);
                if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir))
                    Directory.CreateDirectory(dir);

                var model = new FileModel
                {
                    Version = applied.Version,
                    UpdatedAt = applied.UpdatedAt,
                    Source = applied.Source,
                    Tasks = tasks,
                };
                var json = JsonConvert.SerializeObject(model, Formatting.Indented);
                var tmp = FilePath + ".tmp";
                File.WriteAllText(tmp, json);
                // 先备份再替换（旧版直接 WriteAllText，写到一半掉电就得到半个文件，
                // 下一次启动会按 D29 的路径把任务清空）。
                // backup=false 用于"纯运行期时间戳"的落盘（每秒可能发生），避免无谓的写放大。
                if (backup && File.Exists(FilePath))
                {
                    try { File.Copy(FilePath, FilePath + ".bak", true); }
                    catch (Exception ex) { TShock.Log.ConsoleWarn($"{TaskSchedulerEngine.LogPrefix} 备份配置失败：{ex.Message}"); }
                }
                if (File.Exists(FilePath)) File.Delete(FilePath);
                File.Move(tmp, FilePath);
            }
            catch (Exception ex)
            {
                error = ex.Message;
            }
        }

        /// <summary>读本件的配置文件；失败给出原因（不抛）</summary>
        private static bool TryReadFile(string path, out FileModel model, out string error)
        {
            model = new FileModel();
            error = "";
            try
            {
                var json = File.ReadAllText(path);
                var parsed = JsonConvert.DeserializeObject<FileModel>(json);
                if (parsed == null)
                {
                    error = "文件内容为空或不是 JSON 对象";
                    return false;
                }
                model = parsed;
                model.Tasks ??= new List<AutoTask>();
                return true;
            }
            catch (Exception ex)
            {
                error = ex.Message;
                return false;
            }
        }

        /// <summary>把损坏文件另存一份（保留证据）；返回备份路径，失败返回 null</summary>
        private static string? BackupCorrupt(string path)
        {
            try
            {
                var backup = $"{path}.corrupt-{DateTime.Now:yyyyMMddHHmmss}";
                File.Copy(path, backup, true);
                return backup;
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"{TaskSchedulerEngine.LogPrefix} 备份损坏配置失败：{ex.Message}");
                return null;
            }
        }

        /// <summary>
        /// 归一：把 null/缺失的字段补成旧版默认值，并**丢弃无法执行的命令项**。
        /// 旧版完全不做归一：一个 `condition: null` 的条目会让 EvaluateCondition 抛 NRE，
        /// 每秒钟炸一次（D6/D13 家族）。这里把 null 变成默认值，坏数据不至于让调度器瘫痪。
        /// </summary>
        public static void NormalizeAll(List<AutoTask> tasks)
        {
            foreach (var t in tasks)
            {
                t.Id ??= "";
                if (t.Id == "") t.Id = Guid.NewGuid().ToString("N");
                t.Name ??= "";
                t.TriggerMode ??= "manual";
                t.DailyTime ??= "00:00";
                t.ExecMode ??= "sequential";
                t.Condition ??= new TaskCondition();
                t.Condition.Type ??= "always";
                t.Condition.Params ??= new ConditionParams();
                t.Condition.Params.BossNames ??= new List<string>();
                t.Condition.Params.PlayerNames ??= new List<string>();
                t.Commands ??= new List<string>();
                // 命令项里的 null 元素：HandleCommand 会因为 text[0] 越界抛异常（旧版靠 catch 兜住，
                // 但那条命令会被记成"执行异常"）。这里直接折成空串，由执行器给"命令为空"的明确结论。
                for (int i = 0; i < t.Commands.Count; i++)
                    t.Commands[i] ??= "";
                if (t.LastRunAt.Kind != DateTimeKind.Unspecified && t.LastRunAt.Kind != DateTimeKind.Local)
                    t.LastRunAt = t.LastRunAt.ToLocalTime();
                if (t.LastDailyRunAt.Kind != DateTimeKind.Unspecified && t.LastDailyRunAt.Kind != DateTimeKind.Local)
                    t.LastDailyRunAt = t.LastDailyRunAt.ToLocalTime();
            }
        }

        /// <summary>
        /// D1 的修法：给没有历史 lastRunAt 的任务以"当前时间"为起点。
        /// 返回被修正的任务数（调用方记日志/备注，让行为差异可见）。
        /// </summary>
        public static int SeedMissingLastRunAt(List<AutoTask> tasks)
        {
            int n = 0;
            var now = DateTime.Now;
            foreach (var t in tasks)
            {
                if (t.LastRunAt == DateTime.MinValue)
                {
                    t.LastRunAt = now;
                    n++;
                }
            }
            return n;
        }

        /// <summary>宿主下发里的时间字段是否是"未来时间"（时钟回拨 / 脏数据），用于对账提示</summary>
        public static string DescribeClockSkew(List<AutoTask> tasks)
        {
            var now = DateTime.Now;
            var future = tasks.Count(t => t.LastRunAt > now.AddMinutes(5) || t.LastDailyRunAt > now.AddDays(1));
            return future > 0 ? $"有 {future} 个任务的运行期时间戳在未来（可能发生过系统时间回拨）" : "";
        }
    }
}
