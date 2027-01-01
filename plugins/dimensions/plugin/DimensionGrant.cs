using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using TShockAPI;

namespace TsWebDimensions;

public sealed partial class DimensionsBridge
{
    // Only the account thread accesses this cache. Never retain the player,
    // credentials or a reference to the live inventory across disconnections.
#if !DIMENSIONS_CORE
    private sealed class FrozenCharacters
    {
        internal sealed record Snapshot(long Fence, long Revision, JObject Data, long ExpiresAt);
        private readonly Dictionary<string, Snapshot> rows = new();

        internal void Remember(Grant grant, JObject data, long now)
        {
            if (rows.Count >= 128 && !rows.ContainsKey(grant.SessionId)) rows.Remove(rows.MinBy(row => row.Value.ExpiresAt).Key);
            rows[grant.SessionId] = new Snapshot(grant.Fence, grant.ArchiveRevision, (JObject)data.DeepClone(), now + 30000);
        }

        internal Snapshot? Find(string sessionId, long fence, long now) =>
            rows.TryGetValue(sessionId, out var row) && row.Fence == fence && row.ExpiresAt > now ? row : null;

        internal void Expire(long now)
        {
            foreach (var id in rows.Where(p => p.Value.ExpiresAt <= now).Select(p => p.Key).ToArray()) rows.Remove(id);
        }
        internal void Clear() => rows.Clear();
    }

#endif
    private sealed class Grant
    {
        public string Id = "", Name = "", Group = "", SessionId = "", Uuid = "", ArchiveGroupId = "";
        // The center sends null on the first visit to a target. AuthorizeAccount
        // replaces this placeholder with Upsert's resolved ID before storing it.
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public int LocalId;
        public long Fence, ArchiveRevision, ExpiresAt;
        public JObject? Data;
        public bool Direct { get; set; }
        public bool Guest { get; set; }
        [JsonIgnore] internal TSPlayer? Player;
        [JsonIgnore] internal bool CharacterReady;
        internal bool CanCapture(TSPlayer? player) =>
            CharacterReady && Fence > 0 && player != null && ReferenceEquals(player, Player);

        internal bool LostDirectLease(JArray sent, JArray active)
        {
            // A heartbeat can return after another player logged in on this slot.
            bool Matches(JToken row) => (string?)row["sessionId"] == SessionId && (long?)row["fence"] == Fence;
            return Direct && Fence > 0 && sent.Any(Matches) && !active.Any(Matches);
        }

        internal static void CheckArchive(long revision, JObject? data)
        {
            if (revision < 0 || (revision == 0) != (data == null)) throw new InvalidDataException("中心角色存档与版本不一致");
        }
        internal static void CheckInventory(JObject data, int slots)
        {
            // Validate the serialized shape before PlayerData's constructor
            // can silently fill in a missing inventory or an active loadout.
            if (data["inventory"] is not JArray items || items.Count != slots ||
                data["currentLoadoutIndex"] is not { Type: JTokenType.Integer } active ||
                active.Value<long>() is < 0 or > 2)
                throw new InvalidDataException("共享角色背包长度或配装编号无效，请核对存档及子服版本");
            // A truncated object otherwise deserializes to a default NetItem
            // and can silently erase a slot on the next save.
            foreach (var token in items) {
                if (token is not JObject item ||
                    item.GetValue("netID", StringComparison.OrdinalIgnoreCase) is not { Type: JTokenType.Integer } id ||
                    item.GetValue("stack", StringComparison.OrdinalIgnoreCase) is not { Type: JTokenType.Integer } stack ||
                    id.Value<long>() is < short.MinValue or > short.MaxValue ||
                    stack.Value<long>() is < 0 or > short.MaxValue ||
                    (id.Value<long>() == 0) != (stack.Value<long>() == 0))
                    throw new InvalidDataException("共享角色物品编号或数量无效，已拒绝覆盖存档");
            }
        }
        [JsonIgnore] internal string AuthMode = "uuid", CredentialProof = "";

        internal void ApplyClaim(JObject result)
        {
            var fence = (long?)(result["session"] as JObject)?["fence"] ?? throw new InvalidDataException("中心会话无效");
            if (fence <= 0) throw new InvalidDataException("中心会话无效");
            var group = (string?)(result["account"] as JObject)?["group"] ?? Group;
            // JSON null is a JValue, not a C# null. The center returns it for
            // local character storage, so null-conditional indexing is unsafe.
            var token = result["archive"];
            var archive = token as JObject;
            if (archive == null && (token != null && token.Type != JTokenType.Null || ArchiveGroupId.Length > 0))
                throw new InvalidDataException("中心角色存档无效");
            var revision = (long?)archive?["revision"] ?? 0;
            var data = archive?["data"];
            if (data != null && data.Type != JTokenType.Null && data is not JObject)
                throw new InvalidDataException("中心角色存档无效");
            CheckArchive(revision, data as JObject);
            // Publish only a fully decoded claim; rejected replies retain the
            // previous fence and character snapshot until login is cancelled.
            Fence = fence; Group = group; ArchiveRevision = revision; Data = data as JObject;
        }
    }
}
