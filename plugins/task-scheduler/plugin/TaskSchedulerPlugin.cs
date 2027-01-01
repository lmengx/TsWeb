using System;
using System.Collections.Generic;
using System.Reflection;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;

namespace TsWebTaskScheduler
{
    /// <summary>
    /// 自动任务 —— 游戏服半（TaskScheduler.dll）。
    ///
    /// 这是旧版 TsWeb「自动任务」功能的独立插件化。**为什么必须有游戏服半**：
    ///   - 触发判定要读**本服**状态：在线人数、指定玩家是否在线、BOSS 是否已被击败
    ///     （图鉴击杀数 Main.BestiaryTracker，宿主进程根本读不到）；
    ///   - 执行要**在游戏主线程**上跑 TShock 命令（见 TaskSchedulerDispatcher 的说明）。
    ///   规格里另一个方案是"宿主通过 POST /api/base/players/command（rawcmd）执行命令"，
    ///   本件**没有**采用：那条路径依赖改梅 TShock 的 API token 所属账号/用户组
    ///   是否具备 `tshock.rest.command` 权限。一旦不具备，任务会**全部静默失败**
    ///   （rawcmd 的失败形态是"什么都没发生"，这正是本件要消灭的 D-静默失败）。
    ///   而按既有 promotion/online-stats/base 三个插件的成熟范式走"插件自身注册 REST 命令"，
    ///   权限与形态都由本插件自己掌握，可自证、可排障。
    ///
    /// 职责划分：
    ///   宿主半（plugins/task-scheduler/index.js）  任务配置的增删改查、持久化、下发、
    ///                                             重试/连接恢复重推/周期对账、界面、审计
    ///   游戏服半（本件）                          调度节拍、条件求值、命令执行、执行记录落库、
    ///                                             旧版配置与旧表兼容
    ///
    /// 热重载约定（本仓 AGENTS.md）：TsWebHost 反射加载后会**直接调用 Initialize()**，
    /// 因此 Initialize 不依赖任何一次性启动事件，并且先摘同名路由/钩子再注册，重复加载不残留。
    /// </summary>
    [ApiVersion(2, 1)]
    public class TaskSchedulerPlugin : TerrariaPlugin
    {
        public override string Name => "TaskScheduler";
        public override string Author => "TSWeb";
        public override string Description =>
            "自动任务（游戏服半）：按宿主下发的任务配置，按手动/间隔/每日触发，判定在线人数、BOSS 击败、指定玩家在线等条件后执行命令";
        public override Version Version => new(0, 1, 0);

        /// <summary>
        /// 本插件注册的 REST 路由（卸载时按此清单反注册）。
        ///
        /// 前 7 条是**旧版契约**（旧版 TsWeb/plugin/Main.cs:252-258 注册的路径），逐字沿用；
        /// 其中 log/logs 与 log/detail/logs/detail 是同一实现的**两个别名**——
        /// 旧版代码与规格 §9.3 用的是 "log"/"log/detail"，而本次需求文字里写的是 "logs"/"logs/detail"。
        /// 两者都注册，谁也不用改（别名是零成本的）。
        /// 后 2 条是本件新增的"下发 + 自证"协议端点（照 plugins/promotion 的做法）。
        /// </summary>
        private static readonly string[] OwnRoutes =
        {
            // 旧版契约
            "/data/tasks/list",
            "/data/tasks/get",
            "/data/tasks/save",
            "/data/tasks/delete",
            "/data/tasks/run",
            "/data/tasks/log",
            "/data/tasks/log/detail",
            // 旧版契约的别名（需求文字里的命名）
            "/data/tasks/logs",
            "/data/tasks/logs/detail",
            // 新增协议
            "/data/tasks/snapshot",
            "/data/tasks/status",
        };

        public TaskSchedulerPlugin(Main game) : base(game)
        {
            Order = 1;
        }

