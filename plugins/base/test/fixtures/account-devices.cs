using TsWeb.Identity;
using TsWebBase;
using TsWebDimensions;
using Newtonsoft.Json.Linq;

void Check(bool value, string label)
{
    if (!value) throw new Exception(label);
}

var native = new AccountDevices([17]);
Check(native.Lookup(17, "A", "local")!.SequenceEqual(["local"]), "no dimensions");
Check(native.Lookup(17, "A", "")!.Length == 0, "native unbound");
using (DimensionAccountDirectory.Publish(k => k == "managed" ? "0" : ""))
using (DimensionDevices.Publish(_ => throw new Exception("must not call")))
    Check(new AccountDevices(null).Lookup(17, "A", "device")!.Single() == "device", "disabled");

using (DimensionAccountDirectory.Publish(k => k == "managed" ? "1" : ""))
{
    Check(native.Lookup(17, "A", "stale") == null, "mode changed");
    Check(new AccountDevices([17]).Lookup(17, "A", "stale") == null, "old bridge");
    using var old = DimensionDevices.Publish(_ => throw new Exception("old"));
    var bridge = new DimensionsBridge();
    using var subscription = bridge.Connect();
    old.Dispose();
    var lookup = new AccountDevices([17]);
    Check(bridge.Last!["localIds"]!.Single()!.Value<int>() == 17, "scoped request");
    var ids = lookup.Lookup(17, "A", "stale")!;
    Check(ids.SequenceEqual(["A1", "B2"]), "multiple devices deduplicated");
    Check(AccountDevices.BanIdentifiers("A", ids, ["ip1"]).SequenceEqual(
        ["acc:A", "uuid:A1", "uuid:B2", "ip:ip1"]), "exact ban targets");
    Check(lookup.Lookup(17, "Other", "fallback") == null, "name mismatch");
    Check(lookup.Lookup(50, "A", "fallback") == null, "missing mapping");
    var batch = new AccountDevices(null);
    Check(bridge.Last!["localIds"]!.Type == JTokenType.Null, "bulk query");
    Check(batch.Lookup(19, "C", "stale")!.Length == 0, "unbound device, no stale fallback");
    var roots = AccountDevices.Components([
        (ids, new()), (batch.Lookup(18, "B", "")!, new() { "shared-ip" }),
        ([], new() { "shared-ip" }), ([], new()), ([], new()), ([], new() { "B2" })
    ]);
    Check(roots[0] == roots[1] && roots[1] == roots[2], "second device and transitive IP");
    Check(roots.Distinct().Count() == 4, "empty UUIDs and disjoint identifiers");
    bridge.Unavailable = true;
    Check(new AccountDevices([17]).Lookup(17, "A", "fallback") == null, "unavailable center");
}
Check(new AccountDevices([17]).Lookup(17, "A", "restored")!.Single() == "restored", "unloaded");
Console.WriteLine("device checks passed");

namespace TsWebDimensions
{
    public sealed partial class DimensionsBridge
    {
        public JObject? Last;
        public bool Unavailable;
        public IDisposable Connect() => DimensionDevices.Publish(ReadDevices);
        private Task<JObject> CenterCall(JObject body)
        {
            Last = body;
            if (Unavailable || (string?)body["action"] != "account-devices") throw new Exception();
            return Task.FromResult(JObject.Parse("""
              {"devices":[{"localId":17,"name":"A","uuids":["A1","B2","b2"]},
               {"localId":18,"name":"B","uuids":["B2"]},{"localId":19,"name":"C","uuids":[]}]}
              """));
        }
    }
}
