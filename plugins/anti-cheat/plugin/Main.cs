using System.Reflection;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;

namespace TShockData
{
    [ApiVersion(2, 1)]
    public class TShockData : TerrariaPlugin
    {
        public override string Name => "AntiCheat";
        public override string Author => "TSWeb";
        public override string Description => "反作弊检测、物品收支日志与恶性漏洞防护";
        public override Version Version => new(2, 7, 3);
        private readonly HashSet<Command> _commands = new(ReferenceEqualityComparer.Instance);
        public TShockData(Main game) : base(game) { }

        public override void Initialize()
        {
            RuntimeHooks.Initialize();
            ItemRestrict.Initialize();
            AntiCheat.Initialize();
            Penalties.Start();
            RegisterRestRoute(new SecureRestCommand("/data/anticheat/penalties", Penalties.Api, "tshock.admin"));
            ProjDetection.Initialize();
            ItemConfigHandler.LoadItemConfig();
            ItemDetection.Initialize();
            HeldItemReview.Initialize(this);
            PacketDropManager.Initialize(this);
            AntiCheatLog.Initialize();
            BugFixes.Initialize(this);
            ItemAbuseProtection.Initialize(this);
            ItemBalanceMonitor.Initialize(this);
            RegisterRestRoute(new SecureRestCommand("/data/anticheat/seed-rules", args => SeedReport.Read(args.Parameters["kind"]), "tshock.admin"));
            RegisterRestRoute(new SecureRestCommand("/data/anticheat/proj-config/getprojconfig", ProjConfigHandler.GetProjConfig, "tshock.admin"));
            RegisterRestRoute(new SecureRestCommand("/data/anticheat/proj-config/saveprojconfig", ProjConfigHandler.SaveProjConfig, "tshock.admin"));
            RegisterRestRoute(new SecureRestCommand("/data/anticheat/item-config/getitemconfig", ItemConfigHandler.GetItemConfigApi, "tshock.admin"));
            RegisterRestRoute(new SecureRestCommand("/data/anticheat/item-config/saveitemconfig", ItemConfigHandler.SaveItemConfigApi, "tshock.admin"));
            RegisterRestRoute(new SecureRestCommand("/data/anticheat/item-config/scanall", ItemConfigHandler.ScanAllItemsApi, "tshock.admin"));
            RegisterRestRoute(new SecureRestCommand("/data/anticheat/item-config/scan-by-id", ItemConfigHandler.ScanItemByIdApi, "tshock.admin"));
            RegisterRestRoute(new SecureRestCommand("/data/anticheat/enable", AntiCheat.SetEnableApi, "tshock.admin"));
            RegisterRestRoute(new SecureRestCommand("/data/anticheat/item-abuse", ItemAbuseProtection.GetConfigApi, "data.rest.invsee"));
            RegisterRestRoute(new SecureRestCommand("/data/anticheat/item-abuse/set", ItemAbuseProtection.SetConfigApi, "data.rest.invsee"));
            RegisterRestRoute(new SecureRestCommand("/data/bugfix", BugFixes.GetConfigApi, "data.rest.invsee"));
            RegisterRestRoute(new SecureRestCommand("/data/bugfix/set", BugFixes.SetConfigApi, "data.rest.invsee"));
            RegisterRestRoute(new SecureRestCommand("/data/anticheat/logs", AntiCheatLog.GetLogsApi, "data.rest.invsee"));
            RegisterRestRoute(new SecureRestCommand("/data/anticheat/events", ItemAudit.Read, "data.rest.invsee"));
            RegisterRestRoute(new SecureRestCommand("/data/anticheat/logs/stats", AntiCheatLog.GetStatsApi, "data.rest.invsee"));
            AddCommand(AntiCheat.HandleScanCommand, "scan", "扫描");
            AddCommand(ProjDetection.ShowRestrictedList, "projlist", "违禁弹幕");
            AddCommand(ItemDetection.ShowRestrictedList, "scanlist", "违禁物品");
            AddCommand(ParticleGuard.LightningCommand, "lightning", "闪电");
            AddCommand(RainbowBoulderTestCommand.Run, "rainbowboulder", "彩虹巨石");
            TShockAPI.Hooks.GeneralHooks.ReloadEvent += OnReload;
        }

        private void AddCommand(CommandDelegate handler, params string[] names)
        {
            var command = new Command("tshock.admin", handler, names);
            Commands.ChatCommands.Add(command);
            _commands.Add(command);
        }

        private void OnReload(TShockAPI.Hooks.ReloadEventArgs e)
        {
            AntiCheat.LoadConfig();
            AntiCheat.LoadProjConfig();
            ItemConfigHandler.LoadItemConfig();
            ProjDetection.RefreshRestrictedProjectiles();
            ItemDetection.RefreshRestrictedItems();
            ItemDetection.StartAutoScan();
            TShock.Log.ConsoleInfo("[AntiCheat] 反作弊配置已重新加载");
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                TShockAPI.Hooks.GeneralHooks.ReloadEvent -= OnReload;
                ItemBalanceMonitor.Dispose(this);
                HeldItemReview.Dispose(this);
                ItemAbuseProtection.Dispose(this);
                BugFixes.Dispose(this);
                ItemRestrict.Dispose();
                RuntimeHooks.Dispose();
                PacketDropManager.Dispose();
                ItemDetection.StopAutoScan();
                ParticleGuard.Dispose();
                Commands.ChatCommands.RemoveAll(command => _commands.Contains(command));
                _commands.Clear();
                CleanupRestApiRoutes();
                Penalties.Stop();
            }
            base.Dispose(disposing);
        }

        private readonly HashSet<Rests.RestCommand> _registeredRestRoutes = new(ReferenceEqualityComparer.Instance);

        private void RegisterRestRoute(Rests.RestCommand command)
        {
            TShock.RestApi.Register(command);
            _registeredRestRoutes.Add(command);
        }

        /// <summary>只清理本实例注册的路由，不按 URL 删除其它插件的处理器。</summary>
        private void CleanupRestApiRoutes()
        {
            try
            {
                var commandsField = typeof(Rests.Rest).GetField("commands",
                    BindingFlags.NonPublic | BindingFlags.Instance);
                if (commandsField?.GetValue(TShock.RestApi) is List<Rests.RestCommand> cmdList)
                {
                    var removed = cmdList.RemoveAll(command => _registeredRestRoutes.Contains(command));
                    _registeredRestRoutes.Clear();
                    TShock.Log.ConsoleInfo($"[TSWeb] REST API 路由已清理: {removed} 条");
                }
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[TSWeb] REST API 路由清理失败: {ex.Message}");
            }
        }
    }
}
