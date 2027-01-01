using System;
using System.Collections.Generic;
using System.Data;
using System.Globalization;
using Newtonsoft.Json.Linq;
using Rests;
using TShockAPI;
using TShockAPI.DB;

namespace TsWebBase
{
    /// <summary>
    /// 玩家管理操作端点（P0：踢出 / 封禁 / 解封 / 清角色 / 改密码 / 改组）。
    ///
    /// 设计原则：直接调用 TShock 原生 API，不走 rawcmd 命令拼接
    ///   （规避旧版命令注入风险与明文密码进 URL 的问题由宿主层 URL 编码兜底）。
    /// 全部路由走 data.rest.invsee 权限，与列表/详情一致。
    ///
    /// 端点（query 参数）：
    ///   GET /data/base/players/kick?player=&reason=          踢出在线玩家
    ///   GET /data/base/players/ban?player=&reason=           封禁（acc+uuid+ip 三重 + 踢在线）
    ///   GET /data/base/players/timed-ban?player=&reason=&durationSeconds= 临时封禁
    ///   GET /data/base/players/unban?ticket=     解封
    ///   GET /data/base/players/clearcharacter?player=&accountId=        清角色（删 SSC + 在线重建初始）
    ///   GET /data/base/players/password?player=&password=    改密码
    ///   GET /data/base/players/group?player=&group=          改组
    /// </summary>
    public static class AdminActions
    {
        private const string Operator = "TSWeb";

        // ── 踢出 ──

        /// <summary>踢出在线玩家。player=账号名；reason=原因（可选，默认"被管理员踢出"）。</summary>
        public static object Kick(RestRequestArgs args)
        {
            var player = BasePlugin.Param(args, "player");
            if (string.IsNullOrEmpty(player))
                return new RestObject("400") { { "error", "player 参数不能为空" } };

            var reason = BasePlugin.Param(args, "reason");
            if (string.IsNullOrEmpty(reason)) reason = "被管理员踢出";

            var online = UserAccountHelper.FindOnlinePlayerByAccount(player);
            if (online == null)
            {
                // 离线玩家无需踢出：这不是"操作失败"，而是一次**成功的查询**（结果就是"不在线"）。
                // 原先回 404「该玩家当前不在线」，前端把它当错误显示成红字，且徽标/按钮还会被禁用；
                // 现在回 200 + online:false，前端如实提示，管理员离线也能点这个按钮确认状态。
                return new RestObject
                {
                    { "response", "该玩家当前不在线，无需踢出" },
                    { "player", player },
                    { "online", false },
                };
            }

