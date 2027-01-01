using System.Data;
using MonoMod.RuntimeDetour;
using Newtonsoft.Json.Linq;
using TShockAPI;
using TShockAPI.DB;

namespace TsWebDimensions;

// Local IDs remain stable across renames and credential backup switches. This
// table never stores a password or UUID; it is the identity directory for native
// lookups, including offline House member/author name resolution.
internal sealed class DimensionIdentities : IDisposable
{
    internal sealed record Identity(string AccountId, int LocalId, string Name, string Group, string Registered = "", string LastAccessed = "", string KnownIPs = "[]");
    private readonly object gate = new();
    private readonly List<Hook> hooks = new();
    private readonly Dictionary<string, Identity> accounts = new(StringComparer.Ordinal);
    private readonly Dictionary<string, Identity> names = new(StringComparer.Ordinal);
    private readonly Dictionary<int, Identity> ids = new();
    private readonly Dictionary<string, string> snapshots = new(StringComparer.Ordinal);
    private readonly Func<bool> active;
    private readonly IDbConnection db = TShock.DB;
    private int highWater;
    [ThreadStatic] private static int bypass;
    internal const string Source = "(SELECT i.LocalId AS ID, i.Username, i.Usergroup, COALESCE(m.Registered,'') AS Registered, COALESCE(m.LastAccessed,'') AS LastAccessed, COALESCE(m.KnownIPs,'[]') AS KnownIPs, '' AS UUID, '' AS Password FROM DimensionIdentities i LEFT JOIN DimensionAccountMetadata m ON m.LocalId=i.LocalId)";
    public DimensionIdentities(Func<bool> active)
    {
        this.active = active;
        db.Query("CREATE TABLE IF NOT EXISTS DimensionIdentities (AccountId VARCHAR(64) PRIMARY KEY, LocalId INTEGER NOT NULL UNIQUE, Username VARCHAR(32) NOT NULL, Usergroup VARCHAR(100) NOT NULL)");
        db.Query("CREATE TABLE IF NOT EXISTS DimensionAccountMetadata (LocalId INTEGER PRIMARY KEY, Registered TEXT, LastAccessed TEXT, KnownIPs TEXT)");
        db.Query("CREATE TABLE IF NOT EXISTS DimensionCharacterStats (Account INTEGER PRIMARY KEY, deathsPVE INTEGER NOT NULL, questsCompleted INTEGER NOT NULL)");
        db.Query("CREATE TABLE IF NOT EXISTS DimensionIdentitySequence (Id INTEGER PRIMARY KEY, Highest INTEGER NOT NULL)");
        using (var r = db.QueryReader("SELECT Highest FROM DimensionIdentitySequence WHERE Id=1")) if (r.Read()) highWater = r.Get<int>("Highest");
        // Preserve the database allocator's historical high-water mark, including
        // deleted legacy rows, so an orphaned House ID cannot be reassigned.
        try { using var r = db.QueryReader("SELECT seq AS Highest FROM sqlite_sequence WHERE name='Users'"); if (r.Read()) highWater = Math.Max(highWater, r.Get<int>("Highest")); } catch { }
        try { using var r = db.QueryReader("SELECT AUTO_INCREMENT AS Highest FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='Users'"); if (r.Read()) highWater = Math.Max(highWater, checked(r.Get<int>("Highest") - 1)); } catch { }
        using (var r = db.QueryReader("SELECT i.AccountId, u.* FROM DimensionIdentities i JOIN " + Source + " u ON u.ID=i.LocalId")) while (r.Read()) Cache(new(r.Get<string>("AccountId"), r.Get<int>("ID"), r.Get<string>("Username"), r.Get<string>("Usergroup"), r.Get<string>("Registered"), r.Get<string>("LastAccessed"), r.Get<string>("KnownIPs")));
        try
        {
            Hook(nameof(UserAccountManager.GetUserAccountByName), new[] { typeof(string) }, (Func<Func<UserAccountManager, string, UserAccount?>, UserAccountManager, string, UserAccount?>)((orig, manager, name) => Managed ? ByName(name) : orig(manager, name)));
            Hook(nameof(UserAccountManager.GetUserAccountByID), new[] { typeof(int) }, (Func<Func<UserAccountManager, int, UserAccount?>, UserAccountManager, int, UserAccount?>)((orig, manager, id) => Managed ? ById(id) : orig(manager, id)));
            Hook(nameof(UserAccountManager.GetUserAccountID), new[] { typeof(string) }, (Func<Func<UserAccountManager, string, int>, UserAccountManager, string, int>)((orig, manager, name) => Managed ? FindName(name)?.LocalId ?? -1 : orig(manager, name)));
            Hook(nameof(UserAccountManager.GetUserAccount), new[] { typeof(UserAccount) }, (Func<Func<UserAccountManager, UserAccount, UserAccount?>, UserAccountManager, UserAccount, UserAccount?>)((orig, manager, account) => Managed ? account.ID > 0 ? ById(account.ID) : ByName(account.Name) : orig(manager, account)));
            Hook(nameof(UserAccountManager.GetUserAccounts), Type.EmptyTypes, (Func<Func<UserAccountManager, List<UserAccount>>, UserAccountManager, List<UserAccount>>)((orig, manager) => Managed ? All().Select(ToAccount).ToList() : orig(manager)));
            Hook(nameof(UserAccountManager.GetUserAccountsByName), new[] { typeof(string), typeof(bool) }, (Func<Func<UserAccountManager, string, bool, List<UserAccount>>, UserAccountManager, string, bool, List<UserAccount>>)((orig, manager, name, anywhere) => Managed ? All().Where(a => anywhere ? a.Name.Contains(name, StringComparison.OrdinalIgnoreCase) : a.Name.StartsWith(name, StringComparison.OrdinalIgnoreCase)).Select(ToAccount).ToList() : orig(manager, name, anywhere)));
            Hook(nameof(UserAccountManager.UpdateLogin), new[] { typeof(UserAccount) }, (Action<Action<UserAccountManager, UserAccount>, UserAccountManager, UserAccount>)((orig, manager, account) => { if (!Managed) orig(manager, account); }));
            foreach (var method in new[] { nameof(UserAccountManager.AddUserAccount), nameof(UserAccountManager.RemoveUserAccount) })
                Hook(method, new[] { typeof(UserAccount) }, (Action<Action<UserAccountManager, UserAccount>, UserAccountManager, UserAccount>)((orig, manager, account) => { Guard(); orig(manager, account); }));
            foreach (var method in new[] { nameof(UserAccountManager.SetUserAccountPassword), nameof(UserAccountManager.SetUserAccountUUID), nameof(UserAccountManager.SetUserGroup) })
                Hook(method, new[] { typeof(UserAccount), typeof(string) }, (Action<Action<UserAccountManager, UserAccount, string>, UserAccountManager, UserAccount, string>)((orig, manager, account, value) => { Guard(); orig(manager, account, value); }));
        }
        catch { Dispose(); throw; }
    }
    private bool Managed => bypass == 0 && active();
    private void Guard() { if (Managed) throw new UserAccountManagerException("该服账号由维度中心托管，请在维度中心修改账号。"); }
    private void Hook(string name, Type[] args, Delegate detour) => hooks.Add(new Hook(typeof(UserAccountManager).GetMethod(name, args) ?? throw new MissingMethodException(name), detour));
    private void Cache(Identity a) { lock (gate) { if (accounts.TryGetValue(a.AccountId, out var old)) names.Remove(old.Name); accounts[a.AccountId] = a; names[a.Name] = a; ids[a.LocalId] = a; } }
    private Identity[] All() { lock (gate) return accounts.Values.ToArray(); }
    public Identity? Find(string id) { lock (gate) return accounts.GetValueOrDefault(id); }
    public Identity? FindName(string name) { lock (gate) return names.GetValueOrDefault(name); }
    public Identity? FindId(int id) { lock (gate) return ids.GetValueOrDefault(id); }
    public static UserAccount ToAccount(Identity a) => new() { ID = a.LocalId, Name = a.Name, UUID = "", Group = a.Group, Registered = a.Registered, LastAccessed = a.LastAccessed, KnownIps = a.KnownIPs };
    public UserAccount? ByName(string name) => FindName(name) is { } a ? ToAccount(a) : null;
    public UserAccount? ById(int id) => FindId(id) is { } a ? ToAccount(a) : null;
    private int? ExactLocalId(string name)
    {
        // Database collations may ignore case, width or accents. Filter their
        // indexed candidate rows with the same ordinal rule as the center.
        int? result = null;
        using var rows = db.QueryReader("SELECT ID,Username FROM Users WHERE Username = @0", name);
        while (rows.Read())
        {
            if (!string.Equals(rows.Get<string>("Username"), name, StringComparison.Ordinal)) continue;
            if (result.HasValue) throw new InvalidDataException("本服存在完全相同的重复账号名，请先核查历史数据");
            result = rows.Get<int>("ID");
        }
        return result;
    }
    public Identity Upsert(JObject value, bool backup, bool strict = false)
    {
        var id = (string?)value["id"] ?? throw new ArgumentException("缺少中心 ID");
        var name = (string?)value["name"] ?? throw new ArgumentException("缺少玩家名");
        var group = (string?)value["group"] ?? throw new ArgumentException("缺少权限组");
        var existing = Find(id); var localId = (int?)value["localId"];
        var projection = new JObject { ["backup"] = backup };
        foreach (var field in new[] { "id", "name", "group", "registeredAt", "lastAccessedAt", "knownIPs" }) projection[field] = value[field]?.DeepClone();
        if (backup) foreach (var field in new[] { "passwordHash", "uuids" }) projection[field] = value[field]?.DeepClone();
        var fingerprint = projection.ToString(Newtonsoft.Json.Formatting.None);
        if (localId is <= 0) throw new InvalidDataException("本地 ID 无效");
        if (strict && existing == null && ExactLocalId(name) != null && localId == null)
            throw new InvalidDataException("禁止按名称认领历史角色，请先核对原服映射");
        if (existing != null && localId.HasValue && existing.LocalId != localId.Value) throw new InvalidDataException("本地 ID 映射冲突");
        if (existing != null && snapshots.GetValueOrDefault(id) == fingerprint) return existing;
        if (existing != null && !backup && existing.Name == name && existing.Group == group &&
            existing.Registered == Date((long?)value["registeredAt"]) && existing.LastAccessed == Date((long?)value["lastAccessedAt"]) &&
            existing.KnownIPs == (value["knownIPs"]?.ToString(Newtonsoft.Json.Formatting.None) ?? "[]")) {
            snapshots[id] = fingerprint;
            return existing;
        }
        if (FindName(name) is { } named && named.AccountId != id) throw new InvalidDataException("玩家名已属于另一个中心 ID");
        localId ??= existing?.LocalId;
        if (localId == null)
        {
            // The first mapping inherits an existing historical row by name.
            localId = ExactLocalId(name);
        }
        if (localId == null)
        {
            var highest = Math.Max(Math.Max(highWater, (int?)value["mappingFloor"] ?? 0), All().Select(a => a.LocalId).DefaultIfEmpty(0).Max());
            using (var r = db.QueryReader("SELECT MAX(ID) AS Highest FROM Users"))
                if (r.Read()) { try { highest = Math.Max(highest, r.Get<int>("Highest")); } catch (InvalidCastException) { } }
            if (strict) {
                using var chars = db.QueryReader("SELECT COALESCE(MAX(Account),0) AS LastCharacter FROM tsCharacter");
                if (chars.Read()) highest = Math.Max(highest, chars.Get<int>("LastCharacter"));
            }
            localId = checked(highest + 1);
        }
        if (FindId(localId.Value) is { } used && used.AccountId != id) throw new InvalidDataException("本地 ID 已被使用");
        var historical = false;
        using (var local = db.QueryReader("SELECT Username FROM Users WHERE ID = @0", localId.Value)) {
            historical = local.Read();
            if (historical && existing == null && !string.Equals(local.Get<string>("Username"), name, StringComparison.Ordinal)) throw new InvalidDataException("来源 ID 与本服历史账号冲突");
        }
        if (strict && !historical && existing == null) {
            using var orphan = db.QueryReader("SELECT Account FROM tsCharacter WHERE Account=@0", localId.Value);
            if (orphan.Read()) throw new InvalidDataException("本地角色缺少身份记录，请核对历史映射");
        }
        if (ExactLocalId(name) is { } namedLocalId && namedLocalId != localId.Value) throw new InvalidDataException("中心名称与本服另一历史账号冲突，请先核查映射");
        if (localId.Value > highWater) {
            var exists = false; using (var r = db.QueryReader("SELECT Highest FROM DimensionIdentitySequence WHERE Id=1")) exists = r.Read();
            if (exists) db.Query("UPDATE DimensionIdentitySequence SET Highest=@0 WHERE Id=1", localId.Value);
            else db.Query("INSERT INTO DimensionIdentitySequence (Id,Highest) VALUES (1,@0)", localId.Value);
            highWater = localId.Value;
        }
        if (existing == null) db.Query("INSERT INTO DimensionIdentities (AccountId, LocalId, Username, Usergroup) VALUES (@0,@1,@2,@3)", id, localId.Value, name, group);
        else db.Query("UPDATE DimensionIdentities SET Username=@0, Usergroup=@1 WHERE AccountId=@2", name, group, id);
        var registered = Date((long?)value["registeredAt"]); var accessed = Date((long?)value["lastAccessedAt"]);
        var ips = value["knownIPs"]?.ToString(Newtonsoft.Json.Formatting.None) ?? "[]";
        var hasMetadata = false;
        using (var r = db.QueryReader("SELECT LocalId FROM DimensionAccountMetadata WHERE LocalId=@0", localId.Value)) hasMetadata = r.Read();
        if (hasMetadata) db.Query("UPDATE DimensionAccountMetadata SET Registered=@0, LastAccessed=@1, KnownIPs=@2 WHERE LocalId=@3", registered, accessed, ips, localId.Value);
        else db.Query("INSERT INTO DimensionAccountMetadata (LocalId,Registered,LastAccessed,KnownIPs) VALUES (@0,@1,@2,@3)", localId.Value, registered, accessed, ips);
        var identity = new Identity(id, localId.Value, name, group, registered, accessed, ips); Cache(identity);
        if (backup)
        {
            var hash = (string?)value["passwordHash"];
            // No default password. An explicit unusable marker also avoids
            // hashing thousands of random passwords on the game thread.
            if (string.IsNullOrEmpty(hash)) hash = "!dimension:no-password!";
            var uuid = value["uuids"] is JArray uuids ? (string?)uuids.LastOrDefault() ?? "" : "";
            var exists = false; using (var r = db.QueryReader("SELECT ID FROM Users WHERE ID=@0", localId.Value)) exists = r.Read();
            if (exists) db.Query("UPDATE Users SET Username=@0, Password=@1, UUID=@2, Usergroup=@3, Registered=@4, LastAccessed=@5, KnownIPs=@6 WHERE ID=@7", name, hash, uuid, group, registered, accessed, ips, localId.Value);
            else db.Query("INSERT INTO Users (ID,Username,Password,UUID,Usergroup,Registered,LastAccessed,KnownIPs) VALUES (@0,@1,@2,@3,@4,@5,@6,@7)", localId.Value, name, hash, uuid, group, registered, accessed, ips);
        }
        snapshots[id] = fingerprint; return identity;
    }
    public void UpdateCharacterStats(JArray rows)
    {
#if DIMENSIONS_LOADER
        // A periodic projection must not rewrite every offline character or
        // leave an empty table after a failed refresh.
        var existing = new Dictionary<int, (int Deaths, int Quests)>();
        using (var old = db.QueryReader("SELECT Account,deathsPVE,questsCompleted FROM DimensionCharacterStats"))
            while (old.Read()) existing.Add(old.Get<int>("Account"), (old.Get<int>("deathsPVE"), old.Get<int>("questsCompleted")));
        foreach (var row in rows.OfType<JObject>())
        {
            if (Find((string?)row["accountId"] ?? "") is not { } identity) continue;
            var deaths = (int?)row["deathsPVE"] ?? 0;
            var quests = (int?)row["questsCompleted"] ?? 0;
            if (!existing.Remove(identity.LocalId, out var prior))
                db.Query("INSERT INTO DimensionCharacterStats (Account,deathsPVE,questsCompleted) VALUES (@0,@1,@2)", identity.LocalId, deaths, quests);
            else if (prior != (deaths, quests))
                db.Query("UPDATE DimensionCharacterStats SET deathsPVE=@1,questsCompleted=@2 WHERE Account=@0", identity.LocalId, deaths, quests);
        }
        foreach (var account in existing.Keys)
            db.Query("DELETE FROM DimensionCharacterStats WHERE Account=@0", account);
#else
        db.Query("DELETE FROM DimensionCharacterStats");
        foreach (var row in rows.OfType<JObject>())
            if (Find((string?)row["accountId"] ?? "") is { } identity)
                db.Query("INSERT INTO DimensionCharacterStats (Account,deathsPVE,questsCompleted) VALUES (@0,@1,@2)", identity.LocalId, (int?)row["deathsPVE"] ?? 0, (int?)row["questsCompleted"] ?? 0);
#endif
    }
    private static string Date(long? value) => value.HasValue ? DateTimeOffset.FromUnixTimeMilliseconds(value.Value).UtcDateTime.ToString("s") : "";
    public UserAccount? LocalCredential(string name)
    {
        bypass++;
        try { return ExactLocalId(name) is { } id ? TShock.UserAccounts.GetUserAccountByID(id) : null; } finally { bypass--; }
    }
    public JArray Export()
    {
        var result = new JArray(); using var r = db.QueryReader("SELECT ID,Username,Password,UUID,Usergroup,Registered,LastAccessed,KnownIPs FROM Users");
        while (r.Read()) { var password = r.Get<string>("Password"); result.Add(new JObject { ["ID"] = r.Get<int>("ID"), ["Username"] = r.Get<string>("Username"), ["Password"] = password.StartsWith("!dimension:", StringComparison.Ordinal) ? null : password, ["UUID"] = r.Get<string>("UUID"), ["Usergroup"] = r.Get<string>("Usergroup"), ["Registered"] = r.Get<string>("Registered"), ["LastAccessed"] = r.Get<string>("LastAccessed"), ["KnownIPs"] = r.Get<string>("KnownIPs") }); }
        return result;
    }
    public void Dispose() { foreach (var hook in hooks.AsEnumerable().Reverse()) hook.Dispose(); hooks.Clear(); }
}
