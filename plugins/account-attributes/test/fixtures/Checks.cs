using System.Data;
using System.Collections.Specialized;
using Newtonsoft.Json;
using Rests;
using TsWebAccountAttributes;
using TShockAPI;

static class Checks
{
    static void Expect(bool ok, string message) { if (!ok) throw new Exception(message); }
    static Dictionary<string, object> User(int id, string name, string uuid = "", string ips = "[]", string last = null, string group = "default") => new() {
        ["ID"] = id, ["Username"] = name, ["UUID"] = uuid, ["KnownIPs"] = ips, ["Registered"] = DateTime.Today.AddDays(-10).ToString("s"), ["LastAccessed"] = last ?? DateTime.Today.ToString("s"), ["Usergroup"] = group,
    };
    static void Daily(string user, int ago, int minutes) => FakeDb.Days.Add(new() { ["uid"] = user, ["date"] = DateTime.Today.AddDays(-ago).ToString("yyyy-MM-dd"), ["daily_min"] = minutes });
    public static void Main()
    {
        FakeDb.Users.AddRange(new[] {
            User(1, "　A　", "u1", "[\"ip1\"]", DateTime.Today.AddDays(-60).ToString("s")),
            User(2, "B", "u1", "[\"ip2\"]"), User(3, "C", "u2", "[\"ip2\"]"), User(4, "D"),
            User(5, "Dormant", last: DateTime.Today.AddDays(-35).ToString("s")), User(6, "Sustained"),
            User(7, "Return"), User(8, "Unknown", last: ""), User(9, "Alice"), User(10, "alice"),
        });
        Daily("　A　", 60, 30); Daily("B", 1, 31); Daily("Dormant", 40, 601);
        for (int ago = 7; ago <= 13; ago++) Daily("Sustained", ago, 5);
        Daily("Sustained", 14, 100); Daily("Sustained", 7, 2); Daily("Sustained", 0, 0); Daily("Sustained", -1, 9999);
        FakeDb.Days.Add(new() { ["uid"] = "Sustained", ["date"] = "invalid", ["daily_min"] = 9999 });
        Daily("Return", 20, 601); Daily("Return", 0, 2); Daily("Unknown", 40, 601); Daily("Alice", 1, 100); Daily("alice", 1, 5);
        var rows = AccountAttributes.ComputeAllAccounts().ToDictionary(a => a.Username);
        Expect(rows["　A　"].RelGroupSize == 3 && rows["C"].RelGroupSize == 3, "UUID + historical IP must link transitively");
        Expect(rows["　A　"].Attributes.Contains("alt") && !rows["B"].Attributes.Contains("alt"), "30-minute inclusive boundary");
        Expect(rows["C"].Attributes.Contains("high_risk_group"), "three-account group risk tag");
        Expect(rows["D"].PrimaryAttribute == "guest", "unlinked zero-minute guest");
        Expect(rows["Dormant"].Attributes.Contains("dormant") && rows["Dormant"].PrimaryAttribute == "churn", "retain legacy overlapping tags and primary priority");
        Expect(rows["Sustained"].ActiveDays14 == 7 && rows["Sustained"].ActiveDays7 == 0 && rows["Sustained"].Recent14dMinutes == 37 && rows["Sustained"].TotalMinutes == 137, "calendar windows, unique positive active days, future/invalid rows");
        Expect(rows["Sustained"].Attributes.Contains("sustained"), "seven active days");
        Expect(rows["Return"].Attributes.Contains("returning"), "returning after silent gap");
        Expect(!rows["Unknown"].Attributes.Contains("churn") && !rows["Unknown"].Attributes.Contains("dormant"), "unknown last login cannot imply inactivity");
        Expect(rows["Alice"].TotalMinutes == 100 && rows["alice"].TotalMinutes == 5, "exact case-sensitive username joins");
        LifecycleChecks.Run();
        SnapshotChecks.Run();
        var readers = new ReadDatabase(TShock.DB);
        using (var clone = new ReadDatabase(new CredentialConnection()).Open())
            Expect(clone is CredentialConnection c && c.HasCredential, "provider clones must retain credentials hidden by the public connection string");
        using (var db = readers.Open())
        {
            Expect(!ReferenceEquals(db, TShock.DB), "read connection must not share the game connection");
            FakeDb.QueriedConnections.Clear();
            var attributes = (RestObject)AccountAttributes.GetAttributes(new(), db);
            Expect(attributes["status"].ToString() == "200" && FakeDb.QueriedConnections.All(c => ReferenceEquals(c, db)), "statistics use only their independent connection");
        }
        var request = new Dictionary<string, string> { ["username"] = "　A　", ["id"] = "1", ["days"] = "30" };
        Purge.Prepared Prepare() { using var db = readers.Open(); return Purge.Prepare(request, db); }
        FakeDb.FullHistoryReads = 0;
        TShock.Players = [new() { Active = true, Account = new() { ID = 1 } }];
        Expect(((RestObject)Purge.Delete(Prepare()))["status"].ToString() == "409", "protect online accounts");
        TShock.Players = [];
        Directory.CreateDirectory(TShock.SavePath);
        File.WriteAllText(Path.Combine(TShock.SavePath, "qqbind-snapshot.json"), "{\"records\":{\"　A　\":{\"qq\":\"123\"}}}");
        Expect(((RestObject)Purge.Delete(Prepare()))["status"].ToString() == "409", "protect local QQ snapshot");
        File.Delete(Path.Combine(TShock.SavePath, "qqbind-snapshot.json"));
        var prepared = Prepare();
        FakeDb.Users.Single(u => (int)u["ID"] == prepared.PeerId)["UUID"] = "changed";
        Expect(((RestObject)Purge.Delete(prepared))["status"].ToString() == "409", "recheck that the live relation witness still exists");
        FakeDb.Users.Single(u => (int)u["ID"] == prepared.PeerId)["UUID"] = "u1";
        prepared = Prepare();
        Daily("　A　", 0, 1);
        Expect(((RestObject)Purge.Delete(prepared))["status"].ToString() == "409", "recheck current minutes after preparation");
        FakeDb.Days.RemoveAt(FakeDb.Days.Count - 1);
        prepared = Prepare();
        FakeDb.Users.Single(u => (int)u["ID"] == 1)["LastAccessed"] = DateTime.Today.ToString("s");
        Expect(((RestObject)Purge.Delete(prepared))["status"].ToString() == "409", "recheck current last access after preparation");
        FakeDb.Users.Single(u => (int)u["ID"] == 1)["LastAccessed"] = DateTime.Today.AddDays(-60).ToString("s");
        FakeDb.Users.Single(u => (int)u["ID"] == 1)["Usergroup"] = "superadmin";
        Expect(((RestObject)Purge.Delete(prepared))["status"].ToString() == "409", "recheck current management group after preparation");
        FakeDb.Users.Single(u => (int)u["ID"] == 1)["Usergroup"] = "default";
        var deleted = (RestObject)Purge.Delete(Prepare());
        Expect((bool)deleted["deleted"] && TShock.UserAccounts.Deletes == 1 && FakeDb.Users.All(r => (int)r["ID"] != 1), "delete only exact account row and verify absence");
        Expect(FakeDb.FullHistoryReads == 0, "purge must never scan the entire daily-history table");

        FakeDb.Users.Add(User(11, "last-peer", "u2", last: DateTime.Today.AddDays(-60).ToString("s")));
        request["id"] = "11"; request["username"] = "last-peer";
        prepared = Prepare();
        FakeDb.Users.RemoveAll(u => (int)u["ID"] == prepared.PeerId);
        Expect(((RestObject)Purge.Delete(prepared))["status"].ToString() == "409", "deleting a peer must not allow the last unlinked account to be deleted");
        FakeDb.ThrowHistory = true;
        var failed = (RestObject)AccountAttributes.GetAttributes(new());
        Expect(failed["status"].ToString() == "500" && failed.ContainsKey("error"), "missing history must fail visibly");
        FakeDb.ThrowHistory = false;
        FakeDb.Users.Clear(); FakeDb.Days.Clear(); FakeDb.FullHistoryReads = 0;
        FakeDb.Users.Add(User(1000, "anchor", "batch"));
        for (int i = 1001; i <= 1500; i++) FakeDb.Users.Add(User(i, "batch-" + i, "batch", last: DateTime.Today.AddDays(-60).ToString("s")));
        for (int i = 1001; i <= 1500; i++)
        {
            request["id"] = i.ToString(); request["username"] = "batch-" + i;
            var result = (RestObject)Purge.Delete(Prepare());
            Expect(result.TryGetValue("deleted", out var value) && (bool)value, "all eligible members of a 500-account batch must be handled");
        }
        Expect(FakeDb.FullHistoryReads == 0 && FakeDb.Users.Count == 1, "500 deletions must leave the last member and perform no full-history scans");
        Directory.Delete(TShock.SavePath, true);
        Console.WriteLine("PASS: rules, transitive linkage, dates, exact names, game-side purge protection and missing history");
    }
}

