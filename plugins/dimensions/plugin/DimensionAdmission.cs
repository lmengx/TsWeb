using System.Net;
using System.Reflection;
using MaxMind;
using TShockAPI;

namespace TsWebDimensions;

internal static class DimensionAdmission
{
    private static readonly FieldInfo IpField = typeof(TSPlayer).GetField("CacheIP", BindingFlags.Instance | BindingFlags.NonPublic)
        ?? throw new InvalidOperationException("当前 TShock 缺少真实 IP 缓存字段");

    // TShock resolves Country on ServerConnect, before the signed proxy hello.
    // Refresh both cached values together, after the caller authenticates it.
    internal static void ApplyAddress(TSPlayer player, string ip)
    {
        var address = IPAddress.Parse(ip);
        IpField.SetValue(player, ip);
        if (TShock.Geo == null) return;
        var code = TShock.Geo.TryGetCountryCode(address.IsIPv4MappedToIPv6 ? address.MapToIPv4() : address);
        player.Country = code == null ? "N/A" : GeoIPCountry.GetCountryNameByCode(code);
    }

    internal static bool RejectBanned(TSPlayer player, string? accountName = null, bool ipOnly = false)
    {
        var ban = TShock.Bans.Bans.Values.FirstOrDefault(b =>
            (string.Equals(b.Identifier, "ip:" + player.IP, StringComparison.OrdinalIgnoreCase)
                || !ipOnly && (string.Equals(b.Identifier, "uuid:" + player.UUID, StringComparison.OrdinalIgnoreCase)
                    || accountName != null && (b.Identifier == "acc:" + accountName || b.Identifier == "name:" + accountName)))
            && TShock.Bans.IsValidBan(b, player));
        if (ban == null) return false;
        var reason = $"#{ban.TicketNumber} - 你已被封禁：{ban.Reason}";
        if (ban.ExpirationDateTime != DateTime.MaxValue) reason += $"（剩余 {ban.GetPrettyExpirationString()}）";
        player.Disconnect(reason);
        return true;
    }
}
