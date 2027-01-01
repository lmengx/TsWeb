using Newtonsoft.Json.Linq;

namespace TsWebDimensions;

public sealed partial class DimensionsBridge
{
    private IDisposable? deviceProvider;

    // Called by administrative REST handlers only, never by the account tick.
    // Fetch on demand so a revoked UUID cannot survive in an offline cache.
    private Dictionary<int, (string Name, string[] Uuids)> ReadDevices(int[]? ids)
    {
        var result = CenterCall(new JObject
        {
            ["action"] = "account-devices",
            ["localIds"] = ids == null ? JValue.CreateNull() : new JArray(ids)
        }).GetAwaiter().GetResult();
        if (result["devices"] is not JArray rows) throw new InvalidDataException("缺少中心设备清单");
        var devices = new Dictionary<int, (string, string[])>();
        foreach (var row in rows)
        {
            if (row["localId"]?.Type != JTokenType.Integer || (int)row["localId"]! <= 0 ||
                row["name"]?.Type != JTokenType.String || row["uuids"] is not JArray uuids ||
                uuids.Any(u => u.Type != JTokenType.String || u.ToString().Length is < 1 or > 128))
                throw new InvalidDataException("中心设备清单无效");
            devices.Add((int)row["localId"]!, (row["name"]!.ToString(), uuids.Select(u => u.ToString()).ToArray()));
        }
        return devices;
    }
}
