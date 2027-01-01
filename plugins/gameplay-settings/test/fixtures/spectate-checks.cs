using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using TsWeb.GameInfo;
using TsWebGameplay;
using TShockAPI;
using TerrariaApi.Server;

internal static class SpectateChecks
{
    public static int Run()
    {
        int checks = 0;
        void Check(bool value, string label)
        {
            if (!value) throw new Exception(label);
            checks++;
        }
        short Request(PvpModeController controller, TSPlayer viewer, short target, bool expectedHandled)
        {
            var buffer = new byte[8];
            buffer[2] = (byte)viewer.Index;
            buffer[3] = (byte)target;
            buffer[4] = (byte)(target >> 8);
            var packet = new GetDataEventArgs
            {
                MsgID = (PacketTypes)150,
                Index = 2,
                Length = 4,
                Msg = new() { whoAmI = viewer.Index, readBuffer = buffer },
            };
            typeof(PvpModeController).GetMethod("OnGetData", BindingFlags.NonPublic | BindingFlags.Instance)!
                .Invoke(controller, new object[] { packet });
            Check(packet.Handled == expectedHandled, "spectate target request policy");
            return System.Buffers.Binary.BinaryPrimitives.ReadInt16LittleEndian(buffer.AsSpan(3, 2));
        }

        TShock.Players = new TSPlayer?[16];
        TSPlayer Add(int index, int account, int team)
        {
            var player = new TSPlayer { Index = index, Account = new() { ID = account }, Team = team, TPlayer = new() { whoAmI = index } };
            TShock.Players[index] = player;
            return player;
        }
        var viewer = Add(0, 1, 1);
        var teammate = Add(1, 2, 1);
        Add(2, 3, 2);
        var teams = new Dictionary<int, int> { [1] = 1, [2] = 1, [3] = 2 };
        var admins = new HashSet<int>();
        using var controller = new PvpModeController(new(), id => teams.TryGetValue(id, out var team) ? team : null, admins.Contains);
        controller.Configure("randomTeams");

        Request(controller, viewer, 1, false);
        Check(Request(controller, viewer, 2, false) == teammate.Index, "enemy target request redirects to an online teammate");
        Request(controller, viewer, -1, false);
        viewer.TPlayer.spectating = 2;
        controller.Tick();
        Check(viewer.TPlayer.spectating == teammate.Index, "existing enemy spectate switches to an online teammate");
        viewer.TPlayer.spectating = teammate.Index;
        controller.Tick();
        Check(viewer.TPlayer.spectating == teammate.Index, "same-team spectate remains allowed");
        admins.Add(viewer.Account!.ID);
        Check(Request(controller, viewer, 2, false) == 2, "spectate admin can select an enemy player directly");
        admins.Clear();
        TShock.Players[1] = null;
        viewer.TPlayer.spectating = 2;
        controller.Tick();
        Check(viewer.TPlayer.spectating == -1, "no available teammate exits invalid spectating cleanly");
        return checks;
    }
}

internal static class TeamAssignmentChecks
{
    public static int Run()
    {
        int checks = 0;
        void Check(bool value, string label)
        {
            if (!value) throw new Exception(label);
            checks++;
        }
        var dir = Path.Combine(Path.GetTempPath(), "gameplay-team-checks-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            var file = Path.Combine(dir, "state.json");
            var world = new WorldSnapshot(true, "0", "test");
            var accounts = Enumerable.Range(1, 30).ToDictionary(id => id, id => "player" + id);
            var store = new GameplayStateStore(file);
            var config = new GameplayConfig("inherit", "randomTeams") { EnabledTeams = [2, 4] };
            store.Operate("enabled-teams-operation-01", 0, "0", world, accounts, config, "admin");
            Check(store.State.Assignments.Count == accounts.Count && store.State.Assignments.Values.All(a => a.Team is 2 or 4),
                "new accounts only receive enabled teams");

            var moved = store.AssignTeam("manual-assignment-operation-1", store.State.Revision, "0", world, 1, 4, "admin");
            Check(store.State.Assignments[1].Team == 4 && moved.AccountId == 1 && moved.Team == 4,
                "manual assignment is saved and recorded");
            store = new GameplayStateStore(file);
            Check(store.State.Assignments[1].Team == 4 && store.State.Operations.Last().Kind == "assign",
                "manual assignment survives restart");
            try
            {
                store.AssignTeam("disabled-team-operation-1", store.State.Revision, "0", world, 1, 3, "admin");
                throw new Exception("disabled team assignment accepted");
            }
            catch (GameplayException exception) { Check(exception.Status == 400, "disabled team assignment rejected"); }

            var fewerTeams = config with { EnabledTeams = [1, 4] };
            store.Operate("disable-team-operation-001", store.State.Revision, "0", world, accounts, fewerTeams, "admin");
            Check(store.State.Assignments.Values.All(a => a.Team is 1 or 4), "disabling a team migrates all assigned accounts");
            return checks;
        }
        finally { Directory.Delete(dir, true); }
    }
}

