using System.Text.Json;
using System.Text.Json.Serialization;
using TShockData;

// 本地宿主预览只提供世界状态和已保存的配置。检测目标与原因由插件源码计算。
var input = JsonSerializer.Deserialize<Input>(Console.OpenStandardInput())!;
var flags = input.flags;
Terraria.Main.ActiveWorldFileData = new([..flags, "ordinary"]);
Terraria.Main.remixWorld = flags.Contains("remix");
Terraria.Main.tenthAnniversaryWorld = flags.Contains("anniversary");
Terraria.Main.notTheBeesWorld = flags.Contains("bees");
Terraria.Main.drunkWorld = flags.Contains("drunk");
Terraria.Main.infectedSeed = flags.Contains("infected");
Terraria.Main.skyblockWorld = flags.Contains("skyblock");
Terraria.Main.getGoodWorld = flags.Contains("worthy");
Terraria.Main.dontStarveWorld = flags.Contains("starve");
Terraria.WorldGen.crimson = flags.Contains("crimson");
RestrictionProgress.Unlocked = input.unlocked;
ItemConfigHandler.Config = input.item;
AntiCheat.Config = input.proj;
Console.Write(JsonSerializer.Serialize(new { item = SeedReport.Read("item"), proj = SeedReport.Read("proj") }));

record Input(string[] flags, string[] unlocked, Config item, Config proj);
record Config([property:JsonPropertyName("启用")] bool Enabled, [property:JsonPropertyName("限制列表")] Group[] Restrictions);
record Group([property:JsonPropertyName("进度")] string Progress,
    [property:JsonPropertyName("限制物品")] Rule[] Items,
    [property:JsonPropertyName("限制弹幕")] Rule[] Projectiles);
record Rule([property:JsonPropertyName("id")] int ID, [property:JsonPropertyName("stack")] int Stack);
static class ItemConfigHandler
{
    internal static Config Config = null!;
    internal static Config GetItemConfig() => Config;
}
static class AntiCheat
{
    internal static Config Config = null!;
    internal static Config GetProjConfig() => Config;
}
static class RestrictionProgress
{
    internal static string[] Unlocked = [];
    internal static bool IsRestricted(string stage) => !Unlocked.Contains(stage);
}
