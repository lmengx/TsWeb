using System.Collections.Specialized;
using System.Text.Json;
using Microsoft.Data.Sqlite;
using TShockAPI;
using TShockData;

internal static class Checks
{
    static void Check(bool condition, string message) { if (!condition) throw new Exception(message); }
    static JsonElement Query(params (string key, string value)[] filters)
    {
        var args = new Rests.RestRequestArgs();
        foreach (var (key, value) in filters) args.Parameters[key] = value;
        return JsonSerializer.SerializeToElement(AntiCheatLog.GetLogsApi(args));
    }
    static long Count(params (string key, string value)[] filters) => Query(filters).GetProperty("total").GetInt64();
    static void Main(string[] args)
    {
        TShock.SavePath = args[0];
        AntiCheatLog.EnsureTable();
        using var db = new SqliteConnection($"Data Source={Path.Combine(args[0], "AntiCheatLog.sqlite")};Pooling=false");
        db.Open();
        void Insert(string name, int id, string category, int count, string time = "2026-10-16 12:00:00", string method = "log")
        {
            for (int i = 0; i < count; i++)
            {
                using var cmd = db.CreateCommand();
                cmd.CommandText = "INSERT INTO CheatLog(Time,PlayerName,PlayerId,Category,Method,Detail) VALUES(@t,@n,@id,@c,@m,'details')";
                cmd.Parameters.AddWithValue("@t", time); cmd.Parameters.AddWithValue("@n", name);
                cmd.Parameters.AddWithValue("@id", id); cmd.Parameters.AddWithValue("@c", category); cmd.Parameters.AddWithValue("@m", method);
                cmd.ExecuteNonQuery();
            }
        }
        Insert("A", 1, "item-balance", 10); Insert("B", 2, "proj", 6, method: "ban");
        Insert("C", 3, "item", 4); Insert("D", 4, "particle", 3);
        Insert("E", 5, "future-category", 2); Insert("F", 6, "item", 1);
        Insert("A long", 7, "proj", 1); Insert("quote'\"玩家", 8, "item", 1);
        Insert("", 0, "item", 1); Insert("old", 9, "item", 1, "2026-10-15 23:59:59");
        var first = Query(("pageSize", "1"));
        Check(first.GetProperty("total").GetInt64() == 30 && first.GetProperty("rows").GetArrayLength() == 1, "server pagination");
        var players = first.GetProperty("facets").GetProperty("players");
        Check(players.GetArrayLength() == 5 && players[0].GetProperty("value").GetString() == "A" && players[0].GetProperty("count").GetInt64() == 10, "top five counts must use all pages");
        Check(players[4].GetProperty("value").GetString() == "E", "players sorted descending");
        var categories = first.GetProperty("facets").GetProperty("categories");
        Check(categories.GetArrayLength() == 5 && categories[0].GetProperty("value").GetString() == "item-balance", "all categories including unknown types");
        Check(Count(("players", "[\"A\"]")) == 10, "tag player match must be exact");
        Check(Count(("players", "[\"A\",\"B\"]")) == 16, "same dimension is OR");
        Check(Count(("players", "[\"A\",\"B\"]"), ("playerMode", "exclude")) == 14, "exclude selected names");
        Check(Count(("players", "[]"), ("playerMode", "include")) == 30, "empty selection means all");
        Check(Count(("players", "[\"A\",\"B\"]"), ("categories", "[\"proj\"]")) == 6, "cross dimensions are AND");
        Check(Count(("categories", "[\"proj\",\"item\"]"), ("categoryMode", "exclude")) == 15, "category inversion");
        Check(Count(("players", JsonSerializer.Serialize(new[] { "quote'\"玩家" }))) == 1, "quoted names remain data");
        Check(Count(("players", "[\"\"]")) == 1, "unnamed player can be selected");
        Check(Count(("players", "[\"' OR 1=1 --\"]")) == 0, "SQL injection rejected by parameterization");
        var focused = Query(("players", "[\"A\"]"), ("categories", "[\"item-balance\"]"));
        Check(focused.GetProperty("facets").GetProperty("players")[0].GetProperty("count").GetInt64() == 10, "player counts ignore own tags");
        Check(focused.GetProperty("facets").GetProperty("categories").GetArrayLength() == 1, "type counts respect player tags");
        Check(Query(("players", "[\"missing\"]")).GetProperty("facets").GetProperty("players").GetArrayLength() == 5, "empty results still allow player recovery");
        Check(Count(("timeFrom", "2026-10-16 00:00:00"), ("timeTo", "2026-10-16 23:59:59")) == 29, "inclusive date bounds");
        Check(Count(("timeFrom", "2026-10-15 23:59:59"), ("timeTo", "2026-10-15 23:59:59")) == 1, "exact second bounds");
        Check(Count(("q", "details"), ("method", "ban")) == 6, "legacy search and method combine");
        Check(Query(("timeFrom", "bad")).GetProperty("status").GetInt32() == 400, "invalid date explicit error");
        Check(Query(("timeFrom", "2026-10-17 00:00:00"), ("timeTo", "2026-10-16 23:59:59")).GetProperty("status").GetInt32() == 400, "reversed dates explicit error");
        Check(Query(("players", "{}")).GetProperty("status").GetInt32() == 400, "invalid tag payload explicit error");
        Check(Query(("players", "[\"A\"]"), ("playerMode", "bad")).GetProperty("status").GetInt32() == 400, "invalid selection mode explicit error");

        TShock.UserAccounts.Accounts.AddRange([
            new() { ID = 1, Name = "A", UUID = "u1" }, new() { ID = 2, Name = "B", UUID = "u2" },
            new() { ID = 3, Name = "C", UUID = "u3" }, new() { ID = 4, Name = "D", UUID = "u4" }
        ]);
        var now = DateTime.UtcNow;
        TShock.Bans.Bans[1] = new() { Identifier = "acc:A", BanDateTime = now.AddDays(-1), ExpirationDateTime = now.AddDays(1) };
        TShock.Bans.Bans[2] = new() { Identifier = "uuid:u2", BanDateTime = now.AddDays(-1), ExpirationDateTime = now.AddDays(1) };
        TShock.Bans.Bans[3] = new() { Identifier = "acc:C", BanDateTime = now.AddDays(-2), ExpirationDateTime = now.AddDays(-1) };
        TShock.Bans.Bans[4] = new() { Identifier = "acc:D", BanDateTime = now.AddDays(1), ExpirationDateTime = now.AddDays(2) };
        TShock.Bans.Bans[5] = new() { Identifier = "ip:shared", BanDateTime = now.AddDays(-1), ExpirationDateTime = now.AddDays(1) };
        Check(Count() == 30, "banned filter defaults off");
        Check(Count(("hideBanned", "true")) == 14, "active account and UUID bans only; expired, future and shared IP bans excluded");
        Check(Query(("hideBanned", "true")).GetProperty("facets").GetProperty("players")[0].GetProperty("value").GetString() == "C", "ban filter affects rankings and counts");
        TShock.Bans.Bans.Clear();
        Check(Count(("hideBanned", "true")) == 30, "unban takes effect on refresh; historical ban method does not hide player");
        Terraria.Main.worldID = 42;
        AntiCheatLog.Record("snapshot", 0, "auto-build", "log", "queued", worldId: "7");
        AntiCheatLog.Record("current", 0, "map-reveal", "drop", "sync");
        using var worlds = db.CreateCommand();
        worlds.CommandText = "SELECT WorldId FROM CheatLog WHERE PlayerName=@name";
        worlds.Parameters.AddWithValue("@name", "snapshot");
        Check((string?)worlds.ExecuteScalar() == "7", "explicit world snapshot persisted");
        worlds.Parameters["@name"].Value = "current";
        Check((string?)worlds.ExecuteScalar() == "42", "existing callers default to current world");
        Console.WriteLine("log filter checks passed");
    }
}
namespace Rests { public class RestRequestArgs { public NameValueCollection Parameters = new(); } }
namespace Terraria { public static class Main { public static int worldID = 1; } }
namespace TShockAPI
{
    public class Ban { public string Identifier = ""; public DateTime BanDateTime, ExpirationDateTime; }
    public class BanManager { public Dictionary<int, Ban> Bans = new(); }
    public class Account { public int ID; public string Name = "", UUID = ""; }
    public class AccountManager { public List<Account> Accounts = new(); public List<Account> GetUserAccounts() => Accounts; }
    public class Logger { public void ConsoleInfo(string s) { } public void ConsoleError(string s) => throw new Exception(s); }
    public static class TShock { public static string SavePath = ""; public static Logger Log = new(); public static BanManager Bans = new(); public static AccountManager UserAccounts = new(); }
}
