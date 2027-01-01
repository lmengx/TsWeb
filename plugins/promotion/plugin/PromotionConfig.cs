using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using TShockAPI;

namespace TsWebPromotion
{
    /// <summary>
    /// 权限提升模式。
    /// 语义照搬旧版 TsWeb/plugin/PromotionConfig.cs:15-21。
    /// </summary>
    public enum PromotionMode
    {
        /// <summary>沿父组链检查：若当前组 ≥ 目标组则跳过，否则晋升</summary>
        Auto,
        /// <summary>忽略父组链，直接强制设为目标组</summary>
        Force,
    }

    /// <summary>
    /// QQ 绑定后自动提升配置。
    /// 字段名与默认值**逐字照搬**旧版 TsWeb/plugin/PromotionConfig.cs:26-36。
    /// </summary>
    public class QqBindPromotionConfig
    {
        [JsonProperty("enabled")]
        public bool Enabled { get; set; } = false;

        [JsonProperty("targetGroup")]
        public string TargetGroup { get; set; } = "vip";

        [JsonProperty("mode")]
        public string Mode { get; set; } = "auto";
    }

    /// <summary>
    /// 单个游玩时长阈值配置。
    /// 字段名与默认值**逐字照搬**旧版 TsWeb/plugin/PromotionConfig.cs:41-51。
    /// </summary>
    public class PlaytimeThresholdConfig
    {
        [JsonProperty("minutes")]
        public int Minutes { get; set; } = 3000;

        [JsonProperty("targetGroup")]
        public string TargetGroup { get; set; } = "trustedplayer";

        [JsonProperty("mode")]
        public string Mode { get; set; } = "auto";
    }

    /// <summary>
    /// 权限提升统一配置：**一块配置同时管两种依据**——QQ 绑定提升 与 游玩时长提升，共享忽略组。
    /// 结构照搬旧版 TsWeb/plugin/PromotionConfig.cs:56-70：
    ///   - qqBind              默认 { enabled:false, targetGroup:"vip", mode:"auto" }
    ///   - playtimeThresholds  默认**空数组**（单条阈值的默认值才是 3000/trustedplayer/auto）
    ///   - ignoreGroups        默认 ["owner","superadmin"]
    /// </summary>
    public class PromotionConfig
    {
        [JsonProperty("qqBind")]
        public QqBindPromotionConfig? QqBind { get; set; } = new();

        [JsonProperty("playtimeThresholds")]
        public List<PlaytimeThresholdConfig>? PlaytimeThresholds { get; set; } = new();

        [JsonProperty("ignoreGroups")]
        public List<string>? IgnoreGroups { get; set; } = new() { "owner", "superadmin" };
    }

    /// <summary>
    /// 权限提升配置的**服端存储**（游戏服侧）。
    ///
    /// 数据来源：宿主（cordis）经 GET /data/promotion/snapshot 下发（见 PromotionEndpoints）。
    /// 落盘位置：&lt;TShock.SavePath&gt;/promotion-config.json，只读取本件文件。
    ///
    /// 为什么必须落盘：宿主不可达、下发失败、游戏服重启这三种情况下，晋升配置一旦只在内存里，
    /// 重启后到"下一次下发成功"之前已绑定玩家登录、以及游玩时长晋升都不会执行（静默失效）。
    ///
    /// 文件结构 = 旧版三字段（qqBind / playtimeThresholds / ignoreGroups）原样，外加两个**协议字段**：
    ///   version    宿主侧单调版本号（服端据此拒绝乱序到达的旧载荷；旧版没有下发协议所以没有这个字段）
    ///   updatedAt  最后一次生效时间（排障用）
    /// 之所以把 version 也写进文件：游戏服重启后内存里的版本号会归零，若文件里不记，
    /// "重启后收到一个更旧的载荷"就会重新变成可覆盖（陈旧配置顶掉新配置这类缺陷的同一形态）。
    /// </summary>
    public static class PromotionConfigStore
    {
        /// <summary>本件自己的配置文件（TShock.SavePath 就是 tshock 目录）</summary>
        public static string FilePath => Path.Combine(TShock.SavePath, "promotion-config.json");


        /// <summary>一次完整生效的配置（不可变；整体替换保证"原子应用"）</summary>
        public sealed class Applied
        {
            public PromotionConfig Config { get; init; } = new();
            /// <summary>宿主侧版本号（单调；服端拒绝比它更旧的载荷）</summary>
            public int Version { get; init; }
            public string UpdatedAt { get; init; } = "";
            /// <summary>配置来源：rest（宿主下发）| file（冷启动读回）| default（无配置/读失败）</summary>
            public string Source { get; init; } = "default";
            /// <summary>落盘/读取失败原因（非空即为异常状态，/status 会回显）</summary>
            public string SaveError { get; init; } = "";
        }

        private static volatile Applied _applied = new();

        /// <summary>当前生效配置（整体替换，读到的永远是自洽的一份）</summary>
        public static Applied Current => _applied;

