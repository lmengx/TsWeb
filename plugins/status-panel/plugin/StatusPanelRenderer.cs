using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using Newtonsoft.Json.Linq;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;

namespace TsWebStatusPanel
{
    /// <summary>
    /// 渲染循环：为每个在线玩家拼装**他自己的**面板文本，并用 Terraria 原生 9 号包（StatusText）推送。
    ///
    /// 发包方式逐字照搬旧版 TsWeb/plugin/StatusPanel.cs:451：
    ///   p.SendData(PacketTypes.Status, text, 0, 0x1f)
    /// → 即 Terraria 原生 `PacketTypes.Status`（=9）包：TShock 的 TSPlayer.SendData 转成 NetMessage.SendData 的
    ///   `case 9`（number=int32、text=NetworkText、number2=BitsByte 标志 0x1f）。
    ///   0x1f = 全部 5 个标志位：HideStatusTextPercent | HideStatusTextPercent?（实际含义见
    ///   RemoteServer.cs 的 BitsByte 语义：隐藏百分比、带阴影、不计算进度等），
    ///   这正是旧版/前身插件（plugin-son/statuspanel/Main.cs:53）与参考插件共用的写法。
    ///
    /// 与旧版的**行为差异**（全部是本次要求的缺陷修复，逐条在交付报告里给出理由）：
    ///   1. 清屏：旧版在"总开关关闭 / 面板渲染为空 / 玩家切到空面板"时**不发送空文本**，
    ///      玩家屏幕上的旧文字会一直冻在那里直到重登（客户端只在收到新文本时才重绘）。
    ///      本件在 4 条路径补发空文本：总开关 true→false、渲染结果为空、/st off、插件卸载。
    ///   2. 异常可见：旧版 `catch { }`（:454）把插值/取值异常全部吞掉，该玩家面板**永久停更且无日志**。
    ///      本件按玩家限频记 Warn（PanelLog.WarnThrottled），并且插值内部逐占位符兜底。
    ///   3. updateInterval 解析不再抛：旧版 `line["updateInterval"]?.ToObject&lt;ulong&gt;()`（:487）
    ///      遇到 "abc"/负数 会抛 OverflowException/FormatException → 同样落进 catch{} → 该玩家面板停更。
    ///      本件用 ParseInterval 宽容解析（数字/字符串/浮点都能用，非法值告警并回落 60）。
    ///   4. 行数上限：旧版对行数**无任何限制**，几百行会把文本画到屏幕外并浪费带宽。
    ///      本件设 MaxRowsPerPanel = 20（理由见该常量注释），超出部分不渲染并记一次日志。
    ///   5. 空闲不拼串：旧版即使"没有任何行到期"（不会发包）也照样拼接整块 StringBuilder（:473-503），
    ///      每 tick 每个在线玩家一次。本件先判定是否到期，未到期直接返回（结果与旧版一致：不发包）。
    ///   6. 冷启动/热重载时**已在线的玩家**默认开启面板：旧版只在 ServerJoin 里设 _isVisible=true，
    ///      于是"热重载后已在线玩家永远看不到面板，直到自己敲 /st on"。
    /// </summary>
    public static class StatusPanelRenderer
    {
        /// <summary>
        /// 单个面板最多渲染的行数（**本件新增的安全上限**，旧版无限制）。
        ///
        /// 取 20 的理由：
        ///   - 客户端把整块文本画在**固定锚点**（屏幕上方 y=84，反编译实证 Terraria/Main.cs:80722-80723
        ///     的 `position = new Vector2(…, 84f)`）、字号 MouseText、每行行高约 26px（1x 逻辑分辨率下
        ///     聊天行距即 FontAssets.MouseText.LineSpacing），20 行 ≈ 520px，自 y=84 起占到约 604px，
        ///     在 720p（720 逻辑高度）及以上都不会越界；
        ///   - 屏幕下方约 150px 是快捷栏/生命条/物品栏，右侧是迷你地图：再多就会与它们重叠；
        ///   - 客户端绘制函数本身不做行数限制（反编译：DrawNetplayStatusText 只是把整串交给
        ///     ChatManager.DrawColorCodedStringWithShadow），越界部分不会报错、只是"看不见"，
        ///     属于最难排查的一类问题（管理员以为配置生效了）。
        /// 超限时：只渲染前 20 行 + 一条日志（每个面板名只记一次，避免配置错时刷屏）。
        /// 希望完整覆盖旧版"想放多少行都行"的用法时，请把多余内容拆到多个面板（/st 面板名 切换）。
        /// </summary>
        public const int MaxRowsPerPanel = StatusPanelDefaults.MaxRowsPerPanel;

