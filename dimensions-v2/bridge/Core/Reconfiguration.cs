using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Rests;
using TShockAPI;

namespace TsWebDimensions;

public sealed partial class DimensionsBridge
{
    // Enabled gates the signed game handshake. Managed gates the identity
    // provider independently, so a native TShock world can still use routing.
    private static (Settings Settings, string Storage) DecodeBinding(JObject raw)
    {
        var policy = raw["Policy"] as JObject ?? throw new InvalidDataException("缺少子服策略");
        var next = new Settings {
            Enabled = (bool?)raw["Enabled"] ?? throw new InvalidDataException("缺少配对状态"),
            Key = (string?)raw["Key"] ?? "",
            Dimension = (string?)raw["Dimension"] ?? "",
            Policy = new AccountPolicy {
                Managed = (bool?)policy["Managed"] ?? throw new InvalidDataException("缺少账号模式"),
                AllowDirect = (bool?)policy["AllowDirect"] ?? false,
                BackupUsers = (bool?)policy["BackupUsers"] ?? false,
                ServerId = (string?)policy["ServerId"] ?? "",
                HookBase = (string?)policy["HookBase"] ?? "",
                ArchiveGroupId = (string?)policy["ArchiveGroupId"] ?? "",
                GuestGroup = (string?)policy["GuestGroup"] ?? "guest"
            }
        };
        var p = next.Policy;
        if (!ValidKey(next.Key) || string.IsNullOrWhiteSpace(next.Dimension) || string.IsNullOrWhiteSpace(p.ServerId))
            throw new InvalidDataException("独立桥接配置不完整");
        var storage = (string?)policy["SscMode"] ?? (p.ArchiveGroupId.Length > 0 ? "shared" : "client");
        if (storage is not ("local" or "shared" or "client") ||
            (storage == "shared") != (p.ArchiveGroupId.Length > 0) || p.ArchiveGroupId.Length > 64 ||
            !p.ArchiveGroupId.All(c => char.IsAsciiLetterOrDigit(c) || c is '_' or '-'))
            throw new InvalidDataException("存档模式与组配置冲突");
        if (p.AllowDirect && !p.BackupUsers)
            throw new InvalidDataException("直连需要 Users 本地备份");
        if (p.GuestGroup.Length is < 1 or > 100 || p.GuestGroup.Any(char.IsControl))
            throw new InvalidDataException("无效的访客组");
        if ((p.Managed || p.HookBase.Length != 0) &&
            (p.HookBase.Length > 2048 || !Uri.TryCreate(p.HookBase, UriKind.Absolute, out var uri) ||
             uri.Scheme is not ("http" or "https") || uri.Host.Length == 0 || uri.UserInfo.Length > 0 ||
             uri.Query.Length > 0 || uri.Fragment.Length > 0 || p.HookBase.Any(char.IsControl)))
            throw new InvalidDataException("无效的中心回调地址");
        return (next, storage);
    }

    private static bool Flag(string value) => value switch {
        "true" => true,
        "false" => false,
        _ => throw new ArgumentException("开关无效")
    };

    private object Reconcile(RestRequestArgs args)
    {
        try
        {
            var values = Parameters(args, "dimension", "serverId", "keyId", "storage?", "group?",
                "direct?", "backup?", "hook?", "guest?", "enabled?", "managed?", "dryRun?");
            lock (gate) return ApplyBinding(values);
        }
        catch (Exception e) when (e is ArgumentException or InvalidDataException) {
            return new RestObject("400") { { "error", "子服配对参数或账号策略无效" } };
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException) {
            return new RestObject("409") { { "error", "桥接配置读写未完成，请核对原文件及权限" } };
        }
    }

    private static RestObject Conflict(string error) => new("409") { { "error", error } };

