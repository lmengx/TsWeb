using Newtonsoft.Json.Linq;
using Rests;
using Terraria;

namespace TsWebHouse;

internal static class HouseSettings
{
    private static readonly Dictionary<string, string> Columns = new(StringComparer.Ordinal)
    {
        ["entry"] = nameof(House.AllowEntry), ["tp"] = nameof(House.AllowTP),
        ["place"] = nameof(House.AllowPlace), ["break"] = nameof(House.AllowBreak),
        ["explosion"] = nameof(House.AllowExplosion), ["liquid"] = nameof(House.AllowLiquid),
        ["chest"] = nameof(House.AllowChest), ["plant"] = nameof(House.AllowPlant),
        ["spawn"] = nameof(House.AllowSpawn), ["grave"] = nameof(House.AllowGrave),
        ["switch"] = nameof(House.AllowSwitch), ["door"] = nameof(House.AllowDoor),
        ["fragile"] = nameof(House.AllowFragile), ["expelOnViolate"] = nameof(House.ExpelOnViolate),
        ["notifyEnter"] = nameof(House.NotifyEnter), ["notifyBreakPlace"] = nameof(House.NotifyBreakPlace),
    };

    internal static Dictionary<string, bool> Parse(string raw)
    {
        var json = JObject.Parse(raw, new JsonLoadSettings { DuplicatePropertyNameHandling = DuplicatePropertyNameHandling.Error });
        if (json.Count is < 1 or > 16) throw new ArgumentException("请选择要修改的房屋参数");
        var result = new Dictionary<string, bool>();
        foreach (var p in json.Properties())
        {
            if (!Columns.ContainsKey(p.Name) || p.Value.Type != JTokenType.Boolean)
                throw new ArgumentException("房屋参数无效：" + p.Name);
            result.Add(p.Name, p.Value.Value<bool>());
        }
        return result;
    }

    internal static object Save(HouseRequest request)
    {
        var changes = Parse(request.Get("settings") ?? "{}");
        var name = request.Get("name") ?? "";
        var world = request.Get("world");
        if (world != Main.worldID.ToString()) return new RestObject("409") { { "error", "世界已切换，请刷新后重试" } };
        var house = Utils.GetHouseByName(name);
        if (house == null) return new RestObject("404") { { "error", "房屋不存在" } };
        using var conn = Database.GetConnection();
        using var cmd = conn.CreateCommand();
        // Only whitelisted columns; one statement commits the whole patch atomically.
        cmd.CommandText = "UPDATE HousingDistrict SET " + string.Join(",", changes.Keys.Select((key, i) => Columns[key] + "=@p" + i)) + " WHERE Name=@name AND WorldID=@world";
        var index = 0;
        foreach (var value in changes.Values) cmd.Parameters.AddWithValue("@p" + index++, value ? 1 : 0);
        cmd.Parameters.AddWithValue("@name", name);
        cmd.Parameters.AddWithValue("@world", world);
        if (cmd.ExecuteNonQuery() != 1) return new RestObject("409") { { "error", "房屋记录已变化，请刷新" } };
        foreach (var change in changes) typeof(House).GetProperty(Columns[change.Key])!.SetValue(house, change.Value ? 1 : 0);
        return new RestObject() { { "success", true } };
    }
}