        /// <summary>updateInterval 的合法上限（帧）：100 万帧 ≈ 4.6 小时，超过它就是配置写错了</summary>
        public const ulong MaxIntervalFrames = 1_000_000;

        /// <summary>DynamicText 行未配置 updateInterval 时的默认间隔（帧）：照搬旧版 :487 与前端默认值 60</summary>
        public const ulong DefaultIntervalFrames = 60;

        private static bool _initialized;
        private static TerrariaPlugin? _plugin;

        /// <summary>玩家面板开关（/st 命令；默认开启 —— 新进服玩家与热重载时已在线的玩家都开）</summary>
        private static bool[] _isVisible = new bool[Main.maxPlayers];
        private static bool[] _needInit = new bool[Main.maxPlayers];

        /// <summary>玩家当前选中的面板名（仅内存态，不持久化；默认 default，/st 面板名 切换）</summary>
        private static string[] _playerPanel = new string[Main.maxPlayers];

        /// <summary>
        /// 玩家屏幕上"当前是否有本插件画上去的文本"。用于清屏（差异 1）：
        /// 只有确实画过（或可能画过）才需要补发空文本，避免每 tick 无脑发空包。
        /// </summary>
        private static bool[] _screenDirty = new bool[Main.maxPlayers];

        // 渲染节流与缓存
        private static ulong _tickCount;
        private static string?[][] _lineCache = Array.Empty<string?[]>();
        private static Dictionary<string, string> _panelSpacerCache = new();

        /// <summary>上一次渲染时总开关的状态（用于检测 true→false 的清屏时机）</summary>
        private static bool _lastEnabled = true;

        // 全服在线缓存（宿主机下发）
        private static int _allOnlineTotal = -1; // 旧版同款哨兵：-1 = 未知
        private static string _allOnlineUpdatedAt = "";
        private static readonly object _onlineLock = new();

        public static bool IsInitialized => _initialized;

        public static StatusPanelConfig Config => StatusPanelConfigStore.Current.Config;

        // ═══════════════ 初始化 / 释放 ═══════════════

        public static void Initialize(TerrariaPlugin plugin)
        {
            _initialized = true;
            _plugin = plugin;

            PanelLog.ResetDedup();

            ServerApi.Hooks.GamePostUpdate.Register(plugin, OnGamePostUpdate);
            ServerApi.Hooks.ServerJoin.Register(plugin, OnServerJoin);
            ServerApi.Hooks.ServerLeave.Register(plugin, OnServerLeave);

            RebuildCaches();

            // 热重载/冷启动时已在线的玩家：默认开启面板并把屏幕标记为"可能有旧文本"
            // （热重载前由上一个实例画上去的文本不会自己消失；若此时配置是关闭的，下面第一次 tick 就会补发空文本清掉）
            var primed = 0;
            foreach (var p in TShock.Players)
            {
                if (p == null || !p.Active) continue;
                _isVisible[p.Index] = true;
                _playerPanel[p.Index] = "default";
                _needInit[p.Index] = true;
                _screenDirty[p.Index] = true;
                primed++;
            }

            var cfg = Config;
            PanelLog.Info(
                $"渲染循环已启动：启用={(cfg.Enabled ? "是" : "否")}, 面板={cfg.Panels!.Count} 个, " +
                $"spacerWidth={cfg.SpacerWidth}, 面板级空格={cfg.PanelSpacers!.Count} 项, logLevel={cfg.LogLevel}, " +
                $"已在线的玩家={primed} 人（已默认开启面板）, 单面板行数上限={MaxRowsPerPanel}");
        }

