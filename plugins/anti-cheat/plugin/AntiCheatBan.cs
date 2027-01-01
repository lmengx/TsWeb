using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using Newtonsoft.Json;
using TShockAPI;
using TShockAPI.DB;

namespace TShockData
{
    // Internal punishment service. No chat command or Base.dll dependency.
    internal static class AntiCheatBan
    {
        private static readonly object Gate = new();

        internal sealed record Target(string DisplayName, int? AccountId, string? AccountName,
            string? AccountUuid, string? KnownIps, string? Uuid, string? Ip, bool Offline);

        internal sealed record Result(bool Success, int Applied, int Requested, string? Error)
        {
            public int DurationMinutes { get; init; }
            public string ActionWord => Success ? DurationMinutes == 0 ? "已封禁" : $"已封禁（{BanDuration.Label(DurationMinutes)}）" : Applied > 0 ? "封禁未完整完成" : "封禁失败";
        }

        // Capture before Task.Run: a disconnect, account switch or slot reuse must not change the target.
        internal static Target Capture(TSPlayer? player, string name)
        {
            var account = player?.IsLoggedIn == true ? player.Account : null;
            return new Target(name, account?.ID, account?.Name, account?.UUID, account?.KnownIps,
                player?.UUID, player?.IP, player == null);
        }

        internal static Result Execute(Target target, string reason, int banDurationMinutes = 0)
        {
            lock (Gate)
            {
                var identifiers = new HashSet<string>(StringComparer.Ordinal);
                int applied = 0;
                try
                {
                    BanDuration.Validate(banDurationMinutes);
                    if (target.Offline)
                    {
                        // A numeric name is a name, never an account ID; never use partial player matching.
                        var account = TShock.UserAccounts.GetUserAccountByName(target.DisplayName);
                        if (account == null)
                        {
                            var matches = TShock.UserAccounts.GetUserAccounts()
                                .Where(a => string.Equals(a.Name, target.DisplayName, StringComparison.OrdinalIgnoreCase))
                                .Take(2).ToArray();
                            if (matches.Length > 1) throw new InvalidOperationException("账号名大小写匹配不唯一，拒绝封禁");
                            account = matches.SingleOrDefault();
                        }
                        if (account == null) throw new InvalidOperationException("找不到目标账号，未按昵称封禁其他账号");
                        target = target with { AccountId = account.ID, AccountName = account.Name,
                            AccountUuid = account.UUID, KnownIps = account.KnownIps };
                    }

                    if (!string.IsNullOrEmpty(target.AccountName)) identifiers.Add("acc:" + target.AccountName);
                    if (!string.IsNullOrWhiteSpace(target.AccountUuid)) identifiers.Add("uuid:" + target.AccountUuid);
                    if (!string.IsNullOrWhiteSpace(target.Uuid)) identifiers.Add("uuid:" + target.Uuid);
                    AddIp(identifiers, target.Ip);
                    if (!string.IsNullOrWhiteSpace(target.KnownIps))
                    {
                        try
                        {
                            foreach (var ip in JsonConvert.DeserializeObject<List<string>>(target.KnownIps) ?? new())
                                AddIp(identifiers, ip);
                        }
                        catch (JsonException)
                        {
                            // Keep account/UUID/current-IP protection even when historic KnownIps is corrupt.
                            TShock.Log.ConsoleError($"[反作弊] {target.DisplayName} 的历史 IP 数据无效，已跳过历史 IP");
                        }
                    }
                    if (identifiers.Count == 0) throw new InvalidOperationException("没有可封禁的账号、UUID 或有效 IP");

                    var now = DateTime.UtcNow;
                    var expiration = banDurationMinutes == 0 ? DateTime.MaxValue : now.AddMinutes(banDurationMinutes);
                    var errors = new List<string>();
                    foreach (var identifier in identifiers)
                    {
                        try
                        {
                            if (TShock.Bans.Bans.Values.Any(b => b.Identifier == identifier && b.ExpirationDateTime >= expiration))
                            {
                                applied++;
                                continue;
                            }
                            var result = TShock.Bans.InsertBan(identifier, reason, "AntiCheat", now, expiration);
                            if (result?.Ban == null || result.Ban.Identifier != identifier || result.Ban.ExpirationDateTime != expiration
                                || !TShock.Bans.Bans.Values.Any(b => b.Identifier == identifier && b.ExpirationDateTime >= expiration))
                                throw new InvalidOperationException(result?.Message ?? "封禁接口未返回有效记录");
                            applied++;
                        }
                        catch (Exception ex)
                        {
                            // Try the remaining identifiers; report partial writes truthfully, never roll back real bans.
                            errors.Add(identifier.Split(':')[0] + ": " + ex.Message);
                        }
                    }
                    return new Result(applied == identifiers.Count, applied, identifiers.Count,
                        errors.Count == 0 ? null : string.Join("；", errors)) { DurationMinutes = banDurationMinutes };
                }
                catch (Exception ex)
                {
                    return new Result(false, applied, identifiers.Count, ex.Message);
                }
            }
        }

        private static void AddIp(HashSet<string> identifiers, string? value)
        {
            if (!IPAddress.TryParse(value, out var ip)) return;
            if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
            // A local/proxy endpoint must not ban every player sharing the local connection.
            if (IPAddress.IsLoopback(ip) || ip.Equals(IPAddress.Any) || ip.Equals(IPAddress.IPv6Any)) return;
            identifiers.Add("ip:" + ip);
        }
    }
}
