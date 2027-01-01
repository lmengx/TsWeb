using Newtonsoft.Json;
using Newtonsoft.Json.Serialization;
using Newtonsoft.Json.Linq;
using System.Runtime.Serialization;
using System.Security.Cryptography;
using System.Text;
using TsWeb.GameInfo;

namespace TsWebGameplay;

public sealed class GameplayException(int status, string message) : Exception(message) { public int Status { get; } = status; }
public sealed record GameplayConfig(
    [property: JsonProperty("deathMode", Required = Required.Always)] string DeathMode = "inherit",
    [property: JsonProperty("pvpMode", Required = Required.Always)] string PvpMode = "inherit",
    [property: JsonProperty("resetRandomTeamsOnWorldChange", Required = Required.Always)] bool ResetRandomTeamsOnWorldChange = true)
{
    // Current snapshots must explicitly include the complete gameplay rules.
    [JsonProperty("mediumcoreDrops", Required = Required.Always)]
    public MediumcoreDropRules MediumcoreDrops { get; init; } = new();
    [JsonProperty("hardcoreAccountDeath", Required = Required.Always)]
    public bool HardcoreAccountDeath { get; init; }
    [JsonProperty("enabledTeams", Required = Required.DisallowNull)]
    public int[] EnabledTeams { get; init; } = [1, 2, 3, 4, 5];
    [JsonProperty("spectatorAdmins")]
    public int[] SpectatorAdmins { get; init; } = [];
    [JsonProperty("allowPlayerTeamSwitch")]
    public bool AllowPlayerTeamSwitch { get; init; }
    [JsonProperty("teamSwitchCooldownEnabled")]
    public bool TeamSwitchCooldownEnabled { get; init; }
    private int cooldownMinutes = 60;
    private bool minutesProvided;
    private int? legacyHours;
    [JsonProperty("teamSwitchCooldownMinutes")]
    public int TeamSwitchCooldownMinutes { get => cooldownMinutes; init { cooldownMinutes = value; minutesProvided = true; } }
    // Read the former unit without emitting it in new responses or snapshots.
    [JsonProperty("teamSwitchCooldownHours")]
    private int LegacyCooldownHours { set => legacyHours = value; }
    [OnDeserialized]
    private void ReadCooldownUnit(StreamingContext _)
    {
        if (legacyHours is { } hours)
        {
            if (hours is < 1 or > 168 || (minutesProvided && cooldownMinutes != hours * 60))
                throw new JsonSerializationException("旧换队冷却小时值无效或与分钟值冲突");
            cooldownMinutes = hours * 60;
        }
        legacyHours = null; minutesProvided = false;
    }
    public void Validate()
    {
        if (DeathMode is not ("inherit" or "mediumcore" or "hardcore") || PvpMode is not ("inherit" or "forced" or "randomTeams"))
            throw new GameplayException(400, "玩法模式无效");
        if (EnabledTeams == null || EnabledTeams.Length is < 2 or > 5 || EnabledTeams.Any(t => t is < 1 or > 5) || EnabledTeams.Distinct().Count() != EnabledTeams.Length)
            throw new GameplayException(400, "随机分队至少启用两支不同队伍");
        if (SpectatorAdmins == null || SpectatorAdmins.Length > 1024 || SpectatorAdmins.Any(id => id <= 0) || SpectatorAdmins.Distinct().Count() != SpectatorAdmins.Length)
            throw new GameplayException(400, "观战管理员账号列表无效");
        if (TeamSwitchCooldownMinutes is < 1 or > 10080) throw new GameplayException(400, "换队冷却时长须为 1 至 10080 分钟");
        if (MediumcoreDrops == null) throw new GameplayException(400, "中核掉落规则不完整");
        MediumcoreDrops.Validate();
    }
}
public sealed record TeamAssignment(int Team, string Name, DateTime AssignedAtUtc);
public sealed record HardcoreDeathRecord(DateTime DiedAtUtc);
[JsonObject(NamingStrategyType = typeof(CamelCaseNamingStrategy))]
public sealed record OperationRecord(string Id, string Fingerprint, string Kind, long Revision, long Generation,
    DateTime AtUtc, string Actor, string WorldId, GameplayConfig BeforeConfig, GameplayConfig AfterConfig)
{
    [JsonProperty("accountId", NullValueHandling = NullValueHandling.Ignore)] public int? AccountId { get; init; }
    [JsonProperty("team", NullValueHandling = NullValueHandling.Ignore)] public int? Team { get; init; }
}
public sealed class GameplayState
{
    [JsonProperty(Required = Required.Always)] public int Schema { get; set; } = 1;
    [JsonProperty(Required = Required.Always)] public long Revision { get; set; }
    [JsonProperty(Required = Required.Always)] public GameplayConfig Config { get; set; } = new();
    [JsonProperty(Required = Required.AllowNull)] public string? LastObservedWorldId { get; set; }
    [JsonProperty(Required = Required.AllowNull)] public string? TeamWorldId { get; set; }
    [JsonProperty(Required = Required.Always)] public long Generation { get; set; }
    [JsonProperty(Required = Required.AllowNull)] public DateTime? LastResetAtUtc { get; set; }
    [JsonProperty(Required = Required.AllowNull)] public string? LastResetReason { get; set; }
    [JsonProperty(Required = Required.Always)] public Dictionary<int, TeamAssignment> Assignments { get; set; } = new();
    [JsonProperty(Required = Required.Always)] public List<OperationRecord> Operations { get; set; } = new();
    // Independent of the random-team reset switch/cursor; null is explicit.
    [JsonProperty(Required = Required.AllowNull)] public string? HardcoreWorldId { get; set; }
    [JsonProperty(Required = Required.Always)] public Dictionary<int, HardcoreDeathRecord> HardcoreDeaths { get; set; } = new();
    [JsonProperty(Required = Required.DisallowNull)] public Dictionary<int, DateTime> TeamSwitchCooldowns { get; set; } = new();
}

