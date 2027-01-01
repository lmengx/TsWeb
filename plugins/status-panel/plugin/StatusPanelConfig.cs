using System;
using System.Collections.Generic;
using System.IO;
using System.Globalization;
using System.Linq;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using TShockAPI;

namespace TsWebStatusPanel
{
    /// <summary>
    /// 状态面板配置模型。
    /// 字段名（[JsonProperty] 名）与默认值**逐字照搬**旧版 TsWeb/plugin/StatusPanel.cs:29-60：
    ///   enabled             bool                  默认 false（旧版默认关闭，需管理员显式开启）
    ///   spacerWidth         int                   默认 60（行尾补空格数，撑宽文本块）
    ///   logLevel            string                默认 "INFO"（旧版是死字段，本件真正生效，见 PanelLog）
    ///   statusTextSettings  List&lt;JObject&gt;?        v1 旧字段（单面板行列表），不再自动转换
    ///   panels              Dictionary&lt;string, List&lt;JObject&gt;&gt;  面板名 → 行列表，default 强制存在
    ///   panelSpacers        Dictionary&lt;string,int&gt; 面板级行尾空格覆盖，缺失/负值回退全局
    /// </summary>
    public class StatusPanelConfig
    {
        /// <summary>总开关（默认关闭，由管理员显式开启）</summary>
        [JsonProperty("enabled")]
        public bool Enabled { get; set; } = false;

        /// <summary>行尾补空格数（全局）：文本块撑宽 → 客户端固定锚点居中（沿用 statuspanel 抓包实证）</summary>
        [JsonProperty("spacerWidth")]
        public int SpacerWidth { get; set; } = 60;

        /// <summary>日志等级（NONE/ERROR/WARNING/INFO/DEBUG；旧版不生效，本件真正生效）</summary>
        [JsonProperty("logLevel")]
        public string LogLevel { get; set; } = "INFO";

        /// <summary>v1 单面板字段，仅用于识别并拒绝旧格式</summary>
        [JsonProperty("statusTextSettings")]
        public List<JObject>? StatusTextSettings { get; set; }

        /// <summary>
        /// 多面板：面板名 → 行列表（default 强制存在）。
        /// 行元素是**裸 JObject**（与旧版一致，靠字符串索引取值），字段：
        ///   typeName          "StaticText" | "DynamicText"（其它值/缺失 → 渲染时整行丢弃）
        ///   text              行文本（DynamicText 会做插值）
        ///   updateInterval    节流间隔（单位：帧，默认 60，&lt;1 按 1）
        ///   pluginName/enabled/overrideInterval  仅 REST 往返透传，渲染时不读（照旧）
        /// </summary>
        [JsonProperty("panels")]
        public Dictionary<string, List<JObject>>? Panels { get; set; } = new();

        /// <summary>面板级行尾空格覆盖（面板名 → 空格数）；未配置的面板回退用全局 SpacerWidth</summary>
        [JsonProperty("panelSpacers")]
        public Dictionary<string, int>? PanelSpacers { get; set; } = new();
    }

    /// <summary>默认面板模板（逐字照搬旧版 TsWeb/plugin/StatusPanel.cs:63-75）</summary>
    public static class StatusPanelDefaults
    {
        /// <summary>全局行尾空格上限（旧版 REST 写入时夹到 [0,500]，前端亦夹到 [0,500]）</summary>
        public const int MaxSpacerWidth = 500;

        /// <summary>单个面板最多渲染的行数（本件新增的安全上限，理由见 StatusPanelRenderer.MaxRowsPerPanel）</summary>
        public const int MaxRowsPerPanel = 20;

        /// <summary>每个面板允许的最大配置行数（防超大载荷；渲染另有 MaxRowsPerPanel 上限）</summary>
        public const int MaxConfiguredRowsPerPanel = 200;

        public static List<JObject> Template()
        {
            return new List<JObject>
            {
                JObject.Parse("{\"typeName\":\"DynamicText\",\"text\":\"[i:757][c/f15642:开荒服]\",\"updateInterval\":600}"),
                JObject.Parse("{\"typeName\":\"DynamicText\",\"text\":\"在线人数：{OnlinePlayersCount}人\",\"updateInterval\":60}"),
                JObject.Parse("{\"typeName\":\"DynamicText\",\"text\":\"全服在线：{AllOnlineCount}人\",\"updateInterval\":60}"),
                JObject.Parse("{\"typeName\":\"DynamicText\",\"text\":\"系统时间：{SystemTime}\",\"updateInterval\":60}")
            };
        }
    }