        public static void Dispose()
        {
            if (!_initialized) return;
            _initialized = false;

            if (_plugin != null)
            {
                ServerApi.Hooks.GamePostUpdate.Deregister(_plugin, OnGamePostUpdate);
                ServerApi.Hooks.ServerJoin.Deregister(_plugin, OnServerJoin);
                ServerApi.Hooks.ServerLeave.Deregister(_plugin, OnServerLeave);
                _plugin = null;
            }

            // 卸载/禁用时清空所有在线玩家的屏幕文本（照旧版 :139-143）。
            // 这里**无条件清**（不看 _screenDirty）：插件卸载后没人能再纠正屏幕上的残留文本。
            var cleared = ClearAllScreens("插件卸载");
            ResetState();
            PanelLog.Info($"状态面板已停止（已清空 {cleared} 名在线玩家的面板文本）");
        }

        private static void ResetState()
        {
            _allOnlineTotal = -1;
            _allOnlineUpdatedAt = "";
            _lastEnabled = true;
            _tickCount = 0;
            _isVisible = new bool[Main.maxPlayers];
            _needInit = new bool[Main.maxPlayers];
            _playerPanel = new string[Main.maxPlayers];
            _screenDirty = new bool[Main.maxPlayers];
            _panelSpacerCache = new Dictionary<string, string>();
            _lineCache = Array.Empty<string?[]>();
        }

        // ═══════════════ 配置变更后的缓存重建 ═══════════════

        /// <summary>配置变更后重建渲染缓存（按各玩家当前面板行数）并强制刷新（照旧版 :222-238）</summary>
        public static void RebuildCaches()
        {
            var cfg = Config;
            var panels = cfg.Panels ?? new Dictionary<string, List<JObject>>();

            _lineCache = new string?[Main.maxPlayers][];
            for (var i = 0; i < Main.maxPlayers; i++)
            {
                var panelName = GetPlayerPanel(i);
                var rows = panels.TryGetValue(panelName, out var list) ? list : new List<JObject>();
                _lineCache[i] = new string?[rows.Count];
            }

            // 重建面板级行尾空格缓存（面板覆盖 ?? 全局）
            _panelSpacerCache = new Dictionary<string, string>();
            foreach (var name in panels.Keys)
                _panelSpacerCache[name] = new string(' ', GetPanelSpacerValue(name));

            ForceRefreshAll();
        }

        /// <summary>面板行尾空格数：面板级 PanelSpacers 覆盖 ?? 全局 SpacerWidth（照旧版 :241-246）</summary>
        public static int GetPanelSpacerValue(string panelName)
        {
            var cfg = Config;
            if (cfg.PanelSpacers != null
                && cfg.PanelSpacers.TryGetValue(panelName, out var s)
                && s >= 0)
            {
                return s;
            }
            return Math.Max(0, cfg.SpacerWidth);
        }

        /// <summary>面板行尾空格串（缓存，配置变更时由 RebuildCaches 重建）</summary>
        private static string GetPanelSpacer(string panelName)
        {
            if (_panelSpacerCache.TryGetValue(panelName, out var s)) return s;
            s = new string(' ', GetPanelSpacerValue(panelName));
            _panelSpacerCache[panelName] = s;
            return s;
        }

        /// <summary>玩家当前面板名（未设置/失效回退 default，并同步内存态）（照旧版 :259-268）</summary>
        public static string GetPlayerPanel(int playerIdx)
        {
            if (playerIdx < 0 || playerIdx >= _playerPanel.Length) return "default";
            var panels = Config.Panels ?? new Dictionary<string, List<JObject>>();
            var name = _playerPanel[playerIdx];
            if (string.IsNullOrEmpty(name) || !panels.ContainsKey(name))
            {
                name = "default";
                _playerPanel[playerIdx] = name;
            }
            return name;
        }

        /// <summary>切换玩家面板（忽略大小写匹配），成功返回 true（照旧版 :271-281）</summary>
        public static bool TrySwitchPanel(int playerIdx, string panelName)
        {
            if (playerIdx < 0 || playerIdx >= _playerPanel.Length) return false;
            var panels = Config.Panels ?? new Dictionary<string, List<JObject>>();
            var actual = panels.Keys.FirstOrDefault(k => k.Equals(panelName, StringComparison.OrdinalIgnoreCase));
            if (actual == null) return false;

            _playerPanel[playerIdx] = actual;
            _lineCache[playerIdx] = new string?[panels[actual].Count];
            _needInit[playerIdx] = true;
            return true;
        }

