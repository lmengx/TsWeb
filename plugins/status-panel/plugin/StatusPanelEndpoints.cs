using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Rests;
using TShockAPI;

namespace TsWebStatusPanel
{
    /// <summary>
    /// 游戏服侧 REST 端点（本件**自己的**前缀 /data/statuspanel/*）。
    ///
    /// 注册方式：SecureRestCommand —— 在 TShock 里语义是"带 token 的 GET"（缺 token/权限 → 401/403），
    /// 插件侧只读 args.Parameters（query 与 form body 的合并集合）。因此本件所有参数都走 **query**，
    /// 宿主侧对应 ctx.tshock.fetchFor（GET + query）。与 promotion / online-stats / qq-bind 的既有做法一致。
    /// 权限节点统一 data.rest.invsee（与旧版 StatusPanel 路由的权限一致，见旧版 Main.cs:177-182）。
    ///
    /// 端点一览（宿主 gameOps.js 逐字对应）：
    ///   GET /data/statuspanel/snapshot      宿主下发**整份配置**（带单调 version，幂等，服端拒绝更旧载荷）
    ///   GET /data/statuspanel/online        宿主下发**全服在线数**（无版本，轻量、可高频）
    ///   GET /data/statuspanel/status        运行期状态自证（probe 用：服端到底在跑什么）
    ///   GET /data/statuspanel/config        读当前配置（**旧版 GET /data/statuspanel/config 的等价能力**，旧格式）
    ///   GET /data/statuspanel/config/set    写当前配置（**旧版 POST …/config/set 的等价能力**）
    ///
    /// 为什么把"全服在线"拆成独立端点而不是塞进 snapshot：
    ///   1. 在线数变化频率远高于配置（旧版每次聚合变化都下发一次），若共用带版本的 snapshot，
    ///      版本号会被在线更新不断推高，"配置是否已确认应用"这件事就再也说不清（ack 会被在线推送淹没）；
    ///   2. 在线数写入**不落盘**（它是运行期事实，重启后自然由宿主重新下发），
    ///      与配置（必须落盘）的生命周期完全不同，混在一个端点里会每次在线变化都重写配置文件。
    ///
    /// 错误语义（**这条是旧版最大的缺陷的直接修复**）：
    ///   旧版的 /tsweb/statuspanel 无论验签成功与否**恒回 HTTP 200**（TsWeb/plugin/WebRestServer.cs:325），
    ///   而后端只看 res.ok（backend/services/statusPanelService.js:63-68）→ 验签失败/类型不符/异常
    ///   全被当成"推送成功"，表现为 {AllOnlineCount} 恒显示 —、两端日志都不报错。
    ///   本件的任何失败都返回**真实 HTTP 状态码**（TShock 的 RestObject.Status 会被直接当成 HTTP 状态，
    ///   见参考源码 TShockAPI/Rest/Rest.cs:361-363）：
    ///     400 参数非法（附原因，宿主会把它显示给管理员）
    ///     500 内部异常（附异常信息，宿主据此标记下发失败并重试）
    ///     401/403 由 TShock 的 SecureRestCommand 自己返回（token 缺失/权限不足）
    ///   并且在**每次**收到下发时都记一条日志（含版本号/在线数/结果），排障不必再猜。
    /// </summary>
    public static class StatusPanelEndpoints
    {
        private static readonly object ConfigGate = new();
        /// <summary>从 query 参数安全取值（缺省返回 null；不同 TShock 版本对缺失键的行为不一致，故用 try）</summary>
        private static string? Param(RestRequestArgs args, string key)
        {
            try { return args.Parameters[key]; }
            catch { return null; }
        }

        private static string Text(string? raw) => raw ?? string.Empty;

        // ════════════════════════════════════════════
        //  /data/statuspanel/snapshot —— 宿主下发整份配置
        // ════════════════════════════════════════════

