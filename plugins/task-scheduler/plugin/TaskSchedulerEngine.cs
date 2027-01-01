using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using Rests;
using Terraria;
using Terraria.ID;
using TerrariaApi.Server;
using TShockAPI;

namespace TsWebTaskScheduler
{
    /// <summary>
    /// 自动任务 —— 游戏服半的调度与执行内核。
    ///
    /// 语义逐行照搬旧版 TsWeb/plugin/TaskScheduler.cs：
    ///   节拍        OnSecondTick          ← :250-274（1 秒定时器；只判"到点没有"，条件在 ExecuteTask 里判）
    ///   daily 判定  IsDailyTimeDue        ← :277-289（**字符串等值比较 HH:mm** + 当天去重）
    ///   条件求值    EvaluateCondition     ← :295-344（四种 + not 取反；未知类型恒 true）
    ///   执行        ExecuteTask           ← :355-440（force 跳过条件；sequential/concurrent）
    ///   单条命令    ExecuteSingleCommand  ← :442-487
    ///   命令归一    NormalizeCommand      ← :493-507
    ///   wait 匹配   MatchWaitCommand      ← :512-529
    ///
    /// ★ 与旧版的差异（每条都是**必须修**的缺陷，理由见各方法注释与交付报告）★
    ///   D1   lastRunAt 落盘；无历史的任务以"当前时间"为起点，开服后**不会**立刻触发一次
    ///   D2   触发占位（Running）改为**锁内原子**判断+置位，消除"检查与置位之间"的窗口
    ///   D3   任务定义与运行期状态都在 TaskConfigStore 的锁内读写；配置整份替换**不会**丢运行期状态
    ///   D5   命令成功/失败/不适用按**真实结果**记录（旧版无条件 success=true）
    ///   D6   空命令给出明确结论而不是抛 ArgumentOutOfRangeException
    ///   D18  wait 时长上限（旧版无上限，`wait 2000000000` 会占住线程池线程近 25 天）
    ///   D20  命令本体投递到**游戏主线程**执行（旧版在工作线程上直接跑 TShock 命令）
    ///   D21  世界未就绪时**不触发**任务（旧版会在世界加载完之前就跑一遍命令）
    ///
    /// 关于 daily 的语义**刻意保持旧版的字符串等值比较**：
    ///   规格 §11.5 提到可参考 Curfew 的解析（支持跨天/日期区间），但旧版 dailyTime 的既定语义
    ///   是 `DateTime.Now.ToString("HH:mm") != task.DailyTime → 不触发`（旧版 :282），
    ///   且前端是时/分两个下拉框拼出来的严格 HH:mm（TasksView.vue:49-50,111-118）。
    ///   改变这个语义会让"每天 03:00"变成别的意思（例如把 03:00 当成区间起点），
    ///   属于擅自扩大需求。故照旧版实现；要不要支持区间留给后续单独决定（交付报告里已列出）。
    /// </summary>
    public static class TaskSchedulerEngine
    {
        /// <summary>日志前缀。旧版是 <c>[TSWeb]</c>（主插件的一部分）；本件是**独立插件**，
        /// 用 <c>[TaskScheduler]</c> 以免与其它 TSWeb 系插件混淆。
        /// 括号后的**正文逐字沿用旧版**（规格 §8.4 的文案表），便于按原关键字检索日志。</summary>
        public const string LogPrefix = "[TaskScheduler]";

        /// <summary>节拍：1 秒（旧版 TaskScheduler.cs:169 的 timer 周期）</summary>
        private const int TickIntervalMs = 1000;

        /// <summary>
        /// /wait 的上限（毫秒）。旧版没有上限：`int.Parse` 只挡住超过 int.MaxValue 的值，
        /// 一个 `wait 2000000000` 的任务会占住一个线程池线程近 25 天（D18）。
        /// 这里设 24 小时：超过它就不再静默地睡，而是记一条**明确失败**并把原因写进日志。
        /// 24 小时足够覆盖任何"定时动作之间的等待"这一真实用途。
        /// </summary>
        private const int MaxWaitMs = 24 * 60 * 60 * 1000;

        /// <summary>等待主线程执行命令的超时（毫秒）。世界保存大世界时主线程可能忙上十几秒。</summary>
        private const int MainThreadTimeoutMs = 120000;

        /// <summary>BOSS 名称 → NPCID（与旧版 TaskScheduler.cs:139-159 **逐字一致**，顺序也一致）</summary>
        private static readonly Dictionary<string, int> BossNpcIds = new()
        {
            { "史莱姆王", NPCID.KingSlime },
            { "克苏鲁之眼", NPCID.EyeofCthulhu },
            { "世界吞噬者", NPCID.EaterofWorldsHead },
            { "克苏鲁之脑", NPCID.BrainofCthulhu },
            { "蜂后", NPCID.QueenBee },
            { "巨鹿", NPCID.Deerclops },
            { "骷髅王", NPCID.SkeletronHead },
            { "血肉墙", NPCID.WallofFlesh },
            { "史莱姆皇后", NPCID.QueenSlimeBoss },
            { "毁灭者", NPCID.TheDestroyer },
            { "机械骷髅王", NPCID.SkeletronPrime },
            { "双子魔眼", NPCID.Retinazer },
            { "世纪之花", NPCID.Plantera },
            { "石巨人", NPCID.Golem },
            { "猪龙鱼公爵", NPCID.DukeFishron },
            { "光之女皇", NPCID.HallowBoss },
            { "拜月教教徒", NPCID.CultistBoss },
            { "月亮领主", NPCID.MoonLordCore },
        };