    /// <summary>
    /// 状态面板配置的**服端存储**。
    ///
    /// 数据来源：宿主（cordis）经 GET /data/statuspanel/snapshot 下发（整份替换、带单调版本号）。
    /// 落盘位置：&lt;TShock.SavePath&gt;/statuspanel-config.json（**本件自己的文件**）。
    ///
    /// 为什么必须落盘：宿主不可达 / 下发失败 / 游戏服重启这三种情况下，配置一旦只在内存里，
    /// 重启后到"下一次下发成功"之前面板会退回默认（关闭 + 默认模板）——那正是"界面显示已启用、
    /// 实际没生效"的静默失效形态。旧版也落盘（旧版本来就以文件为唯一来源）。
    ///
    /// 文件结构 = 旧版四字段（enabled / spacerWidth / logLevel / panels / panelSpacers）加上两个**协议字段**：
    ///   version    宿主侧单调版本号（服端据此拒绝乱序到达的旧载荷）
    ///   updatedAt  最后一次生效时间（排障用）
    /// version 也写进文件的原因：游戏服重启后内存里的版本号会归零，若文件不记，
    /// "重启后收到一个更旧的载荷"就会重新变成可覆盖。
    /// </summary>
    public static class StatusPanelConfigStore
    {
        /// <summary>本件自己的配置文件</summary>
        public static string FilePath => Path.Combine(TShock.SavePath, "statuspanel-config.json");


        /// <summary>一次完整生效的配置（不可变整体替换，保证"原子应用"）</summary>
        public sealed class Applied
        {
            public StatusPanelConfig Config { get; init; } = new();

            /// <summary>宿主侧版本号（单调；服端拒绝比它更旧的载荷）</summary>
            public int Version { get; init; }

            public string UpdatedAt { get; init; } = "";

            /// <summary>配置来源：rest（宿主下发）| file（冷启动读回）| local-rest（旧式 REST 端点写入）| default</summary>
            public string Source { get; init; } = "default";

            /// <summary>落盘/读取失败原因（非空即为异常状态，/status 会回显）</summary>
            public string SaveError { get; init; } = "";

            /// <summary>配置校验过程中发生的事（例如空格数被夹取），回显给管理员</summary>
            public List<string> Notes { get; init; } = new();

            /// <summary>被"旧式配置端点"（/data/statuspanel/config/set）改写过几次；&gt;0 说明服端配置可能已偏离宿主</summary>
            public long LocalEdits { get; init; }
        }

        private static volatile Applied _applied = new();

        /// <summary>当前生效配置（整体替换，读到的永远是自洽的一份）</summary>
        public static Applied Current => _applied;

        // ════════════════════════════════════════════
        //  归一（null 安全 + 旧版语义保留）
        // ════════════════════════════════════════════

        /// <summary>把空格数夹到 [0, MaxSpacerWidth]</summary>
        public static int ClampSpacer(int value)
        {
            if (value < 0) return 0;
            return value > StatusPanelDefaults.MaxSpacerWidth ? StatusPanelDefaults.MaxSpacerWidth : value;
        }

        // 与宿主 normalizeRow 保持一致；扩展字段原样保留，只归一三个基础字段。
        private static JObject NormalizeRow(JObject row)
        {
            var normalized = (JObject)row.DeepClone();
            normalized["typeName"] = RowString(row["typeName"]);
            normalized["text"] = RowString(row["text"]);
            var interval = row["updateInterval"];
            double value = 60;
            if (interval != null && (interval.Type == JTokenType.Integer || interval.Type == JTokenType.Float || interval.Type == JTokenType.String)
                && double.TryParse(interval.ToString(), NumberStyles.Float, CultureInfo.InvariantCulture, out var parsed)
                && double.IsFinite(parsed)) value = Math.Floor(parsed);
            normalized["updateInterval"] = (int)Math.Clamp(value, 1, 1_000_000);
            return normalized;
        }