        /// <summary>
        /// 接收宿主下发的整份配置。参数：
        ///   version          正整数，宿主侧单调（服端拒绝比当前更旧的载荷）
        ///   enabled          true/false
        ///   spacerWidth      整数（服端仍会夹到 [0,500]）
        ///   logLevel         NONE/ERROR/WARNING/INFO/DEBUG
        ///   panels           JSON 对象字符串 {"面板名":[行,…]}；**缺失 = 沿用服端当前值**
        ///   panelSpacers     JSON 对象字符串 {"面板名":空格数}；缺失 = 沿用；显式 {} = 清空
        ///   allOnlineCount   全服在线总数（可选；<0 或缺失 = 保持服端当前值）
        ///   ts               宿主下发时间（只用于日志）
        /// </summary>
        public static object Snapshot(RestRequestArgs args)
        {
            lock (ConfigGate) return SnapshotLocked(args);
        }

        private static object SnapshotLocked(RestRequestArgs args)
        {
            try
            {
                var current = StatusPanelConfigStore.Current;

                var versionRaw = Param(args, "version");
                if (!int.TryParse(versionRaw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var version) || version <= 0)
                {
                    var message = $"version 非法（收到 {versionRaw ?? "null"}，必须是正整数）";
                    PanelLog.Error($"/data/statuspanel/snapshot 被拒绝：{message}");
                    return new RestObject("400") { { "ok", false }, { "applied", false }, { "error", message } };
                }

                // 陈旧载荷：宿主重试/乱序到达时，旧配置绝不能顶掉新配置
                if (version < current.Version)
                {
                    PanelLog.Debug(
                        $"/data/statuspanel/snapshot 忽略陈旧载荷：收到 version={version}，当前 version={current.Version}");
                    var stale = new RestObject
                    {
                        { "ok", true },
                        { "applied", false },
                        { "stale", true },
                        { "version", current.Version },
                        { "updatedAt", current.UpdatedAt },
                        { "saveError", current.SaveError },
                        { "notes", new JArray(new[]
                            {
                                $"收到的 version={version} 早于当前 version={current.Version}，已忽略本次下发",
                            }) },
                        { "runtime", JObject.FromObject(StatusPanelRenderer.Status()) },
                    };
                    AppendConfigFields(stale, current.Config);
                    return stale;
                }

                // 逐字段：缺失则沿用服端当前值（"缺字段"不等于"关掉"）
                var config = new StatusPanelConfig
                {
                    Enabled = current.Config.Enabled,
                    SpacerWidth = current.Config.SpacerWidth,
                    LogLevel = current.Config.LogLevel,
                    StatusTextSettings = current.Config.StatusTextSettings,
                    Panels = current.Config.Panels,
                    PanelSpacers = current.Config.PanelSpacers,
                };

                var notes = new List<string>();

                var enabledRaw = Param(args, "enabled");
                if (!string.IsNullOrEmpty(enabledRaw))
                    config.Enabled = enabledRaw.Equals("true", StringComparison.OrdinalIgnoreCase);

                var spacerRaw = Param(args, "spacerWidth");
                if (!string.IsNullOrEmpty(spacerRaw))
                {
                    if (int.TryParse(spacerRaw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var sw))
                        config.SpacerWidth = sw;
                    else
                        notes.Add($"spacerWidth=\"{spacerRaw}\" 不是整数，已沿用当前值 {config.SpacerWidth}");
                }

                var logLevelRaw = Param(args, "logLevel");
                if (!string.IsNullOrEmpty(logLevelRaw))
                    config.LogLevel = logLevelRaw;

                var panelsRaw = Param(args, "panels");
                if (!string.IsNullOrEmpty(panelsRaw))
                {
                    if (!TryParsePanels(panelsRaw!, out var panels, out var panelsError))
                    {
                        PanelLog.Error($"/data/statuspanel/snapshot 被拒绝：{panelsError}");
                        return new RestObject("400")
                        {
                            { "ok", false },
                            { "applied", false },
                            { "error", panelsError },
                        };
                    }
                    config.Panels = panels;
                }

                var spacersRaw = Param(args, "panelSpacers");
                if (spacersRaw != null) // 注意：显式空串 = 清空；缺失（null）才沿用
                {
                    if (!TryParsePanelSpacers(spacersRaw, out var spacers, out var spacersError))
                    {
                        PanelLog.Error($"/data/statuspanel/snapshot 被拒绝：{spacersError}");
                        return new RestObject("400")
                        {
                            { "ok", false },
                            { "applied", false },
                            { "error", spacersError },
                        };
                    }
                    config.PanelSpacers = spacers;
                }

                config = StatusPanelConfigStore.Sanitize(config, notes);
                var sameContent = JToken.DeepEquals(JToken.FromObject(config),
                    JToken.FromObject(StatusPanelConfigStore.Sanitize(current.Config)));
                if (version == current.Version && !sameContent)
                    return new RestObject("409") { { "ok", false }, { "applied", false },
                        { "error", "同一配置版本不能对应不同内容" }, { "version", current.Version } };
                // 全服在线：随配置一起带过来（首次下发就不会让面板显示 —）
                var onlineRaw = Param(args, "allOnlineCount");
                if (!string.IsNullOrEmpty(onlineRaw)
                    && int.TryParse(onlineRaw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var online)
                    && online >= 0)
                {
                    StatusPanelRenderer.AllOnlineTotal = online;
                }

                var duplicate = version == current.Version && sameContent && string.IsNullOrEmpty(current.SaveError);
                var saveError = duplicate ? "" : StatusPanelConfigStore.Apply(config, version, "rest");
                if (!duplicate) StatusPanelRenderer.RebuildCaches();

                var applied = StatusPanelConfigStore.Current;
                if (!duplicate) PanelLog.Info(
                    $"/data/statuspanel/snapshot 已应用：version={version}（原 {current.Version}）, " +
                    $"启用={(applied.Config.Enabled ? "是" : "否")}, 面板={applied.Config.Panels!.Count} 个, " +
                    $"spacerWidth={applied.Config.SpacerWidth}, logLevel={applied.Config.LogLevel}, " +
                    $"全服在线={StatusPanelPlaceholders.AllOnlineDisplay(StatusPanelRenderer.AllOnlineTotal)}, " +
                    $"ts={Text(Param(args, "ts"))}");

                var body = new RestObject
                {
                    { "ok", true },
                    { "applied", true },
                    { "stale", false },
                    { "version", applied.Version },
                    { "updatedAt", applied.UpdatedAt },
                    { "source", applied.Source },
                    { "saveError", applied.SaveError },
                    { "localEdits", applied.LocalEdits },
                    { "notes", new JArray(notes.Concat(applied.Notes)) },
                    { "runtime", JObject.FromObject(StatusPanelRenderer.Status()) },
                };
                AppendConfigFields(body, applied.Config);
                return body;
            }
            catch (Exception ex)
            {
                PanelLog.Error($"/data/statuspanel/snapshot 处理异常：{ex.Message}");
                return new RestObject("500") { { "ok", false }, { "applied", false }, { "error", ex.Message } };
            }
        }

