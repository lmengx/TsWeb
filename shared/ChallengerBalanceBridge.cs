using TShockAPI;
using Observer = System.Func<object, TShockAPI.TSPlayer?, string, int, int, System.Action?>;

namespace TsWeb.Balance;

// Source-linked into both plugins. Only BCL and TShock types cross load contexts.
internal static class ChallengerBalanceBridge
{
    private const string Provider = "tsweb.item-balance.v1.challenger.provider";
    private const string Receiver = "tsweb.item-balance.v1.challenger.receiver";
    internal const string Quiver = "箭袋补充", Mining = "连锁挖矿", Bonus = "黑曜石套额外掉落",
        Royal = "皇家凝胶", VolatileGel = "挥发凝胶";

    internal static object? ProviderToken => AppDomain.CurrentDomain.GetData(Provider);
    // Delegate instances can be cached for static method groups. Each registration
    // needs a distinct identity even when the same observer is registered twice.
    internal static IDisposable Listen(Observer observe) => new Lease(Receiver, Tuple.Create(observe));
    internal static Registration Register(object plugin) => new(plugin);

    internal sealed class Registration(object plugin) : IDisposable
    {
        private readonly Lease lease = new(Provider, new object());
        private Observer? Current => lease.Current ? (AppDomain.CurrentDomain.GetData(Receiver) as Tuple<Observer>)?.Item1 : null;
        internal bool Connected => Current != null;

        internal IDisposable? Refill(TSPlayer player, int slot, int target) => Begin(player, Quiver, slot, target);
        internal IDisposable? Drops(TSPlayer player, string source) => Begin(player, source, -1, 0);
        internal void Spawned(string source, int slot, int type) => Begin(null, source, slot, type)?.Dispose();

        private IDisposable? Begin(TSPlayer? player, string source, int slot, int value)
        {
            try
            {
                var finish = Current?.Invoke(plugin, player, source, slot, value);
                return finish == null ? null : new Scope(finish);
            }
            catch (Exception ex) { Warn(ex); return null; }
        }

        private sealed class Scope(Action finish) : IDisposable
        {
            private Action? completion = finish;
            public void Dispose()
            {
                try { Interlocked.Exchange(ref completion, null)?.Invoke(); }
                catch (Exception ex) { Warn(ex); }
            }
        }

        private static void Warn(Exception ex)
        {
            try { TShock.Log.ConsoleError("[挑战者] 反作弊收支观测失败：" + ex.Message); }
            catch { /* A diagnostic failure must not affect the game. */ }
        }

        public void Dispose() => lease.Dispose();
    }

    private sealed class Lease : IDisposable
    {
        private readonly string key;
        private readonly object value;
        internal Lease(string key, object value)
        {
            this.key = key;
            this.value = value;
            lock (AppDomain.CurrentDomain) AppDomain.CurrentDomain.SetData(key, value);
        }
        internal bool Current => ReferenceEquals(AppDomain.CurrentDomain.GetData(key), value);
        public void Dispose()
        {
            lock (AppDomain.CurrentDomain)
                if (Current) AppDomain.CurrentDomain.SetData(key, null);
        }
    }
}
