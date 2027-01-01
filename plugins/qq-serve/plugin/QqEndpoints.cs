using System;
using System.Globalization;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Rests;
using TShockAPI;
using TShockAPI.DB;
using TsWeb.Identity;

namespace TsWebQqBind
{
    /// <summary>
    /// 游戏服侧 REST 端点（全部 data.rest.invsee，与旧版一致）。
    ///
    /// 注册方式：SecureRestCommand（TShock 里语义是"带 token 的 GET"，实证见设计 §6.3）。
    /// 因此所有端点都用 **query 参数**，不用 body —— 这也绕开了"TShock 是否解析 form body"
    /// 这一未验证假设（旧版把复杂 JSON 编码进 query，本项目已验证可用）。
    ///
    /// 端点：
    ///   GET /data/qq/snapshot       接收快照分块（本件新增）
    ///   GET /data/qq/status         快照状态（本件新增）
    ///   GET /data/qq/find-account   查账号（旧版既有，字段名不变）
    ///   GET /data/qq/player-data    查游戏数据（旧版既有，字段名不变）
    ///   GET /data/qq/uuid           只清理重复会话，不写入 UUID
    /// </summary>
    public static class QqEndpoints
    {
        public static object Connect(RestRequestArgs args)
        {
            try { return QqCredentialSync.Configure(Param(args, "serverId") ?? "", Param(args, "secret") ?? "", Param(args, "hookBase") ?? ""); }
            catch { return new RestObject("400") { { "error", "QQ 凭据连接配置无效或插件未就绪" } }; }
        }

        /// <summary>从 query 参数安全取值（缺省返回 null）。</summary>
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

        private static bool BoolParam(RestRequestArgs args, string key, bool fallback = false)
        {
            var raw = Param(args, key);
            if (string.IsNullOrEmpty(raw)) return fallback;
            return raw == "1" || raw.Equals("true", StringComparison.OrdinalIgnoreCase);
        }

        // ════════════════════════════════════════════
        //  快照接收（分块）
        // ════════════════════════════════════════════

        /// <summary>
        /// 接收一个快照分块。
        /// 参数：protocol / epoch / revision / version / chunk / chunks / total / syncCredentials / hash / payload（JSON 数组字符串）
        /// （历史说明：这里曾另接一个 promotion 参数把晋升配置随快照下发；该功能已迁出并
        /// 独立为 promotion 插件，本端点不再接受该参数，多余的同名参数会被忽略。）
        /// </summary>
        public static object Snapshot(RestRequestArgs args)
        {
            var payload = Param(args, "payload");
            if (string.IsNullOrEmpty(payload))
            {
                return new RestObject("400")
                {
                    { "error", "缺少参数: payload（应为 JSON 数组字符串）" },
                };
            }

            var version = IntParam(args, "version", 0);
            var chunk = IntParam(args, "chunk", 0);
            var chunks = IntParam(args, "chunks", 0);
            var total = IntParam(args, "total", 0);
            if (IntParam(args, "protocol", 0) != 2) return new RestObject("409") { { "error", "请同时升级后端与 QqBind 登录凭据协议" } };
            var syncCredentials = BoolParam(args, "syncCredentials", false);
            var hash = Param(args, "hash") ?? "";

            JArray records;
            try
            {
                records = JArray.Parse(payload);
            }
            catch (Exception ex)
            {
                return new RestObject("400")
                {
                    { "error", $"payload JSON 解析失败: {ex.Message}" },
                    { "hint", "payload 必须是 JSON 数组，形如 [{\"username\":\"X\",\"qq\":\"1\"}]" },
                };
            }