        // ════════════════════════════════════════════
        //  /data/statuspanel/online —— 宿主下发全服在线数
        // ════════════════════════════════════════════

        /// <summary>
        /// 接收宿主下发的全服在线总数（不落盘、不带版本）。
        ///   total   ≥0 的整数，写入 {AllOnlineCount}；缺失/非法 → 400（**不再静默当成成功**）
        ///   ts      宿主下发时间（只用于日志）
        /// </summary>
        public static object Online(RestRequestArgs args)
        {
            try
            {
                var totalRaw = Param(args, "total");
                if (!int.TryParse(totalRaw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var total) || total < 0)
                {
                    var message = $"total 非法（收到 {totalRaw ?? "null"}，必须是 ≥0 的整数）";
                    PanelLog.Error($"/data/statuspanel/online 被拒绝：{message}");
                    return new RestObject("400") { { "ok", false }, { "applied", false }, { "error", message } };
                }

                var before = StatusPanelRenderer.AllOnlineTotal;
                StatusPanelRenderer.AllOnlineTotal = total;
                PanelLog.Debug($"/data/statuspanel/online 已应用：total={total}（原 {before}）, ts={Text(Param(args, "ts"))}");

                return new RestObject
                {
                    { "ok", true },
                    { "applied", true },
                    { "allOnlineCount", total },
                    { "allOnlineDisplay", StatusPanelPlaceholders.AllOnlineDisplay(total) },
                    { "updatedAt", StatusPanelRenderer.AllOnlineUpdatedAt },
                    { "localOnlineCount", StatusPanelRenderer.LocalOnlineCount() },
                };
            }
            catch (Exception ex)
            {
                PanelLog.Error($"/data/statuspanel/online 处理异常：{ex.Message}");
                return new RestObject("500") { { "ok", false }, { "applied", false }, { "error", ex.Message } };
            }
        }

