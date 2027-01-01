using System;
using System.Collections.Generic;
using System.Data;
using System.Linq;
using Newtonsoft.Json.Linq;
using Rests;
using TShockAPI;
using TShockAPI.DB;

namespace TsWebBase
{
    /// <summary>
    /// 玩家账号列表查询（移植旧 plugin/QueryUsers.cs QueryUsersList）。
    /// GET /data/base/players/list
    ///   参数（全部可选）：
    ///     username      单查（精确+大小写兜底）
    ///     keyword       用户名模糊搜索（子串，大小写不敏感）
    ///     onlineOnly    只看在线玩家
    ///     hasCharacter  只看有 SSC 角色数据的玩家
    ///     accountNames  JSON 账号名数组（最多 100 项，供宿主 QQ 绑定筛选分块查询）
    ///     page/pageSize 分页（SQL LIMIT/OFFSET，pageSize 上限 100）
    ///
    /// 显示策略（2026-09 优化，替代旧版「在线/全部分开 Tab」）：
    ///   - 单一列表，按登录账号 ID 在线优先排序，再在 SQL 层分页；
    ///   - 每页最多 100 条，SQL 层分页，避免全表加载到内存导致大库卡死；
    ///   - 在线状态由 TShock.Players 内存判定（在线玩家数量远小于账号总量）。
    /// </summary>
    public static class PlayerList
    {
        /// <summary>每页条数上限（防大库一次性拉全量卡死）。</summary>
        private const int MaxPageSize = 100;

        internal static JObject Capabilities => new()
        {
            ["version"] = 1,
            ["banScope"] = true,
            ["managed"] = TsWeb.Identity.DimensionAccountDirectory.Managed,
            ["shared"] = TsWeb.Identity.DimensionAccountDirectory.SharedCharacters,
        };

        public static object Query(RestRequestArgs args)
        {
            string username = BasePlugin.Param(args, "username") ?? "";
            string keyword = BasePlugin.Param(args, "keyword") ?? "";
            bool onlineOnly = ParseBool(BasePlugin.Param(args, "onlineOnly"));
            bool hasCharacterOnly = ParseBool(BasePlugin.Param(args, "hasCharacter"));

            int page = 1;
            int pageSize = MaxPageSize;
            bool usePaging = false;
            if (int.TryParse(BasePlugin.Param(args, "page"), out int p) && p >= 1)
            {
                page = p;
                usePaging = true;
            }
            if (int.TryParse(BasePlugin.Param(args, "pageSize"), out int ps) && ps >= 1)
            {
                pageSize = Math.Min(ps, MaxPageSize);
                usePaging = true;
            }
            if (!usePaging) pageSize = MaxPageSize; // 不传分页时也限制为 100，防止全量