        /// <summary>wait 虚拟命令：`wait 60000`（剥掉前缀符号后匹配；旧版 :528 同，IgnoreCase）</summary>
        private static readonly Regex WaitRegex = new(@"^wait\s+(\d+)$", RegexOptions.IgnoreCase | RegexOptions.Compiled);

        private static System.Timers.Timer? _timer;
        private static TerrariaPlugin? _plugin;
        private static int _tickBusy;
        private static bool _initialized;
        /// <summary>执行身份所在用户组（启动时解析一次并缓存；见 ResolveExecutorGroup）。
        /// 全限定名：本文件同时 using 了 System.Text.RegularExpressions 与 TShockAPI，
        /// 而两者都有 Group 类型（Regex 的捕获组 / TShock 的用户组）。</summary>
        private static TShockAPI.Group? _executorGroup;
        private static string _executorGroupNote = "";

        /// <summary>进程内累计触发次数（/status 用；与 DB 计数相互印证）</summary>
        private static long _triggerCount;

        public static long TriggerCount => Interlocked.Read(ref _triggerCount);

        // ═══════════════════════════════════════════════════
        // 生命周期
        // ═══════════════════════════════════════════════════

        /// <summary>
        /// 启动调度器。
        /// 热重载约定（本仓 AGENTS.md）：TsWebHost 反射加载后会**直接调用 Initialize()**，
        /// 因此 Initialize 不依赖任何一次性启动事件，并且先摘旧钩子再挂新的，重复加载不残留。
        /// </summary>
        public static void Initialize(TerrariaPlugin plugin)
        {
            // 先摘旧实例的钩子（热重载时旧实例可能没走 Dispose）
            DetachHooks();

            _plugin = plugin;
            _initialized = true;

            // 配置：冷启动读回本地配置（宿主不可达时任务仍按上次下发的配置工作），
            TaskConfigStore.Load();

            // 执行记录表：沿用旧版同名同结构表（历史记录不丢）+ 补索引 + 收尾遗留 running 记录
            try
            {
                TaskLogStore.CreateTable();
                int swept = TaskLogStore.SweepInterrupted();
                if (swept > 0)
                {
                    TShock.Log.ConsoleWarn(
                        $"{LogPrefix} 把 {swept} 条上次进程遗留的「执行中」记录标记为 interrupted");
                }
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"{LogPrefix} 初始化执行记录表失败: {ex.Message}");
            }

            // 执行身份：旧版硬编码 "superadmin"（TaskScheduler.cs:470）。这里解析一次并**缓存**，
            // 同时对"组不存在"给出明确日志（旧版会拿到 null 组，命令全部因权限不足失败，
            // 但控制台一句话都没有——D8）。
            ResolveExecutorGroup();

            // 世界就绪：冷启动挂 GamePostInitialize；热重载时世界早已加载，直接置位
            // （照本仓 AGENTS.md 的 House 插件范式）
            ServerApi.Hooks.GamePostInitialize.Register(_plugin, OnGamePostInitialize);
            if (!Main.gameMenu)
            {
                MainThreadDispatcher.MarkReady();
            }

            // 主线程排空：命令本体在主线程执行（D20）
            ServerApi.Hooks.GameUpdate.Register(_plugin, OnGameUpdate);

            // 1 秒节拍
            //
            // 先前这里直接 `_timer = new Timer(...)`，**没有先停掉旧定时器**。
            // _timer 是 static：若宿主热重载时只调 Initialize() 而没走 Dispose()
            // （本仓 AGENTS.md 说 TsWebHost 反射加载后会直接调 Initialize，
            //   但"是否先 Dispose 旧实例"是规格 §14.2 明确列为**未确认**的点），
            // 旧定时器就没人引用也没人停——它会继续按 1 秒节奏跑 OnSecondTick，
            // 于是同一个任务被**两个定时器各判一次**，间隔任务可能连触发两次；
            // 每次热重载再叠一个，泄漏还会累积（旧版 D30 就是这一类前科）。
            // 这里不依赖宿主行为：自己先把旧定时器停掉再建新的，重复 Initialize 恒为幂等。
            StopTimer();

            _timer = new System.Timers.Timer(TickIntervalMs);
            _timer.Elapsed += OnSecondTick;
            _timer.AutoReset = true;
            _timer.Start();

            var tasks = TaskConfigStore.Tasks;
            var applied = TaskConfigStore.Current;
            TShock.Log.ConsoleInfo(
                $"{LogPrefix} 自动任务系统已启动，共 {tasks.Count} 个任务"
                + $"（配置来源 {applied.Source}"
                + $"，version={applied.Version}，执行身份 {_executorGroupNote}）");
            if (applied.Notes.Count > 0)
            {
                foreach (var note in applied.Notes) TShock.Log.ConsoleInfo($"{LogPrefix} {note}");
            }
            if (!string.IsNullOrEmpty(applied.LoadError))
            {
                TShock.Log.ConsoleError($"{LogPrefix} 配置读取有问题：{applied.LoadError}");
            }
        }

        /// <summary>
        /// 停掉并释放当前定时器（幂等）。
        /// Initialize 与 Dispose 都走它，保证「先停旧的再建新的」只有一处实现，
        /// 不会出现某条路径漏停导致 1 秒节拍跑两份。
        /// </summary>
        private static void StopTimer()
        {
            if (_timer == null) return;
            try
            {
                _timer.Stop();
                _timer.Elapsed -= OnSecondTick;
                _timer.Dispose();
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleWarn($"{LogPrefix} 停止定时器失败: {ex.Message}");
            }
            _timer = null;
        }