        // ════════════════════════════════════════════
        //  /data/statuspanel/status —— 运行期自证
        // ════════════════════════════════════════════

        /// <summary>服端当前生效的配置 + 运行期状态（宿主 probe 拿它与本地配置逐字段比对）</summary>
        public static object Status(RestRequestArgs args)
        {
            try
            {
                var applied = StatusPanelConfigStore.Current;
                var body = new RestObject
                {
                    { "ok", true },
                    { "version", applied.Version },
                    { "updatedAt", applied.UpdatedAt },
                    { "source", applied.Source },
                    { "file", StatusPanelConfigStore.FilePath },
                    { "saveError", applied.SaveError },
                    { "localEdits", applied.LocalEdits },
                    { "notes", new JArray(applied.Notes) },
                    { "runtime", JObject.FromObject(StatusPanelRenderer.Status()) },
                };
                AppendConfigFields(body, applied.Config);
                return body;
            }
            catch (Exception ex)
            {
                PanelLog.Error($"/data/statuspanel/status 处理异常：{ex.Message}");
                return new RestObject("500") { { "ok", false }, { "error", ex.Message } };
            }
        }

        // ════════════════════════════════════════════
        //  旧版等价端点：读/写配置（旧格式，无版本协议）
        // ════════════════════════════════════════════

        /// <summary>
        /// 读当前配置 —— 旧版 GET /data/statuspanel/config 的等价能力（TsWeb/plugin/StatusPanel.cs:292-324）。
        /// 输出格式与旧版一致：手工构建小写字段，每行只输出**存在**的键
        /// （typeName / text / updateInterval / pluginName / enabled / overrideInterval）。
        /// 旧版这里在 `new Dictionary&lt;string,int&gt;(_config.PanelSpacers)` 上会因 panelSpacers 为 null 抛
        /// ArgumentNullException（→ 接口 500）；本件的归一保证容器永不为 null，另外这里仍用防御性拷贝。
        /// </summary>
        public static object Config(RestRequestArgs args)
        {
            var applied = StatusPanelConfigStore.Current;
            var body = new RestObject();
            AppendConfigFields(body, applied.Config);
            body.Add("version", applied.Version);
            body.Add("source", applied.Source);
            body.Add("localEdits", applied.LocalEdits);
            return body;
        }

        /// <summary>
        /// 写当前配置 —— 旧版 POST /data/statuspanel/config/set 的等价能力（TsWeb/plugin/StatusPanel.cs:326-381）。
        /// 参数与旧版一致（都是 query 参数，对象值 JSON 字符串化）：
        ///   enabled / spacerWidth / logLevel / panels / panelSpacers
        /// 语义也与旧版一致：**只有传入的字段被替换**，未传的保持现值；panels 传了就整块替换；
        /// panelSpacers 里 &lt;0 的项按"未配置"删除；写完强制 default 面板存在。
        ///
        /// 保存结果：
        ///   1. panels/panelSpacers 的 JSON 解析失败 → 400 + 原因（旧版是抛异常→500，且只记一句日志）
        ///   2. 写入后 LocalEdits 自增并在 /status 回显；配置由游戏服持久保存。
        /// </summary>
        public static object ConfigSet(RestRequestArgs args)
        {
            lock (ConfigGate) return ConfigSetLocked(args);
        }

