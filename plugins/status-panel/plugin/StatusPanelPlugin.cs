using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;

namespace TsWebStatusPanel
{
    /// <summary>
    /// 状态面板 —— 游戏服半（**TsWebStatusPanel.dll**）。
    ///
    /// 这是旧版 TsWeb「状态面板 / 服务器信息面板」的独立插件化（旧实现 TsWeb/plugin/StatusPanel.cs，734 行）：
    /// 服务器把一段富文本通过 Terraria 原生 **9 号 StatusText 包**持续推给每个在线玩家，
    /// 客户端把它画在屏幕上方固定锚点（反编译实证 Terraria/Main.cs:80722-80723 的 y=84），长期驻留。
    ///
    /// 本件的职责（游戏服侧）：渲染与本地状态
    ///   - 按配置（面板名 → 行列表）为**每个在线玩家**渲染他自己的面板，行尾补 spacer 空格撑宽
    ///   - 自己发 9 号包（不经 TShock 的聊天/公告 API，也不碰 Main.statusText）
    ///   - 占位符插值（26 个）、本服在线数采集、/st 与 /statustext 开关命令
    ///   - 接收宿主下发的配置（/data/statuspanel/snapshot）与全服在线数（/data/statuspanel/online）
    ///   - 保留旧版两个端点（/data/statuspanel/config 读、/config/set 写）的等价能力
    /// 宿主侧（cordis 插件 status-panel）负责配置 CRUD、持久化、下发、退避重试、周期对账、probe 自证与界面。
    ///
    /// 要点：程序集名为什么是 TsWebStatusPanel 而不是 StatusPanel：
    ///   旧版仓库里存在前身插件 `plugin-son/statuspanel/statuspanel.dll`。Windows 文件名**不区分大小写**，
    ///   若本件叫 StatusPanel.dll，插件下发时会把用户服务器上可能仍装着的旧前身插件**覆盖**掉
    ///   （覆盖后旧插件的功能与配置都被顶掉，而且两者互不认识，出问题极难定位）。
    ///   另外两者是两套独立实现，同名还会让"服务器上到底装的是哪一个"无法分辨。
    ///
    /// 热重载约定（本仓 AGENTS.md）：宿主/TsWebHost 反射加载后会**直接调用 Initialize()**，
    /// 因此 Initialize 不依赖任何一次性启动事件，并且先摘同名路由/命令再注册，重复加载不残留。
    /// </summary>
    [ApiVersion(2, 1)]
    public class StatusPanelPlugin : TerrariaPlugin
    {
        public override string Name => "TsWebStatusPanel";
        public override string Author => "TSWeb";
        public override string Description =>
            "状态面板（游戏服半）：按宿主下发的配置为每个在线玩家渲染富文本面板，经 Terraria 原生 9 号 StatusText 包推送";
        public override Version Version => new(2, 1, 0);

        /// <summary>本件注册的全部 REST 路由权限（与旧版 StatusPanel 路由一致：data.rest.invsee）</summary>
        private const string RoutePermission = "data.rest.invsee";

        /// <summary>本插件注册的 REST 路由（卸载/重载时按此清单反注册）</summary>
        private static readonly string[] OwnRoutes =
        {
            "/data/statuspanel/snapshot",
            "/data/statuspanel/online",
            "/data/statuspanel/status",
            "/data/statuspanel/config",
            "/data/statuspanel/config/set",
        };

        public StatusPanelPlugin(Main game) : base(game)
        {
            Order = 1;
        }

