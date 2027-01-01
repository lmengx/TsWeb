using Newtonsoft.Json;
using TShockAPI;
namespace TsWebHouse;

public sealed class Config
{
    private static readonly string FilePath = Path.Combine(TShock.SavePath, "HouseRegion.json");
    public static Config Instance { get; private set; } = new();
    [JsonProperty("启用")] public bool Enabled { get; set; } = true;
    [JsonProperty("房屋最小宽度")] public int MinWidth { get; set; } = 15;
    [JsonProperty("房屋最小高度")] public int MinHeight { get; set; } = 10;
    public static void Load() { if (File.Exists(FilePath)) Instance = JsonConvert.DeserializeObject<Config>(File.ReadAllText(FilePath)) ?? throw new InvalidDataException("房屋配置为空"); else { Instance = new(); Save(); } }
    public static void Save() { Directory.CreateDirectory(Path.GetDirectoryName(FilePath)!); var temp = FilePath + "." + Guid.NewGuid().ToString("N") + ".tmp"; try { File.WriteAllText(temp, JsonConvert.SerializeObject(Instance, Formatting.Indented)); File.Move(temp, FilePath, true); } finally { if (File.Exists(temp)) File.Delete(temp); } }
    public static void Dispose() { }
}
