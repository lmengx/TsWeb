using System.Globalization;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Rests;
using Terraria;
using TShockAPI;

namespace TsWebDimensions;

public sealed partial class DimensionsBridge
{
    private object Population(RestRequestArgs args)
    {
        lock (gate)
        {
            if (stopping) return new RestObject("503") { { "error", "插件正在卸载" } };
            var active = TShock.Players.Where(p => p?.Active == true).Select(p => p.Index).ToHashSet();
            return new RestObject("200") { { "protocol", 1 }, { "version", Version.ToString(3) }, { "gameVersion", "Terraria" + Main.curRelease },
                { "online", active.Count }, { "sessions", sessions.Where(p => active.Contains(p.Key)).Select(p => p.Value.Id).ToArray() } };
        }
    }
    private object Admission(RestRequestArgs args)
    {
        try
        {
            lock (gate)
            {
                if (stopping) return new RestObject("503") { { "error", "插件正在卸载" } };
                var file = Path.Combine(TShock.SavePath, "config.json");
                var original = File.ReadAllText(file);
                var revision = BridgeProtocol.Hash(original);
                var document = JObject.Parse(original);
                var values = document["Settings"] as JObject ?? document;
                if (args.Request?.Method == "POST")
                {
                    var form = Parameters(args, "revision", "maxSlots", "reservedSlots", "serverFullReason");
                    if (form["revision"] != revision) return new RestObject("409") { { "error", "config.json 已更改，请重新读取" } };
                    if (!int.TryParse(form["maxSlots"], NumberStyles.None, CultureInfo.InvariantCulture, out var max) || max is < 1 or > 255 ||
                        !int.TryParse(form["reservedSlots"], NumberStyles.None, CultureInfo.InvariantCulture, out var reserved) || reserved is < 0 or > 255 ||
                        form["serverFullReason"].Length is < 1 or > 500) throw new ArgumentException();
                    values["MaxSlots"] = max; values["ReservedSlots"] = reserved; values["ServerFullReason"] = form["serverFullReason"];
                    var temporary = file + "." + Guid.NewGuid().ToString("N") + ".tmp";
                    try
                    {
                        original = document.ToString(Formatting.Indented);
                        File.WriteAllText(temporary, original);
                        if (BridgeProtocol.Hash(File.ReadAllText(file)) != revision) return new RestObject("409") { { "error", "config.json 已更改，请重新读取" } };
                        File.Move(temporary, file, true);
                    }
                    finally { if (File.Exists(temporary)) File.Delete(temporary); }
                    TShock.Config.Settings.MaxSlots = max;
                    TShock.Config.Settings.ReservedSlots = reserved;
                    TShock.Config.Settings.ServerFullReason = form["serverFullReason"];
                    revision = BridgeProtocol.Hash(original);
                }
                else if (args.Request?.Method != "GET") throw new ArgumentException();
                return new RestObject("200") { { "revision", revision }, { "maxSlots", (int?)values["MaxSlots"] ?? TShock.Config.Settings.MaxSlots },
                    { "reservedSlots", (int?)values["ReservedSlots"] ?? TShock.Config.Settings.ReservedSlots },
                    { "serverFullReason", (string?)values["ServerFullReason"] ?? TShock.Config.Settings.ServerFullReason },
                    { "effective", new { maxSlots = TShock.Config.Settings.MaxSlots, reservedSlots = TShock.Config.Settings.ReservedSlots, serverFullReason = TShock.Config.Settings.ServerFullReason } } };
            }
        }
        catch (ArgumentException) { return new RestObject("400") { { "error", "人数上限参数无效" } }; }
        catch { return new RestObject("500") { { "error", "config.json 人数策略读写失败" } }; }
    }
}
