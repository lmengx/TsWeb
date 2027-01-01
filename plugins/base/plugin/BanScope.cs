using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json;
using Rests;
using TShockAPI;
using TShockAPI.DB;
using TsWeb.Identity;

namespace TsWebBase;

// A ban follows direct matches only. Never feed a related account's other devices
// or addresses back into the search (the duplicate-IP report is transitive).
internal sealed class BanScope
{
    internal static string? PublicIp(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        var text = raw.Trim();
        if (text.Contains('%') || !IPAddress.TryParse(text, out var ip)) return null;
        if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
        var b = ip.GetAddressBytes();
        if (ip.AddressFamily == AddressFamily.InterNetwork)
        {
            // Refuse shortened, octal and integer forms accepted by IPAddress.TryParse.
            if (!text.Contains(':') && text != ip.ToString()) return null;
            if (b[0] is 0 or 10 or 127 or >= 224 ||
                b[0] == 100 && b[1] is >= 64 and <= 127 ||
                b[0] == 169 && b[1] == 254 ||
                b[0] == 172 && b[1] is >= 16 and <= 31 ||
                b[0] == 192 && (b[1] == 168 || b[1] == 0 && b[2] is 0 or 2 || b[1] == 88 && b[2] == 99) ||
                b[0] == 198 && (b[1] is 18 or 19 || b[1] == 51 && b[2] == 100) ||
                b[0] == 203 && b[1] == 0 && b[2] == 113) return null;
        }
        else
        {
            // Global unicast only, excluding special assignments, 6to4 and documentation.
            if ((b[0] & 0xe0) != 0x20 ||
                b[0] == 0x20 && (b[1] == 2 || b[1] == 1 && (b[2] < 2 || b[2] == 13 && b[3] == 184)) ||
                b[0] == 0x3f && b[1] == 0xff && b[2] < 16) return null;
        }
        return ip.ToString();
    }

    private static IEnumerable<string> Known(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return [];
        try { return JsonConvert.DeserializeObject<string[]>(json) ?? []; }
        catch (JsonException) { return []; }
    }

    private readonly int id;
    private readonly string name;
    private readonly int excluded;
    private readonly HashSet<string> ips = new(StringComparer.Ordinal);
    private readonly HashSet<string> uuids = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<int, Related> linked = [];
    internal readonly string[] Devices;
    internal readonly List<string> Identifiers;
    internal int IpCount => ips.Count;

    private BanScope(UserAccount target, string[] devices)
    {
        id = target.ID;
        name = target.Name;
        Devices = devices;
        uuids.UnionWith(devices);
        foreach (var raw in Known(target.KnownIps).Where(v => !string.IsNullOrWhiteSpace(v)).Distinct())
        {
            if (PublicIp(raw) is { } ip) ips.Add(ip);
            else excluded++;
        }
        Identifiers = AccountDevices.BanIdentifiers(name, Devices, ips);
    }

    internal static BanScope? Read(UserAccount target, AccountDevices? source)
    {
        var devices = source ?? new AccountDevices((int[]?)null);
        var values = devices.Lookup(target.ID, target.Name, target.UUID);
        if (values == null) return null;
        var scope = new BanScope(target, values);
        if (scope.ips.Count == 0 && values.Length == 0) return scope;
        using var rows = TShock.DB.QueryReader("SELECT ID, Username, UUID, KnownIPs FROM " + DimensionAccountDirectory.Users + " u ORDER BY ID");
        while (rows.Read())
        {
            int other = rows.Get<int>("ID");
            if (other == target.ID) continue;
            string username = rows.Get<string>("Username");
            bool ip = scope.ips.Count > 0 && Known(rows.Get<string>("KnownIPs")).Any(scope.IpMatch);
            bool uuid = values.Length > 0 && devices.Lookup(other, username, rows.Get<string>("UUID"))?.Any(scope.UuidMatch) == true;
            if (ip || uuid) scope.linked[other] = new(other, username, ip, uuid, false);
        }
        return scope;
    }

    private bool IpMatch(string? raw) => PublicIp(raw) is { } ip && ips.Contains(ip);
    private bool UuidMatch(string? raw) => !string.IsNullOrWhiteSpace(raw) && uuids.Contains(raw.Trim());

