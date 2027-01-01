using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using TShockAPI;

namespace TsWebQqBind;

// The SQL table is the login source. JSON is a non-secret projection for promotion and bound-status readers.
public static class QqSnapshot
{
    public static string FilePath => Path.Combine(TShock.SavePath, "qqbind-snapshot.json");
    public static QqCredentialTable Table { get; private set; } = null!;
    private static bool Active;
    public static int Version { get; private set; }
    public static int Count => Table?.Count ?? 0;
    public static bool SyncCredentials => Active && Table?.Enabled == true;
    public static string UpdatedAt { get; private set; } = "";
    private static readonly object StageLock = new();
    private static readonly Dictionary<int, JArray> Stage = new();
    private static string StageHash = "";
    private static int StageTotal, StageChunks;
    private static bool StageEnabled;
    private static long StageGeneration;
    private static string StageEpoch = "", RemoteEpoch = "";
    private static long StageRevision, RemoteRevision = -1;
    private static readonly HashSet<string> RetiredEpochs = new(StringComparer.Ordinal);
    public static bool IsBound(string? username) => Table?.Find(username) != null;
    public static string GetQq(string? username) => Table?.Find(username)?.Qq ?? "";
    public static object Status() => new { protocol = 2, version = Version, count = Count, hash = Table?.Hash, syncCredentials = SyncCredentials, updatedAt = UpdatedAt };
    public static void Load()
    {
        Table = new QqCredentialTable(TShock.DB);
        Active = true;
        SaveProjection();
    }
    public static void Close() { Active = false; Stage.Clear(); StageHash = ""; }
    public sealed class ChunkResult
    {
        public bool Ok { get; init; }
        public bool Applied { get; init; }
        public int Version { get; init; }
        public int Count { get; init; }
        public int ReceivedChunks { get; init; }
        public int TotalChunks { get; init; }
        public string Error { get; init; } = "";
    }
    public static ChunkResult ApplyChunk(int version, int chunk, int chunks, int total, bool enabled, string hash, JArray records, string epoch, long revision)
    {
        lock (StageLock)
        {
            try
            {
                if (string.IsNullOrEmpty(QqCredentialSync.BackendConnection()))
                    throw new InvalidOperationException("上游 SSE 未连接，保留本服离线凭据，等待恢复连接后同步");
                if (chunks < 1 || chunks > 100000 || total < 0 || chunk < 0 || chunk >= chunks || hash.Length != 64)
                    throw new InvalidDataException("Invalid credential chunk metadata");
                if (!Active || string.IsNullOrEmpty(epoch) || RetiredEpochs.Contains(epoch) || revision < 0 || (epoch == RemoteEpoch && revision < RemoteRevision))
                    throw new InvalidDataException("Stale credential snapshot");
                if (StageHash != hash || StageEpoch != epoch || StageRevision != revision)
                {
                    Stage.Clear(); StageEpoch = epoch; StageRevision = revision; StageHash = hash; StageTotal = total; StageChunks = chunks;
                    StageEnabled = enabled; StageGeneration = Table.Generation;
                }
                if (StageTotal != total || StageChunks != chunks || StageEnabled != enabled) throw new InvalidDataException("Inconsistent credential chunks");
                Stage[chunk] = records;
                var applied = false;
                if (Stage.Count == chunks)
                {
                    var all = new JArray(Enumerable.Range(0, chunks).SelectMany(i => Stage[i]));
                    if (all.Count != total) throw new InvalidDataException("Credential record count mismatch");
                    applied = ApplyDocument(new JObject { ["protocol"] = 2, ["epoch"] = epoch, ["revision"] = revision, ["hash"] = hash, ["syncCredentials"] = enabled, ["records"] = all }, StageGeneration);
                    if (!applied) throw new InvalidDataException("Credentials changed during reception; reconcile again");
                    Version = version;
                    Stage.Clear(); StageHash = "";
                }
                return new() { Ok = true, Applied = applied, Version = Version, Count = Count, ReceivedChunks = applied ? chunks : Stage.Count, TotalChunks = chunks };
            }
            catch (Exception error)
            {
                Stage.Clear(); StageHash = "";
                return new() { Error = error.Message, Version = Version, Count = Count };
            }
        }
    }
    public static bool ApplyDocument(JObject document, long? generation = null)
    {
        var epoch = (string?)document["epoch"] ?? "";
        var revision = (long?)document["revision"] ?? -1;
        if (!Active || string.IsNullOrEmpty(epoch) || RetiredEpochs.Contains(epoch) || revision < 0 || (epoch == RemoteEpoch && revision < RemoteRevision)) return false;
        var applied = Table.Replace(document, generation);
        if (applied)
        {
            if (RemoteEpoch != epoch && !string.IsNullOrEmpty(RemoteEpoch)) RetiredEpochs.Add(RemoteEpoch);
            RemoteEpoch = epoch; RemoteRevision = revision; UpdatedAt = DateTime.UtcNow.ToString("o"); SaveProjection();
        }
        return applied;
    }
    private static void SaveProjection()
    {
        try
        {
            var records = new JObject();
            foreach (var row in Table.Rows()) records[row.Username] = new JObject { ["qq"] = row.Qq, ["bound"] = true };
            var document = new JObject { ["schema"] = 1, ["version"] = Version, ["updatedAt"] = UpdatedAt, ["syncCredentials"] = SyncCredentials, ["records"] = records };
            Directory.CreateDirectory(TShock.SavePath);
            File.WriteAllText(FilePath + ".tmp", document.ToString(Formatting.Indented));
            File.Move(FilePath + ".tmp", FilePath, true);
        }
        catch (Exception error) { TShock.Log.ConsoleError("[QqBind] Binding projection failed: " + error.Message); }
    }
}
