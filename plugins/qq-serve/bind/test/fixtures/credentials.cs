using System.Data;
using Microsoft.Data.Sqlite;
using Newtonsoft.Json.Linq;
using TsWebQqBind;
using TShockAPI;
using TerrariaApi.Server;

public static class Checks
{
    static void Check(bool value, string message) { if (!value) throw new Exception(message); }
    public static void CheckConnectionLogin(TSPlayer player, string path)
    {
        var expected = Terraria.Main.ServerSideCharacter
            ? new[] { "WorldInfo", "RestoreCharacter", "PostLogin" }
            : new[] { "WorldInfo", "PostLogin" };
        Check(player.LoginEvents.SequenceEqual(expected), path + ": client must receive SSC world info before character restoration, exactly once: " + string.Join(", ", player.LoginEvents));
        Check(player.WorldInfoState == (int)TShockAPI.ConnectionState.AwaitingPlayerInfo, path + ": handshake must advance before world info");
    }
    public static async Task Main(string[] args)
    {
        TShock.SavePath = args[0];
        using var db = new SqliteConnection("Data Source=" + Path.Combine(args[0], "credentials.db")); TShock.DB = db;
        QqSnapshot.Load();
        Check(db.State == System.Data.ConnectionState.Open, "QQ initialization opens the closed connection supplied by TShock");
        var source = JObject.Parse(File.ReadAllText(args[1]));
        Check(QqSnapshot.ApplyDocument(source), "Node hash must match C# hash including Unicode ordering");
        var original = QqSnapshot.Table.Find("Hero")!;
        Check(original != null && QqSnapshot.SyncCredentials, "snapshot enabled");
        Check(QqSnapshot.Table.Find("OfficialA")!.Qq == "" && QqSnapshot.Table.Find("OfficialB")!.Qq == "", "separate official users do not invent or share numeric QQ identities");
        Check(QqLogin.Verify("official-password", QqSnapshot.Table.Find("OfficialA")!.PasswordHash), "official credential password authenticates through the existing game login");
        Check(QqLogin.Verify("correct-password", original.PasswordHash), "server BCrypt verifies Node hash");
        Check(!QqLogin.Verify("wrong-password", original.PasswordHash), "wrong password denied");
        Check(!File.ReadAllText(QqSnapshot.FilePath).Contains(original.PasswordHash), "JSON projection excludes secrets");
        var invalid = (JObject)source.DeepClone(); invalid["hash"] = new string('0', 64);
        try { QqSnapshot.ApplyDocument(invalid); throw new Exception("corruption accepted"); } catch (InvalidDataException) { }
        Check(QqSnapshot.Table.Hash == (string?)source["hash"], "corruption leaves old table intact");

        var channel = new FakeQqChannel();
        using var sync = new QqCredentialSync(action => action(), channel);
        RegistrationChecks.Run(sync);
        using var login = new QqLogin(new TerrariaPlugin(), sync);
        GetDataEventArgs Packet(TSPlayer player, PacketTypes type, string? password = null)
        {
            TShock.Players[player.Index] = player;
            using var buffer = new MemoryStream(); using var writer = new BinaryWriter(buffer);
            if (password != null) writer.Write(password);
            var bytes = buffer.ToArray();
            var packet = new GetDataEventArgs { MsgID = type, Msg = new Message { whoAmI = player.Index, readBuffer = bytes }, Length = bytes.Length + 1 };
            ServerApi.Hooks.NetGetData.Invoke(packet); return packet;
        }
        var stranger = new TSPlayer { Name = "Visitor", Index = 0, UUID = "1234" };
        Check(!Packet(stranger, PacketTypes.ContinueConnecting2).Handled, "ordinary players keep native login");
        var impostor = new TSPlayer { Name = "Hero", Index = 1, UUID = "bad" };
        Check(Packet(impostor, PacketTypes.ContinueConnecting2).Handled && impostor.RequiresPassword, "QQ name reserved and challenged");
        Packet(impostor, PacketTypes.PasswordSend, "wrong-password");
        Check(impostor.Kicked && !impostor.IsLoggedIn && TShock.UserAccounts.Accounts.Count == 0, "impostor cannot register or join");
        Check(impostor.LoginEvents.Count == 0, "failed QQ password never sends world info or restores a character");

        var owner = new TSPlayer { Name = "Hero", Index = 2, UUID = "aabbcc" };
        db.Close();
        Packet(owner, PacketTypes.ContinueConnecting2); Packet(owner, PacketTypes.PasswordSend, "correct-password");
        Check(owner.IsLoggedIn && TShock.UserAccounts.Accounts.Count == 1, "verified QQ user creates account on first login");
        CheckConnectionLogin(owner, "QQ password login");
        Check(QqSnapshot.Table.Find("Hero")!.Uuid == owner.UUID, "offline successful password login saves local UUID");
        Check(channel.Events.Count == 0, "offline has no event queue");
        Check(owner.Account!.UUID == "" && owner.Account.Password != original.PasswordHash, "Users credentials never receive QQ secrets");
        var reloaded = new QqCredentialTable(db);
        Check(reloaded.Find("Hero")!.Uuid == owner.UUID, "offline UUID durable across restart");
        var repeat = new TSPlayer { Name = "Hero", Index = 3, UUID = owner.UUID };
        Packet(repeat, PacketTypes.ContinueConnecting2);
        Check(repeat.IsLoggedIn && !repeat.RequiresPassword, "new offline UUID allows repeated automatic login");
        CheckConnectionLogin(repeat, "QQ UUID login");
        Terraria.Main.ServerSideCharacter = false;
        try
        {
            var noSsc = new TSPlayer { Name = "Hero", Index = 3, UUID = owner.UUID };
            Packet(noSsc, PacketTypes.ContinueConnecting2);
            Check(noSsc.IsLoggedIn, "QQ login remains available with SSC disabled");
            CheckConnectionLogin(noSsc, "QQ UUID login without SSC");
            var noSscPassword = new TSPlayer { Name = "OfficialA", Index = 3, UUID = "998877" };
            Packet(noSscPassword, PacketTypes.ContinueConnecting2); Packet(noSscPassword, PacketTypes.PasswordSend, "official-password");
            Check(noSscPassword.IsLoggedIn, "QQ password login remains available with SSC disabled");
            CheckConnectionLogin(noSscPassword, "QQ password login without SSC");
        }
        finally { Terraria.Main.ServerSideCharacter = true; }
        var offlinePush = QqSnapshot.ApplyChunk(2, 0, 1, ((JArray)source["records"]!).Count, true, (string)source["hash"]!, (JArray)source["records"]!, "fixture", 1);
        Check(!offlinePush.Ok && QqSnapshot.Table.Find("Hero")!.Uuid == owner.UUID, "REST push cannot overwrite offline UUID before SSE reconnect");

        channel.Online = true;
        channel.Connection = "{}";
        using (var proof = new QqBindingProof())
        {
            var commandHandler = Commands.ChatCommands.Single(c => c.Names.Contains("qqbind"));
            var code = new string('a', 24);
            var proofHash = QqCredentialTable.Digest(code);
            var request = new Rests.RestRequestArgs { Parameters = new() { ["hash"] = proofHash } };
            commandHandler.CommandDelegate(new() { Player = impostor, Parameters = new() { code } });
            Check(!(bool)((Rests.RestObject)proof.Read(request))["found"], "unauthenticated characters cannot prove account ownership");
            commandHandler.CommandDelegate(new() { Player = owner, Parameters = new() { code } });
            var verified = (Rests.RestObject)proof.Read(request);
            Check((bool)verified["found"] && (string)verified["username"] == "Hero", "proof is tied to the authenticated account rather than a QQ claimed name");
            var attacker = new TSPlayer { IsLoggedIn = true, UUID = "abcdef", Account = new() { Name = "SomeoneElse" } };
            commandHandler.CommandDelegate(new() { Player = attacker, Parameters = new() { code } });
            Check((string)((Rests.RestObject)proof.Read(request))["username"] == "Hero", "another logged-in account cannot overwrite an existing proof");
        }
        Check(!Commands.ChatCommands.Any(c => c.Names.Contains("qqbind")), "binding command removed on unload");
        Check(QqSnapshot.ApplyDocument(source), "reconnect restores authoritative UUID");
        Check(QqSnapshot.Table.Find("Hero")!.Uuid == original.Uuid && channel.Events.Count == 0, "reconnect overwrites local UUID without replay");
        var online = new TSPlayer { Name = "Hero", Index = 4, UUID = "ddeeff" };
        Packet(online, PacketTypes.ContinueConnecting2); Packet(online, PacketTypes.PasswordSend, "correct-password");
        Check(online.IsLoggedIn && QqSnapshot.Table.Find("Hero")!.Uuid == original.Uuid, "online successful login cannot write local UUID");
        Check(channel.Events.Count == 1 && (string?)channel.Events[0]["uuid"] == online.UUID, "online UUID is sent over the QQ channel");
        Check((string?)channel.Events[0]["fingerprint"] == original.Fingerprint, "event identifies exact credential version");
        var wrongName = new TShockAPI.Hooks.PlayerPreLoginEventArgs { Player = stranger, LoginName = "Hero", Password = "correct-password" };
        TShockAPI.Hooks.PlayerHooks.Invoke(wrongName);
        Check(wrongName.Handled && !stranger.IsLoggedIn, "login command cannot authenticate QQ identity under another character name");
        var command = new TSPlayer { Name = "Hero", UUID = "abc123", Index = 6 };
        var wrong = new TShockAPI.Hooks.PlayerPreLoginEventArgs { Player = command, LoginName = "Hero", Password = "wrong-password" };
        TShockAPI.Hooks.PlayerHooks.Invoke(wrong);
        Check(wrong.Handled && !command.IsLoggedIn && command.LoginAttempts == 1, "command verifies table password and counts failures");
        command.Account = owner.Account; owner.Account.Group = "vip";
        TShockAPI.Hooks.PlayerHooks.Invoke(new() { Player = command, LoginName = "Hero", Password = "correct-password" });
        Check(command.IsLoggedIn && (string?)command.Group == "vip", "command login preserves existing group and account identity");
        Check(command.LoginEvents.SequenceEqual(new[] { "RestoreCharacter", "PostLogin" }), "in-world QQ /login does not restart the connection handshake");
        var banned = new TSPlayer { Name = "Hero", UUID = original.Uuid, Index = 7 };
        TShock.Bans.Bans[1] = new Ban { Identifier = "acc:Hero", BanDateTime = DateTime.UtcNow.AddHours(-1), ExpirationDateTime = DateTime.UtcNow.AddHours(1) };
        Packet(banned, PacketTypes.ContinueConnecting2);
        Check(banned.Kicked && !banned.IsLoggedIn, "QQ UUID login still enforces account bans");
        Check(banned.LoginEvents.Count == 0, "banned QQ login never sends world info or restores a character");
        TShock.Bans.Bans.Clear();

        channel.Connection = new JObject { ["serverId"] = "game", ["secret"] = "fixture-secret", ["hookBase"] = args[2] }.ToString();
        db.Close();
        await sync.Reconcile();
        Check(QqSnapshot.Table.Find("Hero")!.Uuid == "feed", "hash mismatch pulls full authoritative table");
        Check(!QqSnapshot.ApplyDocument(source), "older backend revision cannot roll back fresh pull");
        var generation = QqSnapshot.Table.Generation;
        var polled = QqSnapshot.Table.Find("Hero")!;
        QqSnapshot.Table.UpdateOffline(polled, "abcdef");
        Check(!QqSnapshot.Table.Replace(source, generation), "in-flight response cannot overwrite a newer local update");

        var pending = new TSPlayer { Name = "Hero", Index = 5, UUID = "1111" };
        Packet(pending, PacketTypes.ContinueConnecting2);
        var disabled = (JObject)source.DeepClone(); disabled["revision"] = 3; disabled["syncCredentials"] = false;
        disabled["hash"] = QqCredentialTable.Calculate(QqSnapshot.Table.Rows(), false);
        disabled["records"] = new JArray(QqSnapshot.Table.Rows().Select(r => r.Json()));
        Check(QqSnapshot.ApplyDocument(disabled), "disable snapshot applies");
        Check(Packet(pending, PacketTypes.PasswordSend, "correct-password").Handled && pending.Kicked, "removed/disabled challenge never falls through to Users");

        // Chunk staging is atomic; incomplete or duplicate input does not partially replace the table.
        var records = (JArray)source["records"]!;
        var first = QqSnapshot.ApplyChunk(10, 0, 2, records.Count, true, (string)source["hash"]!, new JArray(records.Take(1)), "chunks", 1);
        Check(first.Ok && !first.Applied && !QqSnapshot.SyncCredentials, "partial snapshot not active");
        var second = QqSnapshot.ApplyChunk(10, 1, 2, records.Count, true, (string)source["hash"]!, new JArray(records.Skip(1)), "chunks", 1);
        Check(second.Ok && second.Applied && QqSnapshot.SyncCredentials, second.Error);
        var malformed = (JObject)source.DeepClone(); malformed["records"] = new JArray(records.Concat(records));
        try { QqSnapshot.Table.Replace(malformed); throw new Exception("duplicates accepted"); } catch (InvalidDataException) { }
        var savedHash = QqSnapshot.Table.Hash;
        using (var trigger = db.CreateCommand()) { trigger.CommandText = "CREATE TRIGGER fail_credentials BEFORE INSERT ON QqLoginCredentials BEGIN SELECT RAISE(ABORT, 'fixture'); END"; trigger.ExecuteNonQuery(); }
        var changed = QqSnapshot.Table.Rows().Select(r => r with { Uuid = "abcd" }).ToArray();
        var failed = new JObject { ["protocol"] = 2, ["syncCredentials"] = true, ["hash"] = QqCredentialTable.Calculate(changed, true), ["records"] = new JArray(changed.Select(r => r.Json())) };
        try { QqSnapshot.Table.Replace(failed); throw new Exception("failing transaction accepted"); } catch (SqliteException) { }
        Check(QqSnapshot.Table.Hash == savedHash && new QqCredentialTable(db).Hash == savedHash, "failed transaction preserves both database and memory");
        QqSnapshot.Close();
        Check(!QqSnapshot.ApplyDocument(source), "late request cannot mutate unloaded plugin table");
        await ChannelChecks(args[2]);
        var queued = new System.Collections.Concurrent.ConcurrentQueue<Action>();
        var dispatcher = new QqCredentialSync(queued.Enqueue, new FakeQqChannel());
        // Task.Run may reuse the same pool thread that constructed dispatcher,
        // bypassing the queue and leaving this check waiting forever.
        var dispatch = Task.Factory.StartNew(() => QqCredentialSync.OnGameThread(() => throw new Exception("must not run after unload")),
            CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default).Unwrap();
        while (queued.IsEmpty) await Task.Delay(1);
        dispatcher.Dispose();
        try { await dispatch; throw new Exception("unload did not cancel dispatch"); } catch (OperationCanceledException) { }
        while (queued.TryDequeue(out var action)) action();
        Console.WriteLine("credential login checks passed");
    }

