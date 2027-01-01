using System;
using System.Collections.Generic;
using System.Reflection;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.Hooks;

namespace TsWebPromotion
{
    /// <summary>
    /// 权限提升 —— 游戏服半（Promotion.dll）。
    ///
    /// 这是旧版 TsWeb「权限提升」功能的独立插件化：**一块配置同时管两种依据**——
    ///   （一）QQ 绑定提升    玩家登录时，账号在 qq-bind 落盘的绑定快照里有 QQ 且已启用 → 晋升
    ///                        （旧版 TsWeb/plugin/QQ.cs:172-195，触发点 AccountSync.cs:279-293）
    ///   （二）游玩时长提升  GameUpdate 每 3600 tick（1 分钟）检查一次在线玩家累计时长是否达标
    ///                        （旧版 TsWeb/plugin/OnlineData.cs:127-198）
    /// 两者共享「忽略组」保护名单，且都经同一个 Promotion.TryPromote 执行改组
    /// （旧版 TsWeb/plugin/PromotionConfig.cs:244-307）。
    ///
    /// 本件的职责边界（**刻意不做的事**，做了就会出数据错误）：
    ///   - **不累加游玩时长**：player_daily_stat 的每分钟 +1 已经由 online-stats 插件的 DLL 负责
    ///     （plugins/online-stats/plugin/OnlineStatsData.cs:130-153）。本件只 SELECT SUM(daily_min)，
    ///     绝不 INSERT/UPDATE，也不建表 —— 否则就是双倍计时长。
    ///   - **不做 hourly_online_snapshot**：那是 online-stats 的职责。
    ///   - **不引用 QqBind.dll**：绑定关系只从 qq-bind 落盘的快照文件只读解析（PromotionBindings）。
    ///   - **不自己存绑定关系**：台账唯一权威仍是宿主的 qq-bind 台账，本件只做只读投影。
    ///
    /// 热重载约定（本仓 AGENTS.md）：TsWebHost 反射加载后会**直接调用 Initialize()**，
    /// 因此 Initialize 不依赖任何一次性启动事件，并且先摘同名路由/钩子再注册，重复加载不残留。
    /// </summary>
    [ApiVersion(2, 1)]
    public class PromotionPlugin : TerrariaPlugin
    {
        public override string Name => "Promotion";
        public override string Author => "TSWeb";
        public override string Description => "权限提升（游戏服半）：按宿主下发的统一配置，在玩家登录时按 QQ 绑定、并在每分钟按游玩时长自动提升用户组";
        public override Version Version => new(0, 1, 0);

        /// <summary>本插件注册的 REST 路由（卸载时按此清单反注册）</summary>
        private static readonly string[] OwnRoutes =
        {
            "/data/promotion/snapshot",
            "/data/promotion/status",
        };

        public PromotionPlugin(Main game) : base(game)
        {
            Order = 1;
        }

        public override void Initialize()
        {
            // 先摘（热重载时旧实例可能没走 Dispose）再注册，保证幂等
            RemoveOwnRoutes();

            TShock.RestApi.Register(new SecureRestCommand(
                "/data/promotion/snapshot", PromotionEndpoints.Snapshot, "data.rest.invsee"));
            TShock.RestApi.Register(new SecureRestCommand(
                "/data/promotion/status", PromotionEndpoints.Status, "data.rest.invsee"));

            // 触发点一：登录识别 → 已绑定 QQ 的账号自动晋升。
            // 先 -= 再 +=：热重载下若旧实例没能注销钩子，这里能保证只挂一次
            PlayerHooks.PlayerPostLogin -= OnPlayerPostLogin;
            PlayerHooks.PlayerPostLogin += OnPlayerPostLogin;

            // 触发点二：游玩时长晋升（每 3600 tick 一次；内部先反注册旧实例再注册）
            PromotionThresholds.Initialize(this);

            // 冷启动读回本地配置（宿主不可达时晋升仍按上次下发的配置工作）；不读取旧版配置
            PromotionConfigStore.Load();
            // 主动读一次绑定快照：把"认得出多少已绑定账号"写进启动日志，冷启动排障不必等玩家登录
            PromotionBindings.Prime();

            var c = PromotionConfigStore.Current.Config;
            TShock.Log.ConsoleInfo(
                $"{Promotion.LogPrefix} REST 路由已注册（/data/promotion/*）；" +
                $"QQ绑定={(c.QqBind!.Enabled ? $"启用→{c.QqBind.TargetGroup}({c.QqBind.Mode})" : "未启用")}；" +
                $"时长阈值={c.PlaytimeThresholds!.Count} 条；忽略组=[{string.Join(",", c.IgnoreGroups!)}]；" +
                $"绑定快照={PromotionBindings.Status()}；配置 version={PromotionConfigStore.Current.Version}");
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                try
                {
                    PlayerHooks.PlayerPostLogin -= OnPlayerPostLogin;
                }
                catch (Exception ex)
                {
                    TShock.Log.ConsoleError($"{Promotion.LogPrefix} 注销登录钩子失败: {ex.Message}");
                }

                PromotionThresholds.Dispose();
                RemoveOwnRoutes();
            }
            base.Dispose(disposing);
        }

        /// <summary>
        /// 登录成功钩子：识别"已绑定 QQ 的账号登录 → 自动晋升"。
        /// 钩子里不让异常穿透：抛出去会影响其它插件的登录处理。
        /// </summary>
        private static void OnPlayerPostLogin(PlayerPostLoginEventArgs e)
        {
            try
            {
                Promotion.TryPromoteOnLogin(e.Player);
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleWarn($"{Promotion.LogPrefix} 登录晋升失败 {e.Player?.Name}: {ex.Message}");
            }
        }

        /// <summary>
        /// 反注册本插件注册的 REST 路由（反射摘除，对齐 base / online-stats 插件与旧版
        /// Main.CleanupRestApiRoutes 的做法：Detach 与该方法手写，不改共享宿主）。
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
                        TShock.Log.ConsoleInfo($"{Promotion.LogPrefix} REST 路由已反注册: {removed} 条");
                    }
                }
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"{Promotion.LogPrefix} REST 路由反注册失败: {ex.Message}");
            }
        }
    }
}