        // ════════════════════════════════════════════
        //  归一（照搬旧版 DedupIgnoreGroups 与"非 auto 即 force"的口径）
        // ════════════════════════════════════════════

        /// <summary>
        /// 忽略组的**保护默认值**（旧版 PromotionConfig.cs:64-69）：owner / superadmin。
        /// 单点定义：Sanitize 与端点解析都从这里取，避免"两处默认值不一致"导致
        /// 某条路径保护名单为空（那是"管理员被 auto 模式降级"的直接来源）。
        /// </summary>
        internal static List<string> DefaultIgnoreGroups() => new() { "owner", "superadmin" };

        /// <summary>
        /// 忽略组去重：忽略大小写、trim、剔除空项、**保留首现顺序**；null 入参返回空列表。
        /// 逐行照搬旧版 TsWeb/plugin/PromotionConfig.cs:97-110 的 DedupIgnoreGroups。
        /// </summary>
        internal static List<string> DedupIgnoreGroups(List<string>? groups)
        {
            if (groups == null) return new List<string>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var result = new List<string>();
            foreach (var g in groups)
            {
                var name = g?.Trim();
                if (string.IsNullOrWhiteSpace(name)) continue;
                if (seen.Add(name!)) result.Add(name!);
            }
            return result;
        }

        /// <summary>
        /// 模式归一：**与旧版 ParseMode（TsWeb/plugin/PromotionConfig.cs:328-333）同一判据**——
        /// 只有 "auto"（序数忽略大小写，且**不 trim**）是 auto，其它任何值一律 force，
        /// 含 null / 空串 / 纯空白 / " auto "（旧版 ParseMode 也不 trim，故 " auto " 按 Force）。
        ///
        /// "字段缺失"**不走这里**：Newtonsoft 反序列化缺字段时保留属性初值 "auto"
        /// （QqBindPromotionConfig.Mode:37 / PlaytimeThresholdConfig.Mode:53），那才是"默认 auto"的来源；
        /// 只有 JSON 里**显式**写了 null/空串才落到本函数的 force 分支（与旧版一致）。
        /// 这两条曾经被合成一条"空值/缺失都算 auto"，在显式空值上与旧版不一致，现已拆开。
        /// </summary>
        internal static string NormalizeMode(string? mode)
        {
            return string.Equals(mode, "auto", StringComparison.OrdinalIgnoreCase) ? "auto" : "force";
        }

        /// <summary>
        /// 深层归一整份配置：null 容器补默认值、字符串 trim、模式归一、忽略组去重。
        /// 产物一定是"自洽且可安全使用"的一份（不会出现 QqBind==null 这种要用处到处判空的状态）。
        /// </summary>
        internal static PromotionConfig Sanitize(PromotionConfig? cfg)
        {
            var src = cfg ?? new PromotionConfig();

            var qq = src.QqBind ?? new QqBindPromotionConfig();
            var thresholds = new List<PlaytimeThresholdConfig>();
            foreach (var t in src.PlaytimeThresholds ?? new List<PlaytimeThresholdConfig>())
            {
                if (t == null) continue;
                thresholds.Add(new PlaytimeThresholdConfig
                {
                    // 负分钟数没有意义（会让"任何时长都达标"），归一到 0；晋升算法本身还会再滤掉 <=0 的项
                    Minutes = t.Minutes < 0 ? 0 : t.Minutes,
                    TargetGroup = (t.TargetGroup ?? "").Trim(),
                    Mode = NormalizeMode(t.Mode),
                });
            }

            return new PromotionConfig
            {
                QqBind = new QqBindPromotionConfig
                {
                    Enabled = qq.Enabled,
                    TargetGroup = (qq.TargetGroup ?? "").Trim(),
                    Mode = NormalizeMode(qq.Mode),
                },
                PlaytimeThresholds = thresholds,
                // 保护默认值：缺失/显式 null → owner/superadmin（空名单 = 管理员可能被降级，绝不静默产生）
                IgnoreGroups = src.IgnoreGroups == null
                    ? DefaultIgnoreGroups()
                    : DedupIgnoreGroups(src.IgnoreGroups),
            };
        }

        // ════════════════════════════════════════════
        //  应用（宿主下发 / 冷启动读回）
        // ════════════════════════════════════════════

