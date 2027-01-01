using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Rests;
using TShockAPI;

namespace TsWebPromotion
{
    /// <summary>
    /// 游戏服侧 REST 端点（本件**自己的**前缀 /data/promotion/*，不复用 qq-bind 的 /data/qq/*）。
    ///
    /// 注册方式：SecureRestCommand —— TShock 里语义是"带 token 的 GET"，插件侧只读 args.Parameters
    /// （即 query 与 form body 合并后的集合）。因此本件所有参数都走 **query**，宿主侧对应
    /// ctx.tshock.fetchFor（GET + query）。与既有插件（online-stats / qq-bind）的一致做法。
    ///
    /// 端点：
    ///   GET /data/promotion/snapshot   接收**整份统一配置**（qqBind / playtimeThresholds / ignoreGroups），幂等
    ///   GET /data/promotion/status     服端当前生效的整份配置 + 绑定快照读取状态（排障）
    ///
    /// 参数形态（宿主 gameOps.pushConfig 逐字对应）：
    ///   version             正整数，宿主侧单调（服端拒绝更旧的载荷）
    ///   qqBind              JSON 对象字符串 {"enabled":bool,"targetGroup":str,"mode":str}
    ///   playtimeThresholds  JSON 数组字符串 [{"minutes":int,"targetGroup":str,"mode":str}]
    ///   ignoreGroups        JSON 数组字符串 ["owner","superadmin"]
    ///   ts                  宿主下发时间（仅记录在日志语义里，不参与判定）
    /// </summary>
    public static class PromotionEndpoints
    {
        /// <summary>从 query 参数安全取值（缺省返回 null；不同 TShock 版本对缺失键的行为不一致，故用 try）</summary>
        private static string? Param(RestRequestArgs args, string key)
        {
            try { return args.Parameters[key]; }
            catch { return null; }
        }

        private static int IntParam(RestRequestArgs args, string key, int fallback)
        {
            var raw = Param(args, key);
            return int.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var v) ? v : fallback;
        }

        /// <summary>
        /// 解析 qqBind 参数（JSON 对象字符串）。
        /// 参数缺失 / 不是对象 → 返回 null，并由调用方按"沿用当前值"处理（不把缺字段当成"关掉 QQ 绑定"，
        /// 也不当成"打开"——沿用现值是唯一不会造成意外改组的取向）。
        /// </summary>
        private static QqBindPromotionConfig? ParseQqBind(string? raw, out string note)
        {
            note = "";
            if (string.IsNullOrWhiteSpace(raw)) return null;
            try
            {
                var token = JToken.Parse(raw!);
                if (token.Type != JTokenType.Object)
                {
                    note = $"qqBind 不是 JSON 对象（实际 {token.Type}），已沿用服端当前值";
                    return null;
                }
                var parsed = token.ToObject<QqBindPromotionConfig>();
                if (parsed == null)
                {
                    note = "qqBind 解析为空对象，已沿用服端当前值";
                    return null;
                }
                return parsed;
            }
            catch (Exception ex)
            {
                note = $"qqBind 不是合法 JSON（{ex.Message}），已沿用服端当前值";
                return null;
            }
        }

        /// <summary>
        /// 解析 playtimeThresholds 参数（JSON 数组字符串）。
        /// 缺失 / 非法 → null（沿用当前值）；显式空数组 `[]` → 空列表（**尊重管理员"没有时长规则"的选择**）。
        /// </summary>
        private static List<PlaytimeThresholdConfig>? ParseThresholds(string? raw, out string note)
        {
            note = "";
            if (string.IsNullOrWhiteSpace(raw)) return null;
            try
            {
                var token = JToken.Parse(raw!);
                if (token.Type != JTokenType.Array)
                {
                    note = $"playtimeThresholds 不是 JSON 数组（实际 {token.Type}），已沿用服端当前值";
                    return null;
                }
                var list = token.ToObject<List<PlaytimeThresholdConfig>>();
                if (list == null)
                {
                    note = "playtimeThresholds 解析为空，已沿用服端当前值";
                    return null;
                }
                return list;
            }
            catch (Exception ex)
            {
                note = $"playtimeThresholds 不是合法 JSON（{ex.Message}），已沿用服端当前值";
                return null;
            }
        }

