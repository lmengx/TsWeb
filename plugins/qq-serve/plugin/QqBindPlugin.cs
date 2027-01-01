using System;
using System.Collections.Generic;
using System.Reflection;
using System.Collections.Concurrent;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;

namespace TsWebQqBind
{
    // QQ authentication uses a dedicated durable table. Backend snapshots are authoritative;
    // successful offline logins may temporarily replace only the local UUID.
    [ApiVersion(2, 1)]
    public class QqBindPlugin : TerrariaPlugin
    {
        public override string Name => "QqBind";
        public override string Author => "TSWeb";
        public override string Description => "QQ 登录凭据表、登录验证与快照同步";
        public override Version Version => new(2, 6, 3);
        private readonly ConcurrentQueue<Action> _actions = new();
        private QqCredentialSync? _sync;
        private QqLogin? _login;
        private QqBindingProof? _bindingProof;
        private bool _disposed;
        private void Tick(EventArgs args) => Tick();
        private void Tick()
        {
            while (!_disposed && _actions.TryDequeue(out var action))
                try { action(); } catch (Exception ex) { TShock.Log.ConsoleError("[QqBind] 本地凭据更新失败：" + ex.GetType().Name); }
        }

        private static readonly string[] OwnRoutes =
        {
            "/data/qq/connect",
            "/data/qq/snapshot",
            "/data/qq/status",
            "/data/qq/find-account",
            "/data/qq/player-data",
            "/data/qq/uuid",
            "/data/qq/binding-proof",
        };

        public QqBindPlugin(Main game) : base(game)
        {
            Order = 1;
        }

        public override void Initialize()
        {
            QqSnapshot.Load();
            ServerApi.Hooks.GameUpdate.Register(this, Tick);
            Main.OnTickForThirdPartySoftwareOnly += Tick;
            _sync = new QqCredentialSync(action => { if (!_disposed) _actions.Enqueue(action); });
            _login = new QqLogin(this, _sync);
            _sync.Start();
            // 先摘（热重载时旧实例可能没走 Dispose）再注册，保证幂等
            RemoveOwnRoutes();

            _bindingProof = new QqBindingProof();
            TShock.RestApi.Register(new SecureRestCommand("/data/qq/binding-proof", _bindingProof.Read, "data.rest.invsee") { DoLog = false });

            TShock.RestApi.Register(new SecureRestCommand("/data/qq/connect", QqEndpoints.Connect, "data.rest.invsee") { DoLog = false });
            TShock.RestApi.Register(new SecureRestCommand("/data/qq/snapshot", QqEndpoints.Snapshot, "data.rest.invsee") { DoLog = false });
            TShock.RestApi.Register(new SecureRestCommand("/data/qq/status", QqEndpoints.Status, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/qq/find-account", QqEndpoints.FindAccount, "data.rest.invsee") { DoLog = false });
            TShock.RestApi.Register(new SecureRestCommand("/data/qq/player-data", QqEndpoints.PlayerData, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/qq/uuid", QqUuid.Apply, "data.rest.invsee"));

            TShock.Log.ConsoleInfo(
                $"[QqBind] REST 路由已注册（/data/qq/*）；快照 version={QqSnapshot.Version}, 绑定 {QqSnapshot.Count} 条");
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                _disposed = true;
                _sync?.Dispose();
                _login?.Dispose();
                _bindingProof?.Dispose();
                QqSnapshot.Close();
                ServerApi.Hooks.GameUpdate.Deregister(this, Tick);
                Main.OnTickForThirdPartySoftwareOnly -= Tick;
                RemoveOwnRoutes();
            }
            base.Dispose(disposing);
        }

        /// <summary>
        /// 反注册本插件注册的 REST 路由（反射摘除，对齐 base 插件与旧版 Main.CleanupRestApiRoutes）。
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
                        TShock.Log.ConsoleInfo($"[QqBind] REST 路由已反注册: {removed} 条");
                    }
                }
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[QqBind] REST 路由反注册失败: {ex.Message}");
            }
        }
    }
}
