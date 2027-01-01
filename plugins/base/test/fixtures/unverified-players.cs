using System.Text.Json;
using TShockAPI;
using TsWebBase;
using TsWebRegistration;
using Terraria;
using TerrariaApi.Server;
using TsWeb.Login;
using TShockAPI.Hooks;
using GameMain = Terraria.Main;

class Program
{
    static int checks;
    static void Check(bool value, string message) { checks++; if (!value) throw new Exception(message); }
    static JsonElement Query() => JsonSerializer.SerializeToElement(UnverifiedPlayers.List(new()));
    static void Main()
    {
        TShock.Players = [null,
            new() { Index = 1, Name = "Registered", State = 10 },
            new() { Index = 2, Name = "未注册", State = 10 },
            new() { Index = 3, Name = "Connecting", State = 2, Active = false },
            new() { Name = "Authenticated", IsLoggedIn = true },
            new() { Name = "Gone", ConnectionAlive = false },
            new() { Name = "  " },
            new() { Index = 7, Name = "未注册", State = 3 },
        ];
        var rows = Query().GetProperty("players").EnumerateArray().ToArray();
        Check(rows.Length == 4, "only live named unauthenticated connections are returned");
        Check(rows[0].GetProperty("hasAccount").GetBoolean(), "registered identity is pending verification");
        Check(rows[0].GetProperty("accountName").GetString() == "Registered", "resolved account name retained");
        Check(!rows[1].GetProperty("hasAccount").GetBoolean(), "unknown identity is unregistered");
        Check(rows[1].GetProperty("accountName").ValueKind == JsonValueKind.Null, "no invented account for unregistered player");
        Check(rows[2].GetProperty("nickname").GetString() == "Connecting", "pre-spawn connections must not require Active");
        Check(rows[2].GetProperty("stateText").GetString() == "正在接收角色信息", "real connection state is preserved");
        Check(rows[0].GetProperty("stateText").GetString() == "已进入世界", "entered world does not imply logged in");
        Check(rows.All(row => !row.GetProperty("isLoggedIn").GetBoolean()), "explicit authentication flag");
        Check(rows[0].GetProperty("ip").GetString() == "203.0.113.1" && rows[0].GetProperty("uuid").GetString() == "test-uuid", "IP and UUID present for session inspection");
        Check(rows[1].GetProperty("index").GetInt32() != rows[3].GetProperty("index").GetInt32(), "duplicate character names remain distinct connections");
        Check(!rows[0].TryGetProperty("password", out _) && !rows[0].TryGetProperty("account", out _), "account credentials never serialized");
        TShock.Players[1]!.IsLoggedIn = true;
        Check(Query().GetProperty("players").GetArrayLength() == 3, "login immediately removes pending session");
        TShock.Players = [];
        Check(Query().GetProperty("players").GetArrayLength() == 0, "empty server returns an explicit empty list");
        TShock.Players = [new() { Name = "LookupFailure" }];
        Check(Query().GetProperty("status").GetString() == "500", "failed lookup is not misreported as unregistered");
        SessionChecks();
        Console.WriteLine($"Unverified session checks passed ({checks} checks)");
    }
    static TSPlayer Reset(int state = 10)
    {
        SessionLogin.Clear(); TShock.Bans.Bans.Clear(); PlayerHooks.PostLogins = 0; PlayerHooks.Before = null; PlayerHooks.After = null; TShock.UserAccounts.UuidWrites = 0;
        GameMain.ServerSideCharacter = true; GameMain.gameMenu = true;
        var player = new TSPlayer { Index = 3, Name = "Registered", State = state, RequiresPassword = state < 3, IsDisabledForSSC = true };
        TShock.Players = new TSPlayer?[16]; TShock.Players[3] = player;
        return player;
    }
    static JsonElement Act(TSPlayer player, string action, string? token = null, string kind = "ip")
    {
        var id = token ?? Query().GetProperty("players")[0].GetProperty("sessionId").GetString()!;
        return JsonSerializer.SerializeToElement(UnverifiedPlayers.Action(new() { Values = new() { ["index"] = player.Index.ToString(), ["sessionId"] = id, ["action"] = action, ["message"] = "测试原因", ["identifierKind"] = kind, ["operator"] = "tester" } }));
    }
    static GetDataEventArgs Password(TSPlayer player, string password)
    {
        using var stream = new MemoryStream(); using var writer = new BinaryWriter(stream); writer.Write(password);
        var bytes = stream.ToArray();
        return new() { MsgID = PacketTypes.PasswordSend, Msg = new() { whoAmI = player.Index, readBuffer = bytes }, Length = bytes.Length + 1 };
    }
    static void SessionChecks()
    {
        var player = Reset();
        Check(Act(player, "login").GetProperty("state").GetString() == "authenticated", "entered native connection logs in immediately");
        Check(player.IsLoggedIn && !player.IsDisabledForSSC && player.Inventory == "server-saved" && PlayerHooks.PostLogins == 1, "force login restores saved SSC data and publishes exactly one post-login");
        Check(TShock.UserAccounts.UuidWrites == 0, "administrator login never enrolls a trusted UUID");
        player = Reset(1);
        Check(Act(player, "login").GetProperty("state").GetString() == "awaiting-client-password" && !player.IsLoggedIn, "pre-entry allowance is not falsely reported as completed authentication");
        var packet = Password(player, "any-wrong-password"); SessionLogin.OnData(packet);
        Check(packet.Handled && player.IsLoggedIn && PlayerHooks.PostLogins == 1, "a current granted connection accepts any next password");
        SessionLogin.OnData(Password(player, "second"));
        Check(PlayerHooks.PostLogins == 1 && TShock.UserAccounts.UuidWrites == 0, "allowance is consumed once without trusting device");
        player = Reset(1); Act(player, "login");
        var replacement = new TSPlayer { Index = 3, Name = "Registered", State = 1 };
        TShock.Players[3] = replacement; SessionLogin.OnData(Password(replacement, "wrong"));
        Check(!replacement.IsLoggedIn, "reconnect in the same slot cannot inherit an allowance");
        player = Reset(); var stale = Query().GetProperty("players")[0].GetProperty("sessionId").GetString()!;
        TShock.Players[3] = new() { Index = 3, Name = "Registered", State = 10 };
        Check(Act(player, "ban", stale).GetProperty("status").GetString() == "409" && TShock.Bans.Bans.Count == 0, "stale session cannot ban a replacement connection");
        player = Reset(1);
        Check(Act(player, "message").GetProperty("status").GetString() == "409" && player.Messages == 0, "chat cannot be sent to a password dialog");
        player = Reset(); Act(player, "message");
        Check(player.Messages == 1 && !player.IsLoggedIn, "message delivery is distinct from authentication");
        player = Reset(); Act(player, "ban", kind: "ip");
        Check(TShock.Bans.Bans.Values.Single().Identifier.StartsWith("ip:") && !player.ConnectionAlive, "ban targets current IP and disconnects it, never the claimed account name");
        player = Reset();
        TShock.Bans.InsertBan("acc:Registered", "blocked", "tester", DateTime.UtcNow.AddSeconds(-1), DateTime.MaxValue);
        Check(Act(player, "login").GetProperty("status").GetString() == "409" && !player.IsLoggedIn, "administrator allowance still respects active bans");
        player = Reset(1); Act(player, "login");
        using (LoginProviders.Publish("qq-bind", _ => 1)) SessionLogin.OnData(Password(player, "wrong"));
        Check(!player.IsLoggedIn, "provider takeover after granting cannot be bypassed with a native allowance");
        var config = new RegistrationConfig { LoginFix = true };
        var login = new OrdinaryLogin(() => config);
        player = Reset(1);
        Check(login.AllowOnce(player), "registration can grant one current handshake");
        login.OnData(Password(player, "arbitrary-even-incorrect"));
        Check(player.IsLoggedIn && TShock.UserAccounts.UuidWrites == 0 && PlayerHooks.PostLogins == 1, "registration bypasses only the granted password and retains SSC/post-login handling");
        player = Reset(1); login = new OrdinaryLogin(() => config); login.Challenge(player); login.OnData(Password(player, "wrong"));
        Check(!player.IsLoggedIn && !player.ConnectionAlive, "a different ungranted registration connection still rejects a wrong password");
        player = Reset(1); login = new OrdinaryLogin(() => config); login.AllowOnce(player); login.Forget(3);
        Check(!login.IsAllowed(player), "leaving or replacing a connection revokes registration allowance");
        player = Reset(1); login = new OrdinaryLogin(() => config); login.AllowOnce(player); login.Challenge(player); login.OnData(Password(player, "wrong"));
        Check(!player.IsLoggedIn, "restarting original verification revokes the prior administrator allowance");
        player = Reset(1); login = new OrdinaryLogin(() => config); login.AllowOnce(player);
        var pending = (Dictionary<int, (TSPlayer Player, DateTime Until)>)typeof(OrdinaryLogin).GetField("_allowOnce", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)!.GetValue(login)!;
        pending[3] = (player, DateTime.UtcNow.AddSeconds(-1)); login.OnData(Password(player, "wrong"));
        Check(!player.IsLoggedIn, "expired registration allowance cannot accept an arbitrary password");
        player = Reset(); PlayerHooks.Before = p => { p.ConnectionAlive = false; return false; };
        Check(Act(player, "login").GetProperty("status").GetString() == "409" && !player.IsLoggedIn && PlayerHooks.PostLogins == 0, "pre-login disconnect cannot be overwritten by administrator login");
        player = Reset(); PlayerHooks.After = p => p.ConnectionAlive = false;
        Check(Act(player, "login").GetProperty("status").GetString() == "409", "post-login disconnect is not reported as an active authenticated session");
        player = Reset(1); login = new OrdinaryLogin(() => config); login.AllowOnce(player);
        TShock.Players[4] = new() { Index = 4, Name = "Registered", IsLoggedIn = true, Account = new() { ID = 1 } };
        login.OnData(Password(player, "wrong"));
        Check(!player.IsLoggedIn && PlayerHooks.PostLogins == 0, "registration allowance rechecks duplicate accounts when consumed");
        player = Reset(1); login = new OrdinaryLogin(() => config); login.AllowOnce(player);
        PlayerHooks.Before = _ => true; login.OnData(Password(player, "wrong"));
        Check(!player.IsLoggedIn && PlayerHooks.PostLogins == 0, "registration administrator allowance respects pre-login rejection");
        player = Reset(1);
        using (SessionPolicies.Publish("registration", (_, _) => new() { ["available"] = "0", ["challenge"] = "1" }))
            Check(!Query().GetProperty("players")[0].GetProperty("operations").EnumerateArray().Single(p => p.GetProperty("id").GetString() == "challenge").GetProperty("enabled").GetBoolean(), "unavailable registration provider cannot advertise a retry action");
        GameMain.gameMenu = false; var runs = 0;
        using (var queue = new SessionWork())
        {
            var timedOut = JsonSerializer.SerializeToElement(Task.Run(() => queue.Run(() => { runs++; return new Rests.RestObject(); })).GetAwaiter().GetResult());
            queue.Tick();
            Check(timedOut.GetProperty("status").GetString() == "503" && runs == 0, "timed-out actions never execute on a later game tick");
        }
        GameMain.gameMenu = true;
    }
}
namespace Rests
{
    public class RestRequestArgs { public Dictionary<string, string> Values = new(); }
    public class RestObject : Dictionary<string, object> { public RestObject(string status = "200") { this["status"] = status; } }
}
namespace TShockAPI
{
    public class Group { public string Name = "guest"; }
    public enum PacketTypes { PasswordSend = 38, PasswordRequired = 37, ContinueConnecting2 = 6, WorldInfo = 7 }
    public enum ConnectionState { AssigningPlayerSlot = 1, AwaitingPlayerInfo = 2 }
    public class TSPlayer
    {
        public int Index, State;
        public bool Active = true, ConnectionAlive = true, IsLoggedIn;
        public bool RequiresPassword, IsDisabledForSSC, LoginFailsBySsi, IsDisabledForStackDetection, IsDisabledForBannedWearable;
        public int LoginAttempts, Messages; public string Inventory = "untrusted-client";
        public string Name = "", IP = "203.0.113.1", UUID = "test-uuid";
        public Group? Group = new();
        public object? tempGroup; public DB.UserAccount? Account; public PlayerData PlayerData = new();
        public bool HasPermission(string permission) => false;
        public void SendInfoMessage(string message) => Messages++;
        public void SendSuccessMessage(string message) { }
        public bool Kick(string reason, bool force, bool silent, string? actor = null) { ConnectionAlive = false; return true; }
    }
    public class PlayerData { public void CopyCharacter(TSPlayer p) { } public void RestoreCharacter(TSPlayer p) { p.Inventory = "server-saved"; } }
    public class Characters { public PlayerData GetPlayerData(TSPlayer p, int id) => new(); public void InsertPlayerData(TSPlayer p) { } }
    public class Groups { public Group GetGroupByName(string name) => new() { Name = name }; public bool AssertGroupValid(TSPlayer p, Group g, bool kick) => true; }
    public static class Permissions { public const string bypassssc = "bypass", ignorestackhackdetection = "stack", usebanneditem = "item"; }
    public class Accounts { public int UuidWrites; public DB.UserAccount? GetUserAccountByName(string name) => name == "Registered" ? new() { ID = 1, Name = name, UUID = "trusted-original", Group = "default" } : null; public void SetUserAccountUUID(DB.UserAccount a, string uuid) => UuidWrites++; }
    public class Ban { public int TicketNumber; public string Identifier = ""; public DateTime BanDateTime, ExpirationDateTime; }
    public class BanManagerStub {
        public record Result(Ban Ban);
        public Dictionary<int, Ban> Bans = new();
        public Result InsertBan(string id, string reason, string actor, DateTime start, DateTime end) =>
            new(Bans[Bans.Count + 1] = new() { TicketNumber = Bans.Count + 1, Identifier = id, BanDateTime = start, ExpirationDateTime = end });
        public bool IsValidBan(Ban b, TSPlayer p) => DateTime.UtcNow >= b.BanDateTime && DateTime.UtcNow < b.ExpirationDateTime;
    }
    public class Settings { public bool RequireLogin; }
    public class Configuration { public Settings Settings = new(); }
    public class Logger { public void ConsoleError(string message) { } public void ConsoleInfo(string message) { } }
    public static class TShock { public static TSPlayer?[] Players = []; public static Logger Log = new(); public static BanManagerStub Bans = new(); public static Configuration Config = new(); public static Accounts UserAccounts = new(); public static Characters CharacterDB = new(); public static Groups Groups = new(); }
}
namespace TsWebBase
{
    public static class BasePlugin { public static string? Param(Rests.RestRequestArgs args, string key) => args.Values.GetValueOrDefault(key); }
    public static class UserAccountHelper
    {
        public static TShockAPI.DB.UserAccount? FindUserAccountByName(string name, bool throwOnError = false) => name == "LookupFailure" && throwOnError ? throw new Exception("test") : TShock.UserAccounts.GetUserAccountByName(name);
    }
}
namespace TShockAPI.DB { public class UserAccount { public int ID; public string Name = "", UUID = "", Group = ""; public bool VerifyPassword(string password) => password == "correct"; } }
namespace Terraria { public static class Main { public static bool ServerSideCharacter, gameMenu = true; } public static class NetMessage { public static void SendData(int type, int who) { } } }
namespace TerrariaApi.Server { public class PluginContainer { public object Plugin = new(); } public static class ServerApi { public static List<PluginContainer> Plugins = new(); } public class Message { public int whoAmI; public byte[] readBuffer = []; } public class GetDataEventArgs { public bool Handled; public TShockAPI.PacketTypes MsgID; public Message Msg = new(); public int Index, Length; } }
namespace TShockAPI.Hooks { public static class PlayerHooks { public static int PostLogins; public static Func<TSPlayer, bool>? Before; public static Action<TSPlayer>? After; public static bool OnPlayerPreLogin(TSPlayer player, string name, string password) => Before?.Invoke(player) ?? false; public static void OnPlayerPostLogin(TSPlayer player) { PostLogins++; After?.Invoke(player); } } }
namespace TsWebRegistration { public class RegistrationConfig { public bool LoginFix; public string KickPasswordMessage = "wrong"; } public static class RegistrationPolicy { public static bool QqProviderMissing => false; } }