    private object ApplyBinding(Dictionary<string, string> fields)
    {
        var old = settings.Policy;
        var keyId = BridgeProtocol.Hash(settings.Key);
        if (stopping || fields["dimension"] != settings.Dimension || fields["serverId"] != old.ServerId ||
            fields["keyId"] != keyId)
            return Conflict("绑定身份已变化，已保留当前配置");
        // Old 2.0.3 health checks omit enabled. Reinstatement of a retired
        // binding needs an explicit request from the current deployment.
        if (!settings.Enabled && fields["enabled"] == "")
            return Conflict("此绑定已撤销，需要明确重新启用");
        bool enabled = fields["enabled"] == "" || Flag(fields["enabled"]);
        bool dryRun = fields["dryRun"] != "" && Flag(fields["dryRun"]);
        var raw = JObject.Parse(configuration);
        var prior = JObject.Parse(configuration);
        raw["Enabled"] = enabled;
        if (enabled)
        {
            var policy = (JObject)raw["Policy"]!;
            var storage = fields["storage"];
            if (storage == "auto" && fields["group"].Length == 0)
                storage = Terraria.Main.ServerSideCharacter ? "local" : "client";
            policy["Managed"] = fields["managed"] == "" ? old.Managed : Flag(fields["managed"]);
            policy["SscMode"] = storage;
            policy["ArchiveGroupId"] = fields["group"];
            policy["AllowDirect"] = Flag(fields["direct"]);
            policy["BackupUsers"] = Flag(fields["backup"]);
            policy["HookBase"] = fields["hook"].TrimEnd('/');
            policy["GuestGroup"] = fields["guest"];
        }
        var (next, mode) = DecodeBinding(raw);
        if (enabled && Terraria.Main.ServerSideCharacter != (mode != "client"))
            return Conflict("目标存档来源与子服实际 SSC 开关不符");
        bool changeOwner = settings.Enabled != enabled || old.Managed != next.Policy.Managed ||
            storageMode != mode || old.ArchiveGroupId != next.Policy.ArchiveGroupId;
        if (changeOwner)
        {
            if (TShock.Players.Any(p => p?.Active == true || p?.ConnectionAlive == true) ||
                sessions.Count != 0 || connections.Count != 0 || authenticated.Count != 0 ||
                pendingDirect.Count != 0 || challengedDirect.Count != 0 || grants.Count != 0)
                return Conflict("请先等待本服玩家退出，完成交接及授权回收");
            var baseDir = Path.GetDirectoryName(FileName)!;
            if (localPending.Count != 0 || frozen.Count != 0 ||
                HasFiles(Path.Combine(baseDir, "local-checkpoints"), "*.pending") ||
                HasFiles(Path.Combine(baseDir, "unconfirmed"), "*.json"))
                return Conflict("本服存在待确认的角色存档，请先完成对账");
        }
        bool changed = !JToken.DeepEquals(raw, prior);
        if (changed && pendingDirect.Count != 0)
            return Conflict("请等待直连登录完成后再调整策略");
        var disk = File.Exists(FileName) ? JObject.Parse(File.ReadAllText(FileName)) : null;
        if (disk != null && ((string?)disk["Key"] != settings.Key ||
            (string?)disk["Dimension"] != settings.Dimension || (string?)disk["Policy"]?["ServerId"] != old.ServerId ||
            !JToken.DeepEquals(disk["ServiceToken"], prior["ServiceToken"])))
            return Conflict("桥接落盘身份已变化，禁止覆盖");
        bool repair = !JToken.DeepEquals(disk, raw);
        if (!dryRun && (changed || repair))
        {
            if (mode == "local" && mode != storageMode)
                Directory.CreateDirectory(Path.GetDirectoryName(ReceiptFile(1))!);
            string persisted = raw.ToString(Formatting.None);
            if (repair) PersistBinding(persisted);
            // Replacing the policy object invalidates any earlier response
            // still in flight. Never carry a partial offline queue across it.
            if (changed)
            {
                if (changeOwner) frozen.ChangeGroup(next.Policy.ArchiveGroupId);
                offlineDirectory.Clear();
                storageMode = mode;
                settings = next;
                configuration = persisted;
            }
            nextSnapshot = 0;
        }
        return new RestObject("200") {
            { "protocol", 1 }, { "identityProtocol", 1 }, { "nameMatching", "ordinal" },
            { "dimension", settings.Dimension }, { "keyId", keyId }, { "enabled", enabled },
            { "managed", enabled && next.Policy.Managed }, { "storage", mode },
            { "dryRun", dryRun }, { "repaired", !dryRun && repair }, { "centerSync", CenterSyncStatus() }
        };
    }

    private static bool HasFiles(string dir, string pattern) =>
        Directory.Exists(dir) && Directory.EnumerateFiles(dir, pattern).Any();

    private void PersistBinding(string value)
    {
        var temp = FileName + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                stream.Write(System.Text.Encoding.UTF8.GetBytes(value));
                stream.Flush(true);
            }
            File.Move(temp, FileName, true);
        }
        finally { if (File.Exists(temp)) File.Delete(temp); }
    }
}