        private static object ConfigSetLocked(RestRequestArgs args)
        {
            try
            {
                var current = StatusPanelConfigStore.Current;
                var config = new StatusPanelConfig
                {
                    Enabled = current.Config.Enabled,
                    SpacerWidth = current.Config.SpacerWidth,
                    LogLevel = current.Config.LogLevel,
                    StatusTextSettings = current.Config.StatusTextSettings,
                    Panels = current.Config.Panels,
                    PanelSpacers = current.Config.PanelSpacers,
                };
                var notes = new List<string>();

                var enabledRaw = Param(args, "enabled");
                if (!string.IsNullOrEmpty(enabledRaw))
                    config.Enabled = enabledRaw.Equals("true", StringComparison.OrdinalIgnoreCase);

                var spacerRaw = Param(args, "spacerWidth");
                if (!string.IsNullOrEmpty(spacerRaw) && int.TryParse(spacerRaw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var sw))
                    config.SpacerWidth = Math.Max(0, Math.Min(StatusPanelDefaults.MaxSpacerWidth, sw));

                var logLevelRaw = Param(args, "logLevel");
                if (!string.IsNullOrEmpty(logLevelRaw))
                    config.LogLevel = logLevelRaw;

                var panelsRaw = Param(args, "panels");
                if (!string.IsNullOrEmpty(panelsRaw))
                {
                    if (!TryParsePanels(panelsRaw!, out var panels, out var panelsError))
                        return new RestObject("400") { { "ok", false }, { "error", panelsError } };
                    config.Panels = panels;
                }

                var spacersRaw = Param(args, "panelSpacers");
                if (!string.IsNullOrEmpty(spacersRaw))
                {
                    if (!TryParsePanelSpacers(spacersRaw, out var spacers, out var spacersError))
                        return new RestObject("400") { { "ok", false }, { "error", spacersError } };
                    config.PanelSpacers = spacers;
                }

                var saveError = StatusPanelConfigStore.ApplyLocalEdit(config);
                StatusPanelRenderer.RebuildCaches();

                var applied = StatusPanelConfigStore.Current;
                PanelLog.Info(
                    $"配置已通过 REST 端点 /data/statuspanel/config/set 更新：" +
                    $"启用={(applied.Config.Enabled ? "是" : "否")}, 面板={applied.Config.Panels!.Count} 个, " +
                    $"localEdits={applied.LocalEdits}");

                return new RestObject
                {
                    { "response", "配置已保存" },
                    { "version", applied.Version },
                    { "source", applied.Source },
                    { "localEdits", applied.LocalEdits },
                    { "saveError", saveError },
                    { "notes", new JArray(notes.Concat(applied.Notes)) },
                };
            }
            catch (Exception ex)
            {
                PanelLog.Error($"更新状态面板配置失败：{ex.Message}");
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        // ════════════════════════════════════════════
        //  共用
        // ════════════════════════════════════════════

        /// <summary>把配置按旧版字段格式写进响应体（手工构建小写字段；RestObject 是字典，不能重复 Add）</summary>
        private static void AppendConfigFields(RestObject body, StatusPanelConfig config)
        {
            var panels = new Dictionary<string, List<object>>();
            foreach (var kv in config.Panels ?? new Dictionary<string, List<JObject>>())
            {
                var settings = new List<object>();
                foreach (var s in kv.Value ?? new List<JObject>())
                {
                    if (s == null) continue;
                    var d = new Dictionary<string, object>();
                    if (s["typeName"] != null) d["typeName"] = s["typeName"]!.ToString();
                    if (s["text"] != null) d["text"] = s["text"]!.ToString();
                    if (s["updateInterval"] != null) d["updateInterval"] = ToIntSafe(s["updateInterval"], 60);
                    foreach (var property in s.Properties())
                        if (!d.ContainsKey(property.Name)) d[property.Name] = property.Value.DeepClone();
                    settings.Add(d);
                }
                panels[kv.Key] = settings;
            }

            // 旧版用 ToObject<int>() 读 updateInterval：写成 "abc" 时会抛（→ 接口 500）。
            // 这里容错读取，坏值按默认 60 输出，保证"读配置"接口永远能返回。
            body["enabled"] = config.Enabled;
            body["spacerWidth"] = config.SpacerWidth;
            body["logLevel"] = config.LogLevel;
            body["panels"] = panels;
            body["panelSpacers"] = new Dictionary<string, int>(config.PanelSpacers ?? new Dictionary<string, int>());
        }

        private static int ToIntSafe(JToken? token, int fallback)
        {
            try
            {
                if (token == null || token.Type == JTokenType.Null) return fallback;
                if (token.Type == JTokenType.Integer) return token.ToObject<int>();
                if (token.Type == JTokenType.Float) return (int)Math.Floor(token.ToObject<double>());
                if (token.Type == JTokenType.String && int.TryParse(token.ToString(), out var v)) return v;
            }
            catch (Exception ex)
            {
                PanelLog.WarnThrottled("int-safe", $"读取数值字段失败（{token}）：{ex.Message}", 120);
            }
            return fallback;
        }

        /// <summary>
        /// 宽容读取布尔字段（旧版直接 ToObject&lt;bool&gt;()：写成字符串 "yes" 之类会抛 → 读配置接口 500）。
        /// 只认真正的布尔与 "true"/"false" 字符串，其余按 fallback 处理并记一条限频日志。
        /// </summary>
        private static bool ToBoolSafe(JToken token, bool fallback)
        {
            try
            {
                if (token.Type == JTokenType.Boolean) return token.ToObject<bool>();
                if (token.Type == JTokenType.String
                    && bool.TryParse(token.ToString(), out var parsed))
                {
                    return parsed;
                }
            }
            catch (Exception ex)
            {
                PanelLog.WarnThrottled("bool-safe", $"读取布尔字段失败（{token}）：{ex.Message}", 120);
            }
            return fallback;
        }

        /// <summary>解析 panels 参数（JSON 对象：面板名 → 行数组）；任何结构问题都返回 false + 原因</summary>
        private static bool TryParsePanels(string raw, out Dictionary<string, List<JObject>> panels, out string error)
        {
            panels = new Dictionary<string, List<JObject>>();
            error = "";
            try
            {
                var token = JToken.Parse(raw);
                if (token.Type != JTokenType.Object)
                {
                    error = $"panels 不是 JSON 对象（实际 {token.Type}）";
                    return false;
                }

                var parsed = token.ToObject<Dictionary<string, List<JObject>>>();
                if (parsed == null)
                {
                    error = "panels 解析为空";
                    return false;
                }

                foreach (var kv in parsed)
                {
                    if (string.IsNullOrEmpty(kv.Key))
                    {
                        error = "panels 里存在空面板名";
                        return false;
                    }
                    panels[kv.Key] = kv.Value ?? new List<JObject>();
                }
                return true;
            }
            catch (Exception ex)
            {
                error = $"panels 不是合法 JSON：{ex.Message}";
                return false;
            }
        }

        /// <summary>解析 panelSpacers 参数（JSON 对象：面板名 → 空格数）</summary>
        private static bool TryParsePanelSpacers(string raw, out Dictionary<string, int> spacers, out string error)
        {
            spacers = new Dictionary<string, int>();
            error = "";
            if (raw.Trim().Length == 0) return true; // 显式空串 = 清空

            try
            {
                var token = JToken.Parse(raw);
                if (token.Type != JTokenType.Object)
                {
                    error = $"panelSpacers 不是 JSON 对象（实际 {token.Type}）";
                    return false;
                }

                var parsed = token.ToObject<Dictionary<string, int>>();
                if (parsed == null)
                {
                    error = "panelSpacers 解析为空";
                    return false;
                }

                foreach (var kv in parsed)
                {
                    if (string.IsNullOrEmpty(kv.Key)) continue;
                    if (kv.Value < 0) continue; // 旧版：<0 视为未配置（回退全局）
                    spacers[kv.Key] = kv.Value;
                }
                return true;
            }
            catch (Exception ex)
            {
                error = $"panelSpacers 不是合法 JSON：{ex.Message}";
                return false;
            }
        }
    }
}
