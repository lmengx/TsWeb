using Newtonsoft.Json.Linq;
using TerrariaApi.Server;
using TShockAPI;
using TsWeb.Login;
using TsWebQqBind;
using TsWebRegistration;

public static class RegistrationChecks
{
    private static void Check(bool value, string message) { if (!value) throw new Exception(message); }
    public static void Run(QqCredentialSync sync)
    {
        string mode = "auto";
        var policy = new RegistrationPolicy(() => mode);
        GetDataEventArgs Packet(TSPlayer player, PacketTypes type, string? password = null)
        {
            TShock.Players[player.Index] = player;
            using var buffer = new MemoryStream(); using var writer = new BinaryWriter(buffer);
            if (password != null) writer.Write(password);
            var bytes = buffer.ToArray();
            var packet = new GetDataEventArgs { MsgID = type, Msg = new Message { whoAmI = player.Index, readBuffer = bytes }, Length = bytes.Length + 1 };
            ServerApi.Hooks.NetGetData.Invoke(packet); return packet;
        }
        foreach (var registrationFirst in new[] { true, false })
        {
            if (registrationFirst) ServerApi.Hooks.NetGetData.Register(new TerrariaPlugin(), policy.OnData);
            using (var qq = new QqLogin(new TerrariaPlugin(), sync))
            {
                if (!registrationFirst) ServerApi.Hooks.NetGetData.Register(new TerrariaPlugin(), policy.OnData);
                Check(LoginProviders.Resolve("hErO") == 1 && !policy.CanRegister("Hero"), "QQ publishes case-insensitive ownership before packet handling");
                foreach (var nextMode in new[] { "default", "auto", "block" })
                {
                    mode = nextMode;
                    var stranger = new TSPlayer { Name = "Hero", UUID = "wrong", Index = 8 };
                    Packet(stranger, PacketTypes.ContinueConnecting2);
                    Check(stranger.RequiresPassword && !stranger.Kicked && TShock.UserAccounts.Accounts.Count == 0, "QQ bypasses whitelist but never auto-registers unverified name: " + mode);
                    Packet(stranger, PacketTypes.PasswordSend, "wrong-password");
                    Check(stranger.Kicked && !stranger.IsLoggedIn && TShock.UserAccounts.Accounts.Count == 0, "wrong QQ password never creates Users account");
                }
                var owner = new TSPlayer { Name = "Hero", UUID = "123abc", Index = 8 };
                mode = "block"; Packet(owner, PacketTypes.ContinueConnecting2);
                Check(owner.IsLoggedIn && TShock.UserAccounts.Accounts.Count == 1, "verified QQ UUID may create local account through whitelist");
                TShock.UserAccounts.Accounts.Clear();
                ServerApi.Hooks.NetGetData.Deregister(new TerrariaPlugin(), policy.OnData);
            }
            Check(!LoginProviders.Contains("qq-bind"), "QQ unload withdraws declaration");
        }
        using (var unavailable = LoginProviders.Publish("qq-bind", _ => 2))
        {
            var player = new TSPlayer { Name = "Hero", Index = 8 }; TShock.Players[8] = player;
            mode = "auto";
            var packet = new GetDataEventArgs { MsgID = PacketTypes.ContinueConnecting2, Msg = new Message { whoAmI = 8 } };
            policy.OnData(packet);
            Check(packet.Handled && player.Kicked && TShock.UserAccounts.Accounts.Count == 0, "reserved unavailable QQ name fails closed");
            Check(!policy.CanRegister("Hero"), "manual registration cannot steal reserved QQ name");
        }
        using (var broken = LoginProviders.Publish("broken", _ => throw new Exception()))
            Check(LoginProviders.Resolve("Hero") == 2, "provider failure cannot open automatic registration");
        ServerApi.Plugins.Add(new PluginContainer { Plugin = new TsWebQqBind.QqBindPlugin() });
        var incompatible = new TSPlayer { Name = "Hero", Index = 8 }; TShock.Players[8] = incompatible;
        var mixedPacket = new GetDataEventArgs { MsgID = PacketTypes.ContinueConnecting2, Msg = new Message { whoAmI = 8 } };
        policy.OnData(mixedPacket);
        Check(incompatible.Kicked && mixedPacket.Handled && !policy.CanRegister("Hero"), "old QQ receiver without ownership declaration never permits takeover during upgrade");
        ServerApi.Plugins.Clear();
        var old = LoginProviders.Publish("replacement", _ => 1);
        using (var replacement = LoginProviders.Publish("replacement", _ => 2))
        { old.Dispose(); Check(LoginProviders.Resolve("Hero") == 2, "old dispose cannot withdraw replacement provider"); }

        ServerApi.Hooks.NetGetData.Register(new TerrariaPlugin(), policy.OnData);
        var ordinary = new TSPlayer { Name = "Ordinary", Index = 8, UUID = "abc" };
        mode = "default"; Check(!Packet(ordinary, PacketTypes.ContinueConnecting2).Handled && TShock.UserAccounts.Accounts.Count == 0 && policy.CanRegister("Ordinary"), "default preserves native registration");
        mode = "block"; Check(Packet(ordinary, PacketTypes.ContinueConnecting2).Handled && ordinary.Kicked, "whitelist rejects unregistered ordinary names");
        ordinary.Kicked = false; mode = "auto"; Packet(ordinary, PacketTypes.ContinueConnecting2);
        Check(ordinary.IsLoggedIn && ordinary.Account?.UUID == "abc", "ordinary automatic registration persists device and logs in");
        // A later TShock handler must never see an unconsumed successful auto-login packet.
        var nativeConnections = 0;
        void NativeConnection(GetDataEventArgs packet)
        {
            if (packet.Handled || packet.MsgID != PacketTypes.ContinueConnecting2) return;
            nativeConnections++;
            var player = TShock.Players[packet.Msg.whoAmI]!;
            if (TShock.Config.Settings.DisableUUIDLogin) player.RequiresPassword = true;
            else TShockAPI.Hooks.PlayerHooks.OnPlayerPostLogin(player);
        }
        ServerApi.Hooks.NetGetData.Register(new TerrariaPlugin(), NativeConnection);
        try
        {
            foreach (var disableUuid in new[] { false, true })
            {
                TShock.Config.Settings.DisableUUIDLogin = disableUuid;
                var newcomer = new TSPlayer { Name = "Newcomer-" + disableUuid, Index = 8, UUID = "new-device", State = (int)ConnectionState.AssigningPlayerSlot };
                var beforeWorldInfo = Terraria.NetMessage.Sent.Count(p => p.Type == (int)PacketTypes.WorldInfo && p.Index == newcomer.Index);
                var packet = Packet(newcomer, PacketTypes.ContinueConnecting2);
                Check(packet.Handled && nativeConnections == 0, "automatic registration consumes connection before native handler");
                Check(newcomer.IsLoggedIn && !newcomer.RequiresPassword && newcomer.PostLoginCalls == 1, "auto-login emits exactly one PostLogin with UUID login enabled or disabled");
                Check(newcomer.CharacterRestores == 1, "automatic registration restores SSC exactly once");
                Checks.CheckConnectionLogin(newcomer, "automatic registration");
                Check(newcomer.State == (int)ConnectionState.AwaitingPlayerInfo && Terraria.NetMessage.Sent.Count(p => p.Type == (int)PacketTypes.WorldInfo && p.Index == newcomer.Index) == beforeWorldInfo + 1, "consumed connection still advances handshake and sends world info once");
                policy.OnData(new GetDataEventArgs { MsgID = PacketTypes.ContinueConnecting2, Msg = new Message { whoAmI = newcomer.Index } });
                Checks.CheckConnectionLogin(newcomer, "repeated automatic registration packet");
            }
        }
        finally
        {
            ServerApi.Hooks.NetGetData.Deregister(new TerrariaPlugin(), NativeConnection);
            TShock.Config.Settings.DisableUUIDLogin = false;
        }
        Terraria.Main.ServerSideCharacter = false;
        try
        {
            var noSsc = new TSPlayer { Name = "Newcomer-no-ssc", Index = 8, UUID = "new-device" };
            Packet(noSsc, PacketTypes.ContinueConnecting2);
            Check(noSsc.IsLoggedIn, "automatic registration remains available with SSC disabled");
            Checks.CheckConnectionLogin(noSsc, "automatic registration without SSC");
        }
        finally { Terraria.Main.ServerSideCharacter = true; }
        var existing = new TSPlayer { Name = "Ordinary", Index = 8, UUID = "different" }; mode = "block";
        Check(!Packet(existing, PacketTypes.ContinueConnecting2).Handled && !existing.IsLoggedIn, "existing local account still requires native verification");
        var banned = new TSPlayer { Name = "Banned", Index = 8, UUID = "badd" };
        TShock.Bans.Bans[0] = new Ban { Identifier = "uuid:badd", BanDateTime = DateTime.UtcNow.AddMinutes(-1), ExpirationDateTime = DateTime.UtcNow.AddMinutes(1) };
        mode = "auto"; Packet(banned, PacketTypes.ContinueConnecting2);
        Check(banned.Kicked && !TShock.UserAccounts.Accounts.ContainsKey("Banned"), "automatic registration enforces bans");
        Check(banned.LoginEvents.Count == 0, "banned registration never sends world info or restores a character");
        TShock.Bans.Bans.Clear(); TShock.UserAccounts.Accounts.Clear();
        ServerApi.Hooks.NetGetData.Deregister(new TerrariaPlugin(), policy.OnData);

        var loginConfig = new RegistrationConfig("default", true, "密码错误\n新提示");
        var login = new OrdinaryLogin(() => loginConfig);
        ServerApi.Hooks.NetGetData.Register(new TerrariaPlugin(), login.OnData);
        try
        {
            var account = new TShockAPI.DB.UserAccount { Name = "Local", UUID = "old", Group = "default" };
            account.CreateBCryptHash("correct"); TShock.UserAccounts.AddUserAccount(account);
            var wrong = new TSPlayer { Name = "Local", Index = 8, UUID = "new" };
            Check(Packet(wrong, PacketTypes.ContinueConnecting2).Handled && wrong.RequiresPassword, "registration owns ordinary password challenge without anti-cheat");
            Check(Packet(wrong, PacketTypes.PasswordSend, "wrong").Handled && wrong.Kicked && wrong.KickMessage == loginConfig.KickPasswordMessage && !wrong.IsLoggedIn, "ordinary wrong password uses configured multiline kick message");
            Check(wrong.LoginEvents.Count == 0, "failed ordinary password never sends world info or restores a character");
            var owner = new TSPlayer { Name = "Local", Index = 8, UUID = "new", State = (int)ConnectionState.AssigningPlayerSlot };
            Packet(owner, PacketTypes.ContinueConnecting2); Packet(owner, PacketTypes.PasswordSend, "correct");
            Check(owner.IsLoggedIn && owner.PostLoginCalls == 1 && owner.CharacterRestores == 1 && account.UUID == "new", "ordinary password success persists UUID, restores SSC and logs in once");
            Checks.CheckConnectionLogin(owner, "ordinary password login");
            Packet(owner, PacketTypes.PasswordSend, "correct"); Check(owner.PostLoginCalls == 1, "duplicate password cannot replay login");
            Checks.CheckConnectionLogin(owner, "duplicate ordinary password packet");
            Terraria.Main.ServerSideCharacter = false;
            try
            {
                var noSscAccount = new TShockAPI.DB.UserAccount { Name = "LocalNoSsc", UUID = "old", Group = "default" };
                noSscAccount.CreateBCryptHash("correct"); TShock.UserAccounts.AddUserAccount(noSscAccount);
                var noSsc = new TSPlayer { Name = "LocalNoSsc", Index = 8, UUID = "new" };
                Packet(noSsc, PacketTypes.ContinueConnecting2); Packet(noSsc, PacketTypes.PasswordSend, "correct");
                Check(noSsc.IsLoggedIn, "ordinary password login remains available with SSC disabled");
                Checks.CheckConnectionLogin(noSsc, "ordinary password login without SSC");
            }
            finally { Terraria.Main.ServerSideCharacter = true; }
            var challenge = new TSPlayer { Name = "Local", Index = 8, UUID = "next" };
            Packet(challenge, PacketTypes.ContinueConnecting2);
            var replacement = new TSPlayer { Name = "Local", Index = 8, UUID = "next" };
            Check(!Packet(replacement, PacketTypes.PasswordSend, "correct").Handled && !replacement.IsLoggedIn, "pending challenge cannot leak across reused slots");
            login.Forget(8);
            Check(!Packet(challenge, PacketTypes.PasswordSend, "correct").Handled, "leave clears pending state");
            using (var claim = LoginProviders.Publish("qq-bind", _ => 1))
                Check(!Packet(challenge, PacketTypes.ContinueConnecting2).Handled, "ordinary verifier defers QQ owned names");
            loginConfig = loginConfig with { LoginFix = false };
            Check(!Packet(challenge, PacketTypes.ContinueConnecting2).Handled, "registration login switch works independently");
            loginConfig = loginConfig with { LoginFix = true };
            TShock.Bans.Bans[0] = new Ban { Identifier = "acc:Local", BanDateTime = DateTime.UtcNow.AddMinutes(-1), ExpirationDateTime = DateTime.UtcNow.AddMinutes(1) };
            var bannedLogin = new TSPlayer { Name = "Local", Index = 8, UUID = "banned-device" };
            Packet(bannedLogin, PacketTypes.ContinueConnecting2); Packet(bannedLogin, PacketTypes.PasswordSend, "correct");
            Check(bannedLogin.Kicked && !bannedLogin.IsLoggedIn && account.UUID == "new", "password challenge cannot bypass bans");
            Check(bannedLogin.LoginEvents.Count == 0, "banned ordinary login never sends world info or restores a character");
        }
        finally { login.Clear(); ServerApi.Hooks.NetGetData.Deregister(new TerrariaPlugin(), login.OnData); TShock.Bans.Bans.Clear(); TShock.UserAccounts.Accounts.Clear(); }

        var nativeCalls = 0;
        var native = new Command(new List<string> { "register" }, args =>
        {
            nativeCalls++;
            var name = args.Parameters.Count == 1 ? args.Player.Name
                : args.Parameters.Count == 2 && TShock.Config.Settings.AllowRegisterAnyUsername ? args.Parameters[0] : null;
            if (name == null || TShock.UserAccounts.GetUserAccountByName(name) != null) return;
            TShock.UserAccounts.AddUserAccount(new TShockAPI.DB.UserAccount { Name = name, UUID = args.Player.UUID });
        }, "register", "reg");
        Commands.ChatCommands.Add(native);
        var folder = Path.Combine(TShock.SavePath, "TSWeb"); Directory.CreateDirectory(folder);
        var legacy = Path.Combine(folder, "config.json");
        File.WriteAllText(legacy, "{\"AutoRegisterMode\":\"block\",\"other\":true}");
        using (var plugin = new RegistrationPlugin(new Terraria.Main()))
        {
            plugin.Initialize();
            Check(!Commands.ChatCommands.Contains(native), "native register temporarily replaced");
            var config = TShock.RestApi.Routes.Single(r => r.UriTemplate == "/data/registration/config");
            Check(JObject.FromObject(config.Run(new())).Value<string>("mode") == "default", "old config ignored");
            var setter = TShock.RestApi.Routes.Single(r => r.UriTemplate == "/data/registration/config/set");
            var request = new Rests.RestRequestArgs(); request.Parameters["mode"] = "auto"; setter.Run(request);
            Check(JObject.Parse(File.ReadAllText(Path.Combine(folder, "Registration.json"))).Value<string>("mode") == "auto", "mode saved to independent configuration");
            request.Parameters["mode"] = "invalid"; Check(JObject.FromObject(setter.Run(request)).Value<string>("status") == "400", "invalid mode rejected");
            request.Parameters["mode"] = "default"; setter.Run(request);
            Commands.ChatCommands.Single(c => c.Names.Contains("register")).CommandDelegate(new CommandArgs { Player = new TSPlayer { Name = "Visitor" } });
            Check(nativeCalls == 1, "default forwards original register handler");
            using var claim = LoginProviders.Publish("qq-bind", name => name.Equals("Hero", StringComparison.OrdinalIgnoreCase) ? 1 : name == "Unavailable" ? 2 : 0);
            var register = Commands.ChatCommands.Single(c => c.Names.Contains("register"));
            register.CommandDelegate(new CommandArgs { Player = new TSPlayer { Name = "Hero" } });
            Check(nativeCalls == 1, "QQ names cannot reach native register even in default mode");
            TShock.Config.Settings.AllowRegisterAnyUsername = true;
            try
            {
                var visitor = new TSPlayer { Name = "Visitor", UUID = "attacker-device" };
                foreach (var reserved in new[] { "Hero", "hErO", "Unavailable" })
                {
                    register.CommandDelegate(new CommandArgs { Player = visitor, Parameters = new() { reserved, "attacker-password" } });
                    Check(nativeCalls == 1 && TShock.UserAccounts.GetUserAccountByName(reserved) == null, "explicit username cannot claim a reserved QQ account: " + reserved);
                }
                register.CommandDelegate(new CommandArgs { Player = visitor, Parameters = new() { "OtherVisitor", "password" } });
                Check(nativeCalls == 2 && TShock.UserAccounts.GetUserAccountByName("OtherVisitor")?.UUID == visitor.UUID, "ordinary explicit usernames still reach native registration");
                register.CommandDelegate(new CommandArgs { Player = visitor, Parameters = new() { "password" } });
                Check(nativeCalls == 3 && TShock.UserAccounts.GetUserAccountByName("Visitor") != null, "ordinary one-argument registration preserved");
                TShock.Config.Settings.AllowRegisterAnyUsername = false;
                register.CommandDelegate(new CommandArgs { Player = visitor, Parameters = new() { "NotAllowed", "password" } });
                Check(nativeCalls == 4 && TShock.UserAccounts.GetUserAccountByName("NotAllowed") == null, "native syntax validation retained when explicit usernames disabled");
                register.CommandDelegate(new CommandArgs { Player = new TSPlayer { Name = "Hero" }, Parameters = new() { "AnotherVisitor", "password" } });
                Check(nativeCalls == 4, "QQ character cannot escape ownership with an explicit ordinary username");
            }
            finally { TShock.Config.Settings.AllowRegisterAnyUsername = false; TShock.UserAccounts.Accounts.Clear(); }
        }
        Check(Commands.ChatCommands.Contains(native) && TShock.RestApi.Routes.Count == 0, "unload restores native command and removes owned REST routes");
        Check(JObject.Parse(File.ReadAllText(legacy)).Value<bool>("other"), "legacy shared file preserved");
        Commands.ChatCommands.Clear();
        Console.WriteLine("registration cooperation checks passed");
    }
}

namespace TsWebQqBind { public sealed class QqBindPlugin : TerrariaPlugin { } }