    internal sealed record Related(int id, string name, bool viaIp, bool viaUuid, bool online);
    internal sealed record Connection(int? Id, string Name, string? Ip, string? Uuid, Func<string,bool> Kick);
    internal sealed record Plan(Related[] Accounts, bool TargetOnline, List<Connection> Hits);
    internal sealed record Kicks(List<string> Names, List<string> FailedNames);

    // No TSPlayer or slot reference escapes the game-thread callback.
    internal static IEnumerable<Connection> Live(string actor)
    {
        foreach (var p in TShock.Players)
        {
            if (p == null || !p.ConnectionAlive) continue;
            var account = p.IsLoggedIn ? p.Account : null;
            yield return new(account?.ID, account?.Name ?? p.Name ?? "未登录玩家", p.IP, p.UUID,
                message => p.Kick(message, force:true, silent:false, adminUserName:actor));
        }
    }

    internal Plan Match(IEnumerable<Connection> connections)
    {
        var accounts = new Dictionary<int, Related>(linked);
        var live = connections.ToArray();
        bool targetOnline = false;
        foreach (var p in live)
        {
            if (p.Id is not int other) continue;
            if (p.Id == id && p.Name == name)
            {
                targetOnline = true;
                continue;
            }
            bool ip = IpMatch(p.Ip), uuid = UuidMatch(p.Uuid);
            if (accounts.TryGetValue(other, out var stored) && stored.name == p.Name)
            {
                ip |= stored.viaIp;
                uuid |= stored.viaUuid;
            }
            if (ip || uuid) accounts[other] = new(other, p.Name, ip, uuid, true);
        }
        // First resolve the accounts, then match all of their connections regardless
        // of slot order. Guests must match a current identifier, never a nickname.
        var hits = live.Where(p => p.Id is int account
            ? (account == id && p.Name == name) || (accounts.TryGetValue(account, out var a) && a.name == p.Name)
            : IpMatch(p.Ip) || UuidMatch(p.Uuid)).ToList();
        return new(accounts.Values.OrderBy(a => a.id).ToArray(), targetOnline, hits);
    }

    internal RestObject Preview(IEnumerable<Connection> connections)
    {
        var plan = Match(connections);
        var now = DateTime.UtcNow;
        var identifiers = Identifiers.ToHashSet(StringComparer.Ordinal);
        var active = TShock.Bans.Bans.Values.Where(b => b.ExpirationDateTime > now && identifiers.Contains(b.Identifier))
            .OrderBy(b => b.TicketNumber).Select(b => new { b.TicketNumber, until = b.ExpirationDateTime.Ticks }).ToArray();
        var snapshot = JsonConvert.SerializeObject(new { id, name, identifiers = Identifiers.Order(StringComparer.Ordinal),
            related = plan.Accounts.Select(a => new { a.id, a.name, a.viaIp, a.viaUuid }), active });
        var revision = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(snapshot)));
        return new RestObject {
            ["player"] = name, ["revision"] = revision, ["accounts"] = plan.Accounts,
            ["targetOnline"] = plan.TargetOnline, ["online"] = plan.Hits.Count,
            ["guests"] = plan.Hits.Count(p => p.Id == null),
            ["ips"] = ips.ToArray(), ["uuids"] = Devices, ["excluded"] = excluded,
            ["existing"] = active.Length, ["hasPermanent"] = active.Any(b => b.until == DateTime.MaxValue.Ticks)
        };
    }

    internal Kicks Kick(IEnumerable<Connection> connections, string message)
    {
        var kicked = new List<string>();
        var failed = new List<string>();
        foreach (var p in Match(connections).Hits)
        {
            try
            {
                if (p.Kick(message)) kicked.Add(p.Name);
                else failed.Add(p.Name);
            }
            catch (Exception ex)
            {
                failed.Add(p.Name);
                TShock.Log.ConsoleError($"[Base] 封禁后踢出 {p.Name} 失败：{ex.Message}");
            }
        }
        return new(kicked, failed);
    }
}