internal static class CooldownMinuteChecks
{
    public static int Run()
    {
        int checks = 0;
        void Check(bool value, string label) { if (!value) throw new Exception(label); checks++; }
        var dir = Path.Combine(Path.GetTempPath(), "gameplay-minute-checks-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            var file = Path.Combine(dir, "state.json");
            var world = new WorldSnapshot(true, "0", "test");
            var accounts = new Dictionary<int, string> { [1] = "player" };
            var config = new GameplayConfig("inherit", "randomTeams")
            {
                AllowPlayerTeamSwitch = true, TeamSwitchCooldownEnabled = true,
                TeamSwitchCooldownMinutes = 5, EnabledTeams = [1, 2],
            };
            var store = new GameplayStateStore(file);
            store.Operate("minute-config-operation-01", 0, "0", world, accounts, config, "admin");
            int original = store.State.Assignments[1].Team, target = original == 1 ? 2 : 1;
            var now = new DateTime(2026, 11, 5, 12, 0, 0, DateTimeKind.Utc);
            Check(store.TrySwitchTeam(1, target, "player", now) == null, "first minute switch succeeds");
            Check(store.State.TeamSwitchCooldowns[1] == now.AddMinutes(5), "five minutes means exactly 300 seconds");
            store = new GameplayStateStore(file);
            long revision = store.State.Revision;
            Check(store.State.Config.TeamSwitchCooldownMinutes == 5 && store.State.TeamSwitchCooldowns[1] == now.AddMinutes(5),
                "minute policy and absolute deadline survive restart");
            Check(store.TrySwitchTeam(1, original, "player", now.AddSeconds(299)) == now.AddMinutes(5) && store.State.Revision == revision,
                "switch before deadline is rejected without writing");
            Check(store.TrySwitchTeam(1, original, "player", now.AddMinutes(5)) == null &&
                store.State.TeamSwitchCooldowns[1] == now.AddMinutes(10), "switch at exact deadline succeeds and restarts minute cooldown");

            var hoursConfig = config with { TeamSwitchCooldownMinutes = 180 };
            long oldRevision = store.State.Revision;
            const string operationId = "legacy-hours-operation-01";
            store.Operate(operationId, oldRevision, "0", world, accounts, hoursConfig, "admin");
            var deadline = store.State.TeamSwitchCooldowns[1];
            var oldRequest = JObject.Parse(JsonConvert.SerializeObject(new { kind = "save", revision = oldRevision, worldId = "0", config = hoursConfig }, GameplayStateStore.Json));
            ((JObject)oldRequest["config"]!).Property("teamSwitchCooldownMinutes")!.Replace(new JProperty("teamSwitchCooldownHours", 3));
            string fingerprint = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(oldRequest.ToString(Formatting.None))));
            var old = JObject.Parse(File.ReadAllText(file));
            // Construct a v1.3.7 snapshot including historical before/after rules.
            foreach (var property in old.Descendants().OfType<JProperty>().Where(p => p.Name == "teamSwitchCooldownMinutes").ToArray())
                property.Replace(new JProperty("teamSwitchCooldownHours", 3));
            ((JObject)old["operations"]!.Last!)["fingerprint"] = fingerprint;
            File.WriteAllText(file, old.ToString());
            store = new GameplayStateStore(file);
            Check(store.State.Config.TeamSwitchCooldownMinutes == 180 && store.State.Operations.All(o =>
                o.BeforeConfig.TeamSwitchCooldownMinutes == 180 && o.AfterConfig.TeamSwitchCooldownMinutes == 180),
                "legacy hours convert in current rules and historical receipts");
            Check(store.State.TeamSwitchCooldowns[1] == deadline, "unit migration preserves an existing absolute cooldown");
            string unchanged = File.ReadAllText(file);
            var replay = store.Operate(operationId, oldRevision, "0", world, accounts, hoursConfig, "admin",
                _ => throw new Exception("replay must not change native settings"));
            Check(replay.Id == operationId && File.ReadAllText(file) == unchanged, "old receipt replay is idempotent after unit migration");
            try
            {
                store.Operate(operationId, oldRevision, "0", world, accounts, hoursConfig with { TeamSwitchCooldownMinutes = 5 }, "admin");
                throw new Exception("changed legacy operation was accepted");
            }
            catch (GameplayException e) { Check(e.Status == 409, "legacy receipt still rejects a different duration"); }
            store.Operate("after-unit-migration-save", store.State.Revision, "0", world, accounts, config, "admin");
            Check(!File.ReadAllText(file).Contains("teamSwitchCooldownHours") && store.State.TeamSwitchCooldowns[1] == deadline,
                "next save persists canonical minutes and keeps active cooldowns");
            var conflict = JObject.Parse(JsonConvert.SerializeObject(config, GameplayStateStore.Json));
            conflict["teamSwitchCooldownHours"] = 3;
            try
            {
                JsonConvert.DeserializeObject<GameplayConfig>(conflict.ToString(), GameplayStateStore.Json);
                throw new Exception("conflicting cooldown units were accepted");
            }
            catch (Exception e) when (e is JsonSerializationException || e.InnerException is JsonSerializationException)
            { Check(true, "conflicting legacy and minute values are rejected"); }
            var remaining = typeof(PvpModeController).GetMethod("Remaining", BindingFlags.NonPublic | BindingFlags.Static)!;
            Check((string)remaining.Invoke(null, new object[] { TimeSpan.FromMinutes(125) })! == "125 分钟 0 秒",
                "player countdown uses total minutes above an hour");
            return checks;
        }
        finally { Directory.Delete(dir, true); }
    }
}