            try
            {
                if (!online.Kick(reason, force: true, silent: false, adminUserName: Operator))
                    return new RestObject("409") { ["error"] = "游戏服拒绝踢出该玩家" };
                return new RestObject
                {
                    { "response", $"已踢出 {online.Name}" },
                    { "player", player },
                    { "online", true },
                    { "reason", reason },
                };
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[Base] kick 异常: {ex}");
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        // ── 封禁 ──

        /// <summary>
        /// 封禁账号：acc+uuid+ip 三重封禁（对齐旧版 QueryUsers.BanPlayerByNameorID），
        /// 并踢出在线玩家（旧版缺失，此处补上）。
        /// player=账号名；reason=原因（默认"不当行为"）。
        /// </summary>
        public static object Ban(RestRequestArgs args) => ApplyBan(args, requireDuration: false);
        public static object TimedBan(RestRequestArgs args) => ApplyBan(args, requireDuration: true);

        internal const long MaxBanSeconds = 36500L * 86400;
        internal static bool TryBanSeconds(string? raw, bool requireDuration, out long seconds)
        {
            seconds = 0;
            if (raw == null) return !requireDuration;
            return long.TryParse(raw, NumberStyles.None, CultureInfo.InvariantCulture, out seconds)
                && seconds > 0 && seconds <= MaxBanSeconds;
        }

        public static object PreviewBan(RestRequestArgs args) => ApplyBan(args, false, preview: true);

        internal static object ApplyBan(RestRequestArgs args, bool requireDuration, AccountDevices? source = null,
            SessionWork? work = null, bool preview = false)
        {
            if (!TryBanSeconds(BasePlugin.Param(args, "durationSeconds"), requireDuration, out var seconds))
                return new RestObject("400") { { "error", "临时封禁时长必须是正整数秒，最长 36500 天" } };

            var player = BasePlugin.Param(args, "player");
            if (string.IsNullOrEmpty(player))
                return new RestObject("400") { { "error", "player 参数不能为空" } };

            var reason = BasePlugin.Param(args, "reason");
            if (string.IsNullOrEmpty(reason)) reason = "不当行为";

            var account = UserAccountHelper.FindUserAccountByName(player);
            if (account == null)
                return new RestObject("404") { { "error", "找不到玩家" }, { "player", player } };

            var auditTickets = new List<object>();
            try
            {
                var scope = BanScope.Read(account, source);
                if (scope == null)
                    return new RestObject("503") { { "error", AccountDevices.Unavailable + "，未执行封禁" } };

                object OnGameThread(Func<object> run) => work == null ? run() : work.Run(run);
                var expected = BasePlugin.Param(args, "scopeRevision");
                if (preview || expected != null)
                {
                    var result = (RestObject)OnGameThread(() => scope.Preview(BanScope.Live(Operator)));
                    if (preview || result.Status != "200") return result;
                    if (expected != (string)result["revision"])
                        return new RestObject("409") { ["error"] = "封禁范围或已有记录发生变化，请重新核对后确认" };
                }
                var devices = scope.Devices;
                var identifiers = scope.Identifiers;

                var now = DateTime.UtcNow;
                var permanent = seconds == 0;
                var end = permanent ? DateTime.MaxValue : now.AddSeconds(seconds);
                var replaced = new List<int>();
                // TShock 拒绝重复插入生效中的标识。保留原票号，写库成功后同步判定用的内存记录。
                var active = TShock.Bans.Bans.Values.Where(b => b.ExpirationDateTime > now)
                    .ToLookup(b => b.Identifier, StringComparer.Ordinal);
                foreach (var identifier in identifiers)
                {
                    if (!active.Contains(identifier))
                    {
                        var result = TShock.Bans.InsertBan(identifier, reason, Operator, now, end);
                        if (result?.Ban == null)
                            throw new InvalidOperationException(result?.Message ?? "TShock 拒绝写入封禁");
                        auditTickets.Add(new { ticket = result.Ban.TicketNumber, kind = identifier.Split(':')[0],
                            created = true, until = Expiry(result.Ban.ExpirationDateTime) });
                        if (result.Ban.ExpirationDateTime != end)
                            throw new InvalidOperationException("TShock 实际封禁期限与请求不一致");
                        continue;
                    }

                    foreach (var old in active[identifier])
                    {
                        int affected = TShock.DB.Query(
                            "UPDATE PlayerBans SET Reason=@0, BanningUser=@1, Date=@2, Expiration=@3 WHERE TicketNumber=@4 AND Expiration=@5",
                            reason, Operator, now.Ticks, end.Ticks, old.TicketNumber, old.ExpirationDateTime.Ticks);
                        if (affected != 1)
                            throw new InvalidOperationException($"更新封禁 #{old.TicketNumber} 失败");
                        auditTickets.Add(new { ticket = old.TicketNumber, kind = identifier.Split(':')[0],
                            created = false, previousUntil = Expiry(old.ExpirationDateTime), previousReason = old.Reason, until = Expiry(end) });
                        old.BanDateTime = now;
                        old.ExpirationDateTime = end;
                        old.Reason = reason;
                        old.BanningUser = Operator;
                        replaced.Add(old.TicketNumber);
                    }
                }

                var kickMessage = permanent ? $"你已被永久封禁：{reason}"
                    : $"你已被封禁至 {end:yyyy-MM-dd HH:mm:ss} UTC，原因：{reason}";
                // Re-evaluate current connections after the tickets are committed. A reused
                // slot or a guest sharing only a nickname must never be kicked.
                var outcome = OnGameThread(() => scope.Kick(BanScope.Live(Operator), kickMessage));
                var kicked = outcome as BanScope.Kicks;

                var summary = $"账号 1，UUID {devices.Length}，IP {scope.IpCount}，封禁记录 {auditTickets.Count} 条";
                TShock.Log.ConsoleInfo($"[Base] 已封禁 {account.Name}（{summary}）");
                return new RestObject
                {
                    { "response", $"封禁成功（{summary}）" },
                    { "player", account.Name },
                    { "uuid", devices.LastOrDefault() ?? "无" },
                    { "bannedUUIDs", devices.Length },
                    { "bannedIPs", scope.IpCount },
                    { "permanent", permanent },
                    { "durationSeconds", seconds },
                    { "endDateTicks", end.Ticks },
                    { "bansReplaced", replaced },
                    { "auditTickets", auditTickets },
                    { "kicked", kicked?.Names.Count ?? 0 },
                    { "kickedNames", kicked?.Names ?? [] },
                    { "kickFailed", kicked?.FailedNames.Count ?? 0 },
                    { "kickFailedNames", kicked?.FailedNames ?? [] },
                    { "kickError", kicked == null ? "封禁已写入，但游戏线程未确认踢出，请核对在线列表" : "" },
                    { "reason", reason },
                };
            }
            catch (Exception ex)
            {
                if (preview) return new RestObject("500") { ["error"] = $"核对封禁范围失败：{ex.Message}" };
                TShock.Log.ConsoleError($"[Base] 封禁 {account.Name} 未全部完成，已写入 {auditTickets.Count} 条记录：{ex.Message}");
                return new RestObject("500") { { "error", $"封禁未全部完成，请先核对封禁列表。{ex.Message}" },
                    { "auditTickets", auditTickets }, { "reason", reason } };
            }
        }

        private static string Expiry(DateTime value) => value == DateTime.MaxValue
            ? "永久" : DateTime.SpecifyKind(value, DateTimeKind.Utc).ToString("O", CultureInfo.InvariantCulture);

        // 与面板 /bans/list 的 ticksToMs 保持一致，数据库更新仍用原始 ticks 比对。
        private static long PanelMs(DateTime date) =>
            (long)Math.Floor(date.Ticks * 0.0001d - 62135596800000d + 0.5d);

        public static object ChangeDuration(RestRequestArgs args)
        {
            string? Param(string key) => BasePlugin.Param(args, key);
            var mode = Param("mode");
            bool reban = mode == "reban";
            var requested = Param("untilMs");
            bool permanent = requested == "permanent";
            long seconds = 0, deadline = 0;
            var ends = (Param("endMs") ?? "").Split(',');
            if (!long.TryParse(Param("startMs"), out long startMs) || startMs <= 0 ||
                mode is not ("extend" or "until" or "reban") ||
                (mode == "extend" ? requested != null || !TryBanSeconds(Param("durationSeconds"), true, out seconds)
                    : Param("durationSeconds") != null || (!permanent && !long.TryParse(requested, out deadline))))
                return new RestObject("400") { ["error"] = "原期限或新时长无效" };

            var tickets = new List<int>();
            var unique = new HashSet<int>();
            foreach (var value in (Param("tickets") ?? "").Split(','))
            {
                if (!int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out int ticket) || !unique.Add(ticket))
                    return new RestObject("400") { ["error"] = "票号无效或重复" };
                tickets.Add(ticket);
            }

            static RestObject Conflict() => new("409") { ["error"] = "封禁已失效或记录有变化，请刷新列表后重试" };
            try
            {
                var now = DateTime.UtcNow;
                var bans = TShock.Bans.Bans;
                if (ends.Length != (reban ? tickets.Count : 1) || !bans.TryGetValue(tickets[0], out var first))
                    return Conflict();
                var records = new List<TShockAPI.DB.Ban>();
                foreach (var ticket in tickets)
                {
                    if (!bans.TryGetValue(ticket, out var row)) return Conflict();
                    var end = row.ExpirationDateTime;
                    var expected = ends[reban ? records.Count : 0];
                    if (PanelMs(row.BanDateTime) != startMs || (end <= now) != reban ||
                        (end == DateTime.MaxValue ? expected != "permanent" : expected != PanelMs(end).ToString(CultureInfo.InvariantCulture)) ||
                        row.Reason != first.Reason || row.BanningUser != first.BanningUser)
                        return Conflict();
                    records.Add(row);
                }
                DateTime until;
                if (mode == "extend")
                {
                    var oldEnd = first.ExpirationDateTime;
                    if (oldEnd >= DateTime.MaxValue.AddSeconds(-seconds)) return Conflict();
                    until = oldEnd.AddSeconds(seconds);
                }
                else if (permanent) until = DateTime.MaxValue;
                else
                {
                    if (deadline <= PanelMs(now) || deadline > PanelMs(now.AddSeconds(MaxBanSeconds)))
                        return new RestObject("400") { ["error"] = "请选择未来 36500 天内的时间" };
                    until = DateTimeOffset.FromUnixTimeMilliseconds(deadline).UtcDateTime;
                }
                if (reban) return Reban(records, now, until);
                var receipts = new List<object>();
                using var db = TShock.DB.CloneEx();
                db.Open();
                using var tx = db.BeginTransaction();
                using var cmd = db.CreateCommand();
                cmd.Transaction = tx;
                cmd.CommandText = "UPDATE PlayerBans SET Expiration=@until WHERE TicketNumber=@id AND Date=@start AND Expiration=@old";
                IDbDataParameter Add(string key, DbType type)
                {
                    var p = cmd.CreateParameter();
                    p.ParameterName = key;
                    p.DbType = type;
                    cmd.Parameters.Add(p);
                    return p;
                }
                Add("@until", DbType.Int64).Value = until.Ticks;
                var id = Add("@id", DbType.Int32);
                var start = Add("@start", DbType.Int64);
                var old = Add("@old", DbType.Int64);
                foreach (var row in records)
                {
                    var begin = row.BanDateTime;
                    var end = row.ExpirationDateTime;
                    if (end <= now || end == until || PanelMs(begin) != startMs ||
                        (end == DateTime.MaxValue ? ends[0] != "permanent" : ends[0] != PanelMs(end).ToString(CultureInfo.InvariantCulture)))
                        return Conflict();
                    id.Value = row.TicketNumber;
                    start.Value = begin.Ticks;
                    old.Value = end.Ticks;
                    if (cmd.ExecuteNonQuery() != 1) return Conflict();
                    receipts.Add(new { ticket = row.TicketNumber, kind = row.Identifier.Split(':')[0],
                        previousUntil = Expiry(end), until = Expiry(until) });
                }
                // 每张票都匹配才提交；任一票失效时释放事务，回滚整组。
                tx.Commit();
                foreach (var row in records) row.ExpirationDateTime = until;
                return new RestObject {
                    ["mode"] = mode, ["permanent"] = permanent,
                    ["endMs"] = permanent ? (long?)null : PanelMs(until), ["auditTickets"] = receipts
                };
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[Base] 调整封禁期限失败: {ex}");
                return new RestObject("500") { ["error"] = "修改失败，请刷新列表核对" };
            }
        }