        /// <summary>
        /// 解析 ignoreGroups 参数（JSON 数组字符串；退化时按分隔符拆）。
        ///
        /// 返回 null 表示"参数缺失"→ 调用方沿用服端当前值；返回列表（含空列表）表示"宿主明确给了"。
        /// 关键取向（防止"载荷缺字段 → 空保护名单 → 管理员被降级"这条老缺陷路径）：
        ///   - 参数缺失 → **沿用服端当前配置里的忽略组**（而不是清空）
        ///   - 参数非法（不是数组且拆不出任何组名）→ 同样沿用当前值
        ///   - 显式 `[]` → 尊重（空名单会在 Apply 日志里体现）
        /// </summary>
        private static List<string>? ParseIgnoreGroups(string? raw, out string note)
        {
            note = "";
            if (string.IsNullOrWhiteSpace(raw))
            {
                note = "";
                return null;
            }

            try
            {
                var token = JToken.Parse(raw!);
                if (token.Type != JTokenType.Array)
                {
                    note = $"ignoreGroups 不是 JSON 数组（实际 {token.Type}），已沿用服端当前值";
                    return null;
                }

                var list = new List<string>();
                var nonString = 0;
                foreach (var item in (JArray)token)
                {
                    if (item.Type != JTokenType.String)
                    {
                        nonString++;
                        continue;
                    }
                    var name = (item.Value<string>() ?? "").Trim();
                    if (name.Length > 0) list.Add(name);
                }
                if (nonString > 0)
                {
                    note = $"ignoreGroups 中有 {nonString} 项不是字符串，已忽略";
                }
                return list;
            }
            catch (Exception ex)
            {
                // 退化路径：逗号/分号/空白分隔（宿主正常不会走到这里，手写请求可能会）
                var parts = raw!.Split(
                    new[] { ',', ';', '，', '；', ' ', '\t', '\r', '\n' },
                    StringSplitOptions.RemoveEmptyEntries)
                    .Select(p => p.Trim())
                    .Where(p => p.Length > 0)
                    .ToList();

                if (parts.Count == 0)
                {
                    note = $"ignoreGroups 不是合法 JSON 数组（{ex.Message}）且拆不出任何组名，已沿用服端当前值";
                    return null;
                }

                note = $"ignoreGroups 不是合法 JSON 数组（{ex.Message}），已按分隔符解析为 {parts.Count} 项";
                return parts;
            }
        }

        // ════════════════════════════════════════════
        //  接收配置
        // ════════════════════════════════════════════

        /// <summary>
        /// 接收整份统一配置（整份替换，幂等）。
        /// 缺字段的参数**沿用服端当前值**：宿主总是带齐三个字段下发，所以这条路径只在
        /// "手写请求 / 老宿主不完整载荷"时走到，而它的取向必须是"不改变现状"，
        /// 绝不能把缺字段解释成"关掉晋升"或"清空保护名单"。
        /// </summary>
        public static object Snapshot(RestRequestArgs args)
        {
            var version = IntParam(args, "version", 0);
            if (version <= 0)
            {
                return new RestObject("400")
                {
                    { "error", "version 必须是正整数（宿主侧单调版本号）" },
                };
            }

            var current = PromotionConfigStore.Current;
            if (version < current.Version)
            {
                // 旧版本载荷：拒绝覆盖（乱序到达的旧请求不能把新配置顶掉）。
                // 与宿主侧"陈旧构建产物覆盖新构建"是同一类缺陷，故这里用版本号硬挡。
                return StaleResponse(current, version);
            }

            var qq = ParseQqBind(Param(args, "qqBind"), out var qqNote);
            var thresholds = ParseThresholds(Param(args, "playtimeThresholds"), out var thresholdNote);
            var ignoreGroups = ParseIgnoreGroups(Param(args, "ignoreGroups"), out var ignoreNote);

            var cfg = new PromotionConfig
            {
                QqBind = qq ?? current.Config.QqBind,
                PlaytimeThresholds = thresholds ?? current.Config.PlaytimeThresholds,
                IgnoreGroups = ignoreGroups ?? current.Config.IgnoreGroups,
            };