        /// <summary>强制所有在线玩家下次渲染立即刷新（配置变更后调用）（照旧版 :284-288）</summary>
        public static void ForceRefreshAll()
        {
            for (var i = 0; i < _needInit.Length; i++)
                _needInit[i] = true;
        }

        /// <summary>可用面板名（/st 提示与 /status 用）</summary>
        public static List<string> PanelNames()
        {
            return (Config.Panels ?? new Dictionary<string, List<JObject>>()).Keys.ToList();
        }

        // ═══════════════ 玩家可见性 ═══════════════

        public static bool IsVisible(int playerIdx)
        {
            return playerIdx >= 0 && playerIdx < _isVisible.Length && _isVisible[playerIdx];
        }

        /// <summary>设置玩家面板可见性；关闭时**立即补发空文本清屏**（差异 1）</summary>
        public static void SetVisible(int playerIdx, bool visible, TSPlayer? player = null)
        {
            if (playerIdx < 0 || playerIdx >= _isVisible.Length) return;
            _isVisible[playerIdx] = visible;
            _needInit[playerIdx] = visible;
            if (!visible)
            {
                ClearScreen(player ?? (playerIdx < TShock.Players.Length ? TShock.Players[playerIdx] : null), "玩家自行关闭面板");
            }
        }

        // ═══════════════ 清屏 ═══════════════

        /// <summary>给某玩家补发空文本（清屏）。发送成功即把 _screenDirty 置 false</summary>
        public static bool ClearScreen(TSPlayer? player, string reason, bool force = false)
        {
            if (player == null || !player.Active) return false;
            if (!force && !_screenDirty[player.Index]) return false;
            try
            {
                // 空文本 = 客户端不再绘制状态文本（客户端判据 IsNullOrWhiteSpace(StatusText)）
                player.SendData(PacketTypes.Status, "", 0, 0x1f);
                _screenDirty[player.Index] = false;
                PanelLog.Debug($"已清空玩家 {player.Name} 的状态文本（{reason}）");
                return true;
            }
            catch (Exception ex)
            {
                PanelLog.WarnThrottled("clear-" + player.Index, $"清空玩家 {player.Name} 的状态文本失败：{ex.Message}", 60);
                return false;
            }
        }

        /// <summary>给所有在线玩家补发空文本；返回实际清掉的玩家数</summary>
        public static int ClearAllScreens(string reason, bool force = true)
        {
            var n = 0;
            foreach (var p in TShock.Players)
            {
                if (p == null || !p.Active) continue;
                if (ClearScreen(p, reason, force)) n++;
            }
            return n;
        }

        // ═══════════════ 全服在线（宿主机下发） ═══════════════

        /// <summary>全服在线总数（&lt;0 = 未知，显示为 — ）</summary>
        public static int AllOnlineTotal
        {
            get { lock (_onlineLock) return _allOnlineTotal; }
            set
            {
                lock (_onlineLock)
                {
                    _allOnlineTotal = value;
                    _allOnlineUpdatedAt = DateTime.UtcNow.ToString("o");
                }
            }
        }

        public static string AllOnlineUpdatedAt
        {
            get { lock (_onlineLock) return _allOnlineUpdatedAt; }
        }

        /// <summary>本服在线数（**本件采集**：遍历 TShock.Players 的 Active 数）。
        /// 用途：/status 自证与宿主 probe 交叉核对（宿主那边也有一个来自 TShock /v2/server/status 的数）。
        /// 注意：{OnlinePlayersCount} 占位符**不读这里**，而是每行渲染时直接问 TShock.Utils.GetActivePlayerCount()
        /// （照旧版），这里只做统计口径的自证，避免"面板上的数字"和"自证的数字"互相覆盖。</summary>
        public static int LocalOnlineCount()
        {
            var n = 0;
            foreach (var p in TShock.Players)
                if (p != null && p.Active) n++;
            return n;
        }

        // ═══════════════ 钩子 ═══════════════

        private static void OnServerJoin(JoinEventArgs args)
        {
            var who = args.Who;
            if (who < 0 || who >= _isVisible.Length) return;
            _isVisible[who] = true;          // 默认开（照旧版 :529）
            _playerPanel[who] = "default";   // 进服用默认面板（内存态，不持久化）
            _needInit[who] = true;
            _screenDirty[who] = false;       // 新连接：屏幕上不可能有本插件的残留文本
        }

