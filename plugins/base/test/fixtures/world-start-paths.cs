using Newtonsoft.Json.Linq;
using TsWebBase;

class Program
{
    static void Check(bool value, string message) { if (!value) throw new Exception(message); }
    static void Main()
    {
        var temp = Path.Combine(Path.GetTempPath(), "tsweb-world-paths-" + Guid.NewGuid());
        Directory.CreateDirectory(temp);
        try
        {
            Terraria.Main.WorldPath = Path.Combine(temp, "before-config");
            Terraria.Main.NativeDirectory = Terraria.Main.WorldPath;
            using var startup = new WorldStartup();
            var native = Path.Combine(temp, "configured-native-worlds");
            Directory.CreateDirectory(native);
            File.WriteAllText(Path.Combine(native, "Existing.wld"), "fixture");
            // Emulate TShock/config hooks changing the n-menu resolver after Base construction.
            Terraria.Main.NativeDirectory = native;
            JObject Read() => JObject.FromObject(startup.Read(new()));
            var state = Read();
            Check((string)state["defaultDirectory"]! == native, "late native configuration must replace the constructor-time path");
            Check((string)state["directories"]![0]!["path"]! == native, "native directory must come first");
            Check((string)state["directories"]![0]!["worlds"]![0]!["name"]! == "Existing", "list native worlds, not a guessed folder");
            Check(!Terraria.Main.LastCloudSave, "dedicated worlds use the local native resolver");
            Check(Terraria.Main.WorldPath.EndsWith("before-config"), "reading never rewrites the game path");
            Check(Terraria.Main.LoadWorldCalls == 0, "reading never reloads the native world menu");
            var second = Path.Combine(temp, "later-empty-default");
            Terraria.Main.NativeDirectory = second;
            state = Read();
            Check((string)state["defaultDirectory"]! == second, "refresh must use the current native path");
            Check(!state["directories"]![0]!["worlds"]!.Any(), "empty default remains a real choice");
            Check(!Directory.Exists(second), "listing does not create a directory");
            Terraria.Main.NativeDirectory = Path.GetRelativePath(Environment.CurrentDirectory, native);
            Check((string)Read()["defaultDirectory"]! == native, "relative game paths resolve in the game process");
            Terraria.Main.NativeDirectory = Path.Combine(AppContext.BaseDirectory, "world");
            Check(Read()["directories"]!.Count() == 1, "same native/program directory is deduplicated");
            // The native menu stores "我的 世界" as "我的_世界.wld". Predicting any other name leaves the
            // generation poll watching a file the game never writes, and the launch ends in a timeout.
            Check(WorldStartup.WorldFileName("我的 世界") == "我的_世界", "spaces become underscores");
            Check(WorldStartup.WorldFileName("v1.4 复刻") == "v1_4_复刻", "dots and spaces become underscores");
            Check(WorldStartup.WorldFileName("a<b>c|d\\e") == "a-b-c-d-e", "invalid file name characters become '-'");
            Check(WorldStartup.WorldFileName("新的冒险") == "新的冒险", "ordinary names are unchanged");
            Console.WriteLine("Native world directory checks passed");
        }
        finally { Directory.Delete(temp, true); }
    }
}
namespace Rests
{
    public class RestRequestArgs { public Request Request = new(); }
    public class Request { public string Method = "GET"; public System.Collections.Specialized.NameValueCollection Form = new(); public Stream Body = new MemoryStream(); }
}
namespace Terraria
{
    public static class Main
    {
        public static string WorldPath = "", NativeDirectory = "", worldPathName = "", worldName = "", statusText = "";
        public static bool LastCloudSave;
        public static int menuMode, LoadWorldCalls;
        public static object? tile;
        public static WorldData ActiveWorldFileData = new();
        public static List<WorldData> WorldList = new();
        public static string GetWorldPathFromName(string name, bool cloudSave) { LastCloudSave = cloudSave; return Path.Combine(NativeDirectory, name + ".wld"); }
        public static void LoadWorlds() { LoadWorldCalls++; }
    }
    public class WorldData { public string Path = ""; public bool IsValid = true; public string GetFullSeedText() => "seed"; }
    public static class Netplay { public static int ListenPort = 7777; }
    public static class WorldGen { public static class SecretSeed { public static bool CheckInputForSecretSeed(string code, out object? seed) { seed = null; return true; } } }
}
namespace Terraria.Localization { public static class Language { public static string GetTextValue(string key) => key; } }
namespace Terraria.WorldBuilding { public static class WorldGenerationOptions { public static object? GetOptionFromSeedText(string text) => null; } }
namespace Terraria.IO { public static class WorldFileData { public static List<object> seedOptionsInOrder = new(); public const int MAX_USER_SEED_TEXT_LENGTH = 40; } }
namespace TShockAPI
{
    public static class TShock { public static Config Config = new(); }
    public class Config { public Settings Settings = new(); }
    public class Settings { public int MaxSlots = 16; public string ServerPassword = ""; }
}
