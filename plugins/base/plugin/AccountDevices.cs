using TsWeb.Identity;

namespace TsWebBase;

// A lookup is scoped to one REST request. Do not reuse data across accounts,
// device revocations, server changes or a Dimensions hot update.
internal sealed class AccountDevices
{
    private readonly bool managed = DimensionAccountDirectory.Managed;
    private readonly Dictionary<int, (string Name, string[] Uuids)>? rows;

    internal AccountDevices(int[]? ids)
    {
        if (!managed) return;
        try { rows = DimensionDevices.Read(ids); }
        catch (Exception) { /* Unavailable is distinct from a known empty device list. */ }
    }

    internal static AccountDevices FromPanel(Dictionary<int, (string Name, string[] Uuids)> rows) => new(rows);
    private AccountDevices(Dictionary<int, (string Name, string[] Uuids)> projection)
    {
        if (!managed || DimensionDevices.Present) throw new InvalidOperationException(Unavailable);
        rows = projection;
    }

    internal string[]? Lookup(int id, string name, string? native)
    {
        if (managed != DimensionAccountDirectory.Managed) return null;
        if (!managed) return string.IsNullOrWhiteSpace(native) ? [] : [native];
        if (rows == null || !rows.TryGetValue(id, out var row) || row.Name != name) return null;
        return row.Uuids.Where(u => !string.IsNullOrWhiteSpace(u))
            .Select(u => u.Trim()).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
    }

    internal const string Unavailable = "维度中心设备清单不可用或账号映射已变化，请核对维度版本和同步状态后重试";
    internal bool Available => !managed || rows != null;

    internal static int[] Components(IReadOnlyList<(string[] Uuids, List<string> Ips)> users)
    {
        var parent = Enumerable.Range(0, users.Count).ToArray();
        int Root(int i)
        {
            while (parent[i] != i) { parent[i] = parent[parent[i]]; i = parent[i]; }
            return i;
        }
        var devices = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        var addresses = new Dictionary<string, int>(StringComparer.Ordinal);
        void Link(Dictionary<string, int> index, int i, string value)
        {
            if (string.IsNullOrWhiteSpace(value)) return;
            if (!index.TryAdd(value, i)) parent[Root(i)] = Root(index[value]);
        }
        for (var i = 0; i < users.Count; i++)
        {
            foreach (var uuid in users[i].Uuids) Link(devices, i, uuid);
            foreach (var ip in users[i].Ips) Link(addresses, i, ip);
        }
        return Enumerable.Range(0, users.Count).Select(Root).ToArray();
    }

    internal static List<string> BanIdentifiers(string name, string[] devices, IEnumerable<string> ips)
    {
        var result = new List<string> { "acc:" + name };
        result.AddRange(devices.Select(u => "uuid:" + u));
        result.AddRange(ips.Select(ip => "ip:" + ip));
        return result;
    }
}
