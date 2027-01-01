using System;
using System.Collections.Generic;
using System.Data;
using System.Linq;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Rests;
using TShockAPI;
using TShockAPI.DB;

namespace TsWebBase
{
    /// <summary>
    /// 重复 IP 检测（移植旧 plugin/QueryUsers.cs QueryDuplicateIPs / QueryAllDuplicateIPs）。
    /// 关联规则：IP（KnownIPs 集合）+ UUID 并查集聚类（union-find）。
    /// </summary>
    public static class DuplicateIpQuery
    {
        private sealed record Entry(int Id, string Name, string Uuid, List<string> Ips);

        private static (List<Entry> Users, int[] Groups, HashSet<int> Missing) Read(AccountDevices? source)
        {
            var users = new List<Entry>();
            using (var rows = TShock.DB.QueryReader("SELECT ID, Username, UUID, KnownIPs FROM " + TsWeb.Identity.DimensionAccountDirectory.Users + " u ORDER BY ID"))
            {
                while (rows.Read())
                    users.Add(new(rows.Get<int>("ID"), rows.Get<string>("Username"),
                        rows.Get<string>("UUID") ?? "", ParseIps(rows.Get<string>("KnownIPs"))));
            }

            // One read per request, after releasing the database reader.
            var devices = source ?? new AccountDevices((int[]?)null);
            if (!devices.Available) throw new InvalidOperationException(AccountDevices.Unavailable);
            var missing = new HashSet<int>();
            var groups = AccountDevices.Components(users.Select(u =>
            {
                var values = devices.Lookup(u.Id, u.Name, u.Uuid);
                if (values == null) missing.Add(u.Id);
                return (values ?? Array.Empty<string>(), u.Ips);
            }).ToArray());
            return (users, groups, missing);
        }

        public static object Single(RestRequestArgs args) => Single(args, null);
        internal static object Single(RestRequestArgs args, AccountDevices? source)
        {
            var username = BasePlugin.Param(args, "username") ?? "";
            if (string.IsNullOrEmpty(username))
                return new RestObject("400") { { "error", "username 参数是必填的" } };
            try
            {
                var (users, groups, missing) = Read(source);
                var index = users.FindIndex(u => u.Name == username);
                if (index < 0) index = users.FindIndex(u => u.Name.Equals(username, StringComparison.OrdinalIgnoreCase));
                if (index < 0) return new RestObject("404") { { "error", "User not found" } };
                var target = users[index];
                if (missing.Contains(target.Id)) return new RestObject("409") { { "error", AccountDevices.Unavailable } };
                var related = users.Where((_, i) => groups[i] == groups[index]).ToList();
                var duplicates = related.Where(u => u.Id != target.Id)
                    .Select(u => new JObject { ["ID"] = u.Id, ["Username"] = u.Name });
                return new RestObject
                {
                    { "targetUser", target.Name }, { "targetIPs", target.Ips },
                    { "duplicates", new JArray(duplicates) }, { "count", related.Count - 1 },
                    { "sharedIPs", JArray.FromObject(related.SelectMany(u => u.Ips).Distinct().ToList()) },
                    { "totalAccounts", related.Count }, { "unmappedAccounts", missing.Count }
                };
            }
            catch (Exception ex) { return new RestObject("500") { { "error", ex.Message } }; }
        }

        public static object All(RestRequestArgs args) => All(args, null);
        internal static object All(RestRequestArgs args, AccountDevices? source)
        {
            try
            {
                var (users, groups, missing) = Read(source);
                var result = new JArray();
                foreach (var group in Enumerable.Range(0, users.Count).GroupBy(i => groups[i]))
                {
                    var related = group.Select(i => users[i]).ToList();
                    if (related.Count < 2) continue;
                    result.Add(new JObject
                    {
                        ["index"] = result.Count + 1,
                        ["accounts"] = new JArray(related.Select(u => new JObject { ["id"] = u.Id, ["username"] = u.Name })),
                        ["ips"] = JArray.FromObject(related.SelectMany(u => u.Ips).Distinct().ToList())
                    });
                }
                return new RestObject { { "duplicateips", result }, { "unmappedAccounts", missing.Count } };
            }
            catch (Exception ex) { return new RestObject("500") { { "error", ex.Message } }; }
        }

        private static List<string> ParseIps(string? knownIpsJson)
        {
            var ips = new List<string>();
            if (string.IsNullOrEmpty(knownIpsJson)) return ips;
            try
            {
                ips = JsonConvert.DeserializeObject<List<string>>(knownIpsJson) ?? new List<string>();
            }
            catch { }
            return ips.Where(ip => !string.IsNullOrEmpty(ip)).ToList();
        }
    }
}
