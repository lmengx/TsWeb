using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using TsWebBossLimit;

internal static class Program
{
    private static int checks;
    private static void Check(bool ok, string message) { if (!ok) throw new Exception(message); checks++; }
    private static void Reject(Action work)
    {
        var old = JsonConvert.SerializeObject(BossConfigManager.Config);
        try { work(); } catch (Exception ex) when (ex is ArgumentException or IOException or UnauthorizedAccessException)
        { Check(JsonConvert.SerializeObject(BossConfigManager.Config) == old, "failed operation changed live config"); return; }
        throw new Exception("invalid operation accepted");
    }
    private static JObject Draft() => (JObject)JObject.FromObject(BossConfigManager.Snapshot())["config"]!;
    public static void Main(string[] args)
    {
        TShockAPI.TShock.SavePath = args[0];
        Check(new BossConfig().GhostRespawnSeconds == 60, "new default must be 60s");
        BossConfigManager.LoadConfig();
        Check(BossConfigManager.Config.GhostRespawnSeconds == 60 && File.Exists(BossConfigManager.ConfigPath), "fresh config persisted");
        File.Delete(BossConfigManager.ConfigPath);
        var legacy = new BossConfig { GhostRespawnSeconds = 135, BossLimitMinPlayers = 11 };
        File.WriteAllText(Path.Combine(TShockAPI.TShock.SavePath, "TSWeb", "boss_config.json"), JsonConvert.SerializeObject(legacy));
        var original = File.ReadAllText(Path.Combine(TShockAPI.TShock.SavePath, "TSWeb", "boss_config.json"));
        BossConfigManager.LoadConfig();
        Check(BossConfigManager.Config.GhostRespawnSeconds == 60 && BossConfigManager.Config.BossLimitMinPlayers != 11, "explicit legacy values lost");
        Check(File.ReadAllText(Path.Combine(TShockAPI.TShock.SavePath, "TSWeb", "boss_config.json")) == original, "legacy file changed");
        var draft = Draft(); draft["ghostRespawnSeconds"] = 60;
        BossConfigManager.SetConfig(draft.ToString());
        Check(BossConfigManager.Config.GhostRespawnSeconds == 60, "save failed");
        foreach (var value in new JToken[] { 0, 3601, 1.5, "60" })
        { var bad = Draft(); bad["ghostRespawnSeconds"] = value; Reject(() => BossConfigManager.SetConfig(bad.ToString())); }
        var invalid = Draft(); invalid["timeSchedule"] = JArray.FromObject(new[] { new { name = "血肉墙", day = 2, time = "25:00" } });
        Reject(() => BossConfigManager.SetConfig(invalid.ToString()));
        var duplicate = Draft(); duplicate["summonRules"] = JArray.FromObject(new[] { new { name = "血肉墙", policy = "deny" }, new { name = "血肉墙", policy = "auto" } });
        Reject(() => BossConfigManager.SetConfig(duplicate.ToString()));
        var ssc = Draft(); ssc["quitLimitEnabled"] = true; TShockAPI.TShock.ServerSideCharacterConfig.Settings.Enabled = false;
        Reject(() => BossConfigManager.SetConfig(ssc.ToString()));
        TShockAPI.TShock.ServerSideCharacterConfig.Settings.Enabled = true;
        BossConfigManager.SetConfig(ssc.ToString()); Check(BossConfigManager.Config.QuitLimitEnabled, "SSC enable");
        var disabled = Draft(); disabled["quitLimitEnabled"] = false;
        var file = BossConfigManager.ConfigPath; File.Delete(file); Directory.CreateDirectory(file);
        Reject(() => BossConfigManager.SetConfig(disabled.ToString()));
        Check(BossGhostMode.Released == 0, "write failure released ghosts");
        Directory.Delete(file); BossConfigManager.SetConfig(disabled.ToString());
        Check(BossGhostMode.Released == 1 && !BossConfigManager.Config.QuitLimitEnabled, "disable did not release ghosts after commit");
        BossConfigManager.SetConfig(ssc.ToString());
        var reloaded = JsonConvert.DeserializeObject<BossConfig>(File.ReadAllText(file))!;
        reloaded.QuitLimitEnabled = false;
        File.WriteAllText(file, JsonConvert.SerializeObject(reloaded));
        BossConfigManager.LoadConfig();
        Check(BossGhostMode.Released == 2 && !BossConfigManager.Config.QuitLimitEnabled, "reload disabling ghost mode did not release ghosts");
        Check(!Directory.EnumerateFiles(Path.GetDirectoryName(file)!, "*.tmp").Any(), "temporary file leaked");
        File.WriteAllText(file, "broken");
        try { BossConfigManager.LoadConfig(); throw new Exception("corrupt config accepted"); } catch (JsonException) { checks++; }
        Check(File.ReadAllText(file) == "broken", "corrupt config overwritten");
        var start = new DateTime(2026, 10, 17, 18, 0, 0);
        Check(UnlockSchedule.Compute(start, new() { Day = 2, Time = "12:00" }) == new DateTime(2026, 10, 18, 12, 0, 0), "calendar day calculation");
        Check(UnlockSchedule.Compute(start, new() { Day = 1, Time = "12:00" }) == new DateTime(2026, 10, 18, 12, 0, 0), "past time must roll to next day");
        Check(UnlockSchedule.Compute(start, new() { Day = 1, Time = "19:00" }) == new DateTime(2026, 10, 17, 19, 0, 0), "future time should remain today");
        Check(UnlockSchedule.Compute(null, new()) == null && UnlockSchedule.Compute(start, new() { Time = "25:00" }) == null, "invalid schedule accepted");
        Console.WriteLine($"boss config checks passed: {checks}");
    }
}
namespace TShockAPI
{
    public sealed class TSPlayer { public void SendErrorMessage(string text) { } }
    public static class TShock
    {
        public static string SavePath = "";
        public static class Log { public static void ConsoleInfo(string text) { } }
        public static class ServerSideCharacterConfig { public static class Settings { public static bool Enabled = true; } }
    }
}
namespace Rests { public class RestRequestArgs { public Dictionary<string, string> Parameters = new(); } }
namespace TsWebBossLimit
{
    public static class BossLimitSummon { public static string[] GetBossNames() => ["血肉墙", "拜月教教徒"]; }
    public static class BossTimeLock
    {
        public static string[] GetBossNames() => BossLimitSummon.GetBossNames();
        public static void RebuildCache() { }
        public static object GetScheduleStatus() => Array.Empty<object>();
    }
    public static class BossGhostMode { public static int Released; public static void ClearAll() => Released++; }
}