internal static class TeamSwitchChecks
{
    public static int Run()
    {
        int checks = 0;
        void Check(bool value, string label) { if (!value) throw new Exception(label); checks++; }
        var dir = Path.Combine(Path.GetTempPath(), "gameplay-switch-checks-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            var file = Path.Combine(dir, "state.json");
            var world = new WorldSnapshot(true, "0", "test");
            var config = new GameplayConfig("inherit", "randomTeams")
            {
                AllowPlayerTeamSwitch = true, TeamSwitchCooldownEnabled = true, TeamSwitchCooldownMinutes = 60,
                EnabledTeams = [1, 2],
            };
            var store = new GameplayStateStore(file);
            store.Operate("switch-config-operation-01", 0, "0", world, new Dictionary<int, string> { [1] = "player" }, config, "admin");
            var originalTeam = store.State.Assignments[1].Team;
            var targetTeam = originalTeam == 1 ? 2 : 1;
            TShock.Players = new TSPlayer?[16];
            var player = new TSPlayer { Index = 0, Account = new() { ID = 1 }, Team = originalTeam, Name = "player" };
            TShock.Players[0] = player;
            using (var controller = new PvpModeController(new(), id => store.State.Assignments.TryGetValue(id, out var a) ? a.Team : null,
                _ => false, () => store.State.Config.AllowPlayerTeamSwitch,
                id => store.State.TeamSwitchCooldowns.TryGetValue(id, out var until) ? until : null,
                (id, team, name) => store.TrySwitchTeam(id, team, name)))
            {
                controller.Configure("randomTeams");
                var first = new GetDataHandlers.PlayerTeamEventArgs { Player = player, Team = (byte)targetTeam };
                typeof(PvpModeController).GetMethod("OnTeam", BindingFlags.NonPublic | BindingFlags.Instance)!.Invoke(controller, new object?[] { null, first });
                Check(first.Handled && player.Team == originalTeam && player.Infos.Last().Contains("再次选择"), "first team click only asks for confirmation");
                var second = new GetDataHandlers.PlayerTeamEventArgs { Player = player, Team = (byte)targetTeam };
                typeof(PvpModeController).GetMethod("OnTeam", BindingFlags.NonPublic | BindingFlags.Instance)!.Invoke(controller, new object?[] { null, second });
                Check(player.Team == targetTeam && store.State.Assignments[1].Team == targetTeam, "second matching click switches and persists assignment");
                store = new GameplayStateStore(file);
                Check(store.State.TeamSwitchCooldowns.TryGetValue(1, out var until) && until > DateTime.UtcNow, "cooldown deadline survives restart");
                var legacyPath = Path.Combine(dir, "legacy.json");
                var legacy = JObject.Parse(File.ReadAllText(file));
                legacy.Remove("teamSwitchCooldowns");
                var legacyConfig = (JObject)legacy["config"]!;
                legacyConfig.Remove("allowPlayerTeamSwitch"); legacyConfig.Remove("teamSwitchCooldownEnabled"); legacyConfig.Remove("teamSwitchCooldownMinutes");
                File.WriteAllText(legacyPath, legacy.ToString());
                var migrated = new GameplayStateStore(legacyPath);
                Check(migrated.State.TeamSwitchCooldowns.Count == 0 && !migrated.State.Config.AllowPlayerTeamSwitch &&
                    !migrated.State.Config.TeamSwitchCooldownEnabled && migrated.State.Config.TeamSwitchCooldownMinutes == 60,
                    "older state defaults safely to disabled switching and one-hour policy");
                var reverseFirst = new GetDataHandlers.PlayerTeamEventArgs { Player = player, Team = (byte)originalTeam };
                typeof(PvpModeController).GetMethod("OnTeam", BindingFlags.NonPublic | BindingFlags.Instance)!.Invoke(controller, new object?[] { null, reverseFirst });
                var reverseSecond = new GetDataHandlers.PlayerTeamEventArgs { Player = player, Team = (byte)originalTeam };
                typeof(PvpModeController).GetMethod("OnTeam", BindingFlags.NonPublic | BindingFlags.Instance)!.Invoke(controller, new object?[] { null, reverseSecond });
                Check(player.Team == targetTeam && player.Errors.Last().Contains("冷却"), "active cooldown rejects switch and reports remaining time");
            }
            var disabled = config with { AllowPlayerTeamSwitch = false };
            store.Operate("disable-switch-operation-01", store.State.Revision, "0", world, new Dictionary<int, string> { [1] = "player" }, disabled, "admin");
            Check(!store.State.Config.AllowPlayerTeamSwitch, "administrator can close player switching");
            return checks;
        }
        finally { Directory.Delete(dir, true); }
    }
}
