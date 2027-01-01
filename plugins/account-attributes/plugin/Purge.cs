using Newtonsoft.Json.Linq;
using Newtonsoft.Json;
using System.Data;
using System.Globalization;
using Rests;
using TShockAPI;
using TShockAPI.DB;

namespace TsWebAccountAttributes;

public static class Purge
{
    internal sealed record Identity(int Id, string Username, string Group, string LastAccess, string Uuid, string KnownIps);
    internal sealed record Prepared(Identity Account, int PeerId, int Days, object Error = null);

    private static Identity ReadIdentity(IDbConnection db, int id)
    {
        using var result = db.QueryReader("SELECT ID, Username, Usergroup, LastAccessed, UUID, KnownIPs FROM " + TsWeb.Identity.DimensionAccountDirectory.Users + " WHERE ID = @0", id);
        return result.Read() ? IdentityFrom(result) : null;
    }

    private static Identity IdentityFrom(QueryResult result) => new(
        result.Get<int>("ID"), result.Get<string>("Username"), result.Get<string>("Usergroup") ?? "",
        result.Get<string>("LastAccessed") ?? "", result.Get<string>("UUID") ?? "", result.Get<string>("KnownIPs") ?? "");

    private static HashSet<string> Ips(string raw)
    {
        try { return new(JsonConvert.DeserializeObject<List<string>>(raw)?.Where(s => !string.IsNullOrEmpty(s)) ?? [], StringComparer.Ordinal); }
        catch (JsonException) { return []; }
    }

    private static bool Linked(Identity a, Identity b) => b != null &&
        ((!string.IsNullOrEmpty(a.Uuid) && a.Uuid == b.Uuid) || Ips(a.KnownIps).Overlaps(Ips(b.KnownIps)));

    // An account is in a non-singleton transitive group iff it has at least one
    // direct neighbour. Find a witness on an HTTP-owned connection, not a game tick.
    internal static Prepared Prepare(IReadOnlyDictionary<string, string> parameters, IDbConnection db)
    {
        var username = parameters.GetValueOrDefault("username", "");
        if (string.IsNullOrWhiteSpace(username) || !int.TryParse(parameters.GetValueOrDefault("days"), out var days) || days < 1 || days > 36500 ||
            !int.TryParse(parameters.GetValueOrDefault("id"), out var id))
            return new(null, 0, 0, new RestObject("400") { { "error", "账号、ID 或未登录天数无效" } });
        var account = ReadIdentity(db, id);
        if (account == null || account.Username != username)
            return new(null, 0, days, Changed());
        using var users = db.QueryReader("SELECT ID, Username, Usergroup, LastAccessed, UUID, KnownIPs FROM " + TsWeb.Identity.DimensionAccountDirectory.Users + " WHERE ID <> @0", id);
        while (users.Read())
        {
            var peer = IdentityFrom(users);
            if (!string.IsNullOrEmpty(peer.Username) && Linked(account, peer)) return new(account, peer.Id, days);
        }
        return new(null, 0, days, Changed());
    }

    private static object Changed() => new RestObject("409") { { "error", "复检未通过：账号、关联关系或活跃状态已变化，请重新扫描" } };

    private static bool LowMinutes(IDbConnection db, string username)
    {
        // uid is indexed by online-stats. Exact matching also handles MySQL
        // collations which may return differently-cased names for the same query.
        using var history = db.QueryReader("SELECT uid, date, daily_min FROM player_daily_stat WHERE uid = @0", username);
        long total = 0;
        while (history.Read())
        {
            if (history.Get<string>("uid") != username) continue;
            int daily = history.Get<int>("daily_min");
            if (daily <= 0 || !DateTime.TryParseExact(history.Get<string>("date"), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var date) || date > DateTime.Today) continue;
            total += daily;
            if (total > AccountAttributes.AltMaxMinutes) return false;
        }
        return true;
    }

    // Only the account row is removed. No character, bans or binding deletion APIs are called.
    internal static object Delete(Prepared prepared)
    {
        if (TsWeb.Identity.DimensionAccountDirectory.Managed) return new RestObject("409") { { "error", "中心托管账号不能从本服清理。" } };
        if (prepared.Error != null) return prepared.Error;
        var id = prepared.Account.Id;
        var username = prepared.Account.Username;
        var row = ReadIdentity(TShock.DB, id);
        if (row == null || row.Username != username || !Linked(row, ReadIdentity(TShock.DB, prepared.PeerId))) return Changed();
        var lastAccess = AccountAttributes.ParseTime(row.LastAccess);
        var gap = lastAccess == DateTime.MinValue ? -1 : (DateTime.Today - lastAccess.Date).TotalDays;
        var group = row.Group.ToLowerInvariant();
        if (gap < prepared.Days || group.Contains("admin") || group.Contains("owner") ||
            TShock.Players.Any(p => p?.Active == true && p.Account?.ID == id))
            return Changed();
        if (!LowMinutes(TShock.DB, username)) return Changed();
        // Local QQ projection is an additional guard; the host checks its authoritative ledger too.
        var projection = Path.Combine(TShock.SavePath, "qqbind-snapshot.json");
        if (File.Exists(projection))
        {
            var records = JObject.Parse(File.ReadAllText(projection))["records"] as JObject
                ?? throw new InvalidDataException("QQ 绑定快照不完整，停止清理");
            if (records.Properties().Any(p => string.Equals(p.Name, username, StringComparison.OrdinalIgnoreCase) && !string.IsNullOrEmpty((string)p.Value["qq"])))
                return new RestObject("409") { { "error", "已绑定 QQ（保护）" } };
        }
        var account = TShock.UserAccounts.GetUserAccountByID(id);
        if (account == null || account.Name != username)
            return new RestObject("409") { { "error", "账号已变化，请重新扫描" } };
        TShock.UserAccounts.RemoveUserAccount(account);
        var absent = TShock.UserAccounts.GetUserAccountByID(id) == null;
        return new RestObject { { "deleted", absent }, { "username", username }, { "id", id } };
    }
}