        public override void Initialize()
        {
            // 先摘（热重载时旧实例可能没走 Dispose）再注册，保证幂等
            RemoveOwnRoutes();
            RemoveOwnCommands();

            TShock.RestApi.Register(new SecureRestCommand(
                "/data/statuspanel/snapshot", StatusPanelEndpoints.Snapshot, RoutePermission));
            TShock.RestApi.Register(new SecureRestCommand(
                "/data/statuspanel/online", StatusPanelEndpoints.Online, RoutePermission));
            TShock.RestApi.Register(new SecureRestCommand(
                "/data/statuspanel/status", StatusPanelEndpoints.Status, RoutePermission));
            TShock.RestApi.Register(new SecureRestCommand(
                "/data/statuspanel/config", StatusPanelEndpoints.Config, RoutePermission));
            TShock.RestApi.Register(new SecureRestCommand(
                "/data/statuspanel/config/set", StatusPanelEndpoints.ConfigSet, RoutePermission));

            // /st 与 /statustext：玩家自行开关/切换面板（所有玩家可用，与旧版一致）
            TShockAPI.Commands.ChatCommands.Add(new Command(
                StatusPanelCommands.Toggle, StatusPanelCommands.Names)
            {
                HelpText = "开关服务器信息面板（on/show/off/hide）",
            });

            // 冷启动读回本地配置（宿主不可达时面板仍按上次下发的配置工作）；不读取旧版配置
            StatusPanelConfigStore.Load();

            // 渲染循环（GamePostUpdate）+ 进出服钩子
            StatusPanelRenderer.Initialize(this);

            WarnIfDuplicateInstance();

            var applied = StatusPanelConfigStore.Current;
            PanelLog.Info(
                $"已挂载：REST 路由 {OwnRoutes.Length} 条（/data/statuspanel/*，权限 {RoutePermission}）；" +
                $"配置 source={applied.Source}, version={applied.Version}, file={StatusPanelConfigStore.FilePath}；" +
                $"本服在线={StatusPanelRenderer.LocalOnlineCount()} 人；" +
                $"全服在线={StatusPanelPlaceholders.AllOnlineDisplay(StatusPanelRenderer.AllOnlineTotal)}" +
                $"（由宿主机下发，本件不再自行上报）");
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                RemoveOwnCommands();
                // 释放时清空所有在线玩家的面板文本（照旧版行为）+ 反注册钩子
                StatusPanelRenderer.Dispose();
                RemoveOwnRoutes();
            }
            base.Dispose(disposing);
        }

        /// <summary>反注册本插件注册的命令（按名字 + 处理器命名空间判定，见 StatusPanelCommands.IsOwnCommand）</summary>
        private static void RemoveOwnCommands()
        {
            try
            {
                var removed = TShockAPI.Commands.ChatCommands.RemoveAll(StatusPanelCommands.IsOwnCommand);
                if (removed > 0)
                    PanelLog.Info($"聊天命令已反注册: {removed} 条（/st、/statustext）");
            }
            catch (Exception ex)
            {
                PanelLog.Error($"聊天命令反注册失败: {ex.Message}");
            }
        }

        /// <summary>
        /// 反注册本插件注册的 REST 路由（反射摘除，对齐 base / online-stats / promotion 的做法：
        /// Detach 与该方法手写，不改共享宿主，也不改 TShock 的 Rest 实现）。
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
                        PanelLog.Info($"REST 路由已反注册: {removed} 条");
                }
            }
            catch (Exception ex)
            {
                PanelLog.Error($"REST 路由反注册失败: {ex.Message}");
            }
        }

        /// <summary>
        /// 检测"同一台服务器上是否还挂着另一份本插件实例"（热重载常见：旧实例的钩子没摘掉）。
        /// 两只实例同时跑会**各发一份 9 号包**，玩家面板出现重影/闪烁，且日志里看不到任何异常。
        /// 本方法只**如实告警**（不擅自 Dispose 别人的实例：那可能让 TShock 的插件登记表与实际状态不一致），
        /// 并给出可操作的处置方式（/hr reload-all 或重启服务器）。
        /// 反射式读取 ServerApi.Plugins 是尽力而为：取不到就跳过，绝不影响插件启动。
        /// </summary>
        private void WarnIfDuplicateInstance()
        {
            try
            {
                var pluginsProp = typeof(ServerApi).GetProperty("Plugins", BindingFlags.Public | BindingFlags.Static);
                if (pluginsProp?.GetValue(null) is not System.Collections.IEnumerable containers) return;

                var duplicates = 0;
                foreach (var container in containers)
                {
                    var pluginProp = container?.GetType().GetProperty("Plugin");
                    if (pluginProp?.GetValue(container) is not TerrariaPlugin other) continue;
                    if (ReferenceEquals(other, this)) continue;
                    if (other.Name != Name) continue;
                    duplicates++;
                }

                if (duplicates > 0)
                {
                    PanelLog.Warn(
                        $"检测到另有 {duplicates} 份同名的 {Name} 实例仍挂在服务器上（热重载常见）：" +
                        "两只实例会各推送一份面板文本，玩家端会出现重影或闪烁。" +
                        "请用 /hr reload-all 或重启服务器清掉旧实例。");
                }
            }
            catch (Exception ex)
            {
                PanelLog.Debug($"重复实例检测跳过（读取 ServerApi.Plugins 失败）：{ex.Message}");
            }
        }
    }
}
