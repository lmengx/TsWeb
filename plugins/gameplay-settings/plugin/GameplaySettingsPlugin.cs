using System.Collections.Concurrent;
using System.Reflection;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.Hooks;
using TsWeb.GameInfo;

namespace TsWebGameplay;

[ApiVersion(2, 1)]
public sealed class GameplaySettingsPlugin(Main game) : TerrariaPlugin(game)
{
    public override string Name => "GameplaySettings";
    public override string Author => "TSWeb";
    public override string Description => "玩法设置：中核、硬核、强制 PvP 与随机分队";
    public override Version Version => new(1, 3, 8);
    private GameplayStateStore store = null!;
    private readonly GameplayPrerequisites prerequisites = new();
    private DeathModeController? death;
    private PvpModeController? pvp;
    private HardcoreAccountController? hardcore;
    private readonly HashSet<RestCommand> routes = new(ReferenceEqualityComparer.Instance);
    private readonly ConcurrentQueue<Work> pending = new();
    private volatile bool stopping;
    private bool registered;
    private int ticks;
    private string? deathError, pvpError, storageError;
    private string effectiveDeath = "inherit", effectivePvp = "inherit";
    private sealed class Work(Func<object> execute)
    {
        public readonly Func<object> Execute = execute;
        public readonly TaskCompletionSource<object> Completion = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public int State;
    }
    public override void Initialize()
    {
        if (registered) return;
        stopping = false;
        try
        {
            store = new(Path.Combine(TShock.SavePath, "TSWeb", "GameplaySettings", "state.json"));
            hardcore = new(store);
            death = new(this, hardcore.RecordDeath);
            pvp = new(this, id => store.State.Assignments.TryGetValue(id, out var a) ? a.Team : null,
                id => store.State.Config.SpectatorAdmins.Contains(id),
                () => store.State.Config.AllowPlayerTeamSwitch,
                id => store.State.TeamSwitchCooldowns.TryGetValue(id, out var until) ? until : null,
                (id, team, name) => store.TrySwitchTeam(id, team, name));
            registered = true;
            ServerApi.Hooks.GamePostInitialize.Register(this, OnWorldReady);
            ServerApi.Hooks.GameUpdate.Register(this, OnUpdate);
            Main.OnTickForThirdPartySoftwareOnly += DrainIdle;
            PlayerHooks.PlayerPostLogin += OnLogin;
            GeneralHooks.ReloadEvent += OnReload;
            Route("config", _ => Snapshot());
            Route("status", _ => Snapshot());
            Route("config/set", a => Change(a, false));
            Route("teams/reset", a => Change(a, true));
            Route("teams/assign", ManageTeam);
            Route("operation", a => {
                var op = store.FindOperation(a.Parameters["operationId"] ?? "");
                if (op == null) throw new GameplayException(404, "尚未找到该操作，请核对当前设置或使用相同操作编号重试");
                return Snapshot(op);
            });
            Commands.ChatCommands.Add(new Command("tsweb.gameplay-settings.manage", StatusCommand, "gameplay"));
            if (!Main.gameMenu) Refresh();
        }
        catch { Cleanup(); throw; }
    }
    private IReadOnlyDictionary<int, string> Accounts() => TShock.Players
        .Where(p => p != null && p.RealPlayer && p.ConnectionAlive && p.IsLoggedIn && p.Account != null && p.Account.ID > 0)
        .GroupBy(p => p.Account.ID).ToDictionary(g => g.Key, g => g.First().Name);
    private string? Conflict() => ServerApi.Plugins.Any(p => p.Plugin != this &&
        (p.Plugin.Name == "ForceMediumcore" || HasLegacyPvpModule(p.Plugin.GetType())))
        ? "请先卸载旧版 ForceMediumcore／TSWeb，避免同时控制玩法" : null;
    private static bool HasLegacyPvpModule(Type type) => type.FullName == "TShockData.TShockData" &&
        (type.Assembly.GetType("TShockData.PvPLockManager", false) != null || type.Assembly.GetType("TShockData.TeamLockManager", false) != null);
    private string? CheckDeath(GameplayConfig config, bool automatic = false)
    {
        if (config.DeathMode == "inherit") return null;
        if (Conflict() is { } conflict) return conflict;
        if (!automatic && (!Main.ServerSideCharacter || !TShock.ServerSideCharacterConfig.Settings.Enabled)) return "SSC 尚未生效，请保存玩法以自动开启";
        if (!automatic && config.DeathMode == "hardcore" && config.HardcoreAccountDeath && !TShock.Config.Settings.RequireLogin)
            return "强制登录尚未生效，请保存玩法以自动开启";
        if (Main.IsJourneyMode) return "旅途世界暂不支持强制角色难度";
        var c = TShock.Config.Settings;
        if (!automatic && (c.SoftcoreOnly || (config.DeathMode == "mediumcore" && c.HardcoreOnly) || (config.DeathMode == "hardcore" && c.MediumcoreOnly)))
            return "请关闭与所选角色难度冲突的 SoftcoreOnly／MediumcoreOnly／HardcoreOnly";
        if (!automatic && config.DeathMode == "mediumcore" && (c.KickOnMediumcoreDeath || c.BanOnMediumcoreDeath)) return "请关闭中核死亡踢出和封禁";
        if (!automatic && config.DeathMode == "hardcore" && (c.KickOnHardcoreDeath || c.BanOnHardcoreDeath)) return "请关闭硬核死亡踢出和封禁";
        if (config.DeathMode == "hardcore" && ServerApi.Plugins.Any(p => p.Plugin.Name == "BossLimit" && p.Plugin.Version < new Version(1, 0, 2)))
            return "请将 Boss 限制更新至 1.0.2 或更高版本，避免临时幽灵复活硬核角色";
        return null;
    }
    private string? CheckPvp(GameplayConfig config, bool automatic = false)
    {
        if (config.PvpMode == "inherit") return null;
        if (Conflict() is { } conflict) return conflict;
        if (!automatic && !string.Equals(TShock.Config.Settings.PvPMode, "normal", StringComparison.OrdinalIgnoreCase)) return "请保存玩法以自动设置 PvPMode";
        if (!automatic && config.PvpMode == "randomTeams" && !TShock.Config.Settings.RequireLogin) return "强制登录尚未生效，请保存玩法以自动开启";
        return null;
    }
    private void ValidateEnvironment(GameplayConfig config, bool automatic)
    {
        config.Validate();
        if (CheckDeath(config, automatic) is { } de) throw new GameplayException(409, de);
        if (CheckPvp(config, automatic) is { } pe) throw new GameplayException(409, pe);
    }
    private void ValidateEnvironment(GameplayConfig config) => ValidateEnvironment(config, false);
    private void Refresh()
    {
        if (Main.gameMenu) return;
        var c = store.State.Config;
        deathError = CheckDeath(c); pvpError = CheckPvp(c);
        try
        {
            // Do not allocate teams while a conflict prevents the random mode from running.
            store.Observe(WorldIdentity.ReadReadySnapshot(), Accounts(), pvpError == null);
            storageError = null;
        }
        catch (Exception ex) { storageError = "玩法记录保存失败：" + ex.Message; }
        effectiveDeath = deathError == null ? c.DeathMode : "inherit";
        effectivePvp = pvpError == null ? c.PvpMode : "inherit";
        hardcore!.Configure(effectiveDeath == "hardcore" && c.HardcoreAccountDeath);
        death!.Configure(effectiveDeath, c.MediumcoreDrops);
        // When persistence fails, previously committed assignments stay valid; unassigned players remain gated.
        pvp!.Configure(effectivePvp);
    }
    private object Change(RestRequestArgs args, bool reset)
    {
        string id = args.Parameters["operationId"] ?? "";
        if (!long.TryParse(args.Parameters["expectedRevision"], out long revision) || revision < 0) throw new GameplayException(400, "设置版本无效");
        GameplayConfig? config = null;
        if (!reset)
        {
            var json = JObject.Parse(args.Parameters["config"] ?? "{}");
            if (json.ContainsKey("teamSwitchCooldownHours"))
            {
                if (json["teamSwitchCooldownHours"]?.Type != JTokenType.Integer ||
                    !int.TryParse(json["teamSwitchCooldownHours"]!.ToString(), out var oldHours) || oldHours is < 1 or > 168)
                    throw new GameplayException(400, "旧换队冷却小时值无效");
                if (json.ContainsKey("teamSwitchCooldownMinutes") && !JToken.DeepEquals(json["teamSwitchCooldownMinutes"], new JValue(oldHours * 60)))
                    throw new GameplayException(400, "换队冷却的小时值与分钟值冲突");
                json["teamSwitchCooldownMinutes"] = oldHours * 60;
                json.Remove("teamSwitchCooldownHours");
            }
            if (json.Properties().Count() is < 3 or > 10 || json["deathMode"]?.Type != JTokenType.String || json["pvpMode"]?.Type != JTokenType.String ||
                json["resetRandomTeamsOnWorldChange"]?.Type != JTokenType.Boolean) throw new GameplayException(400, "配置不完整");
            if (json.ContainsKey("enabledTeams") && (json["enabledTeams"] is not JArray enabledTeams || enabledTeams.Count is < 2 or > 5 || enabledTeams.Any(t => t?.Type != JTokenType.Integer)))
                throw new GameplayException(400, "随机分队至少启用两支不同队伍");
            if (json.ContainsKey("spectatorAdmins") && (json["spectatorAdmins"] is not JArray admins || admins.Count > 1024 || admins.Any(t => t?.Type != JTokenType.Integer || !int.TryParse(t.ToString(), out var id) || id <= 0) || admins.Select(t => int.Parse(t!.ToString())).Distinct().Count() != admins.Count))
                throw new GameplayException(400, "观战管理员账号列表无效");
            if (json.ContainsKey("hardcoreAccountDeath") && json["hardcoreAccountDeath"]?.Type != JTokenType.Boolean)
                throw new GameplayException(400, "账号硬核开关须为布尔值");
            foreach (var key in new[] { "allowPlayerTeamSwitch", "teamSwitchCooldownEnabled" })
                if (json.ContainsKey(key) && json[key]?.Type != JTokenType.Boolean) throw new GameplayException(400, "玩家换队规则开关须为布尔值");
            if (json.ContainsKey("teamSwitchCooldownMinutes") && (json["teamSwitchCooldownMinutes"]?.Type != JTokenType.Integer ||
                !int.TryParse(json["teamSwitchCooldownMinutes"]!.ToString(), out var minutes) || minutes is < 1 or > 10080))
                throw new GameplayException(400, "换队冷却时长须为 1 至 10080 分钟");
            if (json.ContainsKey("mediumcoreDrops") && (json["mediumcoreDrops"] is not JObject rules || rules.Properties().Count() != 3 || rules["enabled"]?.Type != JTokenType.Boolean ||
                new[] { "inventory", "equipment" }.Any(key => rules[key] is not JObject pair || pair.Properties().Count() != 2 ||
                    pair["range"]?.Type != JTokenType.Integer || pair["keep"]?.Type != JTokenType.Integer)))
                throw new GameplayException(400, "中核保留规则须填写开关、整数范围和保留格数");
            config = json.ToObject<GameplayConfig>(JsonSerializer.Create(GameplayStateStore.Json))!;
        }
        // An acknowledged operation remains queryable even if the environment has since changed.
        if (store.FindOperation(id) == null) ValidateEnvironment(config ?? store.State.Config, automatic: !reset);
        var op = store.Operate(id, revision, args.Parameters["expectedWorldId"] ?? "", WorldIdentity.ReadReadySnapshot(),
            Accounts(), config, args.Parameters["actor"] ?? "游戏服管理员",
            reset ? null : commit => prerequisites.Save(config!, () => ValidateEnvironment(config!), commit));
        Refresh();
        TShock.Log.ConsoleInfo($"[GameplaySettings] {op.Actor} {op.Kind}，设置版本 {op.Revision}，分队轮次 {op.Generation}");
        return Snapshot(op);
    }
    private object ManageTeam(RestRequestArgs args)
    {
        string id = args.Parameters["operationId"] ?? "";
        if (!long.TryParse(args.Parameters["expectedRevision"], out long revision) || revision < 0 ||
            !int.TryParse(args.Parameters["accountId"], out int accountId) || accountId <= 0 ||
            !int.TryParse(args.Parameters["team"], out int team)) throw new GameplayException(400, "分队操作信息无效");
        if (store.FindOperation(id) == null) ValidateEnvironment(store.State.Config);
        var op = store.AssignTeam(id, revision, args.Parameters["expectedWorldId"] ?? "", WorldIdentity.ReadReadySnapshot(),
            accountId, team, args.Parameters["actor"] ?? "游戏服管理员");
        Refresh();
        TShock.Log.ConsoleInfo($"[GameplaySettings] {op.Actor} 手动调整账号 {accountId} 至队伍 {team}，设置版本 {op.Revision}");
        return Snapshot(op);
    }
    private object Snapshot(OperationRecord? operation = null)
    {
        var world = WorldIdentity.ReadReadySnapshot(); var accounts = Accounts();
        return new {
            status = "200", config = store.State.Config, revision = store.State.Revision, operation,
            runtime = new {
                worldId = world.WorldId, worldName = world.WorldName, ready = world.Ready,
                sscEnabled = Main.ServerSideCharacter && TShock.ServerSideCharacterConfig.Settings.Enabled,
                requireLogin = TShock.Config.Settings.RequireLogin,
                automaticSetup = true, serverSettings = GameplayPrerequisites.RuntimeSettings(),
                setupRequirements = new {
                    mediumcore = GameplayPrerequisites.Requirements(new("mediumcore", "inherit")),
                    hardcore = GameplayPrerequisites.Requirements(new("hardcore", "inherit")),
                    hardcoreAccountDeath = GameplayPrerequisites.Requirements(new("hardcore", "inherit") { HardcoreAccountDeath = true }),
                    forced = GameplayPrerequisites.Requirements(new("inherit", "forced")),
                    randomTeams = GameplayPrerequisites.Requirements(new("inherit", "randomTeams")),
                },
                sscSyncError = prerequisites.Pending > 0 ? "配置已生效，但部分在线角色未同步 SSC，请这些玩家重新登录" : null,
                effectiveDeathMode = effectiveDeath, effectivePvpMode = effectivePvp,
                deathError, pvpError, storageError, hardcoreError = hardcore?.Error,
                pendingPlayers = (death?.Pending ?? 0) + (pvp?.Pending ?? 0) + (hardcore?.Pending ?? 0) + prerequisites.Pending,
                hardcoreDeadAccounts = world.WorldId == store.State.HardcoreWorldId ? store.State.HardcoreDeaths.Count : 0,
                hardcoreAccountDeathUnavailable = (string?)null,
                hardcoreSurvival = Main.surviveHardcoreDeath,
                mediumcoreUnavailable = CheckDeath(new("mediumcore", "inherit"), automatic: true),
                hardcoreUnavailable = CheckDeath(new("hardcore", "inherit"), automatic: true),
                forcedUnavailable = CheckPvp(new("inherit", "forced"), automatic: true),
                randomTeamsUnavailable = CheckPvp(new("inherit", "randomTeams"), automatic: true),
            },
            teams = new {
                generation = store.State.Generation, worldId = store.State.TeamWorldId,
                lastResetAtUtc = store.State.LastResetAtUtc, lastResetReason = store.State.LastResetReason,
                rows = Enumerable.Range(1, 5).Select(t => new {
                    team = t, total = store.State.Assignments.Values.Count(a => a.Team == t),
                    online = accounts.Keys.Count(id => store.State.Assignments.TryGetValue(id, out var a) && a.Team == t),
                    enabled = store.State.Config.EnabledTeams.Contains(t),
                }).ToArray(),
                players = store.State.Assignments.OrderBy(a => a.Value.Team).ThenBy(a => accounts.TryGetValue(a.Key, out var name) ? name : a.Value.Name)
                    .Select(a => new { accountId = a.Key, name = accounts.TryGetValue(a.Key, out var name) ? name : a.Value.Name,
                        team = a.Value.Team, online = accounts.ContainsKey(a.Key) }).ToArray(),
            },
        };
    }
    private void OnWorldReady(EventArgs e) => Refresh();
    private void OnLogin(PlayerPostLoginEventArgs e) => Refresh();
    private void OnReload(ReloadEventArgs e)
    {
        try { store.Reload(ValidateEnvironment); Refresh(); e.Player.SendSuccessMessage("玩法设置已重新读取"); }
        catch (Exception ex) { e.Player.SendErrorMessage("玩法设置未更新：" + ex.Message); }
    }
    private void StatusCommand(CommandArgs e) => e.Player.SendInfoMessage(
        $"玩法设置：死亡 {effectiveDeath}，PvP {effectivePvp}，分队轮次 {store.State.Generation}" +
        ((deathError ?? pvpError ?? storageError) is { } error ? "；" + error : ""));
    private void DrainIdle()
    {
        prerequisites.Tick();
        while (pending.TryDequeue(out var work))
        {
            if (Interlocked.CompareExchange(ref work.State, 1, 0) != 0) continue;
            try { work.Completion.TrySetResult(work.Execute()); }
            catch (Exception ex) { work.Completion.TrySetResult(Error(ex)); }
        }
    }
    private void OnUpdate(EventArgs e)
    {
        DrainIdle();
        if (Main.gameMenu) return;
        if (++ticks % 60 == 0) Refresh();
        death?.Tick();
        hardcore?.Tick();
        if (ticks % 15 == 0) pvp?.Tick();
    }
    private static object Error(Exception ex) => new RestObject((ex is GameplayException ge ? ge.Status :
        ex is JsonException or ArgumentException ? 400 : 500).ToString()) { { "error", ex.Message } };
    private void Route(string suffix, Func<RestRequestArgs, object> handler)
    {
        var route = new SecureRestCommand("/data/gameplay-settings/" + suffix, a => Dispatch(() => handler(a)), "tsweb.gameplay-settings.manage");
        TShock.RestApi.Register(route); routes.Add(route);
    }
    private object Dispatch(Func<object> execute)
    {
        if (stopping || pending.Count >= 64) return new RestObject("503") { { "error", "玩法设置暂时不可用" } };
        var work = new Work(execute); pending.Enqueue(work);
        if (stopping) work.Completion.TrySetResult(new RestObject("503") { { "error", "玩法设置正在卸载" } });
        if (!work.Completion.Task.Wait(TimeSpan.FromSeconds(8)))
        {
            Interlocked.CompareExchange(ref work.State, 2, 0);
            return new RestObject("503") { { "error", "处理超时，请核对操作结果" } };
        }
        return work.Completion.Task.Result;
    }
    private void Cleanup()
    {
        stopping = true;
        while (pending.TryDequeue(out var w))
        { Interlocked.Exchange(ref w.State, 2); w.Completion.TrySetResult(new RestObject("503") { { "error", "玩法设置正在卸载" } }); }
        if (registered)
        {
            ServerApi.Hooks.GamePostInitialize.Deregister(this, OnWorldReady); ServerApi.Hooks.GameUpdate.Deregister(this, OnUpdate);
            Main.OnTickForThirdPartySoftwareOnly -= DrainIdle;
            PlayerHooks.PlayerPostLogin -= OnLogin; GeneralHooks.ReloadEvent -= OnReload; registered = false;
        }
        Commands.ChatCommands.RemoveAll(c => c.CommandDelegate == StatusCommand);
        pvp?.Dispose(); pvp = null; death?.Dispose(); death = null; hardcore?.Dispose(); hardcore = null;
        var field = typeof(Rest).GetField("commands", BindingFlags.Instance | BindingFlags.NonPublic);
        if (field?.GetValue(TShock.RestApi) is List<RestCommand> commands) commands.RemoveAll(routes.Contains);
        routes.Clear();
    }
    protected override void Dispose(bool disposing) { if (disposing) Cleanup(); base.Dispose(disposing); }
}
