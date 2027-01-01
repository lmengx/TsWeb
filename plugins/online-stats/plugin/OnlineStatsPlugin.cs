using System;
using System.Collections.Generic;
using System.Reflection;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;

namespace TsWebOnlineStats
{
    /// <summary>
    /// 在线统计插件（OnlineStats.dll）：游戏服半。
    ///
    /// 职责：在 TShock 进程内分别采样在线峰值和登录时长 → 累计游玩时长 + 逐时在线快照落库
    /// → 通过 REST 端点暴露给 TSWeb cordis 后端（/api/online-stats/* 再代理给前端）。
    ///
    /// 由 TsWebHost 下发热加载（反射 PluginContainer），独立于老版 TSWeb 主插件。
    /// 热重载说明（见项目 AGENTS 热重载约定）：Initialize() 会被直接调用，
    /// 本插件用的是 GameUpdate 周期钩子（非一次性启动事件），热重载后能正常开始采样。
    ///
    /// REST 路由（全部 data.rest.invsee，与老版 TSWeb 一致）：
    ///   GET /data/online/hourly?date=yyyy-MM-dd                 某日逐时在线名单快照
    ///   GET /data/online/ranking?mode=today|24h|7d|30d|all      累计时长排行（前 100）
    ///   GET /data/online/player?name=&amp;year=                   某玩家某年每日在线分钟（日历）
    ///   GET /data/online/ranking/stats?type=&amp;page=&amp;pageSize=  通用排行：online|deaths|fishing
    ///   GET /data/online/all-stat                               全量累计时长（多服聚合器拉取）
    ///
    /// 注意：与老版 TSWeb 主插件的在线统计模块使用同一批表；
    /// 同一台服务器不要同时运行两者（会对同一张表重复累计导致时长翻倍）。
    /// </summary>
    [ApiVersion(2, 1)]
    public class OnlineStatsPlugin : TerrariaPlugin
    {
        public override string Name => "OnlineStats";
        public override string Author => "TSWeb";
        public override string Description => "在线统计：累计游玩时长 / 逐时在线快照 / 排行榜 / 玩家日历";
        public override Version Version => new(0, 4, 0);

        /// <summary>本插件注册的 REST 路由（卸载时按此清单反注册）。</summary>
        private static readonly string[] OwnRoutes =
        {
            "/data/online/hourly",
            "/data/online/ranking",
            "/data/online/player",
            "/data/online/ranking/stats",
            "/data/online/all-stat",
        };

        public OnlineStatsPlugin(Main game) : base(game)
        {
            Order = 1;
        }

        public override void Initialize()
        {
            TShock.RestApi.Register(new SecureRestCommand("/data/online/hourly", OnlineStatsData.GetHourlyOnline, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/online/ranking", OnlineStatsData.GetRanking, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/online/player", OnlineStatsData.GetPlayerCalendar, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/online/ranking/stats", OnlineStatsData.GetRankingStats, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand("/data/online/all-stat", OnlineStatsData.GetAllStat, "data.rest.invsee"));

            OnlineStatsData.Initialize(this);
            TShock.Log.ConsoleInfo("[OnlineStats] 在线统计 REST 路由已注册（/data/online/*）");
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                OnlineStatsData.Dispose();
                RemoveOwnRoutes();
            }
            base.Dispose(disposing);
        }

        /// <summary>反注册本插件注册的 REST 路由（反射摘除，对齐老版 Main.CleanupRestApiRoutes 与 Players 插件做法）。</summary>
        private static void RemoveOwnRoutes()
        {
            try
            {
                var commandsField = typeof(Rests.Rest).GetField("commands",
                    BindingFlags.NonPublic | BindingFlags.Instance);
                if (commandsField?.GetValue(TShock.RestApi) is List<Rests.RestCommand> cmdList)
                {
                    var set = new HashSet<string>(OwnRoutes, StringComparer.OrdinalIgnoreCase);
                    var removed = cmdList.RemoveAll(c => set.Contains(c.UriTemplate));
                    TShock.Log.ConsoleInfo($"[OnlineStats] REST 路由已反注册: {removed} 条");
                }
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[OnlineStats] REST 路由反注册失败: {ex.Message}");
            }
        }
    }
}
