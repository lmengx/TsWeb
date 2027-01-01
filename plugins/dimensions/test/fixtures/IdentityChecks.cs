using System.Data;
using System.Runtime.CompilerServices;
using Microsoft.Data.Sqlite;
using Newtonsoft.Json.Linq;
using TsWebDimensions;
using TShockAPI;
using TShockAPI.DB;

internal static class Program
{
    private static void Check(bool ok, string message) { if (!ok) throw new Exception(message); }
    private static JObject Account(string id, string name, int? localId = null) => new() { ["id"] = id, ["name"] = name, ["group"] = "member", ["localId"] = localId, ["registeredAt"] = 1000, ["lastAccessedAt"] = 2000, ["knownIPs"] = new JArray("127.0.0.1") };
    private static void Main()
    {
        using var db = new SqliteConnection("Data Source=:memory:"); db.Open(); TShock.DB = db;
        db.Query("CREATE TABLE Users(ID INTEGER PRIMARY KEY AUTOINCREMENT,Username TEXT UNIQUE,Password TEXT,UUID TEXT,Usergroup TEXT,Registered TEXT,LastAccessed TEXT,KnownIPs TEXT)");
        db.Query("INSERT INTO Users VALUES(12,'历史玩家','old-hash','old-device','member','','','[]')");
        db.Query("INSERT INTO Users VALUES(100,'已删除的历史玩家','','','member','','','[]')"); db.Query("DELETE FROM Users WHERE ID=100");
        using (var identities = new DimensionIdentities(() => true))
        using (TsWeb.Identity.DimensionAccountDirectory.Publish(field => field switch { "managed" => "1", "shared" => "1", "users" => DimensionIdentities.Source, _ => "" }))
        {
            var account = Account("center-a", "历史玩家", 12);
            Check(identities.Upsert(account, false).LocalId == 12, "inherits the historical ID");
            Check(TShock.UserAccounts.GetUserAccountByName("历史玩家")?.ID == 12, "native name lookup uses the identity adapter");
            Check(TShock.UserAccounts.GetUserAccountByID(12)?.Name == "历史玩家", "offline House author ID resolves without a player session");
            Check(identities.LocalCredential("历史玩家")?.Password == "old-hash", "backup-off does not rewrite legacy Users credentials");
            account["name"] = "更名玩家"; identities.Upsert(account, false);
            Check(TShock.UserAccounts.GetUserAccountByName("历史玩家") == null, "old native Users name cannot bypass central rename");
            Check(TShock.UserAccounts.GetUserAccountByName("更名玩家")?.ID == 12, "rename keeps House ownership ID");
            Check(TShock.UserAccounts.GetUserAccountByID(12)?.Name == "更名玩家", "offline House name follows rename");
            Check(identities.Upsert(Account("center-b", "新玩家"), false).LocalId == 101, "deleted legacy high IDs are not reused");
            Check(identities.LocalCredential("新玩家") == null, "backup-off creates no credential row");
            try { TShock.UserAccounts.SetUserGroup(new() { ID = 12 }, "admin"); throw new Exception("native group mutation was allowed"); } catch (UserAccountManagerException) { }
            account["passwordHash"] = "center-hash"; account["uuids"] = new JArray("center-device"); identities.Upsert(account, true);
            var local = identities.LocalCredential("更名玩家"); Check(local?.ID == 12 && local.Password == "center-hash" && local.UUID == "center-device", "backup updates credentials in place");
            using (var r = db.QueryReader("SELECT * FROM " + TsWeb.Identity.DimensionAccountDirectory.Users + " WHERE ID=12")) { Check(r.Read() && r.Get<string>("Password") == "" && r.Get<string>("UUID") == "" && r.Get<string>("KnownIPs").Contains("127.0.0.1"), "SQL directory exposes metadata but never credentials"); }
            identities.UpdateCharacterStats(new JArray(new JObject { ["accountId"] = "center-a", ["deathsPVE"] = 3, ["questsCompleted"] = 8 }));
            using (var r = db.QueryReader("SELECT Account FROM DimensionCharacterStats")) Check(r.Read() && r.Get<int>("Account") == 12, "shared archive statistics use the local account ID");
            try { identities.Upsert(Account("center-c", "冲突玩家", 12), false); throw new Exception("conflicting local ID accepted"); } catch (InvalidDataException) { }
        }
        Check(TShock.UserAccounts.GetUserAccountByName("更名玩家")?.Password == "center-hash", "disposing the adapter restores native lookups");
        using (var restored = new DimensionIdentities(() => true))
        {
            Check(restored.ById(12)?.Name == "更名玩家", "identity survives plugin reload");
            Check(restored.Upsert(Account("center-d", "另一个玩家"), false).LocalId == 102, "reload preserves the reserved-ID high-water mark");
            var names = new[] { "QAQ", "qaq", "?", "？", "我是萌新³", "我是萌新3", "é", "e\u0301" };
            for (var i = 0; i < names.Length; i++)
                db.Query("INSERT INTO Users (ID,Username,Password,UUID,Usergroup) VALUES (@0,@1,@2,@3,'member')", 201 + i, names[i], "hash-" + i, "uuid-" + i);
            for (var i = 0; i < names.Length; i++)
            {
                var value = Account("variant-" + i, names[i], i % 2 == 0 ? 201 + i : null);
                Check(restored.Upsert(value, false).LocalId == 201 + i, "original name inherits only its exact historical ID: " + names[i]);
                Check(TShock.UserAccounts.GetUserAccountByName(names[i])?.ID == 201 + i, "native lookup separates original names: " + names[i]);
                Check(TShock.UserAccounts.GetUserAccountID(names[i]) == 201 + i, "native ID lookup separates original names: " + names[i]);
                Check(restored.LocalCredential(names[i])?.Password == "hash-" + i, "direct credentials belong to the exact name: " + names[i]);
            }
            Check(restored.ByName("Qaq") == null && restored.LocalCredential("Qaq") == null, "unknown casing cannot borrow an existing identity or password");
            try { restored.Upsert(Account("wrong-mapping", "Qaq", 201), false); throw new Exception("case-variant inherited another original ID"); } catch (InvalidDataException) { }
            var renamed = Account("variant-0", "Qaq", 201); restored.Upsert(renamed, false);
            Check(restored.ByName("QAQ") == null && restored.ByName("Qaq")?.ID == 201 && restored.ByName("qaq")?.ID == 202, "case-only rename preserves each account ID");
        }
        using (var restored = new DimensionIdentities(() => true))
            Check(restored.ByName("Qaq")?.ID == 201 && restored.ByName("qaq")?.ID == 202, "case variants persist through plugin reload");
        CheckCollatedLookup();
        Console.WriteLine("Dimension identity checks passed");
    }
    private static void CheckCollatedLookup()
    {
        using var db = new SqliteConnection("Data Source=:memory:"); db.Open(); TShock.DB = db;
        db.Query("CREATE TABLE Users(ID INTEGER PRIMARY KEY AUTOINCREMENT,Username TEXT COLLATE NOCASE,Password TEXT,UUID TEXT,Usergroup TEXT,Registered TEXT,LastAccessed TEXT,KnownIPs TEXT)");
        db.Query("INSERT INTO Users VALUES(7,'QAQ','upper-password','upper-device','member','','','[]')");
        db.Query("INSERT INTO Users VALUES(9,'qaq','lower-password','lower-device','member','','','[]')");
        using var identities = new DimensionIdentities(() => true);
        Check(identities.Upsert(Account("upper", "QAQ"), false).LocalId == 7, "collation candidate filtering preserves uppercase local ID");
        Check(identities.Upsert(Account("lower", "qaq"), false).LocalId == 9, "collation candidate filtering preserves lowercase local ID");
        Check(identities.LocalCredential("QAQ")?.Password == "upper-password", "case-insensitive database cannot swap uppercase password");
        Check(identities.LocalCredential("qaq")?.Password == "lower-password", "case-insensitive database cannot swap lowercase password");
        Check(identities.Upsert(Account("mixed", "Qaq"), false).LocalId == 10, "unmatched original casing allocates a new ID even under NOCASE collation");
        Check(identities.LocalCredential("Qaq") == null, "unmatched original casing has no direct credential backup");
    }
}