        public override void Initialize()
        {
            // 先摘（热重载时旧实例可能没走 Dispose）再注册，保证幂等
            RemoveOwnRoutes();

            // 权限沿用其它 data.* 端点的既有权限（与 promotion/online-stats/base 一致）：
            // 服端 REST 只是"宿主到游戏服"的通道，真正的管理员边界在宿主侧
            // （宿主全部端点都是 admin-only，见 plugins/task-scheduler/index.js 的鉴权注释）。
            foreach (var route in OwnRoutes)
            {
                TShock.RestApi.Register(new SecureRestCommand(route, Dispatch(route), "data.rest.invsee"));
            }

            // 调度器：1 秒节拍 + 世界就绪门 + 主线程排空 + 配置载入（仅当前文件）
            TaskSchedulerEngine.Initialize(this);

            var applied = TaskConfigStore.Current;
            TShock.Log.ConsoleInfo(
                $"{TaskSchedulerEngine.LogPrefix} REST 路由已注册 {OwnRoutes.Length} 条（/data/tasks/*）；"
                + $"配置文件 {TaskConfigStore.FilePath}；"
                + $"来源 {applied.Source}；version={applied.Version}；任务 {TaskConfigStore.Tasks.Count} 个");
            if (!string.IsNullOrEmpty(applied.SaveError))
            {
                // 配置改不动是"下次重启就丢配置"的前兆，必须显式报出来
                TShock.Log.ConsoleError(
                    $"{TaskSchedulerEngine.LogPrefix} 任务配置落盘失败：{applied.SaveError}"
                    + "（当前改动只在内存里，重启会丢失）");
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                try
                {
                    TaskSchedulerEngine.Dispose();
                }
                catch (Exception ex)
                {
                    TShock.Log.ConsoleError($"{TaskSchedulerEngine.LogPrefix} 停止调度器失败: {ex.Message}");
                }
                RemoveOwnRoutes();
            }
            base.Dispose(disposing);
        }

        /// <summary>
        /// 按路由分派到具体实现。
        ///
        /// 为什么用一个分派器而不是 11 个方法组：RestCommand 需要的是
        /// <c>Rests.RestCommandD</c>（委托类型，不是 Func），而路由清单是数据（OwnRoutes），
        /// 分派器让"注册"与"反注册"共用同一份清单，不会出现"注册了但没反注册"的漏项。
        ///
        /// 任何实现抛出的异常都在这里兜住并变成 **HTTP 500 + 错误正文**：
        /// 旧版的每个端点各自 try/catch（漏一个就是 500 空正文，调用方无从判断），
        /// 这里统一兜底，"失败永不静默"。
        /// </summary>
        private static RestCommandD Dispatch(string route)
        {
            return args =>
            {
                try
                {
                    return route.ToLowerInvariant() switch
                    {
                        "/data/tasks/list" => TaskSchedulerEndpoints.List(args),
                        "/data/tasks/get" => TaskSchedulerEndpoints.Get(args),
                        "/data/tasks/save" => TaskSchedulerEndpoints.Save(args),
                        "/data/tasks/delete" => TaskSchedulerEndpoints.Delete(args),
                        "/data/tasks/run" => TaskSchedulerEndpoints.Run(args),
                        "/data/tasks/log" or "/data/tasks/logs" => TaskSchedulerEndpoints.LogList(args),
                        "/data/tasks/log/detail" or "/data/tasks/logs/detail" => TaskSchedulerEndpoints.LogDetail(args),
                        "/data/tasks/snapshot" => TaskSchedulerEndpoints.Snapshot(args),
                        "/data/tasks/status" => TaskSchedulerEndpoints.Status(args),
                        _ => new RestObject("404") { { "error", $"未实现的路由 {route}" } },
                    };
                }
                catch (Exception ex)
                {
                    TShock.Log.ConsoleError($"{TaskSchedulerEngine.LogPrefix} {route} 处理失败: {ex}");
                    return new RestObject("500") { { "error", ex.Message }, { "route", route } };
                }
            };
        }

        /// <summary>
        /// 反注册本插件注册的 REST 路由（反射摘除，对齐 base / online-stats / promotion 插件与
        /// 旧版 Main.CleanupRestApiRoutes 的做法：Detach 与该方法手写，不改共享宿主）。
        /// </summary>
        private static void RemoveOwnRoutes()
        {
            try
            {
                var commandsField = typeof(Rests.Rest).GetField("commands",
                    BindingFlags.NonPublic | BindingFlags.Instance);
                if (commandsField?.GetValue(TShock.RestApi) is List<RestCommand> cmdList)
                {
                    var set = new HashSet<string>(OwnRoutes, StringComparer.OrdinalIgnoreCase);
                    var removed = cmdList.RemoveAll(c => set.Contains(c.UriTemplate));
                    if (removed > 0)
                    {
                        TShock.Log.ConsoleInfo($"{TaskSchedulerEngine.LogPrefix} REST 路由已反注册: {removed} 条");
                    }
                }
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"{TaskSchedulerEngine.LogPrefix} REST 路由反注册失败: {ex.Message}");
            }
        }
    }
}