        private static void OnServerLeave(LeaveEventArgs args)
        {
            var who = args.Who;
            if (who < 0 || who >= _isVisible.Length) return;
            // 玩家离开：重置该玩家的全部内存态。
            // 不在这里补发空文本：对方已经断开，客户端的 StatusText 会在新连接里归零；
            // 真正需要清屏的是"仍在线"的那几种情况（见 ClearScreen 的调用点）。
            _isVisible[who] = false;
            _needInit[who] = false;
            _playerPanel[who] = string.Empty;
            _screenDirty[who] = false;
            if (_lineCache.Length > who) _lineCache[who] = Array.Empty<string?>();
        }

        private static void OnGamePostUpdate(EventArgs args)
        {
            _tickCount++;
            var cfg = Config;

            // ── 总开关关闭：补发空文本清屏（旧版直接 return，屏幕上的旧文字会永久冻住）──
            if (!cfg.Enabled)
            {
                if (_lastEnabled)
                {
                    _lastEnabled = false;
                    var cleared = 0;
                    foreach (var p in TShock.Players)
                    {
                        if (p == null || !p.Active) continue;
                        if (ClearScreen(p, "总开关关闭")) cleared++;
                    }
                    PanelLog.Info($"状态面板总开关已关闭：已清空 {cleared} 名玩家的屏幕文本");
                }
                return;
            }

            if (!_lastEnabled)
            {
                _lastEnabled = true;
                ForceRefreshAll();
                PanelLog.Info("状态面板总开关已开启：已强制所有在线玩家刷新");
            }

            foreach (var p in TShock.Players)
            {
                if (p == null || !p.Active) continue;
                if (!_isVisible[p.Index]) continue;

                try
                {
                    if (RenderPlayer(p, _needInit[p.Index], out var text))
                    {
                        if (string.IsNullOrWhiteSpace(text))
                        {
                            // 渲染结果为空（面板没行/行都被丢弃/行文本为空）→ 补发空文本清屏，
                            // 否则玩家屏幕上会留着上一版配置的文字（旧版缺陷 1 的第二种触发路径）
                            if (_screenDirty[p.Index]) ClearScreen(p, "面板渲染为空");
                        }
                        else
                        {
                            p.SendData(PacketTypes.Status, text, 0, 0x1f);
                            // 0x1f -> 隐藏百分比标志 + 阴影等（逐字照搬旧版 :452 的注释与取值）
                            _screenDirty[p.Index] = true;
                        }
                    }
                }
                catch (Exception ex)
                {
                    // 旧版是 catch { }（:454）：静默吞掉 → 该玩家面板永久停更且无任何日志。
                    // 这里按玩家限频（60s 一次）如实记日志，故障可见但不刷屏。
                    PanelLog.WarnThrottled("render-" + p.Index, $"渲染玩家 {p.Name} 的状态面板失败：{ex.Message}", 60);
                }

                _needInit[p.Index] = false;
            }
        }

        // ═══════════════ 渲染 ═══════════════