            try
            {
                QqSnapshot.ChunkResult result = null!;
                QqCredentialSync.OnGameThread(() =>
                {
                    result = QqSnapshot.ApplyChunk(version, chunk, chunks, total, syncCredentials, hash, records,
                        Param(args, "epoch") ?? "", IntParam(args, "revision", -1));
                }).GetAwaiter().GetResult();
                if (!result.Ok)
                {
                    return new RestObject("500")
                    {
                        { "error", result.Error },
                        { "version", result.Version },
                        { "count", result.Count },
                    };
                }

                return new RestObject
                {
                    { "ok", true },
                    { "protocol", 2 },
                    { "hash", QqSnapshot.Table.Hash },
                    { "applied", result.Applied },
                    { "version", result.Version },
                    { "count", result.Count },
                    { "receivedChunks", result.ReceivedChunks },
                    { "totalChunks", result.TotalChunks },
                };
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[QqBind] 快照分块处理异常: {ex}");
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        /// <summary>快照状态（排障：version=0 即"从未收到任何快照"）</summary>
        public static object Status(RestRequestArgs args)
        {
            var s = QqSnapshot.Status();
            return new RestObject
            {
                { "version", QqSnapshot.Version },
                { "officialAccounts", true },
                { "count", QqSnapshot.Count },
                { "updatedAt", QqSnapshot.UpdatedAt },
                { "file", QqSnapshot.FilePath },
                { "detail", JsonConvert.SerializeObject(s) },
            };
        }

        // ════════════════════════════════════════════
        //  旧版既有查询端点（字段名保持不变）
        // ════════════════════════════════════════════

        /// <summary>
        /// 查询账号（移植自旧版 plugin/QQ.cs:26-83）。
        /// 返回 found / passwordHash / uuid / group / online / onlineUuid；
        /// online + onlineUuid 供宿主在"角色在线"时立即把当前会话 UUID 广播给其它服（免密即时生效）。
        /// </summary>
        public static object FindAccount(RestRequestArgs args)
        {
            var name = Param(args, "name");
            if (string.IsNullOrEmpty(name))
            {
                return new RestObject("400") { { "error", "缺少参数: name" } };
            }

            try
            {
                // 本服同名在线玩家（大小写不敏感：优先匹配账号名，其次角色名——未登录玩家 Account 为空）
                TSPlayer? online = null;
                foreach (var p in TShock.Players)
                {
                    if (p == null || !p.Active) continue;
                    if (p.Account != null &&
                        p.Account.Name.Equals(name, StringComparison.OrdinalIgnoreCase))
                    {
                        online = p;
                        break;
                    }
                    if (p.Name != null && p.Name.Equals(name, StringComparison.OrdinalIgnoreCase))
                    {
                        online = p;
                        break;
                    }
                }

                var account = UserAccountHelper.FindUserAccountByName(name);
                if (account == null)
                {
                    return new RestObject()
                    {
                        { "found", false },
                        { "online", online != null },
                        { "onlineUuid", online?.UUID ?? "" },
                        { "authenticated", online?.IsLoggedIn == true },
                    };
                }

                return new RestObject()
                {
                    { "found", true },
                    { "passwordHash", account.Password },
                    { "uuid", account.UUID ?? "" },
                    { "group", account.Group },
                    { "online", online != null },
                    { "onlineUuid", online?.UUID ?? "" },
                    { "authenticated", online?.IsLoggedIn == true },
                };
            }
            catch (Exception ex)
            {
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        /// <summary>按账号名查询游戏数据（移植自旧版 plugin/QQ.cs:90-148）</summary>
        public static object PlayerData(RestRequestArgs args)
        {
            var name = Param(args, "name");
            if (string.IsNullOrEmpty(name))
            {
                return new RestObject("400") { { "error", "缺少参数: name" } };
            }

            try
            {
                var account = UserAccountHelper.FindUserAccountByName(name);
                if (account == null)
                {
                    return new RestObject() { { "found", false } };
                }

                var userGroup = "";
                var registeredRaw = "";
                using (var res = TShock.DB.QueryReader(
                    $"SELECT Username, Usergroup, Registered FROM {DimensionAccountDirectory.Users} AS qq_profile WHERE ID = @0", account.ID))
                {
                    if (res.Read())
                    {
                        userGroup = res.Get<string>("Usergroup") ?? "";
                        registeredRaw = res.Get<string>("Registered") ?? "";
                    }
                }

                int? deathsPve = null;
                int? questsCompleted = null;
                using (var res = TShock.DB.QueryReader(
                    $"SELECT deathsPVE, questsCompleted FROM {DimensionAccountDirectory.Characters} WHERE Account = @0", account.ID))
                {
                    if (res.Read())
                    {
                        deathsPve = res.Get<int>("deathsPVE");
                        questsCompleted = res.Get<int>("questsCompleted");
                    }
                }

                return new RestObject()
                {
                    { "found", true },
                    { "player", account.Name },
                    { "group", userGroup },
                    { "registered", FormatLocalTime(registeredRaw) },
                    { "deaths", deathsPve },
                    { "fishing_quests", questsCompleted },
                };
            }
            catch (Exception ex)
            {
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        /// <summary>注册时间转本地时间（移植自旧版 QQ.cs:154-170，兼容 ISO 与 TShock 默认格式）</summary>
        private static string FormatLocalTime(string raw)
        {
            if (string.IsNullOrEmpty(raw)) return raw;

            if (DateTime.TryParse(raw, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal, out var dt))
            {
                return dt.ToLocalTime().ToString("yyyy-MM-dd HH:mm:ss");
            }
            if (DateTime.TryParseExact(raw, "yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture,
                    DateTimeStyles.None, out dt))
            {
                return dt.ToString("yyyy-MM-dd HH:mm:ss");
            }
            return raw;
        }
    }
}