static class FakeDb
{
    public static List<Dictionary<string, object>> Users = new(), Days = new();
    public static bool ThrowHistory;
    public static int FullHistoryReads;
    public static List<IDbConnection> QueriedConnections = new();
}
namespace Rests
{
    public class RestObject : Dictionary<string, object> { public RestObject(string status = "200") { this["status"] = status; } }
    public class RestRequestArgs { public NameValueCollection Parameters = new(); public FixtureRequest Request = new(); }
}
namespace TShockAPI
{
    public static class TShock { public static Rests.Rest RestApi = new(); public static IDbConnection DB = new Connection(); public static Player[] Players = []; public static Accounts UserAccounts = new(); public static string SavePath = Path.Combine(Path.GetTempPath(), "account-attributes-csharp-" + Guid.NewGuid()); }
    public class Player { public bool Active; public Account Account; }
    public class Account { public int ID; public string Name; }
    public class Accounts {
        public int Deletes;
        public Account GetUserAccountByID(int id) { var row = FakeDb.Users.SingleOrDefault(u => (int)u["ID"] == id); return row == null ? null : new() { ID = id, Name = (string)row["Username"] }; }
        public void RemoveUserAccount(Account a) { Deletes++; FakeDb.Users.RemoveAll(u => (int)u["ID"] == a.ID); }
    }
    public class Connection : IDbConnection {
        public Connection() {}
        public virtual string ConnectionString { get; set; } public int ConnectionTimeout => 0; public string Database => "fixture"; public ConnectionState State { get; private set; } = ConnectionState.Closed;
        public void Open() { State = ConnectionState.Open; } public void Close() { State = ConnectionState.Closed; } public void Dispose() {} public void ChangeDatabase(string s) => throw new NotSupportedException();
        public IDbTransaction BeginTransaction() => throw new NotSupportedException(); public IDbTransaction BeginTransaction(IsolationLevel l) => throw new NotSupportedException(); public IDbCommand CreateCommand() => throw new NotSupportedException();
    }
    public sealed class CredentialConnection : Connection, ICloneable {
        public bool HasCredential = true;
        public override string ConnectionString { get => "Server=fixture;"; set => HasCredential = false; }
        public object Clone() => new CredentialConnection { HasCredential = HasCredential };
    }
}
namespace TShockAPI.DB
{
    public static class Extensions { public static QueryResult QueryReader(this IDbConnection db, string sql, params object[] args) {
        FakeDb.QueriedConnections.Add(db);
        if (sql.Contains("player_daily_stat") && FakeDb.ThrowHistory) throw new Exception("player_daily_stat unavailable");
        if (sql.Contains("FROM Users")) {
            var users = FakeDb.Users.AsEnumerable();
            if (sql.Contains("WHERE ID = @0")) users = users.Where(u => (int)u["ID"] == (int)args[0]);
            if (sql.Contains("WHERE ID <> @0")) users = users.Where(u => (int)u["ID"] != (int)args[0]);
            return new(users.ToList());
        }
        if (!sql.Contains("WHERE uid = @0")) FakeDb.FullHistoryReads++;
        var days = sql.Contains("WHERE uid = @0") ? FakeDb.Days.Where(d => string.Equals((string)d["uid"], (string)args[0], StringComparison.OrdinalIgnoreCase)).ToList() : FakeDb.Days;
        return new(days);
    } }
    public class QueryResult(List<Dictionary<string, object>> rows) : IDisposable {
        private int index = -1; public bool Read() => ++index < rows.Count;
        public T Get<T>(string name) => (T)rows[index][name]; public void Dispose() {}
    }
}
