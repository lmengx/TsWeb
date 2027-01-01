using Newtonsoft.Json.Linq;
using Rests;
using TsWeb.Identity;

namespace TsWebBase;

// One authenticated panel request, no client-supplied device fields on player routes.
internal static class CenterOperation
{
    internal static object Run(RestRequestArgs args) => Dispatch(args, null);
    internal static object Dispatch(RestRequestArgs args, SessionWork? work)
    {
        if (!DimensionAccountDirectory.Managed || DimensionDevices.Present)
            return new RestObject("409") { ["error"] = "维度托管状态已变化，请刷新后重试" };
        AccountDevices source;
        try
        {
            var rows = new Dictionary<int, (string Name, string[] Uuids)>();
            foreach (var row in JArray.Parse(BasePlugin.Param(args, "projection") ?? ""))
            {
                if (row["localId"]?.Type != JTokenType.Integer || (int)row["localId"]! <= 0 ||
                    row["name"]?.Type != JTokenType.String || row["uuids"] is not JArray values ||
                    values.Any(u => u.Type != JTokenType.String || string.IsNullOrWhiteSpace(u.ToString()) || u.ToString().Length > 128))
                    throw new InvalidDataException();
                rows.Add((int)row["localId"]!, (row["name"]!.ToString(), values.Select(x => x.ToString()).ToArray()));
            }
            source = AccountDevices.FromPanel(rows);
        }
        catch (Exception) { return new RestObject("409") { ["error"] = AccountDevices.Unavailable }; }
        return BasePlugin.Param(args, "operation") switch
        {
            "duplicateips" => DuplicateIpQuery.Single(args, source),
            "allduplicateips" => DuplicateIpQuery.All(args, source),
            "ban-scope" => AdminActions.ApplyBan(args, false, source, work, preview: true),
            "ban" => AdminActions.ApplyBan(args, false, source, work),
            "timed-ban" => AdminActions.ApplyBan(args, true, source, work),
            _ => new RestObject("400") { ["error"] = "未知操作" },
        };
    }
}
