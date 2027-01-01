using Newtonsoft.Json.Linq;
using TsWebBase;
class Program
{
    static void Check(bool value, string message) { if (!value) throw new Exception(message); }
    static void Main()
    {
        var dir = Path.Combine(Path.GetTempPath(), "tsweb-ssc-" + Guid.NewGuid()); Directory.CreateDirectory(dir);
        var file = Path.Combine(dir, "sscconfig.json");
        try
        {
            File.WriteAllText(file, "{\"Settings\":{\"Enabled\":false,\"StartingHealth\":200},\"future\":{\"keep\":true}}");
            var read = SscSettings.ReadFile(file, false); var version = (string)read["version"]!;
            Check(!(bool)read["enabled"]! && !(bool)read["needsRestart"]!, "read configured and runtime flags");
            var result = SscSettings.SaveFile(file, true, version, false);
            Check((bool)result["enabled"]! && (bool)result["needsRestart"]!, "persisted change requires restart");
            var saved = JObject.Parse(File.ReadAllText(file));
            Check((int)saved["Settings"]!["StartingHealth"]! == 200 && (bool)saved["future"]!["keep"]!, "preserve unrelated settings and unknown fields");
            try { SscSettings.SaveFile(file, false, version, false); throw new Exception("stale write accepted"); }
            catch (SscSettings.SettingsError error) { Check(error.Status == 409, "stale version conflict"); }
            var latest = (string)result["version"]!;
            var original = File.ReadAllBytes(file);
            Check((bool)SscSettings.SaveFile(file, true, latest, false)["needsRestart"]!, "unchanged configured flag can still require restart");
            Check(original.SequenceEqual(File.ReadAllBytes(file)), "idempotent save leaves bytes alone");
            Check(!(bool)SscSettings.ReadFile(file, true)["needsRestart"]!, "already active config needs no restart");
            Check(Directory.GetFiles(dir).Length == 1, "no leaked temporary files");
            TShockAPI.TShock.SavePath = dir;
            using var runtime = new SscRuntime();
            JObject Save(bool enabled) {
                var state = (JObject)runtime.Read(new());
                return (JObject)runtime.Save(new() { Values = new() { ["enabled"] = enabled ? "true" : "false", ["version"] = (string)state["version"]! } });
            }
            var user = new TShockAPI.TSPlayer { IsLoggedIn = true, Account = new() { ID = 12 } };
            var guest = new TShockAPI.TSPlayer();
            var bypass = new TShockAPI.TSPlayer { IsLoggedIn = true, Bypass = true };
            TShockAPI.TShock.Players = [user, guest, bypass];
            var active = Save(true);
            Check((bool)active["applied"]! && !(bool)active["needsRestart"]!, "same saved setting applies without restart");
            Check(TShockAPI.TShock.ServerSideCharacterConfig.Settings.Enabled && Terraria.Main.ServerSideCharacter, "both runtime flags updated");
            Check(user.Restores == 1 && user.Saves == 0 && user.PlayerData.FromDatabase, "enabling restores server data, never saves external inventory");
            Check(guest.IsDisabledForSSC && !bypass.IsDisabledForSSC && bypass.Restores == 0, "guest login gate and SSC bypass respected");
            Check(user.Events.SequenceEqual(new[] { "world:True", "restore" }), "client SSC bit precedes server inventory packets");
            Save(true);
            Check(user.Restores == 1, "idempotent save never reloads an online character");
            user.FailSave = true;
            Check(runtime.Save(new() { Values = new() { ["enabled"] = "false", ["version"] = (string)active["version"]! } }) is Rests.RestObject, "failed character save rejected");
            Check(Terraria.Main.ServerSideCharacter && (bool)JObject.Parse(File.ReadAllText(file))["Settings"]!["Enabled"]!, "failed save leaves file and runtime enabled");
            user.FailSave = false;
            var off = Save(false);
            Check(!(bool)off["runtimeEnabled"]! && !(bool)off["needsRestart"]! && user.Saves == 2, "disabling saves characters before flipping runtime");
            Check(!guest.IsDisabledForSSC && !TShockAPI.TShock.ServerSideCharacterConfig.Settings.Enabled, "disable releases SSC gate and both flags");
            user.FailRestore = true;
            var failed = runtime.Save(new() { Values = new() { ["enabled"] = "true", ["version"] = (string)off["version"]! } });
            Check(failed is Rests.RestObject && user.IsDisabledForSSC && user.IsDisabledPendingTrashRemoval, "failed synchronization cannot play or overwrite server saves");
            Check(!(bool)((JObject)runtime.Read(new()))["applied"]!, "readback cannot report a failed player sync as success");
            using var replacement = new SscRuntime();
            replacement.Tick();
            Check(!(bool)((JObject)replacement.Read(new()))["applied"]!, "Base hot reload adopts the pending synchronization guard");
            user.FailRestore = false;
            var repaired = (JObject)replacement.Save(new() { Values = new() { ["enabled"] = "true", ["version"] = (string)((JObject)replacement.Read(new()))["version"]! } });
            Check((bool)repaired["applied"]! && !user.IsDisabledForSSC && !user.IsDisabledPendingTrashRemoval, "retry repairs pending synchronization across Base reload and releases only its own save guard");
            // A queued timeout must never apply later when the game resumes ticking.
            Terraria.Main.ActiveWorldFileData = new object();
            var timed = Task.Run(() => runtime.Save(new() { Values = new() { ["enabled"] = "false", ["version"] = (string)((JObject)runtime.Read(new()))["version"]! } })).Result;
            Check(timed is Rests.RestObject && Terraria.Main.ServerSideCharacter, "unresponsive game thread returns an explicit failure");
            runtime.Tick();
            Check(Terraria.Main.ServerSideCharacter, "expired queued write cannot execute later");
            object? queued = null;
            var task = Task.Run(() => queued = runtime.Save(new() { Values = new() { ["enabled"] = "false", ["version"] = (string)((JObject)runtime.Read(new()))["version"]! } }));
            while (!task.IsCompleted) { runtime.Tick(); Thread.Sleep(1); }
            Check(queued is JObject && !Terraria.Main.ServerSideCharacter, "live game thread applies queued writes");
            Console.WriteLine("SSC checks passed");
        }
        finally { Directory.Delete(dir, true); }
    }
}
namespace Rests {
    public class RestObject(string status) : Dictionary<string, object> { }
    public class RestRequestArgs { public Dictionary<string,string> Values = new(); }
}
namespace TShockAPI {
    public static class TShock {
        public static string SavePath = "unused";
        public static Config ServerSideCharacterConfig = new();
        public static Logger Log = new();
        public static TSPlayer[] Players = [];
        public static CharacterStore CharacterDB = new();
    }
    public class Config { public Settings Settings = new(); }
    public class Settings { public bool Enabled; }
    public class Logger { public void ConsoleError(string value) { } }
    public class Account { public int ID; }
    public class Character { public int difficulty; }
    public class PlayerData { public bool FromDatabase; }
    public static class Permissions { public const string bypassssc = "tshock.ignore.ssc"; }
    public class CharacterStore { public PlayerData GetPlayerData(TSPlayer player, int id) => new() { FromDatabase = true }; }
    public class TSPlayer {
        private Dictionary<string,object> data = new();
        public bool ContainsData(string key) => data.ContainsKey(key);
        public T GetData<T>(string key) => (T)data[key];
        public void SetData<T>(string key, T value) => data[key] = value!;
        public void RemoveData(string key) => data.Remove(key);
        public bool Active = true, IsLoggedIn, IsDisabledForSSC, IsDisabledPendingTrashRemoval, Dead, Bypass, FailSave, FailRestore;
        public Account Account = new(); public Character TPlayer = new(); public PlayerData PlayerData = new();
        public int Index, Saves, Restores; public List<string> Events = new();
        public bool HasPermission(string permission) => Bypass;
        public bool SaveServerCharacter() { if (!Terraria.Main.ServerSideCharacter) throw new Exception("saved after disabling"); Saves++; return !FailSave; }
        public bool SendServerCharacter() { Events.Add("restore"); Restores++; return !FailRestore; }
        public void SendData(PacketTypes packet) => Events.Add("world:" + Terraria.Main.ServerSideCharacter);
        public void SendInfoMessage(string message) { }
    }
    public enum PacketTypes { WorldInfo }
}
namespace Terraria { public static class Main { public static bool ServerSideCharacter, gameMenu; public static object? ActiveWorldFileData; } }
namespace TsWebBase { public static class BasePlugin { public static string? Param(Rests.RestRequestArgs args, string name) => args.Values.GetValueOrDefault(name); } }
