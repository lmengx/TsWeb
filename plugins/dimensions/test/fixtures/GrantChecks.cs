using TShockAPI;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace TShockAPI { public class TSPlayer { } }
namespace TsWebDimensions
{
    public sealed partial class DimensionsBridge
    {
        internal static void CheckGrant()
        {
            foreach (var json in new[] { "{}", "{\"localId\":null}" })
                if (JObject.Parse(json).ToObject<Grant>()!.LocalId != 0)
                    throw new Exception("Unmapped grant failed to deserialize");
            if (JObject.Parse("{\"localId\":87}").ToObject<Grant>()!.LocalId != 87)
                throw new Exception("Historical mapped ID changed");
            foreach (var json in new[] { "{\"localId\":\"invalid\"}", "{\"localId\":2147483648}", "{\"localId\":{}}" })
                try { JObject.Parse(json).ToObject<Grant>(); throw new Exception("Malformed local ID accepted"); }
                catch (JsonException) { }
        }

        internal static void CheckHandoff()
        {
            var player = new TSPlayer();
            var grant = new Grant { Player = player, Direct = true, SessionId = "current", Fence = 8 };
            if (grant.CanCapture(player)) throw new Exception("Partial character load was writable");
            grant.CharacterReady = true;
            if (!grant.CanCapture(player) || grant.CanCapture(new TSPlayer())) throw new Exception("Reused player slot was writable");
            var sent = new JArray(new JObject { ["sessionId"] = "current", ["fence"] = 8 });
            var older = new JArray(new JObject { ["sessionId"] = "current", ["fence"] = 7 });
            if (grant.LostDirectLease(older, new JArray()) || grant.LostDirectLease(sent, sent) ||
                !grant.LostDirectLease(sent, older)) throw new Exception("Stale heartbeat replaced an unrelated lease");
            var cache = new FrozenCharacters();
            var snapshot = new JObject { ["life"] = 205 };
            grant.ArchiveRevision = 12;
            cache.Remember(grant, snapshot, 100);
            snapshot["life"] = 1;
            var retry = cache.Find("current", 8, 900);
            if ((int?)retry?.Data["life"] != 205 || retry?.Revision != 12 || cache.Find("current", 9, 900) != null ||
                cache.Find("other", 8, 900) != null || cache.Find("current", 8, 30100) != null)
                throw new Exception("Frozen snapshot escaped its lease or did not survive a lost response");
            cache.Expire(30100);
            if (cache.Find("current", 8, 900) != null) throw new Exception("Frozen snapshot was not released");
            grant.Fence = 0;
            if (grant.CanCapture(player)) throw new Exception("Expired lease was writable");
            foreach (var (revision, data) in new[] { (-1L, new JObject()), (0L, new JObject()), (2L, (JObject?)null) })
            {
                try { Grant.CheckArchive(revision, data); throw new Exception("Invalid archive revision accepted"); }
                catch (InvalidDataException) { }
            }
            Console.WriteLine("Dimension handoff checks passed");
            var empty = new JObject { ["netID"] = 0, ["stack"] = 0 };
            var filled = new JObject { ["netID"] = 8, ["stack"] = 10 };
            Grant.CheckInventory(new JObject { ["inventory"] = new JArray(empty, filled), ["currentLoadoutIndex"] = 2 }, 2);
            foreach (var invalid in new[] {
                new JObject(), new JObject { ["inventory"] = new JArray(1), ["currentLoadoutIndex"] = 0 },
                new JObject { ["inventory"] = new JArray(empty, filled), ["currentLoadoutIndex"] = 3 },
                new JObject { ["inventory"] = new JArray(empty, filled), ["currentLoadoutIndex"] = -1 },
                new JObject { ["inventory"] = new JArray(empty, new JObject()), ["currentLoadoutIndex"] = 1 },
                new JObject { ["inventory"] = new JArray(empty, new JObject { ["netID"] = 8, ["stack"] = -1 }), ["currentLoadoutIndex"] = 0 },
                new JObject { ["inventory"] = new JArray(empty, new JObject { ["netID"] = 0, ["stack"] = 3 }), ["currentLoadoutIndex"] = 0 }
            }) {
                try { Grant.CheckInventory(invalid, 2); throw new Exception("Invalid SSC inventory accepted"); }
                catch (InvalidDataException) { }
            }
        }

        internal static void CheckDirectClaim()
        {
            var checks = 0;
            void Check(bool condition, string message) { if (!condition) throw new Exception(message); checks++; }
            foreach (var suffix in new[] { ",\"archive\":null", "" })
            {
                var grant = new Grant { Group = "previous", ArchiveRevision = 9, Data = new JObject() };
                grant.ApplyClaim(JObject.Parse("{\"session\":{\"fence\":5},\"account\":{\"group\":\"default\"}" + suffix + "}"));
                Check(grant.Fence == 5 && grant.Group == "default" && grant.ArchiveRevision == 0 && grant.Data == null, "local character claim must accept null/missing archive and clear old shared data");
            }
            var shared = new Grant { Group = "default", ArchiveGroupId = "shared" };
            shared.ApplyClaim(JObject.Parse("{\"session\":{\"fence\":6},\"archive\":{\"revision\":0,\"data\":null}}"));
            Check(shared.Fence == 6 && shared.Group == "default" && shared.ArchiveRevision == 0 && shared.Data == null, "fresh shared character accepts null data");
            shared.ApplyClaim(JObject.Parse("{\"session\":{\"fence\":7},\"account\":{\"group\":\"member\"},\"archive\":{\"revision\":8,\"data\":{\"exists\":true}}}"));
            Check(shared.Fence == 7 && shared.Group == "member" && shared.ArchiveRevision == 8 && (bool?)shared.Data?["exists"] == true, "existing shared character and revision must be retained");
            foreach (var (group, json) in new[] {
                ("", "{}"), ("", "{\"session\":null}"), ("", "{\"session\":{\"fence\":0}}"),
                ("", "{\"session\":{\"fence\":5},\"archive\":false}"),
                ("", "{\"session\":{\"fence\":5},\"archive\":[]}"),
                ("shared", "{\"session\":{\"fence\":5},\"archive\":null}"),
                ("shared", "{\"session\":{\"fence\":5}}"),
                ("shared", "{\"session\":{\"fence\":5},\"archive\":{\"revision\":1,\"data\":[]}}")
            })
            {
                var original = new JObject { ["exists"] = true };
                var grant = new Grant { ArchiveGroupId = group, Fence = 3, Group = "previous", ArchiveRevision = 2, Data = original };
                var rejected = false;
                try { grant.ApplyClaim(JObject.Parse(json)); } catch (InvalidDataException) { rejected = true; }
                Check(rejected && grant.Fence == 3 && grant.Group == "previous" && grant.ArchiveRevision == 2 && ReferenceEquals(grant.Data, original), "invalid claims must fail without changing the active fence or character");
            }
            Console.WriteLine("Dimension direct claim checks passed: " + checks);
        }
    }
}
internal static class Program
{
    private static void Main()
    {
        TsWebDimensions.DimensionsBridge.CheckGrant();
        TsWebDimensions.DimensionsBridge.CheckDirectClaim();
        TsWebDimensions.DimensionsBridge.CheckHandoff();
        Console.WriteLine("Dimension grant checks passed: 6");
    }
}