            // 启用 QQ 绑定提升却不给目标组 = 配置不完整。明确拒绝（宿主会把该服标成失败并重试/报错），
            // 不用"当作未启用"糊过去 —— 否则管理员看到的是"下发成功但没生效"。
            if (cfg.QqBind != null && cfg.QqBind.Enabled && string.IsNullOrWhiteSpace(cfg.QqBind.TargetGroup))
            {
                return new RestObject("400")
                {
                    { "error", "启用 QQ 绑定提升时 qqBind.targetGroup 不能为空（宿主侧应在保存时就拒绝空值）" },
                };
            }

            try
            {
                var saveError = PromotionConfigStore.Apply(cfg, version, "rest");
                var applied = PromotionConfigStore.Current;

                var body = new RestObject
                {
                    { "ok", true },
                    { "applied", true },
                    { "stale", false },
                    { "version", applied.Version },
                    { "saveError", saveError },
                    { "notes", new JArray(new[] { qqNote, thresholdNote, ignoreNote }.Where(n => !string.IsNullOrEmpty(n))) },
                    // 顺带回一次绑定快照读取状态：宿主与管理员能立刻看到"这服认得出多少已绑定账号"，
                    // 免得"配置对、却识别不到绑定"这种问题要靠猜
                    { "bindings", JObject.FromObject(PromotionBindings.Status()) },
                };
                foreach (var kv in ConfigFields(applied)) body.Add(kv.Key, kv.Value);
                return body;
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"{Promotion.LogPrefix} 配置应用异常: {ex}");
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        /// <summary>服端当前生效配置 + 绑定快照状态（排障；version=0 即"从未收到过配置"）</summary>
        public static object Status(RestRequestArgs args)
        {
            var applied = PromotionConfigStore.Current;
            var body = new RestObject
            {
                { "ok", true },
                { "version", applied.Version },
                { "updatedAt", applied.UpdatedAt },
                { "source", applied.Source },
                { "file", PromotionConfigStore.FilePath },
                { "saveError", applied.SaveError },
                // 触发点说明：两种晋升依据分别是"登录识别"与"每分钟节拍"，
                // 前端据此写文案（改配置不会立刻晋升在线玩家）
                { "trigger", "PlayerHooks.PlayerPostLogin + ServerApi.Hooks.GameUpdate(3600 tick)" },
                { "bindings", JObject.FromObject(PromotionBindings.Status()) },
            };
            foreach (var kv in ConfigFields(applied)) body.Add(kv.Key, kv.Value);
            return body;
        }

        /// <summary>把整份配置摊成端点字段（qqBind / playtimeThresholds / ignoreGroups），
        /// 让 /snapshot 与 /status 的返回结构**完全一致**，宿主侧一套解析即可</summary>
        private static Dictionary<string, object> ConfigFields(PromotionConfigStore.Applied applied)
        {
            var c = applied.Config;
            return new Dictionary<string, object>
            {
                { "qqBind", JObject.FromObject(c.QqBind ?? new QqBindPromotionConfig()) },
                { "playtimeThresholds", JArray.FromObject(c.PlaytimeThresholds ?? new List<PlaytimeThresholdConfig>()) },
                { "ignoreGroups", JArray.FromObject(c.IgnoreGroups ?? new List<string>()) },
            };
        }

        /// <summary>陈旧载荷的统一回包（结构同成功回包，applied=false / stale=true）</summary>
        private static RestObject StaleResponse(PromotionConfigStore.Applied current, int incomingVersion)
        {
            var body = new RestObject
            {
                { "ok", true },
                { "applied", false },
                { "stale", true },
                { "version", current.Version },
                { "updatedAt", current.UpdatedAt },
                { "saveError", current.SaveError },
                { "notes", new JArray(new[]
                    {
                        $"收到的 version={incomingVersion} 早于当前 version={current.Version}，已忽略本次下发",
                    }) },
                { "bindings", JObject.FromObject(PromotionBindings.Status()) },
            };
            foreach (var kv in ConfigFields(current)) body.Add(kv.Key, kv.Value);
            return body;
        }
    }
}
