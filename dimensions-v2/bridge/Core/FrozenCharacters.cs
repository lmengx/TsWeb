using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Rests;
using TShockAPI;

namespace TsWebDimensions;

public sealed partial class DimensionsBridge
{
    // A handoff is a write intent, not an expiring cache. The original
    // revision and payload must survive even when the HTTP reply is lost.
    private sealed class FrozenCharacters
    {
        internal sealed record Snapshot(long Revision, JObject Data);
        private readonly Dictionary<(string, long), Snapshot> rows = new();
        private string root = "", dimension = "", group = "";
        internal int Count => rows.Count;
        // Rebind only an empty store after the policy commit. Callers first
        // check both persisted write intents and outstanding in-memory rows.
        internal void ChangeGroup(string value) => group = value;
        private string FileFor(string id, long fence) =>
            Path.Combine(root, Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(id + ":" + fence))) + ".json");

        internal void Open(string directory, string target, string archiveGroup)
        {
            root = directory;
            dimension = target;
            group = archiveGroup;
            Directory.CreateDirectory(root);
            foreach (var file in Directory.EnumerateFiles(root, "*.json"))
            {
                var row = JObject.Parse(File.ReadAllText(file));
                var id = (string?)row["sessionId"] ?? "";
                var fence = (long?)row["fence"] ?? 0;
                var revision = (long?)row["revision"] ?? -1;
                if ((int?)row["schema"] != 1 || id.Length == 0 || fence < 1 || revision < 0 ||
                    file != FileFor(id, fence) || (string?)row["target"] != dimension ||
                    (string?)row["group"] != group || row["data"] is not JObject data)
                    throw new InvalidDataException("待确认角色来源或版本不匹配");
                Grant.CheckInventory(data, NetItem.MaxInventory);
                rows.Add((id, fence), new(revision, data));
            }
        }

        internal void Remember(Grant grant, JObject data, long now)
        {
            var id = grant.SessionId;
            var key = (id, grant.Fence);
            if (rows.TryGetValue(key, out var prior))
            {
                if (prior.Revision != grant.ArchiveRevision || !JToken.DeepEquals(prior.Data, data))
                    throw new InvalidOperationException("同一写入权有未确认的角色");
                return;
            }
            var copy = (JObject)data.DeepClone();
            var row = new JObject
            {
                ["schema"] = 1,
                ["accountId"] = grant.Id,
                ["sessionId"] = id,
                ["target"] = dimension,
                ["group"] = group,
                ["fence"] = grant.Fence,
                ["revision"] = grant.ArchiveRevision,
                ["data"] = copy
            };
            var file = FileFor(id, grant.Fence);
            var temp = file + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    stream.Write(Encoding.UTF8.GetBytes(row.ToString(Formatting.None)));
                    stream.Flush(true);
                }
                File.Move(temp, file);
                rows.Add(key, new(grant.ArchiveRevision, copy));
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
        }

        internal Snapshot? Find(string id, long fence, long now) => rows.GetValueOrDefault((id, fence));
        internal void Expire(long now) { } // Only a matching commit receipt can remove a handoff.
        internal void Confirm(string id, long fence, long revision)
        {
            if (!rows.TryGetValue((id, fence), out var row)) return;
            if (row.Revision != revision) throw new InvalidOperationException("角色版本不一致");
            File.Delete(FileFor(id, fence));
            rows.Remove((id, fence));
        }
    }

    private object Acknowledge(RestRequestArgs args)
    {
        var form = Parameters(args, "sessionId", "fence", "revision");
        if (!long.TryParse(form["fence"], out var fence) || fence < 1 ||
            !long.TryParse(form["revision"], out var revision) || revision < 0)
            throw new ArgumentException("无效的确认凭据");
        frozen.Confirm(form["sessionId"], fence, revision);
        return new RestObject("200") { { "acknowledged", true } };
    }
}