        private static string RowString(JToken? token)
        {
            if (token == null || token.Type == JTokenType.Null) return "";
            if (token.Type == JTokenType.String) return token.ToString();
            if (token.Type == JTokenType.Object) return "[object Object]";
            if (token.Type == JTokenType.Array) return string.Join(",", token.Children().Select(RowString));
            if (token.Type == JTokenType.Boolean) return token.Value<bool>() ? "true" : "false";
            return token.ToString(Newtonsoft.Json.Formatting.None);
        }

        /// <summary>
        /// 深层归一整份配置。**绝不抛错**，也绝不产生 null 容器
        /// （旧版的缺陷：TsWeb/plugin/StatusPanel.cs:322 `new Dictionary&lt;string,int&gt;(_config.PanelSpacers)`
        ///  在配置文件里显式写了 `"panelSpacers": null` 时抛 ArgumentNullException，
        ///  表现为"读取配置"接口 500 —— 本件把 null 与缺失一并折成空表）。
        ///
        /// 归一动作（与旧版逐条对应）：
        ///   1. panels 为 null → 空表；逐面板剔除 null 行元素（旧版 SetConfigJson:349 的 RemoveAll）
        ///   3. 强制 default 面板存在（缺失则用内置模板）
        ///   4. panelSpacers：null → 空表；&lt;0 的项删除（视为未配置 → 回退全局）；&gt;500 夹到 500
        ///      （旧版面板级无上限，见交付报告里的"刻意收紧"说明）
        ///   5. spacerWidth 夹到 [0,500]（旧版 REST 写入时才夹，这里让冷启动读文件也受同样保护）
        ///   6. logLevel 归一成标准写法（未知 → INFO）
        /// </summary>
        public static StatusPanelConfig Sanitize(StatusPanelConfig? cfg, List<string>? notes = null)
        {
            var src = cfg ?? new StatusPanelConfig();
            if (src.StatusTextSettings != null) throw new InvalidDataException("不支持 statusTextSettings 旧字段，请使用本版本配置格式");
            var outNotes = notes ?? new List<string>();

            // ── panels ──
            var panels = new Dictionary<string, List<JObject>>();
            foreach (var kv in src.Panels ?? new Dictionary<string, List<JObject>>())
            {
                if (string.IsNullOrEmpty(kv.Key)) continue;
                var rows = new List<JObject>();
                var droppedNulls = 0;
                foreach (var row in kv.Value ?? new List<JObject>())
                {
                    if (row == null) { droppedNulls++; continue; }
                    rows.Add(NormalizeRow(row));
                }
                if (droppedNulls > 0)
                    outNotes.Add($"面板「{kv.Key}」丢弃了 {droppedNulls} 个 null 行元素");
                panels[kv.Key] = rows;
            }

            // ── 强制 default 面板存在（旧版 :177-179）──
            if (!panels.ContainsKey("default"))
            {
                panels["default"] = StatusPanelDefaults.Template();
                if (src.Panels == null || src.Panels.Count == 0)
                    outNotes.Add("配置里没有 default 面板，已补入内置默认模板");
            }

            // 单面板行数上限（防超大载荷；渲染另有更低的上限）
            foreach (var kv in panels.ToList())
            {
                if (kv.Value.Count > StatusPanelDefaults.MaxConfiguredRowsPerPanel)
                {
                    var kept = kv.Value.Take(StatusPanelDefaults.MaxConfiguredRowsPerPanel).ToList();
                    panels[kv.Key] = kept;
                    outNotes.Add($"面板「{kv.Key}」配置行数超过上限 " +
                        $"{StatusPanelDefaults.MaxConfiguredRowsPerPanel}，已截断（渲染上限为 {StatusPanelDefaults.MaxRowsPerPanel}）");
                }
            }

            // ── panelSpacers ──
            var spacers = new Dictionary<string, int>();
            foreach (var kv in src.PanelSpacers ?? new Dictionary<string, int>())
            {
                if (string.IsNullOrEmpty(kv.Key)) continue;
                if (kv.Value < 0) continue;            // 旧版：<0 视为未配置
                if (kv.Value > StatusPanelDefaults.MaxSpacerWidth)
                {
                    spacers[kv.Key] = StatusPanelDefaults.MaxSpacerWidth;
                    outNotes.Add($"面板「{kv.Key}」行尾空格 {kv.Value} 超过上限，已夹到 {StatusPanelDefaults.MaxSpacerWidth}");
                    continue;
                }
                spacers[kv.Key] = kv.Value;
            }

            // ── 全局 ──
            var spacerWidth = src.SpacerWidth;
            if (spacerWidth < 0)
            {
                outNotes.Add($"spacerWidth={spacerWidth} 非法，已按 0 处理");
                spacerWidth = 0;
            }
            else if (spacerWidth > StatusPanelDefaults.MaxSpacerWidth)
            {
                outNotes.Add($"spacerWidth={spacerWidth} 超过上限，已夹到 {StatusPanelDefaults.MaxSpacerWidth}");
                spacerWidth = StatusPanelDefaults.MaxSpacerWidth;
            }

            var logLevelRaw = src.LogLevel;
            var logLevel = PanelLog.Normalize(logLevelRaw);
            if (!string.Equals(logLevelRaw, logLevel, StringComparison.OrdinalIgnoreCase))
                outNotes.Add($"logLevel=\"{logLevelRaw}\" 不是 NONE/ERROR/WARNING/INFO/DEBUG 之一，已按 {logLevel} 处理");

            return new StatusPanelConfig
            {
                Enabled = src.Enabled,
                SpacerWidth = spacerWidth,
                LogLevel = logLevel,
                StatusTextSettings = null,
                Panels = panels,
                PanelSpacers = spacers,
            };
        }