namespace TShockAPI
{
    public static class TShock { public static IDbConnection DB = null!; public static UserAccountManager UserAccounts = new(); }
}
namespace TShockAPI.DB
{
    public class UserAccount { public int ID { get; set; } public string Name { get; set; } = ""; public string Password { get; set; } = ""; public string UUID { get; set; } = ""; public string Group { get; set; } = ""; public string Registered { get; set; } = ""; public string LastAccessed { get; set; } = ""; public string KnownIps { get; set; } = "[]"; }
    public class UserAccountManagerException(string message) : Exception(message);
    public class UserAccountManager
    {
        [MethodImpl(MethodImplOptions.NoInlining)] public UserAccount? GetUserAccountByName(string name) => GetUserAccounts().FirstOrDefault(a => a.Name == name);
        [MethodImpl(MethodImplOptions.NoInlining)] public UserAccount? GetUserAccountByID(int id) => GetUserAccounts().FirstOrDefault(a => a.ID == id);
        [MethodImpl(MethodImplOptions.NoInlining)] public int GetUserAccountID(string name) => GetUserAccountByName(name)?.ID ?? -1;
        [MethodImpl(MethodImplOptions.NoInlining)] public UserAccount? GetUserAccount(UserAccount a) => a.ID > 0 ? GetUserAccountByID(a.ID) : GetUserAccountByName(a.Name);
        [MethodImpl(MethodImplOptions.NoInlining)] public List<UserAccount> GetUserAccounts()
        {
            var result = new List<UserAccount>(); using var r = TShock.DB.QueryReader("SELECT * FROM Users");
            while (r.Read()) result.Add(new() { ID = r.Get<int>("ID"), Name = r.Get<string>("Username"), Password = r.Get<string>("Password"), UUID = r.Get<string>("UUID"), Group = r.Get<string>("Usergroup") }); return result;
        }
        [MethodImpl(MethodImplOptions.NoInlining)] public List<UserAccount> GetUserAccountsByName(string name, bool anywhere) => GetUserAccounts().Where(a => a.Name.Contains(name)).ToList();
        [MethodImpl(MethodImplOptions.NoInlining)] public void UpdateLogin(UserAccount a) { TShock.DB.Query("UPDATE Users SET LastAccessed='' WHERE ID=@0", a.ID); }
        [MethodImpl(MethodImplOptions.NoInlining)] public void AddUserAccount(UserAccount a) { TShock.DB.Query("INSERT INTO Users (Username) VALUES (@0)", a.Name); }
        [MethodImpl(MethodImplOptions.NoInlining)] public void RemoveUserAccount(UserAccount a) { TShock.DB.Query("DELETE FROM Users WHERE ID=@0", a.ID); }
        [MethodImpl(MethodImplOptions.NoInlining)] public void SetUserAccountPassword(UserAccount a, string value) { TShock.DB.Query("UPDATE Users SET Password=@0 WHERE ID=@1", value, a.ID); }
        [MethodImpl(MethodImplOptions.NoInlining)] public void SetUserAccountUUID(UserAccount a, string value) { TShock.DB.Query("UPDATE Users SET UUID=@0 WHERE ID=@1", value, a.ID); }
        [MethodImpl(MethodImplOptions.NoInlining)] public void SetUserGroup(UserAccount a, string value) { TShock.DB.Query("UPDATE Users SET Usergroup=@0 WHERE ID=@1", value, a.ID); }
    }
    public sealed class Reader(IDbCommand command, IDataReader reader) : IDisposable
    {
        public bool Read() => reader.Read(); public T Get<T>(string key) => (T)Convert.ChangeType(reader[key], typeof(T));
        public void Dispose() { reader.Dispose(); command.Dispose(); }
    }
    public static class Queries
    {
        private static IDbCommand Command(IDbConnection db, string sql, object[] values) { var cmd = db.CreateCommand(); cmd.CommandText = sql; for (var i = 0; i < values.Length; i++) { var p = cmd.CreateParameter(); p.ParameterName = "@" + i; p.Value = values[i]; cmd.Parameters.Add(p); } return cmd; }
        public static Reader QueryReader(this IDbConnection db, string sql, params object[] values) { var cmd = Command(db, sql, values); return new Reader(cmd, cmd.ExecuteReader()); }
        public static int Query(this IDbConnection db, string sql, params object[] values) { using var cmd = Command(db, sql, values); return cmd.ExecuteNonQuery(); }
    }
}
