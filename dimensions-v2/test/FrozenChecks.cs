using Newtonsoft.Json.Linq;
namespace TShockAPI
{
    public sealed class TSPlayer { }
    public static class NetItem { public const int MaxInventory = 350; }
}
namespace Rests
{
    public sealed class RestRequestArgs { }
    public sealed class RestObject : Dictionary<string, object>
    {
        public RestObject(string status) { }
    }
}
namespace TsWebDimensions
{
    public sealed partial class DimensionsBridge
    {
        private readonly FrozenCharacters frozen = new();
        private static Dictionary<string,string> Parameters(Rests.RestRequestArgs args, params string[] names)
            => throw new NotSupportedException();
        private static void Check(bool ok)
        {
            if (!ok) throw new Exception("Unexpected frozen snapshot state");
        }
        static void Main()
        {
            var dir = Directory.CreateTempSubdirectory("dimensions-snapshots-");
            try
            {
                var store = new FrozenCharacters();
                store.Open(dir.FullName, "a", "shared");
                var data = new JObject {
                    ["currentLoadoutIndex"] = 1,
                    ["inventory"] = new JArray(Enumerable.Range(0,350).Select(i =>
                        new JObject { ["netID"] = 0, ["stack"] = 0 }))
                };
                for (int i = 1; i <= 129; i++)
                {
                    data["inventory"]![58]!["netID"] = i;
                    data["inventory"]![58]!["stack"] = i;
                    var grant = new Grant { Id = "account", Fence = i, ArchiveRevision = i, SessionId = "same" };
                    store.Remember(grant, data, 0);
                }
                store.Expire(120000);
                Check(store.Count == 129 && store.Find("same", 1, 120000) != null);
                var reopened = new FrozenCharacters();
                reopened.Open(dir.FullName, "a", "shared");
                Check(reopened.Count == 129 && reopened.Find("same", 130, 0) == null);
                try { reopened.Confirm("same", 1, 2); throw new Exception("wrong receipt"); }
                catch (InvalidOperationException) { }
                try { new FrozenCharacters().Open(dir.FullName, "b", "shared"); throw new Exception("wrong source"); }
                catch (InvalidDataException) { }
                try { new FrozenCharacters().Open(dir.FullName, "a", "solo"); throw new Exception("wrong group"); }
                catch (InvalidDataException) { }
                for (int i = 1; i <= 129; i++)
                {
                    var row = reopened.Find("same", i, 120000)!;
                    Check(row.Revision == i && (int?)row.Data["inventory"]![58]!["stack"] == i);
                    reopened.Confirm("same", i, i);
                    reopened.Confirm("same", i, i);
                    Check(reopened.Count == 129-i);
                }
                Check(!Directory.EnumerateFiles(dir.FullName).Any());
                Console.WriteLine("129 frozen snapshots preserved across expiry and reload, confirmed once");
            }
            finally { dir.Delete(true); }
        }
    }
}