        /// <summary>停止调度器（插件卸载 / 热重载前）</summary>
        public static void Dispose()
        {
            if (!_initialized) return;
            _initialized = false;

            StopTimer();

            DetachHooks();
            MainThreadDispatcher.MarkNotReady();
            _plugin = null;

            TShock.Log.ConsoleInfo($"{LogPrefix} 自动任务系统已停止");
        }

        private static void DetachHooks()
        {
            if (_plugin == null) return;
            try { ServerApi.Hooks.GameUpdate.Deregister(_plugin, OnGameUpdate); }
            catch (Exception ex) { TShock.Log.ConsoleWarn($"{LogPrefix} 注销 GameUpdate 钩子失败: {ex.Message}"); }
            try { ServerApi.Hooks.GamePostInitialize.Deregister(_plugin, OnGamePostInitialize); }
            catch (Exception ex) { TShock.Log.ConsoleWarn($"{LogPrefix} 注销 GamePostInitialize 钩子失败: {ex.Message}"); }
        }

        /// <summary>
        /// 宿主下发了一份新的任务配置（TaskSchedulerEndpoints 调用）。
        ///
        /// 关键保证（每条都对应一个旧版缺陷）：
        ///   1. **按 id 保留运行期状态**（旧版 SaveTaskApi:686-691 的语义）：下发一份新定义
        ///      不应该把 lastRunAt / lastDailyRunAt / runCount / lastRunStatus 清掉，
        ///      否则每个 interval 任务会在每次下发后重新计时（等于把定时器重置）。
        ///   2. **没有历史的任务以"当前时间"为起点**（D1）：新加进来的 interval 任务
        ///      不会在保存后的第一个 tick 就触发一次。
        ///   3. 正在执行的任务**不会被替换**：它的运行期状态由执行器写回，替换会造成两份状态。
        /// </summary>
        public static void ApplySnapshot(List<AutoTask> incoming)
        {
            var previous = TaskConfigStore.Tasks;
            var prevById = new Dictionary<string, AutoTask>(StringComparer.Ordinal);
            foreach (var t in previous) prevById[t.Id] = t;

            var now = DateTime.Now;
            foreach (var t in incoming)
            {
                if (prevById.TryGetValue(t.Id, out var old))
                {
                    // 保留运行期状态（定义字段用新的）
                    t.LastRunAt = old.LastRunAt;
                    t.LastDailyRunAt = old.LastDailyRunAt;
                    t.LastRunStatus = old.LastRunStatus;
                    t.RunCount = old.RunCount;
                    t.LastForced = old.LastForced;
                }
                else
                {
                    // D1：新任务没有历史 → 以当前时间为起点，一个完整间隔内不触发
                    t.LastRunAt = now;
                    t.LastRunStatus = "";
                    t.RunCount = 0;
                }
            }
            TaskConfigStore.ReplaceTasks(incoming);
        }

        // ═══════════════════════════════════════════════════
        // 节拍
        // ═══════════════════════════════════════════════════

        private static void OnGamePostInitialize(EventArgs args)
        {
            MainThreadDispatcher.MarkReady();
            TShock.Log.ConsoleInfo($"{LogPrefix} 世界已就绪，自动任务开始参与调度");
        }

        private static void OnGameUpdate(EventArgs args)
        {
            // 命令本体在主线程执行（D20）
            MainThreadDispatcher.Drain();
        }