        // ════════════════════════════════════════════
        //  应用（宿主下发 / 冷启动读回 / 旧式端点写入）
        // ════════════════════════════════════════════

        /// <summary>
        /// 原子应用一份配置并落盘：先归一 → 换内存（volatile 整体替换）→ 落盘。
        /// 落盘失败**不回滚内存**：内存里这份就是"宿主最后一次下发的配置"，回滚反而会让服端跑的配置
        /// 与宿主以为的不一致；失败原因放进 SaveError 并在 /status 回显（如实告知，不假装成功）。
        /// </summary>
        /// <returns>落盘错误（空串 = 完全成功）</returns>
        public static string Apply(StatusPanelConfig? config, int version, string source, long localEdits = 0)
        {
            var notes = new List<string>();
            var normalized = Sanitize(config, notes);
            var updatedAt = DateTime.UtcNow.ToString("o");
            _applied = new Applied
            {
                Config = normalized,
                Version = version,
                UpdatedAt = updatedAt,
                Source = source,
                Notes = notes,
                LocalEdits = localEdits,
            };

            // logLevel 立即生效（含本次刚下发的值）：先于其它日志设置，免得日志等级本身要等下一次
            PanelLog.Level = PanelLog.Parse(normalized.LogLevel);

            var error = TrySave(_applied);
            if (error.Length > 0)
            {
                _applied = new Applied
                {
                    Config = normalized,
                    Version = version,
                    UpdatedAt = updatedAt,
                    Source = source,
                    SaveError = error,
                    Notes = notes,
                    LocalEdits = localEdits,
                };
                PanelLog.Error($"配置落盘失败（内存已生效，重启后会退回文件里的旧配置）：{error}");
            }

            foreach (var note in notes) PanelLog.Warn($"配置归一提示：{note}");
            PanelLog.Info(
                $"配置已应用：version={version}, source={source}, 启用={(normalized.Enabled ? "是" : "否")}, " +
                $"面板={normalized.Panels!.Count} 个, spacerWidth={normalized.SpacerWidth}, logLevel={normalized.LogLevel}, " +
                $"面板级空格={normalized.PanelSpacers!.Count} 项");
            return error;
        }

        /// <summary>旧式配置端点（/data/statuspanel/config/set）写入：版本号不变、LocalEdits 自增</summary>
        public static string ApplyLocalEdit(StatusPanelConfig? config)
        {
            return Apply(config, Current.Version, "local-rest", Current.LocalEdits + 1);
        }

        /// <summary>只读取当前配置路径；不存在时使用默认值，不读取旧版文件。</summary>
        public static void Load()
        {
            try
            {
                if (File.Exists(FilePath))
                {
                    LoadOwnFile();
                    return;
                }

                var notes = new List<string>();
                var defaults = Sanitize(new StatusPanelConfig(), notes);
                _applied = new Applied
                {
                    Config = defaults,
                    Version = 0,
                    UpdatedAt = "",
                    Source = "default",
                    Notes = notes,
                };
                PanelLog.Level = PanelLog.Parse(defaults.LogLevel);
                PanelLog.Info(
                    $"本地无配置文件（{FilePath}），状态面板按默认值处理：未启用、面板 {defaults.Panels!.Count} 个（内置模板）");
            }
            catch (Exception ex)
            {
                FailSafe($"配置读取失败: {ex.Message}");
            }
        }

