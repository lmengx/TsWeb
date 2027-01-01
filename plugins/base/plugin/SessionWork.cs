using System.Collections.Concurrent;
using Rests;
using Terraria;

namespace TsWebBase;

// All live-session reads/writes use the game thread. An expired queued operation never runs later.
internal sealed class SessionWork : IDisposable
{
    private readonly ConcurrentQueue<Action> queue = new();
    private readonly CancellationTokenSource lifetime = new();
    private int gameThread;
    private volatile bool disposed;
    internal object Run(Func<object> work)
    {
        if (disposed) return Error("基础插件已卸载");
        if (queue.Count >= 128) return Error("会话操作队列繁忙，请稍后重试");
        if (Environment.CurrentManagedThreadId == gameThread || Main.gameMenu) return work();
        var completion = new TaskCompletionSource<object>(TaskCreationOptions.RunContinuationsAsynchronously);
        var claimed = 0;
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(4));
        using var expired = timeout.Token.Register(() => { if (Interlocked.CompareExchange(ref claimed, 1, 0) == 0) completion.TrySetResult(Error("游戏线程未响应，操作未执行")); });
        using var cancelled = lifetime.Token.Register(() => { if (Interlocked.CompareExchange(ref claimed, 1, 0) == 0) completion.TrySetResult(Error("基础插件已卸载，操作未执行")); });
        queue.Enqueue(() => {
            if (Interlocked.CompareExchange(ref claimed, 1, 0) != 0) return;
            try { completion.TrySetResult(disposed ? Error("基础插件已卸载，操作未执行") : work()); }
            catch (Exception error) { completion.TrySetResult(new RestObject("500") { ["error"] = error.Message }); }
        });
        return completion.Task.GetAwaiter().GetResult();
    }
    internal void Tick() { gameThread = Environment.CurrentManagedThreadId; while (queue.TryDequeue(out var work)) work(); }
    private static object Error(string message) => new RestObject("503") { ["error"] = message };
    public void Dispose() { disposed = true; lifetime.Cancel(); while (queue.TryDequeue(out var work)) work(); }
}
