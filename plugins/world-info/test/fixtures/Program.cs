using Newtonsoft.Json.Linq;
using Rests;
using Terraria;
using TShockAPI;
using TsWebWorldInfo;
using TsWeb.GameInfo;

static class Checks
{
    static void Check(bool result, string message) { if (!result) throw new Exception(message); }
    static JObject Status() => JObject.FromObject(WorldFields.GetStatusRest(new()));
    static JObject Apply(JObject fields, JObject expected = null, string token = null) => JObject.FromObject(WorldFields.ApplyRest(new RestRequestArgs { Parameters = new() {
        ["fields"] = fields.ToString(), ["expected"] = (expected ?? (JObject)Status()["fields"]).ToString(), ["worldToken"] = token ?? WorldFields.WorldToken } }));
    static void Main(string[] args)
    {
        var snapshot = Status(); var meta = (JObject)snapshot["meta"];
        if (args.Length > 0) File.WriteAllText(args[0], snapshot.ToString());
        Check(meta.Properties().Count(p => (string)p.Value["group"] == "secret") == 13, "all 13 secret seeds");
        Check(meta.Properties().Count(p => (string)p.Value["group"] == "npc") == 19, "all 19 NPC unlocks");
        Check(meta.Properties().Count(p => (bool)p.Value["readonly"]) == 4, "four readonly derived fields");
        var formName = "表单 世界 + 100% %2B & =";
        var postedFields = new JObject { ["name"] = formName }.ToString();
        var postedExpected = snapshot["fields"].ToString();
        var formBody = "fields=" + Uri.EscapeDataString(postedFields) + "&expected=" + Uri.EscapeDataString(postedExpected) + "&worldToken=" + Uri.EscapeDataString(WorldFields.WorldToken);
        using var stream = new MemoryStream(System.Text.Encoding.UTF8.GetBytes(formBody.Replace("%20", "+"))); stream.Position = 5;
        var request = new RestRequestArgs { Parameters = new() { ["worldToken"] = "stale-query-token" }, Request = new HttpServer.Request { Method = "POST", ContentType = new() { Value = "application/x-www-form-urlencoded" }, Body = stream } };
        var decoded = WorldWriteParameters.Read(request);
        Check(decoded["worldToken"] == WorldFields.WorldToken && decoded["fields"] == postedFields && stream.Position == 5, "POST body overrides query and preserves percent/plus and stream position");
        var postResult = JObject.FromObject(WorldFields.ApplyRest(request, decoded));
        Check((int)postResult["applied"] == 1 && Terraria.Main.worldName == formName, "actual POST applies decoded fields");
        request.Request.ContentType.Value = "application/json";
        try { WorldWriteParameters.Read(request); throw new Exception("wrong content type accepted"); } catch (ArgumentException) { }
        request.Request.ContentType.Value = "application/x-www-form-urlencoded";
        request.Request.Body = new MemoryStream(System.Text.Encoding.UTF8.GetBytes(formBody + "&worldToken=duplicate"));
        try { WorldWriteParameters.Read(request); throw new Exception("duplicate parameter accepted"); } catch (ArgumentException) { }
        request.Request.Body = new MemoryStream(new byte[2 * 1024 * 1024 + 1]);
        try { WorldWriteParameters.Read(request); throw new Exception("oversized body accepted"); } catch (ArgumentException) { }
        Terraria.Main.worldName = (string)snapshot["fields"]["name"]; TSPlayer.Broadcasts = 0;
        Check(((JArray)snapshot["progress"]["Bosses"]).Count == 18 && ((JArray)snapshot["progress"]["Events"]).Count == 6, "complete progress catalogs");
        var result = Apply(new() { ["name"] = "变更世界", ["unknown"] = true, ["isStorming"] = false, ["worldId"] = "bad" });
        Check((int)result["applied"] == 1 && (string)result["results"]["name"] == "ok", "partial success");
        Check(TSPlayer.Broadcasts == 1 && Terraria.Main.worldName == "变更世界", "exactly one broadcast");
        Check(((JObject)result["results"]).Properties().Count(p => ((string)p.Value).StartsWith("error:")) == 3, "errors by field");
        var before = Status(); Terraria.Main.worldName = "另一个管理员";
        result = Apply(new() { ["name"] = "覆盖" }, (JObject)before["fields"]);
        Check((int)result["applied"] == 0 && Terraria.Main.worldName == "另一个管理员", "concurrent edits rejected");
        Check((string)Apply(new() { ["name"] = "x" }, token: "other-world")["status"] == "409", "world switch rejected");
        TShock.Config.Settings.DisableHardmode = true;
        result = Apply(new() { ["hardMode"] = true }); Check((int)result["applied"] == 0 && WorldGen.Starts == 0, "disabled hardmode honored");
        TShock.Config.Settings.DisableHardmode = false;
        Apply(new() { ["hardMode"] = true }); Check(WorldGen.Starts == 1 && Terraria.Main.hardMode, "hardmode uses worldgen");
        Apply(new() { ["hardMode"] = false }); Check(WorldGen.Starts == 1 && !Terraria.Main.hardMode, "disable does not regenerate");
        Terraria.Main.dayTime = true; Terraria.Main.time = 500;
        Apply(new() { ["moonPhase"] = 99 }); Check(Terraria.Main.moonPhase == 7 && !Terraria.Main.dayTime && Terraria.Main.time == 0, "moon phase switches night");
        Terraria.Main.dayTime = true; Terraria.Main.time = 900;
        Apply(new() { ["moonType"] = -9 }); Check(Terraria.Main.moonType == 0 && !Terraria.Main.dayTime && Terraria.Main.time == 0, "moon type switches night");
        Apply(new() { ["mode"] = 99, ["numClouds"] = 900, ["rainIntensity"] = 5.0, ["windSpeed"] = -5.0, ["sundialCooldown"] = -1, ["rockLayer"] = -1 });
        Check(Terraria.Main.GameMode == 3 && Terraria.Main.numClouds == 200 && Terraria.Main.maxRaining == 1 && Terraria.Main.windSpeedCurrent == -1 && Terraria.Main.windSpeedTarget == -1 && Terraria.Main.sundialCooldown == 0 && Terraria.Main.rockLayer == 0, "legacy clamps");
        Apply(new() { ["rainIntensity"] = 0, ["sandstorm"] = true, ["bloodMoon"] = true, ["eclipse"] = true });
        Check(!Terraria.Main.raining && Terraria.GameContent.Events.Sandstorm.Happening && Terraria.Main.bloodMoon && Terraria.Main.eclipse, "weather actions");
        Terraria.Main.raining = true; Terraria.Main.maxRaining = .3f;
        result = Apply(new() { ["rainIntensity"] = .6 });
        Check((int)result["applied"] == 1, "float baseline survives JSON roundtrip");
        var uuid = Terraria.Main.ActiveWorldFileData.UniqueId;
        Check((int)Apply(new() { ["uuid"] = Guid.Empty.ToString() })["applied"] == 0 && Terraria.Main.ActiveWorldFileData.UniqueId == uuid, "empty guid rejected");
        // Exercise every editable metadata field against the actual legacy setter with its declared type.
        foreach (var field in meta.Properties().Where(p => !(bool)p.Value["readonly"]))
        {
            var type = (string)field.Value["type"];
            JToken value = type switch { "bool" => new JValue(true), "number" => new JValue(42), "float" => new JValue(.6),
                "select" => new JValue(int.Parse(((JObject)field.Value["options"]).Properties().First().Name)),
                _ => new JValue(field.Name == "uuid" ? Guid.NewGuid().ToString() : "世界测试") };
            result = Apply(new() { [field.Name] = value });
            Check((string)result["results"][field.Name] == "ok", "field setter: " + field.Name);
        }
        var progress = JObject.FromObject(BossProgress.GetBossInfoJson(new()));
        var bosses = (JArray)progress["Bosses"];
        Check(bosses.All(b => (int)b["KillCount"] == 0) && bosses.All(b => (bool)b["Downed"]), "flags do not change kills");
        Check((bool)((JArray)progress["Events"]).Single(e => (int)e["EventID"] == 4)["Downed"], "eclipse completion follows Mothron kills");
        Terraria.Main.gameMenu = true;
        Check((string)Status()["status"] == "503" && (string)Apply(new() { ["name"] = "x" }, new())["status"] == "503", "world not ready");
        Console.WriteLine("world-info game checks passed: " + meta.Count + " fields");
    }
}
