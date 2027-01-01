using System.Net;
using TsWebDimensions;
using TShockAPI;
using TShockAPI.DB;

internal static class Program
{
    private static int checks;
    private static void Check(bool ok, string message) { if (!ok) throw new Exception(message); checks++; }
    private static void Main()
    {
        var player = new TSPlayer { Country = "N/A", UUID = "device" };
        TShock.Geo = new();
        TShock.Geo.Lookup = address => {
            Check(player.IP == "8.8.8.8", "IP cache must be replaced before country lookup");
            return address.ToString() == "8.8.8.8" ? "US" : null;
        };
        DimensionAdmission.ApplyAddress(player, "8.8.8.8");
        Check(player.IP == "8.8.8.8" && player.Country == "United States", "proxy country is recalculated from the verified client IP");
        TShock.Geo.Lookup = address => address.ToString() == "8.8.8.8" ? "US" : null;
        DimensionAdmission.ApplyAddress(player, "::ffff:8.8.8.8");
        Check(player.Country == "United States", "IPv4 mapped addresses use the IPv4 geo database");
        DimensionAdmission.ApplyAddress(player, "2001:db8::1");
        Check(player.Country == "N/A", "unknown IPv6 clears the previous country instead of guessing");
        TShock.Geo = null; player.Country = "??";
        DimensionAdmission.ApplyAddress(player, "8.8.8.8");
        Check(player.IP == "8.8.8.8" && player.Country == "??", "disabled geo lookup remains disabled");
        try { DimensionAdmission.ApplyAddress(player, "invalid"); throw new Exception("invalid address accepted"); } catch (FormatException) { }
        Check(player.IP == "8.8.8.8", "invalid IP does not replace the cached address");

        Check(!DimensionAdmission.RejectBanned(player, "Alice") && player.Reason == null, "no ban leaves the player connected");
        var now = DateTime.UtcNow;
        var ban = new Ban { TicketNumber = 42, Identifier = "ip:8.8.8.8", Reason = "fixture reason", BanDateTime = now.AddDays(-1), ExpirationDateTime = DateTime.MaxValue };
        TShock.Bans.Bans.Add(42, ban);
        Check(DimensionAdmission.RejectBanned(player, ipOnly: true), "verified forwarded IP ban is enforced before ACK");
        Check(player.Reason == "#42 - 你已被封禁：fixture reason", "permanent ban retains the actual ticket and reason");
        ban.ExpirationDateTime = now.AddHours(1); player.Reason = null;
        Check(DimensionAdmission.RejectBanned(player, "Alice") && player.Reason!.Contains("#42") && player.Reason.Contains("剩余 1h"), "temporary ban retains ticket, reason and remaining duration");
        ban.ExpirationDateTime = now.AddSeconds(-1); player.Reason = null;
        Check(!DimensionAdmission.RejectBanned(player, "Alice") && player.Reason == null, "expired ban does not kick");
        ban.BanDateTime = now.AddHours(1); ban.ExpirationDateTime = now.AddHours(2);
        Check(!DimensionAdmission.RejectBanned(player, "Alice"), "scheduled ban does not kick early");
        ban.BanDateTime = now.AddHours(-1); ban.Identifier = "acc:Alice";
        Check(!DimensionAdmission.RejectBanned(player, "Alice", ipOnly: true), "pre-ACK check does not trust an unverified account identity");
        Check(!DimensionAdmission.RejectBanned(player, "alice"), "account matching remains ordinal");
        Check(DimensionAdmission.RejectBanned(player, "Alice") && player.Reason!.StartsWith("#42"), "verified account ban retains its ticket");
        ban.Identifier = "name:Alice";
        Check(DimensionAdmission.RejectBanned(player, "Alice"), "legacy name bans remain enforced");
        ban.Identifier = "uuid:DEVICE";
        Check(!DimensionAdmission.RejectBanned(player, ipOnly: true), "IP-only phase does not check the UUID");
        Check(DimensionAdmission.RejectBanned(player, "Alice"), "UUID matching retains existing case-insensitive behavior");
        TShock.Bans.Validate = _ => false; player.Reason = null;
        Check(!DimensionAdmission.RejectBanned(player, "Alice") && player.Reason == null, "native ban validation veto is respected");
        TShock.Bans.Validate = _ => true;
        ban.Identifier = "acc:Other";
        Check(!DimensionAdmission.RejectBanned(player, "Alice"), "unrelated account ban does not kick");
        TShock.Bans.Bans.Add(57, new Ban { TicketNumber = 57, Identifier = "ip:8.8.8.8", Reason = "matched record", BanDateTime = now.AddHours(-1), ExpirationDateTime = DateTime.MaxValue });
        Check(DimensionAdmission.RejectBanned(player, "Alice") && player.Reason!.Contains("#57") && player.Reason.Contains("matched record"), "ticket and reason come from the same matched record");
        Console.WriteLine("Dimension address and ban checks passed: " + checks);
    }
}

namespace MaxMind
{
    public sealed class GeoIPCountry
    {
        public Func<IPAddress, string?> Lookup = _ => null;
        public string? TryGetCountryCode(IPAddress address) => Lookup(address);
        public static string GetCountryNameByCode(string code) => code == "US" ? "United States" : code;
    }
}
namespace TShockAPI
{
    public sealed class TSPlayer
    {
        private string CacheIP = "127.0.0.1";
        public string IP => CacheIP;
        public string Country = "??", UUID = "";
        public string? Reason;
        public void Disconnect(string reason) => Reason = reason;
    }
    public static class TShock
    {
        public static MaxMind.GeoIPCountry? Geo;
        public static DB.BanManager Bans = new();
    }
}
namespace TShockAPI.DB
{
    public sealed class Ban
    {
        public int TicketNumber;
        public string Identifier = "", Reason = "";
        public DateTime BanDateTime, ExpirationDateTime;
        public string GetPrettyExpirationString() => "1h";
    }
    public sealed class BanManager
    {
        public readonly Dictionary<int, Ban> Bans = new();
        public Func<Ban, bool> Validate = _ => true;
        public bool IsValidBan(Ban b, TShockAPI.TSPlayer player) => b.BanDateTime <= DateTime.UtcNow && b.ExpirationDateTime > DateTime.UtcNow && Validate(b);
    }
}