        /// <summary>
        /// 原子应用一份配置并落盘。
        /// 顺序：先归一 → 换内存（volatile 整体替换）→ 落盘。
        /// 落盘失败**不回滚内存**：内存里这份就是"宿主最后一次下发的配置"，回滚反而会让服端跑的配置
        /// 与宿主以为的不一致；失败原因放进 SaveError 并在 /status 回显（如实告知，不假装成功）。
        /// </summary>
        /// <returns>落盘错误（空串 = 完全成功）</returns>
        public static string Apply(PromotionConfig? config, int version, string source)
        {
            var normalized = Sanitize(config);
            var updatedAt = DateTime.UtcNow.ToString("o");
            var next = new Applied
            {
                Config = normalized,
                Version = version,
                UpdatedAt = updatedAt,
                Source = source,
            };
            _applied = next;

            var error = TrySave(next);
            if (error.Length > 0)
            {
                _applied = new Applied
                {
                    Config = normalized,
                    Version = version,
                    UpdatedAt = updatedAt,
                    Source = source,
                    SaveError = error,
                };
                TShock.Log.ConsoleError(
                    $"[Promotion] 配置落盘失败（内存已生效，重启后会退回文件里的旧配置）: {error}");
            }

            TShock.Log.ConsoleInfo(
                $"[Promotion] 配置已应用: version={version}, source={source}, " +
                $"QQ绑定={(normalized.QqBind!.Enabled ? $"启用→{normalized.QqBind.TargetGroup}({normalized.QqBind.Mode})" : "未启用")}, " +
                $"时长阈值={normalized.PlaytimeThresholds!.Count} 条, " +
                $"忽略组=[{string.Join(",", normalized.IgnoreGroups!)}]");
            return error;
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

                _applied = new Applied { Config = Sanitize(new PromotionConfig()), Source = "default" };
                TShock.Log.ConsoleInfo(
                    $"[Promotion] 本地无配置文件（{FilePath}），权限提升按默认值处理：QQ绑定未启用、时长阈值 0 条、" +
                    $"忽略组 [{string.Join(",", _applied.Config.IgnoreGroups!)}]");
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

                var config = Sanitize(file.ToConfig());
                _applied = new Applied
                {
                    Config = config,
                    Version = file.Version,
                    UpdatedAt = file.UpdatedAt ?? "",
                    Source = "file",
                };
                TShock.Log.ConsoleInfo(
                    $"[Promotion] 已读回本地配置: version={file.Version}, " +
                    $"QQ绑定={(config.QqBind!.Enabled ? $"启用→{config.QqBind.TargetGroup}" : "未启用")}, " +
                    $"时长阈值={config.PlaytimeThresholds!.Count} 条, " +
                    $"忽略组=[{string.Join(",", config.IgnoreGroups!)}]（{FilePath}）");
            }
            catch (Exception ex)
            {
                FailSafe($"配置文件读取失败（{FilePath}）: {ex.Message}");
            }
        }

        /// <summary>失败兜底：退回"未启用 + 保护默认值"，并把原因暴露给 /status</summary>
        private static void FailSafe(string error)
        {
            _applied = new Applied
            {
                Config = Sanitize(new PromotionConfig()),
                Version = 0,
                UpdatedAt = "",
                Source = "default",
                SaveError = error,
            };
            TShock.Log.ConsoleError($"[Promotion] {error}；权限提升按默认值（QQ绑定未启用、无时长阈值）处理");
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

        /// <summary>落盘用的文件模型（三字段与旧版一致 + version/updatedAt 两个协议字段）</summary>
        private sealed class ConfigFile
        {
            [JsonProperty("version")] public int Version { get; set; }
            [JsonProperty("updatedAt")] public string UpdatedAt { get; set; } = "";
            [JsonProperty("qqBind")] public QqBindPromotionConfig? QqBind { get; set; }
            [JsonProperty("playtimeThresholds")] public List<PlaytimeThresholdConfig>? PlaytimeThresholds { get; set; }
            /// <summary>可空：文件里缺字段/显式为 null 时由 Sanitize 折回保护默认值</summary>
            [JsonProperty("ignoreGroups")] public List<string>? IgnoreGroups { get; set; }

            public PromotionConfig ToConfig() => new()
            {
                QqBind = QqBind,
                PlaytimeThresholds = PlaytimeThresholds,
                IgnoreGroups = IgnoreGroups,
            };

            public static ConfigFile FromApplied(Applied applied) => new()
            {
                Version = applied.Version,
                UpdatedAt = applied.UpdatedAt,
                QqBind = applied.Config.QqBind,
                PlaytimeThresholds = applied.Config.PlaytimeThresholds,
                IgnoreGroups = applied.Config.IgnoreGroups,
            };
        }

        /// <summary>状态（/data/promotion/status 与排障展示用）</summary>
        public static object Status()
        {
            var applied = _applied;
            var c = applied.Config;
            return new
            {
                version = applied.Version,
                qqBind = new
                {
                    enabled = c.QqBind!.Enabled,
                    targetGroup = c.QqBind.TargetGroup,
                    mode = c.QqBind.Mode,
                },
                playtimeThresholds = (c.PlaytimeThresholds ?? new List<PlaytimeThresholdConfig>())
                    .Select(t => new { minutes = t.Minutes, targetGroup = t.TargetGroup, mode = t.Mode })
                    .ToArray(),
                ignoreGroups = (c.IgnoreGroups ?? new List<string>()).ToArray(),
                updatedAt = applied.UpdatedAt,
                source = applied.Source,
                file = FilePath,
                saveError = applied.SaveError,
            };
        }

        /// <summary>把当前配置序列化成 JSON 字符串（端点回显与排障用）</summary>
        internal static string CurrentJson()
        {
            return JsonConvert.SerializeObject(_applied.Config);
        }
    }
}
