using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Terraria;
using TShockAPI;
using TShockAPI.DB;

namespace TsWebDimensions;

public sealed partial class DimensionsBridge
{
    // The local database remains authoritative. A receipt records a successful
    // read-back, not another inventory which can be replayed into a newer world.
    private string storageMode = "";
    private bool Local => storageMode == "local";
    private readonly HashSet<string> localPending = new(StringComparer.OrdinalIgnoreCase);
    private void OpenLocal()
    {
        var dir = Path.GetDirectoryName(ReceiptFile(1))!;
        Directory.CreateDirectory(dir);
        localPending.UnionWith(Directory.EnumerateFiles(dir, "*.pending"));
    }
    private string ReceiptFile(int id) =>
        Path.Combine(Path.GetDirectoryName(FileName)!, "local-checkpoints", id + ".json");

    private static string Digest(PlayerData data)
    {
        if (data.inventory.Length != NetItem.MaxInventory || data.currentLoadoutIndex is < 0 or > 2)
            throw new InvalidDataException("本地角色槽位数量或配装异常");
        return DigestOf(data.health, data.maxHealth, data.mana, data.maxMana,
            data.currentLoadoutIndex, string.Join("~", data.inventory.Select(x => x.ToString())));
    }

    private static string DigestOf(int hp, int maxHp, int mp, int maxMp, int loadout, string slots)
    {
        var canonical = string.Join('|', hp, maxHp, mp, maxMp, loadout, slots);
        return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(canonical)));
    }

    private static string? DatabaseDigest(int id)
    {
        using var r = TShock.DB.QueryReader("SELECT Inventory,Health,MaxHealth,Mana,MaxMana,currentLoadoutIndex FROM tsCharacter WHERE Account=@0", id);
        if (!r.Read()) return null;
        var digest = DigestOf(r.Get<int>("Health"), r.Get<int>("MaxHealth"), r.Get<int>("Mana"),
            r.Get<int>("MaxMana"), r.Get<int>("currentLoadoutIndex"), r.Get<string>("Inventory"));
        if (r.Read()) throw new InvalidDataException("本地角色记录重复");
        return digest;
    }

    private JObject? Receipt(int localId, bool unused = false)
    {
        var path = ReceiptFile(localId) + (unused ? ".unused" : "");
        try { return JObject.Parse(File.ReadAllText(path)); }
        catch (FileNotFoundException) { return null; }
    }

    private void RecordLocal(Grant grant, string? digest, PlayerData? pending = null)
    {
        var receipt = new JObject {
            ["serverId"] = settings.Policy.ServerId, ["accountId"] = grant.Id,
            ["localId"] = grant.LocalId, ["sessionId"] = grant.SessionId,
            ["fence"] = grant.Fence, ["digest"] = digest
        };
        if (pending != null) receipt["pending"] = Encode(pending);
        if (digest == null) receipt["unused"] = true;
        var failed = ReceiptFile(grant.LocalId) + ".pending";
        var path = pending != null ? failed : ReceiptFile(grant.LocalId) + (digest == null ? ".unused" : "");
        if (pending != null) localPending.Add(failed);
        var temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try {
            using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
                stream.Write(Encoding.UTF8.GetBytes(receipt.ToString(Formatting.None)));
                stream.Flush(true);
            }
            File.Move(temp, path, true);
            if (pending == null && digest != null && localPending.Contains(failed)) {
                File.Delete(failed);
                localPending.Remove(failed);
            }
        } finally { if (File.Exists(temp)) File.Delete(temp); }
    }

    private JObject LocalProof(int id, string sessionId, long fence)
    {
        var failed = ReceiptFile(id) + ".pending";
        if (localPending.Contains(failed)) {
            // A native leave and the management request can race. Confirm an
            // already committed write by reading the DB, never replay a bag.
            var pending = JObject.Parse(File.ReadAllText(failed));
            var account = identities.FindId(id)?.AccountId;
            if (account == null || (string?)pending["accountId"] != account || (int?)pending["localId"] != id ||
                (string?)pending["serverId"] != settings.Policy.ServerId || (long?)pending["fence"] != fence ||
                (string?)pending["sessionId"] != sessionId || (string?)pending["digest"] is not { } expected ||
                authenticated.Values.Any(g => g.LocalId == id) || DatabaseDigest(id) != expected)
                throw new BridgeBusy("local-pending");
            RecordLocal(new Grant { Id = account, LocalId = id, SessionId = sessionId, Fence = fence }, expected);
        }
        var row = Receipt(id);
        if (row == null || (string?)row["sessionId"] != sessionId || (long?)row["fence"] != fence)
            row = Receipt(id, true);
        if (row == null || (string?)row["sessionId"] != sessionId || (long?)row["fence"] != fence ||
            (int?)row["localId"] != id || (string?)row["serverId"] != settings.Policy.ServerId ||
            row["pending"] != null || identities.FindId(id)?.AccountId != (string?)row["accountId"])
            throw new BridgeBusy("local-receipt");
        return row;
    }

    private void VerifyLocalRead(Grant grant, PlayerData data)
    {
        if (localPending.Contains(ReceiptFile(grant.LocalId) + ".pending"))
            throw new InvalidDataException("本服角色尚有未确认存档，已暂停登录");
        var row = Receipt(grant.LocalId);
        if (row != null && (row["pending"] != null || (string?)row["accountId"] != grant.Id ||
            (string?)row["serverId"] != settings.Policy.ServerId || (int?)row["localId"] != grant.LocalId ||
            !data.exists || (string?)row["digest"] != Digest(data)))
            throw new InvalidDataException("本服角色与上次交档不一致，已暂停登录，请核查存档");
        // TShock can swallow a query exception and return an empty character.
        if (DatabaseDigest(grant.LocalId) != (data.exists ? Digest(data) : null))
            throw new InvalidDataException("本服角色读取不完整");
    }

    private void FinishLocal(Grant grant, TSPlayer player, bool leaving)
    {
        if (!grant.CanCapture(player) || player.Account?.ID != grant.LocalId ||
            !Main.ServerSideCharacter || identities.FindId(grant.LocalId)?.AccountId != grant.Id ||
            player.IsDisabledPendingTrashRemoval || player.Dead && player.TPlayer.difficulty == 2)
            throw new InvalidOperationException("本地角色未就绪或身份不符");
        var data = new PlayerData(false);
        data.CopyCharacter(player);
        var expected = Digest(data);
        try {
            // Leave runs after TShock has already attempted its native save.
            // A transfer must check InsertPlayerData itself, not SaveServerCharacter.
            if (!leaving) {
                player.PlayerData = data;
                if (!TShock.CharacterDB.InsertPlayerData(player))
                    throw new IOException("本地 SSC 写入未成功");
            }
            if (DatabaseDigest(grant.LocalId) != expected)
                throw new IOException("本地 SSC 回读不一致");
            RecordLocal(grant, expected);
        } catch {
            RecordLocal(grant, expected, data);
            throw;
        }
    }
}