        private static void OnSecondTick(object? sender, System.Timers.ElapsedEventArgs e)
        {
            // 防重入：定时器回调可能因为上一次 tick 卡住而叠加（旧版没有任何防重入，
            // 一次慢 tick 会与下一次并发跑同一批任务，靠 Running 标志勉强挡住执行，
            // 但 due 判定会重复发生，见规格 §12 D2）。
            if (Interlocked.CompareExchange(ref _tickBusy, 1, 0) != 0) return;
            try
            {
                TickOnce();
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"{LogPrefix} 调度节拍异常: {ex.Message}");
            }
            finally
            {
                Interlocked.Exchange(ref _tickBusy, 0);
            }
        }

        /// <summary>
        /// 一次节拍：遍历任务，判断"到点没有"，到点就**原子占位**并投递执行。
        ///
        /// 为什么条件判断不在这里做：旧版把条件判断放在 ExecuteTask 里（:373-390），
        /// 而占位与 lastRunAt 的更新在 tick 里（:267-270）。于是"条件不满足"也会消耗掉
        /// 本次触发机会——interval 任务会等一个完整间隔，daily 任务当天**不再重试**。
        /// 这是旧版的既定语义（规格 §5.2 明确写了），本件照搬。
        ///
        /// D21：世界未就绪时整轮跳过（**不消耗触发机会**），而不是像旧版那样
        /// 在世界加载完成之前就把命令跑一遍（大概率全失败，且失败会写进执行记录里误导排障）。
        /// </summary>
        private static void TickOnce()
        {
            if (!MainThreadDispatcher.Ready) return;

            var tasks = TaskConfigStore.Tasks;
            if (tasks.Count == 0) return;

            var now = DateTime.Now;
            foreach (var task in tasks)
            {
                if (!task.Enabled) continue;

                bool due = task.TriggerMode switch
                {
                    "interval" => task.IntervalSeconds > 0 &&
                                  (now - task.LastRunAt).TotalSeconds >= task.IntervalSeconds,
                    "daily" => IsDailyTimeDue(task, now),
                    _ => false, // manual：自动路径恒不触发（旧版 :262）
                };
                if (!due) continue;

                // 原子占位：把旧版"tick 里检查 Running（:254）→ 另一个线程里置位（:358）"
                // 那条存在窗口的路径换成一次锁内的判断+置位（D2）。
                if (!TaskConfigStore.TryBeginRun(task.Id, now, task.TriggerMode == "daily")) continue;

                var captured = task;
                _ = Task.Run(() => ExecuteTask(captured, force: false, forcedTriggerMode: captured.TriggerMode));
            }
        }

        /// <summary>
        /// 每天 HH:mm 触发，且当天只触发一次（旧版 IsDailyTimeDue，:277-289 **逐行照搬**）。
        ///
        /// 已知且**刻意保留**的旧版性质（规格 §5.2 / §12 D9）：
        ///   - 用**服务器进程本地时间**，不理会时区设置；
        ///   - 严格字符串等值比较 "HH:mm"（"3:00" / "03:00 " / "0300" 永不匹配）；
        ///   - **错过的窗口不补跑**（那一分钟服务器没开就当天不跑）；
        ///   - 靠"日期相等"去重：系统时间被往回调时，当天可能不再触发。
        /// 这些都属于"旧版既定语义"，本件不改（改了就与旧版不是同一个功能了）。
        /// </summary>
        private static bool IsDailyTimeDue(AutoTask task, DateTime now)
        {
            if (string.IsNullOrEmpty(task.DailyTime))
                return false;

            if (now.ToString("HH:mm") != task.DailyTime)
                return false;

            if (task.LastDailyRunAt.Date == now.Date)
                return false;

            return true;
        }

        // ═══════════════════════════════════════════════════
        // 条件求值（旧版 :295-344 逐行照搬）
        // ═══════════════════════════════════════════════════

        public static bool EvaluateCondition(TaskCondition condition)
        {
            bool result = condition.Type switch
            {
                "always" => true,
                "online_count" => IsOnlineCountInRange(condition.Params),
                "boss_defeated" => AreBossesDefeated(condition.Params),
                "player_online" => ArePlayersOnline(condition.Params),
                _ => true, // 未知类型恒 true（旧版 :303-304；REST 保存会拒绝未知类型，只有手改文件才可能）
            };

            return condition.Not ? !result : result;
        }

        /// <summary>当前在线人数（旧版 :309-310：p != null &amp;&amp; p.Active）</summary>
        private static int OnlinePlayerCount => TShock.Players.Count(p => p != null && p.Active);

        /// <summary>在线人数闭区间（旧版 :312-316）</summary>
        private static bool IsOnlineCountInRange(ConditionParams p)
        {
            int count = OnlinePlayerCount;
            return count >= p.Min && count <= p.Max;
        }

        /// <summary>
        /// 所选 BOSS **全部**被击败（旧版 :318-331）。
        /// 空列表 = false；名字不认识 = false（这两条都是旧版行为，界面另有警告提示）。
        ///
        /// 击杀数来自 **Main.BestiaryTracker**（图鉴击杀数）——这正是本插件必须落在
        /// 游戏服半的根本原因之一：宿主进程读不到这个数据。
        /// </summary>
        private static bool AreBossesDefeated(ConditionParams p)
        {
            if (p.BossNames == null || p.BossNames.Count == 0)
                return false;

            foreach (var name in p.BossNames)
            {
                if (!BossNpcIds.TryGetValue(name, out var npcId))
                    return false;
                if (GetKillCount(npcId) <= 0)
                    return false;
            }
            return true;
        }

        /// <summary>指定玩家全部在线（旧版 :333-344：名字**完全相等**，区分大小写）</summary>
        private static bool ArePlayersOnline(ConditionParams p)
        {
            if (p.PlayerNames == null || p.PlayerNames.Count == 0)
                return false;

            foreach (var name in p.PlayerNames)
            {
                if (!TShock.Players.Any(pl => pl != null && pl.Active && pl.Name == name))
                    return false;
            }
            return true;
        }

        /// <summary>
        /// 图鉴击杀数（等价于旧版 GetWorldInfo.BossProgress.GetKillCount，:332-341）。
        /// 任何异常（世界未加载、图鉴未初始化、NPCID 不在图鉴映射里）一律返回 0，
        /// 与旧版一致——条件求值绝不能因为读不到数据而抛异常（那会让 tick 反复炸）。
        /// </summary>
        private static int GetKillCount(int npcNetId)
        {
            try
            {
                return Main.BestiaryTracker.Kills.GetKillCount(ContentSamples.NpcBestiaryCreditIdsByNpcNetIds[npcNetId]);
            }
            catch
            {
                return 0;
            }
        }

        // ═══════════════════════════════════════════════════
        // 执行（旧版 :355-487）
        // ═══════════════════════════════════════════════════

        /// <summary>
        /// 执行任务。
        /// force=false（定时触发）：判断条件，不满足则记录 skipped（旧版同；且**触发机会已被消耗**）。
        /// force=true（手动强制）：跳过条件判断直接执行。
        ///
        /// 调用方必须已通过 TaskConfigStore.TryBeginRun 占位（Running=true + lastRunAt 已更新）。
        /// </summary>
        public static void ExecuteTask(AutoTask task, bool force, string forcedTriggerMode)
        {
            Interlocked.Increment(ref _triggerCount);

            var log = new TaskExecutionLog
            {
                TaskId = task.Id,
                TaskName = task.Name,
                TriggeredAt = DateTime.Now,
                // 旧版 :366：force 时把 triggerMode 记成 "manual"（记录"这一次是手动触发的"）
                TriggerMode = force ? "manual" : forcedTriggerMode,
                StartedAt = DateTime.Now,
            };

            // 先落一条 running 记录：进程被强杀/崩溃时也能看到"这次执行发生过"（D26 的修法；
            // 旧版只在结束时写，崩溃后执行记录里什么都不留）。
            log.Status = "running";
            TaskLogStore.InsertStart(log);

            bool finished = false;
            try
            {
                // 1. 条件判断
                bool pass = true;
                if (!force)
                {
                    pass = EvaluateCondition(task.Condition);
                    log.ConditionResult = pass;
                    if (!pass)
                    {
                        log.Status = "skipped";
                        log.Skipped = true;
                        log.CompletedAt = DateTime.Now;
                        log.DurationMs = 0;
                        TaskConfigStore.EndRun(task.Id, DateTime.Now, "skipped", force: false);
                        return;
                    }
                }
                else
                {
                    // 旧版 :393 把强制执行的 ConditionResult 记成 true。
                    // 这是**旧版的谎**：强制执行根本没有求值条件。本件保留 true（保持列语义与旧记录一致，
                    // 否则历史记录与新记录会混着两种意思），但在 triggerMode='manual' 上可判别，
                    // 且宿主界面在详情里对 manual 记录显示「强制执行（未评估条件）」——见交付报告 D16。
                    log.ConditionResult = true;
                }

                // 2. 执行命令
                log.Status = "running";

                if (task.ExecMode == "concurrent")
                {
                    // 旧版 :399-405：每条命令一个 Task，WaitAll 后收集结果。
                    // 旧版的隐患（D19）：任一条命令抛出未被内部捕获的异常时，
                    // Task.WaitAll 抛 AggregateException，已经跑完的结果**全部丢失**，
                    // 最后只留下一句异常消息。本件的 ExecuteSingleCommand 保证**永不抛**
                    // （所有分支都在自己的 try/catch 里返回结果），所以 WaitAll 不会再丢结果；
                    // 另外这里也显式包一层，万一将来有人改坏了也只会退化成"那一条失败"。
                    var results = task.Commands
                        .Select((cmd, i) => Task.Run(() => ExecuteSingleCommand(cmd, i, task.Name)))
                        .ToArray();
                    try
                    {
                        Task.WaitAll(results);
                    }
                    catch (Exception ex)
                    {
                        TShock.Log.ConsoleError(
                            $"{LogPrefix} 任务 {task.Name} 并发执行出现未捕获异常（其余命令结果照常记录）: {ex.Message}");
                    }
                    foreach (var r in results)
                    {
                        if (r.IsCompletedSuccessfully && r.Result != null)
                        {
                            log.Commands.Add(r.Result);
                        }
                        else
                        {
                            // 兜底：把拿不到结果的那一条如实记成失败（绝不静默丢弃）
                            log.Commands.Add(new TaskCommandLog
                            {
                                Index = log.Commands.Count,
                                Command = "(结果获取失败)",
                                Success = false,
                                Status = "failed",
                                StatusText = "失败",
                                ErrorKind = "no_result",
                                Error = r.Exception?.GetBaseException().Message ?? "任务未完成且无异常信息",
                            });
                        }
                    }
                }
                else
                {
                    for (int i = 0; i < task.Commands.Count; i++)
                        log.Commands.Add(ExecuteSingleCommand(task.Commands[i], i, task.Name));
                }

                // 3. 完成：**按真实结果**判定（D5）
                //    成功要求**每一条命令都真的执行成功**；not_applicable（仅游戏内命令）
                //    与 failed 一样算"没做成"，整体记 failed，并在 ErrorSummary 里指名原因。
                var bad = log.Commands.Where(c => !c.Success).ToList();
                log.Status = bad.Count > 0 ? "failed" : "success";
                if (bad.Count > 0)
                {
                    log.ErrorSummary = string.Join("; ", bad.Select(c =>
                        $"[{c.Command}] {(string.IsNullOrEmpty(c.Error) ? c.StatusText : c.Error)}"));
                }

                TaskConfigStore.EndRun(task.Id, DateTime.Now, log.Status, force);
                finished = true;
            }
            catch (Exception ex)
            {
                log.Status = "failed";
                log.ErrorSummary = ex.Message;
                TShock.Log.ConsoleError($"{LogPrefix} 任务 {task.Name} 执行异常: {ex.Message}");
                TaskConfigStore.EndRun(task.Id, DateTime.Now, "failed", force);
                finished = true;
            }
            finally
            {
                log.CompletedAt = DateTime.Now;
                if (log.StartedAt.HasValue)
                    log.DurationMs = (long)(log.CompletedAt.Value - log.StartedAt.Value).TotalMilliseconds;
                // 更新开始时那条 running 记录（更新不到会自动补插）
                TaskLogStore.Finish(log);

                if (!finished)
                {
                    // 走到这里说明在 EndRun 之前出现了无法归类的失败（例如线程被中止）：
                    // 必须释放占位，否则该任务永远不会再触发（旧版会永久卡在 Running=true）。
                    TShock.Log.ConsoleError($"{LogPrefix} 任务 {task.Name} 未正常收尾，强制释放执行占位");
                    TaskConfigStore.EndRun(task.Id, DateTime.Now, "failed", force);
                }
            }
        }

        /// <summary>
        /// 执行单条命令。**保证永不抛异常**（所有分支都返回一个带结论的 TaskCommandLog）。        ///
        /// ★ 失败检测（必改缺陷之二）★
        ///   旧版 :472-478 忽略 `Commands.HandleCommand` 的返回值，无条件 `result.Success = true`。
        ///   而 HandleCommand **在任何路径都返回 true**（TShock 源码 Commands.cs:715-732 的
        ///   三条分支最后统一 `return true;`），所以返回值本身就不可用。
        ///   旧版因此把这两类命令全记成"成功"：
        ///     - 根本没注册的命令（TShock 只回一句 "Invalid command entered"）
        ///     - `AllowServer=false` 的仅游戏内命令（回 "You must use this command in-game."，
        ///       TShock 内置命令里共 24 处；`TSRestPlayer` 的 RealPlayer 恒 false）
        ///   本件在**执行前**做一次分类（这是可靠的手段，不依赖英文错误文案、也不受语言包影响）：
        ///     1. 命令是否注册            → 未注册 = failed(unknown_command)
        ///     2. `cmd.CanRun(tr)`        → 权限不足 = failed(permission_denied)
        ///     3. `cmd.AllowServer`       → 仅游戏内 = not_applicable
        ///   分类之后**仍然真的调用** HandleCommand（除非是空命令/等待命令），
        ///   以便把 TShock 的原始回显抓进 output 作为证据；随后再用输出里的已知文案做一次
        ///   **只降不升**的二次校验，兜住"预检通过但 TShock 仍然拒绝"的情况。
        /// </summary>
        private static TaskCommandLog ExecuteSingleCommand(string? cmd, int index, string taskName)
        {
            var result = new TaskCommandLog { Index = index, Command = cmd ?? "" };

            try
            {
                var normalized = NormalizeCommand(cmd ?? "");
                result.Command = normalized;

                // (A) 空命令：旧版会在 HandleCommand 里 text[0] 越界抛异常（:670 的 text.Remove(0,1)），
                //     被 catch 记成 "Index was outside the bounds of the array" —— 管理员看不懂。
                if (string.IsNullOrWhiteSpace(normalized))
                {
                    return Fail(result, "empty_command", "命令为空：该条目没有可执行内容");
                }

                // (B) 虚拟等待命令 wait <毫秒>
                var match = WaitRegex.Match(StripPrefix(normalized));
                if (match.Success)
                {
                    if (!int.TryParse(match.Groups[1].Value, NumberStyles.Integer,
                            CultureInfo.InvariantCulture, out var ms))
                    {
                        return Fail(result, "wait_overflow",
                            $"等待时长超出可表示范围（{match.Groups[1].Value} 毫秒 > int 上限）");
                    }
                    if (ms > MaxWaitMs)
                    {
                        // 旧版没有上限：会真的睡这么久（占住一个线程池线程）。这里明确失败。
                        return Fail(result, "wait_too_long",
                            $"等待时长 {ms} 毫秒超过上限 {MaxWaitMs} 毫秒（24 小时）：已拒绝执行，"
                            + "以免长时间占用执行线程");
                    }
                    if (ms > 0) Thread.Sleep(ms);
                    result.Success = true;
                    result.Status = "success";
                    result.StatusText = "成功";
                    result.Output = ms > 0 ? $"等待 {ms} 毫秒" : "等待 0 毫秒（未休眠）";
                    return result;
                }

                // (C) 执行前分类
                var tr = CreateExecutor(out var executorError);
                if (tr == null)
                {
                    return Fail(result, "executor_unavailable",
                        $"无法构造执行身份：{executorError}");
                }

                var cmdName = ExtractCommandName(normalized);
                var matches = Commands.ChatCommands.FindAll(c => c.HasAlias(cmdName));

                if (matches.Count == 0 && !tr.AwaitingResponse.ContainsKey(cmdName))
                {
                    // 未注册的命令：仍然调用一次以便抓到 TShock 原文，但结论是失败
                    RunOnMainThread(tr, normalized, result);
                    return Fail(result, "unknown_command",
                        $"未知命令：TShock 中没有注册名为 {cmdName} 的命令（该条不会产生任何动作）");
                }

                if (matches.Count > 0)
                {
                    var runnable = matches.Where(c => c.CanRun(tr)).ToList();
                    if (runnable.Count == 0)
                    {
                        RunOnMainThread(tr, normalized, result);
                        var perms = string.Join(",", matches
                            .SelectMany(c => c.Permissions ?? new List<string>())
                            .Distinct().Take(6));
                        return Fail(result, "permission_denied",
                            $"权限不足：执行身份所在用户组缺少该命令所需权限（{perms}）");
                    }

                    // AllowServer=false 且执行者不是真实玩家 → 命令**一定**会被 TShock 拒绝。
                    // 旧版照跑并记成功；本件照跑（拿到 TShock 原文当证据）但结论是"不适用"。
                    var serverOk = runnable.Where(c => c.AllowServer || tr.RealPlayer).ToList();
                    if (serverOk.Count == 0)
                    {
                        RunOnMainThread(tr, normalized, result);
                        result.Success = false;
                        result.Status = "not_applicable";
                        result.ErrorKind = "not_applicable";
                        result.StatusText = "不适用";
                        result.Error = "仅限游戏内使用的命令（AllowServer=false）："
                            + "任务由控制台身份执行、不是真实玩家，TShock 会拒绝该命令。"
                            + "请改用可在控制台执行的方式（例如 /bc 广播 + 让在线管理员手动操作）";
                        return result;
                    }
                }

                // (D) 真正执行
                RunOnMainThread(tr, normalized, result);

                if (!string.IsNullOrEmpty(result.Error) && result.Status == "failed")
                {
                    // RunOnMainThread 失败（超时/主线程异常）
                    return result;
                }

                // (E) 输出二次校验：只降不升
                var downgraded = ClassifyFromOutput(result.Output, out var kind, out var text);
                if (downgraded)
                {
                    result.Success = false;
                    result.Status = "failed";
                    result.ErrorKind = kind;
                    result.StatusText = text;
                    result.Error = $"TShock 拒绝了该命令（{text}）：{FirstLine(result.Output)}";
                    return result;
                }

                result.Success = true;
                result.Status = "success";
                result.StatusText = "成功";
                return result;
            }
            catch (Exception ex)
            {
                // 兜底：ExecuteSingleCommand 承诺永不抛（调用方的 WaitAll 才不会丢结果）
                return Fail(result, "exception",
                    $"执行异常：{ex.Message}（任务 {taskName} 第 {index + 1} 条命令）");
            }
        }

        /// <summary>把命令投递到主线程执行，并把输出/错误写进 result</summary>
        private static void RunOnMainThread(TSRestPlayer tr, string normalized, TaskCommandLog result)
        {
            string postError;
            bool ok = MainThreadDispatcher.Post(() =>
            {
                Commands.HandleCommand(tr, normalized);
            }, MainThreadTimeoutMs, out postError);

            // 无论成功失败都把已有输出抓下来（TShock 可能既发了错误消息又回了结果）
            try
            {
                var output = tr.GetCommandOutput();
                if (output != null && output.Count > 0)
                {
                    result.Output = string.Join("\n", output.Where(l => !string.IsNullOrEmpty(l)));
                }
            }
            catch (Exception ex)
            {
                result.Error = $"读取命令输出失败：{ex.Message}";
            }

            if (!ok)
            {
                result.Success = false;
                result.Status = "failed";
                result.ErrorKind = "main_thread";
                result.StatusText = "失败";
                result.Error = postError;
            }
        }

        /// <summary>
        /// 从命令输出里识别 TShock 的三种拒绝文案（**只降不升**的二次校验）。
        ///
        /// 为什么不把它当主要判据：这些文案来自语言包，服务器换语言就失配。
        /// 主要判据是执行前的分类（HasAlias / CanRun / AllowServer），与语言无关。
        /// 但作为兜底它很有价值——能抓住"预检认为可以跑、TShock 仍然拒绝"的情况
        /// （插件命令自行判断、PlayerHooks.OnPlayerCommand 拦截等）。
        /// </summary>
        private static bool ClassifyFromOutput(string output, out string kind, out string text)
        {
            kind = "";
            text = "";
            if (string.IsNullOrEmpty(output)) return false;

            if (output.Contains("You must use this command in-game", StringComparison.OrdinalIgnoreCase))
            {
                kind = "not_applicable";
                text = "不适用";
                return true;
            }
            if (output.Contains("You do not have access to this command", StringComparison.OrdinalIgnoreCase))
            {
                kind = "permission_denied";
                text = "失败";
                return true;
            }
            if (output.Contains("Invalid command entered", StringComparison.OrdinalIgnoreCase))
            {
                kind = "unknown_command";
                text = "失败";
                return true;
            }
            return false;
        }

        private static TaskCommandLog Fail(TaskCommandLog result, string kind, string message)
        {
            result.Success = false;
            result.Status = "failed";
            result.ErrorKind = kind;
            result.StatusText = "失败";
            result.Error = message;
            return result;
        }

        private static string FirstLine(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            var idx = s.IndexOf('\n');
            var line = idx < 0 ? s : s.Substring(0, idx);
            return line.Length > 300 ? line.Substring(0, 300) + "…" : line;
        }

        // ═══════════════════════════════════════════════════
        // 执行身份
        // ═══════════════════════════════════════════════════

        /// <summary>
        /// 解析执行身份所在用户组（旧版硬编码 "superadmin"，:470）。
        ///
        /// **执行身份保持 superadmin 是功能必需**：大量命令的正常使用需要权限，
        /// 换一个低权限组会让任务大面积失败（而"谁能配置任务"的边界由宿主侧 admin-only 把住，
        /// 见 plugins/task-scheduler/index.js 的鉴权注释）。
        ///
        /// 但旧版有一个静默失败（D8）：`TShock.Groups.GetGroupByName("superadmin")` 返回 null 时
        /// （组名被改过、组被删过），`new TSRestPlayer(name, null)` 之后所有命令都因权限不足失败，
        /// 控制台一句话都没有。本件：
        ///   1. 优先 superadmin；不存在时按"拥有全部权限（* 或 tshock.superadmin）"的组依次回落；
        ///   2. 全都找不到时**如实记录**，命令仍然执行（尽力而为）并把结论记进执行记录。
        /// </summary>
        private static void ResolveExecutorGroup()
        {
            try
            {
                var g = TShock.Groups.GetGroupByName("superadmin");
                if (g != null)
                {
                    _executorGroup = g;
                    _executorGroupNote = "superadmin";
                    return;
                }

                // 回落：找拥有全部权限的组（TShock 里 superadmin 的典型定义就是 permissions="*"）
                var fallback = TShock.Groups.groups?
                    .FirstOrDefault(x => x != null && x.HasPermission(Permissions.su));
                if (fallback != null)
                {
                    _executorGroup = fallback;
                    _executorGroupNote = $"{fallback.Name}（未找到 superadmin 组，已回落到拥有最高权限的组）";
                    TShock.Log.ConsoleWarn(
                        $"{LogPrefix} 未找到 superadmin 用户组，执行身份回落到 {fallback.Name}；"
                        + "若任务里的命令出现权限不足，请检查该组的权限");
                    return;
                }

                _executorGroup = null;
                _executorGroupNote = "未找到 superadmin 组（也没有可用的最高权限组）";
                TShock.Log.ConsoleError(
                    $"{LogPrefix} 未找到 superadmin 用户组，任务命令可能全部因权限不足失败；"
                    + "请检查 TShock 用户组配置（旧版在这种情况下会静默失败，如本日志所示）");
            }
            catch (Exception ex)
            {
                _executorGroup = null;
                _executorGroupNote = $"解析失败：{ex.Message}";
                TShock.Log.ConsoleError($"{LogPrefix} 解析执行身份用户组失败: {ex.Message}");
            }
        }

        /// <summary>
        /// 构造执行用的 TSRestPlayer。
        /// 组为 null 时**不抛**：TSPlayer 的构造函数能接受 null 组，命令会因为权限不足而失败，
        /// 那个失败会被 ExecuteSingleCommand 的预检判为 permission_denied 并**记录下来**——
        /// 这正是旧版缺的那一环（旧版会静默地全都"成功"）。
        /// </summary>
        private static TSRestPlayer? CreateExecutor(out string error)
        {
            error = "";
            try
            {
                if (_executorGroup == null) ResolveExecutorGroup();
                var tr = new TSRestPlayer("TaskExecutor", _executorGroup!);
                if (_executorGroup == null)
                {
                    error = "没有可用的执行用户组（未找到 superadmin）";
                    // 仍然返回执行者：让命令按"权限不足"被记录，而不是整条命令没有结论
                    return tr;
                }
                return tr;
            }
            catch (Exception ex)
            {
                error = ex.Message;
                return null;
            }
        }

        // ═══════════════════════════════════════════════════
        // 命令文本处理（旧版 :493-529 逐行照搬）
        // ═══════════════════════════════════════════════════

        /// <summary>
        /// 命令规范化：不以执行符号或静默符号开头时，自动追加执行符号前缀。
        /// 这样任务里可以直接写 "broadcast hello" 而无需手动加 "/"。
        /// </summary>
        public static string NormalizeCommand(string cmd)
        {
            if (string.IsNullOrWhiteSpace(cmd))
                return cmd;

            var trimmed = cmd.Trim();
            var specifier = string.IsNullOrWhiteSpace(Commands.Specifier) ? "/" : Commands.Specifier;
            var silentSpecifier = string.IsNullOrWhiteSpace(Commands.SilentSpecifier) ? "." : Commands.SilentSpecifier;

            if (trimmed.StartsWith(specifier, StringComparison.Ordinal) ||
                trimmed.StartsWith(silentSpecifier, StringComparison.Ordinal))
                return trimmed;

            return specifier + trimmed;
        }

        /// <summary>剥掉命令前缀符号（执行符号或静默符号），只剥一个（旧版 :518-526 同）</summary>
        private static string StripPrefix(string cmd)
        {
            var body = (cmd ?? "").Trim();
            foreach (var prefix in new[] { Commands.Specifier, Commands.SilentSpecifier })
            {
                if (!string.IsNullOrEmpty(prefix) && body.StartsWith(prefix, StringComparison.Ordinal))
                {
                    body = body.Substring(prefix.Length);
                    break;
                }
            }
            return body;
        }

        /// <summary>
        /// 从"已归一"的命令里取命令名（小写）。
        /// 与 TShock HandleCommand 的解析保持一致：剥掉前缀后，取到第一个空白为止。
        /// </summary>
        private static string ExtractCommandName(string normalized)
        {
            var body = StripPrefix(normalized);
            if (body.Length == 0) return "";
            int i = 0;
            while (i < body.Length && !char.IsWhiteSpace(body[i])) i++;
            return body.Substring(0, i).ToLowerInvariant();
        }

        // ═══════════════════════════════════════════════════
        // 供端点使用的辅助
        // ═══════════════════════════════════════════════════

        /// <summary>调度器状态（/status 自证用）</summary>
        public static object Status()
        {
            return new
            {
                running = _initialized && _timer != null,
                tickIntervalMs = TickIntervalMs,
                worldReady = MainThreadDispatcher.Ready,
                mainThreadQueue = MainThreadDispatcher.Pending,
                executorGroup = _executorGroupNote,
                executorGroupResolved = _executorGroup?.Name ?? "",
                triggerCount = TriggerCount,
                bossNames = BossNpcIds.Keys.ToArray(),
                waitMaxMs = MaxWaitMs,
                mainThreadTimeoutMs = MainThreadTimeoutMs,
            };
        }

        /// <summary>BOSS 名称表（端点用它回显"服端认得哪些名字"）</summary>
        public static IReadOnlyCollection<string> KnownBossNames => BossNpcIds.Keys;

        /// <summary>手动执行（REST /data/tasks/run 调用）。返回 (ok, error)</summary>
        public static bool TryRunManual(string id, bool force, out string error)
        {
            error = "";
            var task = TaskConfigStore.Tasks.FirstOrDefault(t => t.Id == id);
            if (task == null)
            {
                error = "任务不存在";
                return false;
            }
            if (!TaskConfigStore.TryBeginRun(id, DateTime.Now, task.TriggerMode == "daily"))
            {
                error = "任务正在执行中";
                return false;
            }
            var captured = task;
            _ = Task.Run(() => ExecuteTask(captured, force, captured.TriggerMode));
            TShock.Log.ConsoleInfo($"{LogPrefix} 任务手动执行: {captured.Name} (force={force})");
            return true;
        }
    }
}