    private static async Task ChannelChecks(string hookBase)
    {
        using var channel = new QqCredentialChannel();
        var metadata = channel.Configure("game", "fixture-secret", hookBase);
        Check(channel.BackendConnection() == null, "REST bootstrap alone does not mark QQ SSE online");
        Check(!await channel.Publish(new JObject { ["uuid"] = "offline" }), "offline events are not queued");
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(3) };
        async Task<HttpResponseMessage> Connect(string key)
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, $"http://127.0.0.1:{metadata["port"]}/qq-bind/events");
            request.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", key);
            return await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead);
        }
        try { using var invalid = await Connect("invalid"); Check(!invalid.IsSuccessStatusCode, "invalid SSE key rejected"); }
        catch (HttpRequestException) { }
        Check(channel.BackendConnection() == null, "invalid key cannot establish online QQ state");
        async Task Connected(StreamReader reader)
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(3));
            Check(await reader.ReadLineAsync(timeout.Token) == "event: connected", "independent QQ SSE connected frame");
            await reader.ReadLineAsync(timeout.Token); await reader.ReadLineAsync(timeout.Token);
        }
        using (var first = await Connect((string)metadata["key"]!))
        using (var reader = new StreamReader(await first.Content.ReadAsStreamAsync()))
        {
            await Connected(reader);
            Check((string?)JObject.Parse(channel.BackendConnection()!)["serverId"] == "game", "QQ owns backend metadata");
            Check(await channel.Publish(new JObject { ["uuid"] = "abcdef" }), "QQ publishes its own login SSE");
            Check(await reader.ReadLineAsync() == "event: qq-credentials.uuid", "actual UUID event frame");
            Check((await reader.ReadLineAsync())!.Contains("abcdef"), "actual UUID payload, no offline replay");
            await reader.ReadLineAsync();
            using var replacement = await Connect((string)metadata["key"]!);
            using var nextReader = new StreamReader(await replacement.Content.ReadAsStreamAsync());
            await Connected(nextReader);
            Check(await reader.ReadLineAsync() == null, "new QQ SSE replaces old connection");
            Check(await channel.Publish(new JObject { ["uuid"] = "feed" }), "replacement receives new event");
            Check(await nextReader.ReadLineAsync() == "event: qq-credentials.uuid", "new stream receives UUID");
            Check((await nextReader.ReadLineAsync())!.Contains("feed"), "new stream payload");
        }
        var deadline = DateTime.UtcNow.AddSeconds(3);
        while (channel.BackendConnection() != null && DateTime.UtcNow < deadline) await Task.Delay(10);
        Check(channel.BackendConnection() == null, "QQ disconnect restores offline mode");
        channel.Dispose();
        Check(!await channel.Publish(new JObject()), "unloaded channel cannot publish");
    }
}