        // 已结束的记录保留原票号和解封历史。只对选中的标识创建新票。
        private static object Reban(List<TShockAPI.DB.Ban> records, DateTime now, DateTime until)
        {
            var identifiers = records.Select(b => b.Identifier).ToHashSet(StringComparer.Ordinal);
            if (identifiers.Count != records.Count ||
                TShock.Bans.Bans.Values.Any(b => b.ExpirationDateTime > now && identifiers.Contains(b.Identifier)))
                return new RestObject("409") { ["error"] = "所选标识已有生效中的封禁" };

            var created = new List<int>();
            var receipts = new List<object>();
            try
            {
                foreach (var old in records)
                {
                    var result = TShock.Bans.InsertBan(old.Identifier, old.Reason, Operator, now, until);
                    var ban = result?.Ban ?? throw new InvalidOperationException(result?.Message ?? "创建封禁失败");
                    created.Add(ban.TicketNumber);
                    if (ban.ExpirationDateTime != until || ban.Identifier != old.Identifier)
                        throw new InvalidOperationException("游戏服返回的封禁与请求不符");
                    receipts.Add(new { ticket = ban.TicketNumber, previousTicket = old.TicketNumber, created = true,
                        kind = old.Identifier.Split(':')[0], until = Expiry(until) });
                }
            }
            catch
            {
                // InsertBan 同时维护 TShock 缓存和事件，只撤销本次刚创建的票。
                foreach (var id in created)
                {
                    try { TShock.Bans.RemoveBan(id, true); }
                    catch (Exception ex) { TShock.Log.ConsoleError($"[Base] 撤销新封禁 #{id} 失败: {ex}"); }
                }
                throw;
            }
            return new RestObject {
                ["mode"] = "reban", ["permanent"] = until == DateTime.MaxValue,
                ["endMs"] = until == DateTime.MaxValue ? (long?)null : PanelMs(until), ["auditTickets"] = receipts
            };
        }