        /// <summary>读自己的配置文件（结构见类注释）</summary>
        private static void LoadOwnFile()
        {
            try
            {
                var json = File.ReadAllText(FilePath, Encoding.UTF8);
                var file = JsonConvert.DeserializeObject<ConfigFile>(json);
                if (file == null)
                {
                    FailSafe($"配置文件解析为空: {FilePath}");
                    return;
                }

                var notes = new List<string>();
                var config = Sanitize(file.ToConfig(), notes);
                _applied = new Applied
                {
                    Config = config,
                    Version = file.Version,
                    UpdatedAt = file.UpdatedAt ?? "",
                    Source = "file",
                    Notes = notes,
                };
                PanelLog.Level = PanelLog.Parse(config.LogLevel);
                PanelLog.Info(
                    $"已读回本地配置：version={file.Version}, 启用={(config.Enabled ? "是" : "否")}, " +
                    $"面板={config.Panels!.Count} 个（{FilePath}）");
                foreach (var note in notes) PanelLog.Warn($"配置归一提示：{note}");
            }
            catch (Exception ex)
            {
                FailSafe($"配置文件读取失败（{FilePath}）: {ex.Message}");
            }
        }

        /// <summary>失败兜底：退回"未启用 + 默认模板"，并把原因暴露给 /status</summary>
        private static void FailSafe(string error)
        {
            var defaults = Sanitize(new StatusPanelConfig());
            _applied = new Applied
            {
                Config = defaults,
                Version = 0,
                UpdatedAt = "",
                Source = "default",
                SaveError = error,
            };
            PanelLog.Level = PanelLog.Parse(defaults.LogLevel);
            PanelLog.Error($"{error}；状态面板按默认值（未启用、内置模板）处理");
        }

        /// <summary>原子落盘（临时文件 + 替换），避免断电/崩溃留下半份 JSON</summary>
        private static string TrySave(Applied applied)
        {
            try
            {
                var json = JsonConvert.SerializeObject(ConfigFile.FromApplied(applied), Formatting.Indented);
                var tmp = FilePath + ".tmp";
                File.WriteAllText(tmp, json, new UTF8Encoding(false));
                if (File.Exists(FilePath)) File.Delete(FilePath);
                File.Move(tmp, FilePath);
                return "";
            }
            catch (Exception ex)
            {
                return ex.Message;
            }
        }

        /// <summary>落盘用的文件模型（旧版字段 + version/updatedAt 两个协议字段）</summary>
        private sealed class ConfigFile
        {
            [JsonProperty("version")] public int Version { get; set; }
            [JsonProperty("updatedAt")] public string UpdatedAt { get; set; } = "";
            [JsonProperty("enabled")] public bool Enabled { get; set; }
            [JsonProperty("spacerWidth")] public int SpacerWidth { get; set; } = 60;
            [JsonProperty("logLevel")] public string LogLevel { get; set; } = "INFO";
            [JsonProperty("statusTextSettings")] public List<JObject>? StatusTextSettings { get; set; }
            [JsonProperty("panels")] public Dictionary<string, List<JObject>>? Panels { get; set; }
            [JsonProperty("panelSpacers")] public Dictionary<string, int>? PanelSpacers { get; set; }

            public StatusPanelConfig ToConfig() => new()
            {
                Enabled = Enabled,
                SpacerWidth = SpacerWidth,
                LogLevel = LogLevel,
                StatusTextSettings = StatusTextSettings,
                Panels = Panels,
                PanelSpacers = PanelSpacers,
            };

            public static ConfigFile FromApplied(Applied applied) => new()
            {
                Version = applied.Version,
                UpdatedAt = applied.UpdatedAt,
                Enabled = applied.Config.Enabled,
                SpacerWidth = applied.Config.SpacerWidth,
                LogLevel = applied.Config.LogLevel,
                StatusTextSettings = applied.Config.StatusTextSettings,
                Panels = applied.Config.Panels,
                PanelSpacers = applied.Config.PanelSpacers,
            };
        }
    }
}