/// <summary>Only called on the game thread. Persist a draft before exposing any new assignment.</summary>
public sealed class GameplayStateStore
{
    public static readonly JsonSerializerSettings Json = new() { ContractResolver = new CamelCasePropertyNamesContractResolver(),
        MissingMemberHandling = MissingMemberHandling.Error, NullValueHandling = NullValueHandling.Include };
    private readonly string path;
    public GameplayState State { get; private set; }
    public GameplayStateStore(string file)
    {
        path = file;
        State = File.Exists(file) ? JsonConvert.DeserializeObject<GameplayState>(File.ReadAllText(file), Json)
            ?? throw new InvalidDataException("玩法设置文件为空") : new();
        Validate(State);
    }
    public void Reload(Action<GameplayConfig>? validate = null)
    {
        if (!File.Exists(path)) throw new InvalidDataException("玩法设置文件不存在，保留当前规则");
        var next = JsonConvert.DeserializeObject<GameplayState>(File.ReadAllText(path), Json) ?? throw new InvalidDataException("玩法设置为空");
        Validate(next);
        validate?.Invoke(next.Config);
        // A file edit cannot rewind the operation journal or revision.
        if (next.Revision != State.Revision || !JsonConvert.SerializeObject(next.Assignments, Json).Equals(JsonConvert.SerializeObject(State.Assignments, Json)) ||
            JsonConvert.SerializeObject(next.Operations, Json) != JsonConvert.SerializeObject(State.Operations, Json) ||
            next.Generation != State.Generation || next.TeamWorldId != State.TeamWorldId || next.LastObservedWorldId != State.LastObservedWorldId ||
            next.LastResetAtUtc != State.LastResetAtUtc || next.LastResetReason != State.LastResetReason ||
            next.HardcoreWorldId != State.HardcoreWorldId || JsonConvert.SerializeObject(next.HardcoreDeaths, Json) != JsonConvert.SerializeObject(State.HardcoreDeaths, Json) ||
            JsonConvert.SerializeObject(next.TeamSwitchCooldowns, Json) != JsonConvert.SerializeObject(State.TeamSwitchCooldowns, Json))
            throw new InvalidDataException("请只修改玩法 config，不要改动分队记录、轮次和操作历史");
        Commit(next);
    }
    private static void Validate(GameplayState state)
    {
        if (state.Schema != 1 || state.Revision < 0 || state.Generation < 0 || state.Config == null || state.Assignments == null || state.Operations == null || state.HardcoreDeaths == null || state.TeamSwitchCooldowns == null)
            throw new InvalidDataException("玩法存档格式无效");
        state.Config.Validate();
        if ((state.HardcoreDeaths.Count > 0 && string.IsNullOrEmpty(state.HardcoreWorldId)) ||
            state.HardcoreDeaths.Any(d => d.Key <= 0 || d.Value == null || d.Value.DiedAtUtc == default))
            throw new InvalidDataException("硬核账号死亡记录无效");
        if (state.Assignments.Any(a => a.Key <= 0 || a.Value == null || a.Value.Team is < 1 or > 5) ||
            state.TeamSwitchCooldowns.Any(a => a.Key <= 0 || a.Value == default) ||
            state.Operations.Any(o => o == null || string.IsNullOrEmpty(o.Id))) throw new InvalidDataException("分队记录无效");
    }
    private GameplayState Draft() => JsonConvert.DeserializeObject<GameplayState>(JsonConvert.SerializeObject(State, Json), Json)!;
    private void Commit(GameplayState next)
    {
        Validate(next);
        next.Revision = checked(State.Revision + 1);
        var dir = Path.GetDirectoryName(Path.GetFullPath(path))!;
        Directory.CreateDirectory(dir);
        var temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough))
            {
                var bytes = Encoding.UTF8.GetBytes(JsonConvert.SerializeObject(next, Formatting.Indented, Json));
                stream.Write(bytes); stream.Flush(true);
            }
            if (File.Exists(path))
            {
                var backups = Path.Combine(dir, "backups"); Directory.CreateDirectory(backups);
                if (next.Generation != State.Generation)
                    File.Copy(path, Path.Combine(backups, $"teams-{State.Generation}-{Guid.NewGuid():N}.json"));
                if (next.HardcoreWorldId != State.HardcoreWorldId && State.HardcoreDeaths.Count > 0)
                    File.Copy(path, Path.Combine(backups, $"hardcore-{Guid.NewGuid():N}.json"));
                File.Replace(temp, path, Path.Combine(backups, "state-previous.json"));
            }
            else File.Move(temp, path);
            State = next;
        }
        finally { if (File.Exists(temp)) File.Delete(temp); }
    }
    private static void Assign(GameplayState state, int id, string name)
    {
        if (state.Assignments.TryGetValue(id, out var existing) && state.Config.EnabledTeams.Contains(existing.Team))
        {
            if (existing.Name != name) state.Assignments[id] = existing with { Name = name };
            return;
        }
        state.Assignments.Remove(id);
        var counts = state.Config.EnabledTeams.ToDictionary(t => t, t => state.Assignments.Values.Count(a => a.Team == t));
        var candidates = counts.Where(p => p.Value == counts.Values.Min()).Select(p => p.Key).ToArray();
        state.Assignments.Add(id, new(candidates[RandomNumberGenerator.GetInt32(candidates.Length)], name, DateTime.UtcNow));
    }
    private static void Reset(GameplayState state, string worldId, string reason, IReadOnlyDictionary<int, string> accounts)
    {
        state.Assignments.Clear(); state.TeamWorldId = worldId; state.Generation++;
        state.LastResetAtUtc = DateTime.UtcNow; state.LastResetReason = reason;
        // Randomize the order, too; the lowest account id must not always receive the first pick.
        foreach (var id in accounts.Keys.OrderBy(_ => RandomNumberGenerator.GetInt32(int.MaxValue))) Assign(state, id, accounts[id]);
    }
    private static void Reconcile(GameplayState state, WorldSnapshot world, IReadOnlyDictionary<int, string> accounts, bool teamsAllowed = true)
    {
        if (WorldIdentity.Compare(state.LastObservedWorldId, world) == WorldComparison.NotReady) return;
        state.LastObservedWorldId = world.WorldId;
        if (WorldIdentity.Compare(state.HardcoreWorldId, world) == WorldComparison.Changed) state.HardcoreDeaths.Clear();
        state.HardcoreWorldId = world.WorldId;
        if (!teamsAllowed || state.Config.PvpMode != "randomTeams") return;
        foreach (var assignment in state.Assignments.Where(a => !state.Config.EnabledTeams.Contains(a.Value.Team)).ToArray())
        {
            state.Assignments.Remove(assignment.Key);
            Assign(state, assignment.Key, assignment.Value.Name);
        }
        if (state.TeamWorldId == null) state.TeamWorldId = world.WorldId;
        if (state.TeamWorldId != world.WorldId && state.Config.ResetRandomTeamsOnWorldChange)
            Reset(state, world.WorldId!, "worldChanged", accounts);
        foreach (var p in accounts) Assign(state, p.Key, p.Value);
    }
    public void Observe(WorldSnapshot world, IReadOnlyDictionary<int, string> accounts, bool teamsAllowed = true)
    {
        var next = Draft(); Reconcile(next, world, accounts, teamsAllowed);
        if (JsonConvert.SerializeObject(next, Json) != JsonConvert.SerializeObject(State, Json)) Commit(next);
    }
    public OperationRecord? FindOperation(string id) => State.Operations.FirstOrDefault(o => o.Id == id);
    public bool IsHardcoreDead(WorldSnapshot world, int accountId) => world.Ready && world.WorldId == State.HardcoreWorldId && State.HardcoreDeaths.ContainsKey(accountId);
    public void RecordHardcoreDeath(WorldSnapshot world, int accountId, DateTime? diedAtUtc = null)
    {
        if (!world.Ready || string.IsNullOrEmpty(world.WorldId) || accountId <= 0) throw new GameplayException(503, "无法确认硬核死亡所属的世界或账号");
        if (IsHardcoreDead(world, accountId)) return;
        var next = Draft(); Reconcile(next, world, new Dictionary<int, string>(), false);
        next.HardcoreDeaths.Add(accountId, new(diedAtUtc ?? DateTime.UtcNow)); Commit(next);
    }
    public OperationRecord Operate(string id, long revision, string worldId, WorldSnapshot world,
        IReadOnlyDictionary<int, string> accounts, GameplayConfig? config, string actor, Action<Action>? commitWithSettings = null)
    {
        if (!System.Text.RegularExpressions.Regex.IsMatch(id, "^[a-zA-Z0-9-]{16,80}$")) throw new GameplayException(400, "操作编号无效");
        config?.Validate();
        string kind = config == null ? "reset" : "save";
        string request = JsonConvert.SerializeObject(new { kind, revision, worldId, config }, Json);
        string fingerprint = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(request)));
        var existing = FindOperation(id);
        if (existing != null)
        {
            if (existing.Fingerprint != fingerprint && !MatchesHoursFingerprint(existing.Fingerprint, request, config))
                throw new GameplayException(409, "该操作编号已用于其他设置");
            return existing;
        }
        if (!world.Ready || world.WorldId != worldId || State.Revision != revision) throw new GameplayException(409, "世界或设置已变化，请重新读取后操作");
        var next = Draft();
        if (config == null)
        {
            if (next.Config.PvpMode != "randomTeams") throw new GameplayException(409, "请先启用随机分队并 PvP");
            Reset(next, worldId, "manual", accounts);
        }
        else
        {
            next.Config = config;
            if (!config.TeamSwitchCooldownEnabled) next.TeamSwitchCooldowns.Clear();
        }
        Reconcile(next, world, accounts);
        next.Operations.RemoveAll(o => o.AtUtc < DateTime.UtcNow.AddDays(-7));
        if (next.Operations.Count >= 1024) throw new GameplayException(429, "近期修改过于频繁，请稍后再试");
        var record = new OperationRecord(id, fingerprint, kind, checked(State.Revision + 1), next.Generation, DateTime.UtcNow,
            (actor ?? "")[..Math.Min(actor?.Length ?? 0, 80)], worldId, State.Config, next.Config);
        next.Operations.Add(record);
        // Stale requests, invalid rules and idempotent replays must never change server settings.
        if (commitWithSettings == null) Commit(next);
        else commitWithSettings(() => Commit(next));
        return record;
    }
    private static bool MatchesHoursFingerprint(string fingerprint, string request, GameplayConfig? config)
    {
        if (config == null || config.TeamSwitchCooldownMinutes % 60 != 0) return false;
        var old = JObject.Parse(request);
        ((JObject)old["config"]!).Property("teamSwitchCooldownMinutes")!
            .Replace(new JProperty("teamSwitchCooldownHours", config.TeamSwitchCooldownMinutes / 60));
        return fingerprint == Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(old.ToString(Formatting.None))));
    }
    public OperationRecord AssignTeam(string id, long revision, string worldId, WorldSnapshot world,
        int accountId, int team, string actor)
    {
        if (!System.Text.RegularExpressions.Regex.IsMatch(id, "^[a-zA-Z0-9-]{16,80}$")) throw new GameplayException(400, "操作编号无效");
        string fingerprint = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(JsonConvert.SerializeObject(
            new { kind = "assign", revision, worldId, accountId, team }, Json))));
        var existing = FindOperation(id);
        if (existing != null)
        {
            if (existing.Fingerprint != fingerprint) throw new GameplayException(409, "该操作编号已用于其他设置");
            return existing;
        }
        if (!world.Ready || world.WorldId != worldId || State.Revision != revision) throw new GameplayException(409, "世界或设置已变化，请重新读取后操作");
        if (State.Config.PvpMode != "randomTeams") throw new GameplayException(409, "请先启用随机分队并 PvP");
        if (accountId <= 0 || !State.Assignments.ContainsKey(accountId)) throw new GameplayException(404, "未找到该玩家的分队记录");
        if (!State.Config.EnabledTeams.Contains(team)) throw new GameplayException(400, "只能分配到已启用的队伍");
        var next = Draft();
        var current = next.Assignments[accountId];
        next.Assignments[accountId] = current with { Team = team, AssignedAtUtc = DateTime.UtcNow };
        next.Operations.RemoveAll(o => o.AtUtc < DateTime.UtcNow.AddDays(-7));
        if (next.Operations.Count >= 1024) throw new GameplayException(429, "近期修改过于频繁，请稍后再试");
        var record = new OperationRecord(id, fingerprint, "assign", checked(State.Revision + 1), next.Generation, DateTime.UtcNow,
            (actor ?? "")[..Math.Min(actor?.Length ?? 0, 80)], worldId, State.Config, State.Config)
        { AccountId = accountId, Team = team };
        next.Operations.Add(record); Commit(next); return record;
    }
    public DateTime? TrySwitchTeam(int accountId, int team, string name, DateTime? nowUtc = null)
    {
        if (!State.Config.AllowPlayerTeamSwitch || State.Config.PvpMode != "randomTeams") throw new GameplayException(403, "管理员未开放玩家自行切换队伍");
        if (accountId <= 0 || !State.Assignments.TryGetValue(accountId, out var current)) throw new GameplayException(409, "暂未找到你的分队记录，请稍后再试");
        if (!State.Config.EnabledTeams.Contains(team)) throw new GameplayException(400, "该队伍未启用，无法加入");
        if (current.Team == team) return null;
        var now = nowUtc ?? DateTime.UtcNow;
        if (State.Config.TeamSwitchCooldownEnabled && State.TeamSwitchCooldowns.TryGetValue(accountId, out var until) && until > now)
            return until;
        var next = Draft();
        next.Assignments[accountId] = current with { Team = team, Name = name, AssignedAtUtc = now };
        if (next.Config.TeamSwitchCooldownEnabled) next.TeamSwitchCooldowns[accountId] = now.AddMinutes(next.Config.TeamSwitchCooldownMinutes);
        else next.TeamSwitchCooldowns.Remove(accountId);
        Commit(next);
        return null;
    }
}
