using System.Collections.Specialized;
using System.Text.Json;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.Hooks;
using TsWebBase;

class Program
{
    static int checks;
    static void Check(bool value, string label) { checks++; if (!value) throw new Exception(label); }
    static JsonElement Json(object value) => JsonSerializer.SerializeToElement(value);
    static int Total(EntryHistoryStore store, string target, long? since = null) => Json(store.Query(target, since, 1, 10)).GetProperty("total").GetInt32();
    static PlayerEntry Row(string id, string session, long time, string outcome = "connected", string account = "", string ip = "203.0.113.1", string uuid = "") => new(id, session, time, outcome, "Victim", account, ip, uuid);
    static void Main()
    {
        var dir = Path.Combine(Path.GetTempPath(), "tsweb-entry-check-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            var file = Path.Combine(dir, "history.json");
            long since;
            using (var store = new EntryHistoryStore(file))
            {
                since = store.RecordingSince;
                store.Add(Row("1", "s1", 1000));
                Check(Total(store, "acc:Victim") == 0, "claimed character names must not become authenticated account identities");
                store.Add(Row("2", "s1", 2000, "authenticated", "Alice", uuid: "ABCD"));
                store.Add(Row("3", "s2", 3000, "authenticated", "Other", "203.0.113.10", "OTHER"));
                Check(Total(store, "acc:alice") == 2, "authenticated account associates earlier events in the same connection");
                Check(Total(store, "ip:::ffff:203.0.113.1") == 2, "IPv4-mapped IPv6 identity normalizes exactly");
                Check(Total(store, "ip:203.0.113.1") == 2, "IP matching must not include prefix lookalikes");
                Check(Total(store, "uuid:abcd") == 2, "UUID identity can associate the earlier connection event");
                Check(Total(store, "acc:Alice", 2000) == 1, "after-ban filter includes the exact boundary");
                var paged = Json(store.Query("acc:Alice", null, 2, 1));
                Check(paged.GetProperty("entries")[0].GetProperty("id").GetString() == "1", "sort newest first before applying pagination");
                store.Flush();
                Check(File.Exists(file), "atomic persistence creates the history file");
            }
            using (var restored = new EntryHistoryStore(file))
            {
                Check(restored.RecordingSince == since && Total(restored, "acc:Alice") == 2, "reload preserves recording origin and events");
                restored.Add(Row("4", "s1", 4000, "authenticated", "Bob"));
                Check(Total(restored, "acc:Alice") == 1 && Total(restored, "acc:Bob") == 1, "relogging another account cannot attribute the entire session to either account");
            }
            using (var bounded = new EntryHistoryStore(Path.Combine(dir, "bounded.json"), 2))
            {
                bounded.Add(Row("1", "s", 1000)); bounded.Add(Row("2", "s", 2000)); bounded.Add(Row("3", "s", 3000));
                Check(Total(bounded, "ip:203.0.113.1") == 2, "retention is bounded");
            }
            using (var combined = new EntryHistoryStore(Path.Combine(dir, "combined.json")))
            {
                combined.Add(Row("old-start", "old", 1000));
                combined.Add(Row("old-leave", "old", 8000, "left"));
                combined.Add(Row("a-start", "a", 4000, ip: "203.0.113.1"));
                combined.Add(Row("a-login", "a", 4100, "authenticated", "Alice", uuid: "A"));
                combined.Add(Row("a-enter", "a", 4200, "entered", "Alice", uuid: "A"));
                combined.Add(Row("b-start", "b", 6000, ip: "203.0.113.2"));
                combined.Add(Row("b-end", "b", 6100, "left", ip: "203.0.113.2"));
                combined.Add(Row("unbanned", "c", 9000, ip: "203.0.113.3"));
                combined.Add(Row("retained-leave", "partial", 9999, "left"));
                var banned = new[] { new EntryBan(1, "ip:203.0.113.1", 2000), new EntryBan(2, "acc:Alice", 3000), new EntryBan(3, "ip:203.0.113.2", 5000), new EntryBan(4, "ip:203.0.113.3", 10000) };
                var limited = new[] { new EntryBan(1, "ip:203.0.113.1", 2000, 4001), new EntryBan(3, "ip:203.0.113.2", 5000, 6000) };
                Check(Json(combined.QueryBanned(limited, 1, 10)).GetProperty("total").GetInt32() == 1, "only connections before release match");
                Check(Json(combined.Query("ip:203.0.113.2", 5000, 1, 10, 6000)).GetProperty("total").GetInt32() == 0, "single ticket ends at release");
                var all = Json(combined.QueryBanned(banned, 1, 10));
                Check(all.GetProperty("total").GetInt32() == 2, "all players share a post-ban feed, excluding earlier connections and unrelated players");
                var feed = all.GetProperty("entries");
                Check(feed[0].GetProperty("id").GetString() == "b-start" && feed[1].GetProperty("id").GetString() == "a-start", "combined pagination sorts globally by connection time");
                Check(feed[1].GetProperty("matchedBans").GetArrayLength() == 2, "IP and account ban matches merge into one connection");
                Check(feed[1].GetProperty("outcome").GetString() == "entered", "entry status uses the observed world entry event");
                Check(Json(combined.QueryBanned(banned, 2, 1)).GetProperty("entries")[0].GetProperty("id").GetString() == "a-start", "combined page two remains globally ordered");
                Check(all.GetProperty("afterBan").GetBoolean() && all.GetProperty("scope").GetString() == "all", "server response states enforced post-ban global scope");
                combined.Add(Row("z-same-start", "same", 10000));
                combined.Add(Row("a-same-enter", "same", 10000, "entered"));
                Check(Json(combined.QueryBanned(banned, 1, 10)).GetProperty("total").GetInt32() == 3, "same-millisecond events preserve observed connection order");
                combined.Add(Row("truncated-enter", "truncated", 11000, "entered"));
                Check(Json(combined.QueryBanned(banned, 1, 10)).GetProperty("total").GetInt32() == 3, "truncated sessions without a connection start are excluded");

            }
            var broken = Path.Combine(dir, "broken.json"); File.WriteAllText(broken, "{broken");
            try { using var bad = new EntryHistoryStore(broken); throw new Exception("corrupted input was silently accepted"); } catch (JsonException) { }
            Check(File.ReadAllText(broken) == "{broken", "corrupt history is never replaced with empty history");
            var blocker = Path.Combine(dir, "not-a-directory"); File.WriteAllText(blocker, "x");
            using (var failing = new EntryHistoryStore(Path.Combine(blocker, "entries.json")))
            {
                failing.Add(Row("1", "s", 1000)); failing.Flush();
                Check(failing.StorageError.Length > 0 && Total(failing, "ip:203.0.113.1") == 1, "storage failures remain visible while in-memory evidence survives");
            }
            TShock.SavePath = Path.Combine(dir, "collector");
            var collector = new PlayerEntries(); collector.Start(new TerrariaPlugin());
            var player = new TSPlayer { Index = 1, Name = "Victim", IP = "198.51.100.1", UUID = "UUID1", Account = new UserAccount { Name = "Victim" }, IsLoggedIn = false };
            TShock.Players[1] = player;
            ServerApi.Hooks.ServerJoin.Fire(new() { Who = 1 });
            ServerApi.Hooks.NetGreetPlayer.Fire(new() { Who = 1 });
            var request = new Rests.RestRequestArgs(); request.Parameters["identifier"] = "acc:Victim";
            Check(Json(collector.Read(request)).GetProperty("total").GetInt32() == 0, "collector ignores unverified account objects and claimed names");
            player.Account = new() { Name = "Real" }; player.IsLoggedIn = true;
            PlayerHooks.Fire(new() { Player = player });
            request.Parameters["identifier"] = "acc:Real";
            Check(Json(collector.Read(request)).GetProperty("total").GetInt32() == 3, "successful login connects prior observed events to verified account");
            TShock.Players[1] = null;
            ServerApi.Hooks.ServerLeave.Fire(new() { Who = 1 });
            Check(Json(collector.Read(request)).GetProperty("total").GetInt32() == 4, "leave retains the cached connection if the player slot was cleared");
            collector.Dispose();
            Check(ServerApi.Hooks.ServerJoin.Count + ServerApi.Hooks.NetGreetPlayer.Count + ServerApi.Hooks.ServerLeave.Count == 0 && PlayerHooks.Count == 0, "dispose deregisters all handlers");
            Check(File.Exists(Path.Combine(TShock.SavePath, "tsweb", "base", "entry-history.json")), "dispose flushes the collector before hot unload");
            Console.WriteLine("Entry history checks passed: " + checks);
        }
        finally { Directory.Delete(dir, true); }
    }
}
namespace Rests
{
    public class RestRequestArgs { public NameValueCollection Parameters { get; } = new(); }
    public class RestObject : Dictionary<string, object> { public RestObject(string status) { this["status"] = status; } }
}
namespace TerrariaApi.Server
{
    public class TerrariaPlugin { }
    public class JoinEventArgs { public int Who; }
    public class GreetPlayerEventArgs { public int Who; }
    public class LeaveEventArgs { public int Who; }
    public class Hook<T>
    {
        private readonly List<Action<T>> callbacks = [];
        public int Count => callbacks.Count;
        public void Register(TerrariaPlugin owner, Action<T> callback, int priority = 0) => callbacks.Add(callback);
        public void Deregister(TerrariaPlugin owner, Action<T> callback) => callbacks.Remove(callback);
        public void Fire(T args) { foreach (var callback in callbacks.ToArray()) callback(args); }
    }
    public static class ServerApi { public static readonly HookSet Hooks = new(); }
    public class HookSet { public Hook<JoinEventArgs> ServerJoin = new(); public Hook<GreetPlayerEventArgs> NetGreetPlayer = new(); public Hook<LeaveEventArgs> ServerLeave = new(); }
}
namespace TShockAPI
{
    public class UserAccount { public string Name = ""; }
    public class TSPlayer { public int Index; public string Name = "", IP = "", UUID = ""; public bool IsLoggedIn; public UserAccount? Account; }
    public static class TShock { public static string SavePath = ""; public static TSPlayer?[] Players = new TSPlayer?[256]; public static Logger Log = new(); public static BanManager Bans = new(); }
    public class BanManager { public Dictionary<int, Ban> Bans = new(); }
    public class Ban { public string Identifier = ""; public DateTime BanDateTime; public DateTime ExpirationDateTime = DateTime.MaxValue; }
    public class Logger { public void ConsoleError(string text) => Console.Error.WriteLine(text); }
}
namespace TShockAPI.Hooks
{
    public class PlayerPostLoginEventArgs { public TSPlayer Player = null!; }
    public static class PlayerHooks { public static event Action<PlayerPostLoginEventArgs>? PlayerPostLogin; public static int Count => PlayerPostLogin?.GetInvocationList().Length ?? 0; public static void Fire(PlayerPostLoginEventArgs args) => PlayerPostLogin?.Invoke(args); }
}