        /// <summary>
        /// 拼接某玩家**当前选中面板**的文本（每行尾部自动补 spacer 空格）。
        /// 返回是否需要发送（任一 DynamicText 行到达节流周期或 force）。
        ///
        /// 节流公式照旧版 :489：`(_tickCount + (ulong)p.Index) % interval == 0`。
        /// **为什么要加玩家 Index**：加同一个偏移量会让所有玩家的刷新落在同一 tick 上（"整秒齐发"），
        /// 几十人同时刷新时那一个 tick 要做几十次字符串拼接 + 几十个包；
        /// 按 Index 错开相当于把每个玩家的相位打散到不同 tick，把尖峰摊平（平均开销不变）。
        /// 副作用：不同玩家的同一条动态行相差最多 interval-1 帧（≈1 秒，视觉上无感）。
        /// </summary>
        public static bool RenderPlayer(TSPlayer p, bool force, out string text)
        {
            text = string.Empty;
            var cfg = Config;
            var panels = cfg.Panels ?? new Dictionary<string, List<JObject>>();
            var panelName = GetPlayerPanel(p.Index);
            if (!panels.TryGetValue(panelName, out var lines))
            {
                // 理论不可达（GetPlayerPanel 只返回存在的名字），防御性返回"需要发送的空文本"以便清屏
                return true;
            }

            if (_lineCache.Length <= p.Index) _lineCache = ResizeOuterCache(_lineCache, p.Index + 1);
            var cache = _lineCache[p.Index];
            if (cache == null || cache.Length != lines.Count) // 防御：面板行数变化时重建
                cache = _lineCache[p.Index] = new string?[lines.Count];

            // 行数上限（本件新增，理由见 MaxRowsPerPanel）
            var limit = Math.Min(lines.Count, MaxRowsPerPanel);
            if (lines.Count > limit)
            {
                PanelLog.WarnOnce(
                    $"rows-cap-{panelName}-{lines.Count}",
                    $"面板「{panelName}」配置了 {lines.Count} 行，超过单面板渲染上限 {MaxRowsPerPanel} 行，" +
                    $"只渲染前 {MaxRowsPerPanel} 行（其余不会显示，也不会发到客户端）；" +
                    "请把多余内容拆到其它面板（/st 面板名 切换）");
            }

            var spacer = GetPanelSpacer(panelName);

            // ── 第一遍：判定是否有行到期（旧版是"边拼边判"，于是没到期也在拼串）──
            var needUpdate = force;
            if (!needUpdate)
            {
                for (var i = 0; i < limit; i++)
                {
                    var line = lines[i];
                    if (line == null) continue;
                    if (line["typeName"]?.ToString() != "DynamicText") continue;
                    var interval = ParseInterval(line, panelName, i);
                    if ((_tickCount + (ulong)p.Index) % interval == 0)
                    {
                        needUpdate = true;
                        break;
                    }
                }
            }

            // 没到期 → 结果与上次完全一致，无需拼串也无需发包（旧版在这里白拼一遍整块文本）
            if (!needUpdate) return false;

            // ── 第二遍：拼装（到期行重新插值，其余行用缓存）──
            var sb = new StringBuilder();
            for (var i = 0; i < limit; i++)
            {
                var line = lines[i];
                if (line == null) continue;
                var typeName = line["typeName"]?.ToString();

                switch (typeName)
                {
                    case "StaticText":
                        if (force || cache[i] == null)
                            cache[i] = StatusPanelGradient.Render(line["text"]?.ToString() ?? "");
                        AppendLine(sb, cache[i] ?? "", spacer);
                        break;

                    case "DynamicText":
                        var interval = ParseInterval(line, panelName, i);
                        if (force || (_tickCount + (ulong)p.Index) % interval == 0)
                        {
                            cache[i] = StatusPanelPlaceholders.Interpolate(
                                line["text"]?.ToString() ?? "", p, AllOnlineTotal);
                        }
                        AppendLine(sb, cache[i] ?? "", spacer);
                        break;

                    default:
                        // HandlerInfoOverride / 未知类型 / typeName 缺失：整行丢弃（照旧版 :497-499 的 default 分支）
                        break;
                }
            }

            text = StatusPanelGradient.FitStatusText(sb.ToString());
            return true;
        }

        private static string?[][] ResizeOuterCache(string?[][] cache, int size)
        {
            var next = new string?[size][];
            Array.Copy(cache, next, cache.Length);
            return next;
        }

        /// <summary>
        /// 宽容解析 updateInterval（单位：**帧**；默认 60；&lt;1 按 1）。
        /// 旧版用 `line["updateInterval"]?.ToObject&lt;ulong&gt;()`：JSON 里写成字符串 "abc"、负数、null
        /// 或对象时会抛异常，异常被渲染循环的 catch{} 吞掉 → 该玩家整块面板**永久停更且无任何日志**。
        /// 本件按 token 类型分支，任何非法值都只告警一次并回落默认值，绝不让一个脏字段毁掉整块面板。
        /// </summary>
        public static ulong ParseInterval(JObject line, string panelName, int lineIndex)
        {
            var token = line["updateInterval"];
            if (token == null || token.Type == JTokenType.Null) return DefaultIntervalFrames;

            switch (token.Type)
            {
                case JTokenType.Integer:
                    return ClampInterval(token.ToObject<long>(), panelName, lineIndex, token.ToString());
                case JTokenType.Float:
                    return ClampInterval((long)Math.Floor(token.ToObject<double>()), panelName, lineIndex, token.ToString());
                case JTokenType.String:
                    if (long.TryParse(token.ToString(), out var parsed))
                        return ClampInterval(parsed, panelName, lineIndex, token.ToString());
                    break;
            }

            PanelLog.WarnOnce(
                $"interval-{panelName}-{lineIndex}",
                $"面板「{panelName}」第 {lineIndex + 1} 行的 updateInterval={token} 不是数字，" +
                $"已按默认 {DefaultIntervalFrames} 帧处理（该行不会因此停更）");
            return DefaultIntervalFrames;
        }

