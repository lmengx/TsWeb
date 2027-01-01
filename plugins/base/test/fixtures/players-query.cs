using System.Data;
using Microsoft.Data.Sqlite;
using Newtonsoft.Json.Linq;
using Rests;
using TShockAPI;
using TShockAPI.DB;
using TsWebBase;

class Program
{
    static void Check(bool value, string message) { if (!value) throw new Exception(message); }
    static JObject Query(params (string key, string value)[] values) => JObject.FromObject(PlayerList.Query(new() { Values = values.ToDictionary(v => v.key, v => v.value) }));
    static void Main()
    {
        using var connection = new SqliteConnection("Data Source=:memory:");
        connection.Open(); TShock.DB = connection;
        void Exec(string sql, params object[] values) { using var r = connection.QueryReader(sql, values); while (r.Read()) { } }
        Exec("CREATE TABLE Users(ID INTEGER PRIMARY KEY, Username TEXT, Usergroup TEXT, Registered TEXT, LastAccessed TEXT, UUID TEXT, KnownIPs TEXT)");
        Exec("CREATE TABLE tsCharacter(Account INTEGER)");
        for (int id = 1; id <= 140; id++)
            Exec("INSERT INTO Users VALUES(@0,@1,'default','','','','')", id, id switch { 130 => "MixedCase", 131 => "O'Brien", 132 => "玩家", 133 => "mixedcase", _ => "Offline" + id });
        Exec("INSERT INTO tsCharacter VALUES(130),(132)");
        var online = new TSPlayer { Account = new() { ID = 130, Name = "MixedCase" } };
        TShock.Players = [online, online, new() { Active = false, Account = new() { ID = 1 } }, new() { IsLoggedIn = false, Account = new() { ID = 2 } }];
        var page = Query(("page", "1"), ("pageSize", "20"));
        Check((int)page["total"]! == 140 && (int)page["onlineCount"]! == 1, "total and unique online accounts");
        Check((int)page["users"]![0]!["ID"]! == 130 && (bool)page["users"]![0]!["IsOnline"]!, "mixed-case online account must precede low IDs before LIMIT");
        Check((int)page["users"]![1]!["ID"]! == 1, "offline accounts remain ordered by ID");
        var only = Query(("onlineOnly", "true"));
        Check((int)only["total"]! == 1 && ((JArray)only["users"]!).Count == 1, "online-only is an exact account ID filter");
        var both = Query(("onlineOnly", "true"), ("hasCharacter", "true"));
        Check((int)both["total"]! == 1 && (bool)both["users"]![0]!["HasCharacter"]!, "online and SSC intersection");
        var qq = Query(("accountNames", "[\"mixedcase\",\"O'Brien\"]"), ("pageSize", "2"));
        Check((int)qq["total"]! == 3 && (bool)qq["accountNamesFiltered"]!, "bound names filtered before total and pagination");
        Check((int)qq["users"]![0]!["ID"]! == 130 && (int)qq["users"]![1]!["ID"]! == 131, "QQ filter preserves online priority and quotes");
        var qqNext = Query(("accountNames", "[\"mixedcase\",\"O'Brien\"]"), ("page", "2"), ("pageSize", "2"));
        Check((int)qqNext["users"]![0]!["ID"]! == 133 && !(bool)qqNext["users"]![0]!["IsOnline"]!, "a different account with a case-only name is not marked online");
        Check((int)Query(("accountNames", "[\"玩家\"]"), ("keyword", "玩家"), ("hasCharacter", "true"))["total"]! == 1, "Unicode names and keyword/SSC intersection");
        Check((int)Query(("accountNames", "[]"))["total"]! == 0, "empty QQ bindings never select all accounts");
        Check((int)Query(("accountNames", "[\"x') OR 1=1 --\"]"))["total"]! == 0, "account names are SQL parameters");
        Check((string)Query(("accountNames", "[null]"))["status"]! == "400", "invalid name types rejected");
        Check((string)Query(("accountNames", "not-json"))["status"]! == "400", "invalid JSON rejected");
        Check((string)Query(("accountNames", JArray.FromObject(Enumerable.Repeat("a", 101)).ToString()))["status"]! == "400", "oversized name batches rejected");
        TShock.Players = [];
        var empty = Query(("onlineOnly", "true"));
        Check((int)empty["total"]! == 0 && ((JArray)empty["users"]!).Count == 0, "zero online means zero results, not all accounts");
        Check((int)Query()["total"]! == 140, "database remains intact");
        Exec("CREATE TABLE CenterUsers(ID INTEGER PRIMARY KEY, Username TEXT, Usergroup TEXT, Registered TEXT, LastAccessed TEXT, UUID TEXT, KnownIPs TEXT)");
        Exec("INSERT INTO CenterUsers VALUES(87,'中心玩家','member','2020-01-01','','','[\"127.0.0.1\"]')");
        Exec("CREATE TABLE DimensionCharacterStats(Account INTEGER PRIMARY KEY, deathsPVE INTEGER, questsCompleted INTEGER)");
        Exec("INSERT INTO DimensionCharacterStats VALUES(87,3,4)");
        using (TsWeb.Identity.DimensionAccountDirectory.Publish(field => field switch { "managed" => "1", "shared" => "1", "users" => "(SELECT * FROM CenterUsers)", _ => "" }))
        {
            var center = Query(("hasCharacter", "true"));
            Check((int)center["total"]! == 1 && (int)center["users"]![0]!["ID"]! == 87, "managed lists use stable local IDs without needing Users credentials");
            Check((bool)center["users"]![0]!["HasCharacter"]!, "shared character presence ignores stale local tsCharacter");
            Check(!(bool)center["users"]![0]!["DevicesAvailable"]!, "legacy bridge does not report a known empty list");
            Exec("INSERT INTO CenterUsers VALUES(88,'第二个账号','member','','','','[]')");
            using var devices = TsWeb.Identity.DimensionDevices.Publish(ids => new()
            {
                [87] = ("中心玩家", ["uuid-1", "uuid-2"]),
                [88] = ("第二个账号", ["uuid-2"])
            });
            var row = Query()["users"]![0]!;
            Check((string)row["UUID"]! == "uuid-2" && row["UUIDs"]!.Count() == 2, "managed device list");
            var single = JObject.FromObject(DuplicateIpQuery.Single(new() { Values = new() { ["username"] = "中心玩家" } }));
            Check((int)single["count"]! == 1 && (int)single["duplicates"]![0]!["ID"]! == 88, "second UUID alone links accounts");
            var all = JObject.FromObject(DuplicateIpQuery.All(new()));
            Check(all["duplicateips"]![0]!["accounts"]!.Count() == 2, "bulk device-only links");
        }
        Exec("UPDATE Users SET UUID='native' WHERE ID=1");
        Check((string)Query()["users"]![0]!["UUID"]! == "native", "local UUID restored on unload");
        Check((int)Query()["total"]! == 140, "provider unload restores native Users queries");
        Console.WriteLine("PlayerList SQL checks passed");
    }
}
namespace Rests {
    public class RestObject : Dictionary<string, object> { public RestObject(string status = "200") { this["status"] = status; } }
    public class RestRequestArgs { public Dictionary<string, string> Values = new(); }
}
namespace TShockAPI {
    public class Account { public int ID; public string Name = ""; }
    public class TSPlayer { public bool Active = true, IsLoggedIn = true; public Account? Account; }
    public class Logger { public void ConsoleError(string message) => Console.Error.WriteLine(message); }
    public static class TShock { public static IDbConnection DB = null!; public static TSPlayer[] Players = []; public static Logger Log = new(); }
}
namespace TShockAPI.DB {
    public sealed class Reader(IDbCommand command, IDataReader reader) : IDisposable {
        public bool Read() => reader.Read();
        public T Get<T>(string key) => (T)Convert.ChangeType(reader[key], typeof(T));
        public void Dispose() { reader.Dispose(); command.Dispose(); }
    }
    public static class Queries {
        public static Reader QueryReader(this IDbConnection connection, string sql, params object[] values) {
            var cmd = connection.CreateCommand(); cmd.CommandText = sql;
            for (int i = 0; i < values.Length; i++) { var p = cmd.CreateParameter(); p.ParameterName = "@" + i; p.Value = values[i]; cmd.Parameters.Add(p); }
            return new Reader(cmd, cmd.ExecuteReader());
        }
    }
}
namespace TsWebBase {
    public static class BasePlugin { public static string? Param(RestRequestArgs args, string name) => args.Values.GetValueOrDefault(name); }
    public static class UserAccountHelper {
        public static Account? FindUserAccountByName(string name) {
            using var reader = TShock.DB.QueryReader("SELECT ID, Username FROM Users WHERE LOWER(Username)=LOWER(@0) ORDER BY ID LIMIT 1", name);
            return reader.Read() ? new() { ID = reader.Get<int>("ID"), Name = reader.Get<string>("Username") } : null;
        }
    }
}
