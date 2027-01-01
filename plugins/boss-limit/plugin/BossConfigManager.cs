using System.Globalization;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Rests;
using TShockAPI;

namespace TsWebBossLimit;

public static class BossConfigManager
{
    public static BossConfig Config { get; private set; } = new();
    public static string ConfigPath => Path.Combine(TShock.SavePath, "TSWeb", "BossLimit", "config.json");

    public static void LoadConfig()
    {
        var source = File.Exists(ConfigPath) ? ConfigPath : null;
        // 损坏配置必须报错，不能用默认值覆盖已有设置。
        var next = source == null ? new BossConfig() : JsonConvert.DeserializeObject<BossConfig>(File.ReadAllText(source))
            ?? throw new InvalidDataException("Boss 配置为空");
        next.BossSummonOverrides ??= new();
        next.TimeSchedule ??= new();
        next.TimeSchedule = next.TimeSchedule.Where(s => s != null && !string.IsNullOrWhiteSpace(s.Name))
            .GroupBy(s => s.Name).Select(g => g.Last()).ToList();
        Validate(next);
        next.BossLimitEnabled = next.BossLimitMode != "disabled";
        Write(next);
        var release = Config.QuitLimitEnabled && !next.QuitLimitEnabled;
        Config = next;
        if (release) BossGhostMode.ClearAll();
    }

    private static void Validate(BossConfig config)
    {
        if (config.BossLimitMode is not ("disabled" or "playerlimit" or "killrequired")) throw new ArgumentException("无效的召唤模式");
        if (config.BossLimitMinPlayers is < 1 or > 999) throw new ArgumentException("最低在线人数应为 1～999");
        if (config.GhostRespawnSeconds is < 1 or > 3600) throw new ArgumentException("幽灵复活倒计时应为 1～3600 秒");
        var names = BossLimitSummon.GetBossNames().ToHashSet();
        if (config.BossSummonOverrides.Keys.Any(n => !names.Contains(n))) throw new ArgumentException("未知的 Boss 召唤许可");
        if (!string.IsNullOrEmpty(config.ServerStartTime) && !DateTime.TryParse(config.ServerStartTime, out _)) throw new ArgumentException("开服时间无效");
        if (config.TimeSchedule.Count > 18 || config.TimeSchedule.Select(s => s.Name).Distinct().Count() != config.TimeSchedule.Count)
            throw new ArgumentException("解锁计划数量超限或重复");
        foreach (var item in config.TimeSchedule)
            if (!BossTimeLock.GetBossNames().Contains(item.Name) || item.Day is < 1 or > 3650 ||
                !TimeSpan.TryParseExact(item.Time, @"hh\:mm", CultureInfo.InvariantCulture, out var time) || time >= TimeSpan.FromDays(1))
                throw new ArgumentException("解锁计划的 Boss、天数或时间无效");
    }