        private static ulong ClampInterval(long value, string panelName, int lineIndex, string raw)
        {
            if (value < 1)
            {
                PanelLog.WarnOnce(
                    $"interval-low-{panelName}-{lineIndex}",
                    $"面板「{panelName}」第 {lineIndex + 1} 行的 updateInterval={raw} 小于 1，已按 1 帧处理");
                return 1;
            }
            if ((ulong)value > MaxIntervalFrames)
            {
                PanelLog.WarnOnce(
                    $"interval-high-{panelName}-{lineIndex}",
                    $"面板「{panelName}」第 {lineIndex + 1} 行的 updateInterval={raw} 超过上限 {MaxIntervalFrames} 帧，" +
                    $"已按上限处理");
                return MaxIntervalFrames;
            }
            return (ulong)value;
        }

        /// <summary>
        /// 追加一行：内容 + 行尾空格（撑宽）+ 换行符（照搬旧版 :511-523）。
        /// 若内容已以 \n 结尾（参考插件的配置允许自带换行），原样追加，**不再补空格也不再加换行**
        /// （所以这种行不参与"撑宽"，这是旧版既有语义，本件照旧）。
        /// </summary>
        public static void AppendLine(StringBuilder sb, string content, string spacer)
        {
            if (content.EndsWith("\n", StringComparison.Ordinal))
            {
                sb.Append(content);
            }
            else
            {
                sb.Append(content);
                sb.Append(spacer);
                sb.Append('\n');
            }
        }

        // ═══════════════ 自证（/status 端点） ═══════════════

        /// <summary>运行期状态快照（宿主 probe 与排障用）</summary>
        public static object Status()
        {
            var cfg = Config;
            var panels = new Dictionary<string, object>();
            foreach (var kv in cfg.Panels ?? new Dictionary<string, List<JObject>>())
            {
                panels[kv.Key] = new
                {
                    configuredRows = kv.Value.Count,
                    renderedRows = Math.Min(kv.Value.Count, MaxRowsPerPanel),
                    truncated = kv.Value.Count > MaxRowsPerPanel,
                };
            }

            var visible = 0;
            var dirty = 0;
            var active = 0;
            foreach (var p in TShock.Players)
            {
                if (p == null || !p.Active) continue;
                active++;
                if (_isVisible[p.Index]) visible++;
                if (_screenDirty[p.Index]) dirty++;
            }

            return new
            {
                initialized = _initialized,
                enabled = cfg.Enabled,
                spacerWidth = cfg.SpacerWidth,
                logLevel = cfg.LogLevel,
                panels,
                panelSpacers = cfg.PanelSpacers,
                tickCount = _tickCount,
                maxRowsPerPanel = MaxRowsPerPanel,
                defaultIntervalFrames = DefaultIntervalFrames,
                allOnlineCount = AllOnlineTotal,
                allOnlineDisplay = StatusPanelPlaceholders.AllOnlineDisplay(AllOnlineTotal),
                allOnlineUpdatedAt = AllOnlineUpdatedAt,
                localOnlineCount = LocalOnlineCount(),
                activePlayers = active,
                playersWithPanelOn = visible,
                playersWithTextOnScreen = dirty,
                placeholderTokens = StatusPanelPlaceholders.AllTokens,
                placeholderCount = StatusPanelPlaceholders.AllTokens.Length,
                boss = StatusPanelBoss.Status(),
                packet = "PacketTypes.Status(9), number=0, number2=0x1f",
                trigger = "ServerApi.Hooks.GamePostUpdate（每 tick）",
            };
        }
    }
}
