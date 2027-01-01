using System;
using System.Collections.Concurrent;
using System.Threading;
using TShockAPI;

namespace TsWebTaskScheduler
{
    /// <summary>
    /// 游戏主线程投递器：把"必须在主线程上做的事"从调度工作线程搬到 GameUpdate 主循环里执行。
    ///
    /// ★ 这是旧版 D20 的修法（规格 §12 D20 / §13.6 第 4 点）★
    ///   旧版 ExecuteSingleCommand 在 `Task.Run(...)` 出来的线程池线程上**直接**调用
    ///   `Commands.HandleCommand`（旧版 TaskScheduler.cs:271 → 442-487）。
    ///   而 TShock 的命令处理器大量假设"当前在主线程"：读写世界图格、NPC/物品集合、
    ///   网络发送、`Main.*` 静态状态。在别的线程上执行属于未定义行为——
    ///   典型表现是随机的集合修改异常、物品/NPC 状态错乱，或者干脆不生效且没有任何日志。
    ///
    ///   正确做法是：**命令本体在主线程执行，等待（/wait）留在工作线程**。
    ///   本类的 Post 就是这条边界：工作线程 Post 一个动作并阻塞等待它完成（带超时），
    ///   主线程在 GameUpdate 里把队列排空。这样：
    ///     - 命令在主线程执行（安全）；
    ///     - /wait 的 Thread.Sleep 仍在工作线程（不会冻住服务器）；
    ///     - 并发模式的多条命令仍可并行提交（各自等自己的完成信号）。
    ///
    /// ★ 这也是 D21 的配套：世界没加载完（GameUpdate 还不跑）时 Post 会超时失败并
    ///   给出明确原因，而不是像旧版那样"在世界加载完之前就把命令跑一遍、失败了也没人知道"。
    ///   世界就绪由 TaskSchedulerEngine 通过 GamePostInitialize 显式置位。
    /// </summary>
    internal static class MainThreadDispatcher
    {
        private static readonly ConcurrentQueue<Action> Queue = new();

        /// <summary>世界是否已就绪（GamePostInitialize 触发，或热重载时 Main.gameMenu == false）</summary>
        private static volatile bool _ready;

        /// <summary>每 tick 最多排空多少个动作（防止一次 tick 被大量任务拖长；60fps 下 32 个足够）</summary>
        private const int DrainBudgetPerTick = 32;

        public static bool Ready => _ready;

        /// <summary>待执行动作数（/status 的排障字段）</summary>
        public static int Pending => Queue.Count;

        /// <summary>标记世界已就绪（幂等）</summary>
        public static void MarkReady()
        {
            _ready = true;
        }

        /// <summary>世界卸载/插件卸载时复位</summary>
        public static void MarkNotReady()
        {
            _ready = false;
        }

        /// <summary>
        /// 把动作投递到主线程并**等待它执行完成**。
        ///
        /// @return true=动作已在主线程执行完毕；false=未能执行（error 说明原因）。
        /// 失败原因必须一路带到执行记录里（"失败永不静默"），所以这里用 out 参数而不是抛异常。
        ///
        /// 注意超时的语义：超时后动作**可能仍会在之后被执行**（已经进了队列）。
        /// 调用方据此记为失败是对的（本次没有拿到结果），但错误文案里要说清这一点，
        /// 免得管理员以为"命令一定没跑"。
        /// </summary>
        public static bool Post(Action action, int timeoutMs, out string error)
        {
            error = "";
            if (!_ready)
            {
                error = "游戏主线程尚未就绪（世界还没加载完成），命令未执行";
                return false;
            }

            var done = new ManualResetEventSlim(false);
            Exception? captured = null;
            Queue.Enqueue(() =>
            {
                try { action(); }
                catch (Exception ex) { captured = ex; }
                finally
                {
                    try { done.Set(); } catch { /* 等待方已超时/释放：忽略 */ }
                }
            });

            if (!done.Wait(timeoutMs))
            {
                error = $"等待游戏主线程执行超时（{timeoutMs} 毫秒）：主线程可能正忙（世界保存/加载中）"
                    + "或服务器正在关闭；该命令已入队，可能在稍后被执行";
                return false;
            }
            if (captured != null)
            {
                error = captured.Message;
                return false;
            }
            return true;
        }

        /// <summary>主线程侧调用：排空队列（由 GameUpdate 每 tick 调一次）</summary>
        public static void Drain()
        {
            if (Queue.IsEmpty) return;
            int budget = DrainBudgetPerTick;
            while (budget-- > 0 && Queue.TryDequeue(out var action))
            {
                try
                {
                    action();
                }
                catch (Exception ex)
                {
                    // 动作内部已经把自己包在 try/catch 里（Post 里捕获），走到这里说明是
                    // 队列机制本身的问题：记日志，绝不让异常穿到 GameUpdate 上影响其它插件。
                    TShock.Log.ConsoleError($"{TaskSchedulerEngine.LogPrefix} 主线程动作执行异常: {ex.Message}");
                }
            }
        }
    }
}