    private static void Write(BossConfig next)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(ConfigPath)!);
        var temp = ConfigPath + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.WriteAllText(temp, JsonConvert.SerializeObject(next, Formatting.Indented));
            File.Move(temp, ConfigPath, true);
        }
        finally { if (File.Exists(temp)) File.Delete(temp); }
    }

    public static void SaveConfig() { Validate(Config); Write(Config); BossTimeLock.RebuildCache(); }
    public static BossConfig GetConfig() => Config;

    public static void ExecuteCommand(Action action, TSPlayer player)
    {
        var previous = JsonConvert.DeserializeObject<BossConfig>(JsonConvert.SerializeObject(Config))!;
        try { action(); }
        catch (Exception ex)
        {
            Config = previous;
            BossTimeLock.RebuildCache();
            player.SendErrorMessage("Boss 设置未保存：" + ex.Message);
        }
    }

    public static object Snapshot() => new
    {
        status = "200",
        config = new
        {
            bossLimitMode = Config.BossLimitMode, bossLimitMinPlayers = Config.BossLimitMinPlayers,
            summonRules = BossLimitSummon.GetBossNames().Select(name => new
            { name, policy = Config.BossSummonOverrides.TryGetValue(name, out var allowed) ? allowed ? "allow" : "deny" : "auto" }),
            quitLimitEnabled = Config.QuitLimitEnabled, lateCompEnabled = Config.LateCompEnabled,
            ghostRespawnSeconds = Config.GhostRespawnSeconds, timeLockEnabled = Config.TimeLockEnabled,
            serverStartTime = Config.ServerStartTime, blockLockedBossSpawn = Config.BlockLockedBossSpawn,
            timeSchedule = Config.TimeSchedule.Select(s => new { name = s.Name, day = s.Day, time = s.Time }),
        },
        bossNames = BossTimeLock.GetBossNames(),
        runtime = new { sscEnabled = TShock.ServerSideCharacterConfig.Settings.Enabled, worldId = Config.WorldId },
        scheduleStatus = BossTimeLock.GetScheduleStatus(),
    };

    public static object SetConfigJson(RestRequestArgs args) => SetConfig(args.Parameters["config"]);

    public static object SetConfig(string? json)
    {
        if (string.IsNullOrWhiteSpace(json) || json.Length > 20000) throw new ArgumentException("缺少配置或配置过大");
        var obj = JObject.Parse(json);
        var next = JsonConvert.DeserializeObject<BossConfig>(JsonConvert.SerializeObject(Config))!;
        string Text(string key) => obj[key]?.Type == JTokenType.String ? obj[key]!.Value<string>()! : throw new ArgumentException("缺少或无效的字段：" + key);
        bool Flag(string key) => obj[key]?.Type == JTokenType.Boolean ? obj[key]!.Value<bool>() : throw new ArgumentException("无效的开关：" + key);
        int Number(string key) => obj[key]?.Type == JTokenType.Integer ? obj[key]!.Value<int>() : throw new ArgumentException("无效的整数：" + key);
        next.BossLimitMode = Text("bossLimitMode");
        next.BossLimitEnabled = next.BossLimitMode != "disabled";
        next.BossLimitMinPlayers = Number("bossLimitMinPlayers");
        next.GhostRespawnSeconds = Number("ghostRespawnSeconds");
        next.QuitLimitEnabled = Flag("quitLimitEnabled");
        next.LateCompEnabled = Flag("lateCompEnabled");
        next.TimeLockEnabled = Flag("timeLockEnabled");
        next.BlockLockedBossSpawn = Flag("blockLockedBossSpawn");
        next.ServerStartTime = Text("serverStartTime");
        if (next.QuitLimitEnabled && !TShock.ServerSideCharacterConfig.Settings.Enabled)
            throw new ArgumentException("开启死亡幽灵模式需要先启用 SSC（服务器端角色）");
        if (obj["summonRules"] is not JArray rules || rules.Count > 64) throw new ArgumentException("Boss 召唤许可无效");
        next.BossSummonOverrides = new();
        var seen = new HashSet<string>();
        foreach (var rule in rules)
        {
            var name = rule["name"]?.Value<string>() ?? "";
            var policy = rule["policy"]?.Value<string>();
            if (!BossLimitSummon.GetBossNames().Contains(name) || !seen.Add(name) || policy is not ("allow" or "deny" or "auto"))
                throw new ArgumentException("Boss 召唤许可无效或重复");
            if (policy != "auto") next.BossSummonOverrides[name] = policy == "allow";
        }
        if (seen.Count != BossLimitSummon.GetBossNames().Length) throw new ArgumentException("Boss 召唤许可列表不完整，请刷新后重试");
        if (obj["timeSchedule"] is not JArray schedule) throw new ArgumentException("解锁计划无效");
        next.TimeSchedule = schedule.Select(s => new TimeScheduleItem
        { Name = s["name"]?.Value<string>() ?? "", Day = s["day"]?.Type == JTokenType.Integer ? s["day"]!.Value<int>() : 0, Time = s["time"]?.Value<string>() ?? "" }).ToList();
        Validate(next);
        // 原子写入成功才发布新配置，失败时保持运行配置和幽灵记录原样。
        Write(next);
        var release = Config.QuitLimitEnabled && !next.QuitLimitEnabled;
        Config = next;
        BossTimeLock.RebuildCache();
        if (release) BossGhostMode.ClearAll();
        TShock.Log.ConsoleInfo($"[BossLimit] 配置已保存：mode={next.BossLimitMode}, ghost={next.GhostRespawnSeconds}s");
        return Snapshot();
    }
}