namespace TsWebQqBind
{
    public class FakeQqChannel : IQqCredentialChannel
    {
        public bool Online; public string? Connection; public readonly List<JObject> Events = new();
        public string? BackendConnection() => Online ? Connection : null;
        public Task<bool> Publish(JObject data) { if (Online) Events.Add(data); return Task.FromResult(Online); }
        public void Dispose() { Online = false; }
    }
}
namespace Terraria
{
    public class Main { public static bool ServerSideCharacter = true; }
    public static class NetMessage
    {
        public static List<(int Type, int Index)> Sent = new();
        public static void SendData(int type, int index)
        {
            Sent.Add((type, index));
            if (type == (int)PacketTypes.WorldInfo && TShock.Players[index] is { } player)
            {
                player.LoginEvents.Add("WorldInfo");
                player.WorldInfoState = player.State;
            }
        }
    }
}
namespace TerrariaApi.Server
{
    [AttributeUsage(AttributeTargets.Class)] public sealed class ApiVersionAttribute(int major, int minor) : Attribute { }
    public class TerrariaPlugin(Terraria.Main? game = null) : IDisposable
    {
        public virtual string Name => "fixture"; public virtual string Author => "fixture"; public virtual string Description => "fixture"; public virtual Version Version => new(1, 0);
        public virtual void Initialize() { } protected virtual void Dispose(bool disposing) { } public void Dispose() => Dispose(true);
    }
    public class PluginContainer { public object Plugin = null!; }
    public static class ServerApi { public static List<PluginContainer> Plugins = new(); public static Hooks Hooks = new(); }
    public class Hooks { public Hook<GetDataEventArgs> NetGetData = new(); public Hook<LeaveEventArgs> ServerLeave = new(); }
    public class Hook<T> { private event Action<T>? Event; public void Register(TerrariaPlugin plugin, Action<T> callback, int priority = 0) => Event += callback; public void Deregister(TerrariaPlugin plugin, Action<T> callback) => Event -= callback; public void Invoke(T args) => Event?.Invoke(args); }
    public class LeaveEventArgs { public int Who; }
    public class GetDataEventArgs { public bool Handled; public TShockAPI.PacketTypes MsgID; public Message Msg = new(); public int Index, Length; }
    public class Message { public int whoAmI; public byte[] readBuffer = []; }
}
namespace TShockAPI
{
    public enum PacketTypes { ContinueConnecting2, PasswordSend, PasswordRequired, WorldInfo }
    public enum ConnectionState { AssigningPlayerSlot, AwaitingPlayerInfo }
    public static class Permissions { public const string bypassssc = "bypass", ignorestackhackdetection = "stack", usebanneditem = "banned"; }
    public static class TShock
    {
        public static string SavePath = ""; public static IDbConnection DB = null!;
        public static TSPlayer?[] Players = new TSPlayer[10]; public static Logging Log = new();
        public static UserManager UserAccounts = new(); public static Groups Groups = new(); public static CharacterDB CharacterDB = new();
        public static BanManager Bans = new(); public static Configuration Config = new(); public static Rests.Rest RestApi = new();
    }
    public class Configuration { public Configuration Settings => this; public string DefaultRegistrationGroupName = "default"; public int MaximumLoginAttempts = 3; public bool AllowRegisterAnyUsername, DisableUUIDLogin; }
    public delegate void CommandDelegate(CommandArgs args);
    public sealed class CommandArgs { public TSPlayer Player = null!; public List<string> Parameters = new(); }
    public sealed class Command
    {
        public bool AllowServer = true, DoLog = true;
        public List<string> Names, Permissions; public CommandDelegate CommandDelegate;
        public Command(List<string> permissions, CommandDelegate run, params string[] names) { Permissions = permissions; CommandDelegate = run; Names = names.ToList(); }
    }
    public static class Commands { public static List<Command> ChatCommands = new(); }
    public class Logging { public void ConsoleInfo(string text) { } public void ConsoleDebug(string text) { } public void ConsoleError(string text) { Console.Error.WriteLine(text); } }
    public class BanManager { public Dictionary<int, Ban> Bans = new(); }
    public class Ban { public string Identifier = ""; public DateTime BanDateTime, ExpirationDateTime; }
    public class Groups { public object GetGroupByName(string name) => name; public bool AssertGroupValid(TSPlayer player, object group, bool kick) => true; }
    public class UserManager
    {
        public Dictionary<string, DB.UserAccount> Accounts = new(StringComparer.OrdinalIgnoreCase);
        public DB.UserAccount? GetUserAccountByName(string name) => Accounts.GetValueOrDefault(name);
        public void SetUserAccountUUID(DB.UserAccount account, string uuid) => account.UUID = uuid;
        public void AddUserAccount(DB.UserAccount account) { account.ID = Accounts.Count + 1; Accounts.Add(account.Name, account); }
    }
    public class CharacterDB { public PlayerData GetPlayerData(TSPlayer player, int id) => new(false); public void InsertPlayerData(TSPlayer player) { } public bool IsSeededAppearanceMissing(PlayerData data) => false; public void SyncSeededAppearance(DB.UserAccount account, TSPlayer player) { } }
    public class PlayerData(bool value)
    {
        public void CopyCharacter(TSPlayer player) { }
        public void RestoreCharacter(TSPlayer player) { player.CharacterRestores++; player.LoginEvents.Add("RestoreCharacter"); }
    }
    public class TSPlayer
    {
        public string Name = "", UUID = "", IP = "127.0.0.1"; public int Index, State, LoginAttempts, PostLoginCalls, CharacterRestores; public bool IsLoggedIn, RequiresPassword, IsDisabledForSSC, LoginFailsBySsi, IsDisabledForStackDetection, IsDisabledForBannedWearable, Kicked;
        public string KickMessage = "";
        public List<string> LoginEvents = new(); public int WorldInfoState = -1;
        public bool ReceivedInfo = true, Active = true, ConnectionAlive = true; public object? Group, tempGroup; public PlayerData? DataWhenJoined, PlayerData; public DB.UserAccount? Account;
        public void Kick(string message, bool force, bool silent = false) { Kicked = true; KickMessage = message; }
        public void SendErrorMessage(string text) { } public void SendSuccessMessage(string text) { }
        public bool HasPermission(string permission) => false;
    }
}
namespace TShockAPI.DB
{
    public class UserAccount { public string Name = "", UUID = "", Group = "", Password = ""; public int ID; public void CreateBCryptHash(string pass) => Password = BCrypt.Net.BCrypt.HashPassword(pass, 4); public bool VerifyPassword(string pass) => BCrypt.Net.BCrypt.Verify(pass, Password); }
    public class UserAccountExistsException : Exception { }
}
namespace TsWebQqBind { public static class UserAccountHelper { public static TShockAPI.DB.UserAccount? FindUserAccountByName(string name) => TShock.UserAccounts.GetUserAccountByName(name); } }
namespace TShockAPI.Hooks
{
    public class PlayerPreLoginEventArgs { public bool Handled; public TSPlayer Player = null!; public string LoginName = "", Password = ""; }
    public static class PlayerHooks
    {
        public static event Action<PlayerPreLoginEventArgs>? PlayerPreLogin;
        public static bool OnPlayerPreLogin(TSPlayer player, string name, string password) { var args = new PlayerPreLoginEventArgs { Player = player, LoginName = name, Password = password }; Invoke(args); return args.Handled; }
        public static void OnPlayerPostLogin(TSPlayer player) { player.PostLoginCalls++; player.LoginEvents.Add("PostLogin"); }
        public static void Invoke(PlayerPreLoginEventArgs args) => PlayerPreLogin?.Invoke(args);
    }
}
namespace Rests
{
    public class RestCommand { public string UriTemplate; public Func<RestRequestArgs, object> Run; public RestCommand(string route, Func<RestRequestArgs, object> run) { UriTemplate = route; Run = run; } }
    public sealed class SecureRestCommand(string route, Func<RestRequestArgs, object> run, string permission) : RestCommand(route, run) { }
    public sealed class Rest { private readonly List<RestCommand> commands = new(); public void Register(RestCommand command) => commands.Add(command); public IReadOnlyList<RestCommand> Routes => commands; }
    public class RestRequestArgs { public Dictionary<string, string> Parameters = new(); }
    public class RestObject : Dictionary<string, object> { public RestObject(string status = "200") { } }
}