        // ── 解封 ──

        /// <summary>解封只提前结束有效期。兼容旧面板，但不接受删除请求。</summary>
        public static object Unban(RestRequestArgs args)
        {
            var ticketStr = BasePlugin.Param(args, "ticket");
            if (string.IsNullOrEmpty(ticketStr))
                return new RestObject("400") { { "error", "ticket 参数是必填的（封禁票据编号）" } };

            if (!int.TryParse(ticketStr, out int ticketNumber))
                return new RestObject("400") { { "error", "ticket 必须是有效的数字" } };

            try
            {
                if (!TShock.Bans.Bans.TryGetValue(ticketNumber, out var old))
                    return new RestObject("404") { { "error", $"未找到封禁 #{ticketNumber}" } };

                var released = DateTime.UtcNow;
                var start = old.BanDateTime;
                var end = old.ExpirationDateTime;
                if (end <= released)
                    return new RestObject("409") { { "error", $"封禁 #{ticketNumber} 已失效，请刷新列表" } };

                var previous = new {
                    player = old.Identifier.StartsWith("acc:", StringComparison.Ordinal) ? old.Identifier[4..] : null,
                    kind = old.Identifier.Split(':')[0], reason = old.Reason, until = Expiry(end)
                };
                // 与续封使用同一乐观锁，重复解封不能覆盖首次解封时间。库和内存使用相同的 ticks。
                int affected = TShock.DB.Query(
                    "UPDATE PlayerBans SET Expiration=@0 WHERE TicketNumber=@1 AND Date=@2 AND Expiration=@3",
                    released.Ticks, ticketNumber, start.Ticks, end.Ticks);
                if (affected != 1)
                    return new RestObject("409") { { "error", $"封禁 #{ticketNumber} 已变更，请刷新列表" } };
                old.ExpirationDateTime = released;
                TShock.Log.ConsoleInfo($"[Base] 封禁令 #{ticketNumber} 已解除，保留原记录");
                return new RestObject
                {
                    { "response", $"已解除封禁 #{ticketNumber}，记录已保留" },
                    { "ticket", ticketNumber },
                    { "fullDelete", false },
                    { "release", new { startTicks = start.Ticks, originalEndTicks = end.Ticks, releasedTicks = released.Ticks } },
                    { "auditPrevious", previous },
                };
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[Base] unban 异常: {ex}");
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        // ── 清角色 ──

        public static object ClearCharacter(RestRequestArgs args) => PlayerManagement.Run(args, "clear");

        // ── 改密码 ──

        /// <summary>重置账号密码。player=账号名；password=新密码（明文，宿主层负责传输与审计）。</summary>
        public static object SetPassword(RestRequestArgs args)
        {
            if (TsWeb.Identity.DimensionAccountDirectory.Managed) return new RestObject("409") { { "error", "该服账号由维度中心托管，请在维度中心管理账号。" } };
            var player = BasePlugin.Param(args, "player");
            if (string.IsNullOrEmpty(player))
                return new RestObject("400") { { "error", "player 参数不能为空" } };

            var password = BasePlugin.Param(args, "password");
            if (string.IsNullOrEmpty(password))
                return new RestObject("400") { { "error", "password 参数不能为空" } };

            var account = UserAccountHelper.FindUserAccountByName(player);
            if (account == null)
                return new RestObject("404") { { "error", "找不到玩家" }, { "player", player } };

            try
            {
                TShock.UserAccounts.SetUserAccountPassword(account, password);
                TShock.Log.ConsoleInfo($"[Base] 已重置 {account.Name} 的密码");

                // 若在线，强制重新登录（密码已改，旧会话仍有效但下次验证用新密码）
                return new RestObject
                {
                    { "response", $"已重置 {account.Name} 的密码" },
                    { "player", account.Name },
                };
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[Base] password 异常: {ex.Message}");
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        // ── 改组 ──

        /// <summary>修改用户组。player=账号名；group=目标组名（不存在则报错）。</summary>
        public static object SetGroup(RestRequestArgs args)
        {
            if (TsWeb.Identity.DimensionAccountDirectory.Managed) return new RestObject("409") { { "error", "该服账号由维度中心托管，请在维度中心管理账号。" } };
            var player = BasePlugin.Param(args, "player");
            if (string.IsNullOrEmpty(player))
                return new RestObject("400") { { "error", "player 参数不能为空" } };

            var group = BasePlugin.Param(args, "group");
            if (string.IsNullOrEmpty(group))
                return new RestObject("400") { { "error", "group 参数不能为空" } };

            var account = UserAccountHelper.FindUserAccountByName(player);
            if (account == null)
                return new RestObject("404") { { "error", "找不到玩家" }, { "player", player } };

            try
            {
                TShock.UserAccounts.SetUserGroup(account, group);
                TShock.Log.ConsoleInfo($"[Base] 已将 {account.Name} 改组为 {group}");
                return new RestObject
                {
                    { "response", $"已将 {account.Name} 改组为 {group}" },
                    { "player", account.Name },
                    { "group", group },
                };
            }
            catch (GroupNotExistsException)
            {
                return new RestObject("404") { { "error", $"用户组 {group} 不存在" } };
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[Base] group 异常: {ex.Message}");
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        // ── 组列表 ──

        /// <summary>返回全部用户组名（供前端用户组切换下拉）。GET /data/base/players/groups</summary>
        public static object Groups(RestRequestArgs args)
        {
            try
            {
                var names = new List<string>();
                foreach (var g in TShock.Groups)
                {
                    if (g == null || string.IsNullOrEmpty(g.Name)) continue;
                    names.Add(g.Name);
                }
                names.Sort(StringComparer.OrdinalIgnoreCase);
                return new RestObject
                {
                    { "groups", JArray.FromObject(names) },
                    { "count", names.Count },
                };
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[Base] groups 异常: {ex.Message}");
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        // ── 账号操作 ──

        /// <summary>改名。player=现用户名；newName=新用户名。TShock 无原生 rename API，直接 UPDATE Users.Username。</summary>
        public static object Rename(RestRequestArgs args)
        {
            if (TsWeb.Identity.DimensionAccountDirectory.Managed) return new RestObject("409") { { "error", "该服账号由维度中心托管，请在维度中心管理账号。" } };
            var player = BasePlugin.Param(args, "player");
            if (string.IsNullOrEmpty(player))
                return new RestObject("400") { { "error", "player 参数不能为空" } };

            var newName = BasePlugin.Param(args, "newName");
            if (string.IsNullOrEmpty(newName))
                return new RestObject("400") { { "error", "newName 参数不能为空" } };
            newName = newName.Trim();
            if (TsWeb.Names.PlayerNamePolicy.Rejection(newName) is string rejection) return new RestObject("400") { ["error"] = rejection };
            if (newName.Length < 3)
                return new RestObject("400") { { "error", "新用户名长度至少 3 个字符" } };
            if (newName.Equals(player, StringComparison.OrdinalIgnoreCase))
                return new RestObject("400") { { "error", "新旧用户名相同" } };

            var account = UserAccountHelper.FindUserAccountByName(player);
            if (account == null)
                return new RestObject("404") { { "error", "找不到玩家" }, { "player", player } };

            try
            {
                // 唯一性检查
                var dup = UserAccountHelper.FindUserAccountByName(newName);
                if (dup != null)
                    return new RestObject("409") { { "error", $"用户名 {newName} 已被占用" } };

                int affected = TShock.DB.Query("UPDATE Users SET Username = @0 WHERE Username = @1 AND ID = @2;", newName, account.Name, account.ID);
                if (affected < 1)
                    return new RestObject("500") { { "error", "数据库更新失败（0 行受影响）" } };

                TShock.Log.ConsoleInfo($"[Base] 已将账号 {account.Name} 改名为 {newName}");
                return new RestObject
                {
                    { "response", $"改名成功：{account.Name} → {newName}" },
                    { "from", account.Name },
                    { "to", newName },
                };
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[Base] rename 异常: {ex.Message}");
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        /// <summary>UUID 管理。player=账号名；uuid=新值（空字符串=清除，清除后需密码登录）。</summary>
        public static object SetUuid(RestRequestArgs args)
        {
            if (TsWeb.Identity.DimensionAccountDirectory.Managed) return new RestObject("409") { { "error", "该服账号由维度中心托管，请在维度中心管理账号。" } };
            var player = BasePlugin.Param(args, "player");
            if (string.IsNullOrEmpty(player))
                return new RestObject("400") { { "error", "player 参数不能为空" } };

            var uuid = BasePlugin.Param(args, "uuid") ?? "";

            var account = UserAccountHelper.FindUserAccountByName(player);
            if (account == null)
                return new RestObject("404") { { "error", "找不到玩家" }, { "player", player } };

            try
            {
                if (string.IsNullOrWhiteSpace(uuid))
                {
                    // 清除：设为空字符串（TShock 以空 UUID 视为未绑定）
                    int affected = TShock.DB.Query("UPDATE Users SET UUID = @0 WHERE Username = @1 AND ID = @2;", "", account.Name, account.ID);
                    if (affected < 1)
                        return new RestObject("500") { { "error", "数据库更新失败（0 行受影响）" } };
                    TShock.Log.ConsoleInfo($"[Base] 已清除账号 {account.Name} 的 UUID");
                    return new RestObject
                    {
                        { "response", $"已清除 {account.Name} 的 UUID，该账号需密码登录" },
                        { "player", account.Name },
                        { "uuid", "" },
                    };
                }

                uuid = uuid.Trim();
                // 简单校验：TShock UUID 通常为 32 位十六进制
                if (!System.Text.RegularExpressions.Regex.IsMatch(uuid, "^[0-9a-fA-F]{32}$"))
                    return new RestObject("400") { { "error", "UUID 格式无效（应为 32 位十六进制）" } };

                int affected2 = TShock.DB.Query("UPDATE Users SET UUID = @0 WHERE Username = @1 AND ID = @2;", uuid, account.Name, account.ID);
                if (affected2 < 1)
                    return new RestObject("500") { { "error", "数据库更新失败（0 行受影响）" } };

                TShock.Log.ConsoleInfo($"[Base] 已将账号 {account.Name} 的 UUID 更新为 {uuid}");
                return new RestObject
                {
                    { "response", $"UUID 已更新：{account.Name}" },
                    { "player", account.Name },
                    { "uuid", uuid },
                };
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[Base] uuid 异常: {ex.Message}");
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        public static object DeleteAccount(RestRequestArgs args) => PlayerManagement.Run(args, "delete");

    }
}