            try
            {
                IDbConnection db = TShock.DB;

                // 账号 ID 是在线身份的唯一依据，避免 LOWER(Username) 与大小写原名比较失败。
                var onlineIds = new HashSet<int>();
                foreach (var plr in TShock.Players)
                {
                    if (plr == null || !plr.Active || !plr.IsLoggedIn || plr.Account == null) continue;
                    if (!string.IsNullOrEmpty(plr.Account.Name)) onlineIds.Add(plr.Account.ID);
                }
                string onlineInList = string.Join(",", onlineIds.Select(id => id.ToString(System.Globalization.CultureInfo.InvariantCulture)));

                var where = new List<string>();
                var pars = new List<object>();

                if (!string.IsNullOrEmpty(username))
                {
                    // 统一大小写匹配规则：先精确后大小写不敏感兜底（UserAccountHelper）
                    var resolved = UserAccountHelper.FindUserAccountByName(username);
                    if (resolved == null)
                    {
                        return new RestObject
                        {
                            { "users", JArray.FromObject(new List<object>()) },
                            { "management", Capabilities },
                            { "total", 0 },
                            { "page", page },
                            { "pageSize", usePaging ? pageSize : 0 },
                            { "onlineFirst", true },
                            { "onlineCount", onlineIds.Count },
                            { "accountNamesFiltered", BasePlugin.Param(args, "accountNames") != null },
                        };
                    }
                    where.Add("u.Username = @" + pars.Count);
                    pars.Add(resolved.Name);
                }

                if (!string.IsNullOrEmpty(keyword))
                {
                    // 子串匹配（大小写不敏感），转义 LIKE 通配符保持「子串」语义
                    string esc = keyword
                        .Replace("\\", "\\\\")
                        .Replace("%", "\\%")
                        .Replace("_", "\\_");
                    where.Add("LOWER(u.Username) LIKE LOWER(@" + pars.Count + ") ESCAPE '\\'");
                    pars.Add("%" + esc + "%");
                }

                if (hasCharacterOnly)
                {
                    where.Add("EXISTS (SELECT 1 FROM " + TsWeb.Identity.DimensionAccountDirectory.Characters + " c WHERE c.Account = u.ID)");
                }

                if (onlineOnly)
                {
                    where.Add(onlineIds.Count > 0 ? "u.ID IN (" + onlineInList + ")" : "1 = 0");
                }

                // 宿主按权威 QQ 台账分块提供账号名；在分页前与其余筛选取交集。
                string? accountNamesJson = BasePlugin.Param(args, "accountNames");
                bool accountNamesFiltered = accountNamesJson != null;
                if (accountNamesJson != null)
                {
                    JArray names;
                    try { names = JArray.Parse(accountNamesJson); }
                    catch { return new RestObject("400") { { "error", "账号名筛选格式无效" } }; }
                    if (names.Count > 100 || names.Any(n => n.Type != JTokenType.String || (n.Value<string>() ?? "").Length > 256))
                        return new RestObject("400") { { "error", "账号名筛选最多 100 项，且必须为有效字符串" } };
                    var slots = new List<string>();
                    foreach (string name in names.Select(n => n.Value<string>() ?? "").Distinct(StringComparer.Ordinal))
                    {
                        slots.Add("@" + pars.Count);
                        pars.Add(name);
                        slots.Add("@" + pars.Count);
                        pars.Add(name.ToLowerInvariant());
                    }
                    string values = string.Join(",", slots);
                    where.Add(slots.Count == 0 ? "1 = 0" : "(u.Username IN (" + values + ") OR LOWER(u.Username) IN (" + values + "))");
                }

                string whereSql = where.Count > 0 ? "WHERE " + string.Join(" AND ", where) : "";

                // 总数（与分页查询同 WHERE，不含 ORDER/LIMIT）
                int total = 0;
                try
                {
                    using var cr = db.QueryReader("SELECT COUNT(*) AS cnt FROM " + TsWeb.Identity.DimensionAccountDirectory.Users + " u " + whereSql, pars.ToArray());
                    if (cr.Read())
                        total = cr.Get<int>("cnt");
                }
                catch (Exception ex)
                {
                    TShock.Log.ConsoleError($"[Base] list COUNT 失败: {ex.Message}");
                    return new RestObject("500") { { "error", "统计玩家总数失败: " + ex.Message } };
                }

                // 分页查询：在线优先排序（CASE WHEN），再按 ID（注册顺序）稳定排序
                // 在线列表为空时省略 CASE WHEN（避免 IN () 语法问题）
                string orderSql = onlineIds.Count > 0
                    ? "ORDER BY CASE WHEN u.ID IN (" + onlineInList + ") THEN 0 ELSE 1 END, u.ID ASC"
                    : "ORDER BY u.ID ASC";

                int offset = (page - 1) * pageSize;
                var pagePars = new List<object>(pars);
                pagePars.Add(pageSize);
                pagePars.Add(offset);

                var users = new List<Dictionary<string, object>>();
                using (var res = db.QueryReader(
                    "SELECT u.* FROM " + TsWeb.Identity.DimensionAccountDirectory.Users + " u " + whereSql + " " + orderSql + " LIMIT @" + pars.Count + " OFFSET @" + (pars.Count + 1),
                    pagePars.ToArray()))
                {
                    while (res.Read())
                    {
                        string resUsername = res.Get<string>("Username");
                        int resId = res.Get<int>("ID");
                        bool isOnline = onlineIds.Contains(resId);

                        users.Add(new Dictionary<string, object>
                        {
                            { "ID", resId },
                            { "Username", resUsername },
                            { "Usergroup", res.Get<string>("Usergroup") },
                            { "Registered", res.Get<string>("Registered") },
                            { "LastAccessed", res.Get<string>("LastAccessed") },
                            { "UUID", res.Get<string>("UUID") ?? "" },
                            { "KnownIPs", res.Get<string>("KnownIPs") ?? "" },
                            { "IsOnline", isOnline },
                            { "HasCharacter", false },
                        });
                    }
                }

                // 补 hasCharacter 标记（EXISTS 子查询逐行，只查当前页）
                if (users.Count > 0)
                {
                    var devices = new AccountDevices(users.Select(u => (int)u["ID"]).ToArray());
                    foreach (var u in users)
                    {
                        var values = devices.Lookup((int)u["ID"], (string)u["Username"], (string)u["UUID"]);
                        u["UUID"] = values?.LastOrDefault() ?? "";
                        u["UUIDs"] = values ?? Array.Empty<string>();
                        u["DevicesAvailable"] = values != null;
                    }
                    var ids = string.Join(",", users.Select(u => ((int)u["ID"]).ToString()));
                    try
                    {
                        using var cr = db.QueryReader(
                            "SELECT DISTINCT Account FROM " + TsWeb.Identity.DimensionAccountDirectory.Characters + " WHERE Account IN (" + ids + ")");
                        var withChar = new HashSet<int>();
                        while (cr.Read())
                            withChar.Add(cr.Get<int>("Account"));
                        foreach (var u in users)
                            u["HasCharacter"] = withChar.Contains((int)u["ID"]);
                    }
                    catch
                    {
                        // tsCharacter 表不存在/查询失败时保持 false，不影响主流程
                    }
                }

                return new RestObject
                {
                    { "users", JArray.FromObject(users) },
                    { "management", Capabilities },
                    { "total", total },
                    { "page", page },
                    { "pageSize", usePaging ? pageSize : total },
                    { "onlineFirst", true },
                    { "onlineCount", onlineIds.Count },
                    { "accountNamesFiltered", accountNamesFiltered },
                };
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[Base] list 异常: {ex}");
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        private static bool ParseBool(string? value)
        {
            if (string.IsNullOrEmpty(value)) return false;
            return value.Equals("1") || value.Equals("true", StringComparison.OrdinalIgnoreCase)
                || value.Equals("yes", StringComparison.OrdinalIgnoreCase);
        }
    }
}
