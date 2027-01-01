using System.Globalization;
using System.Runtime.CompilerServices;
using Rests;
using Terraria;
using Terraria.DataStructures;
using Terraria.ID;
using TShockAPI;

namespace TsWebWorldInfo;

// All entry points execute in WorldInfoPlugin's game-thread queue.
public static class NpcGenerator
{
    private sealed class Session { public readonly string Token = Guid.NewGuid().ToString("N"); }
    private sealed record Receipt(string Payload, object Result, DateTime Time);
    private static readonly ConditionalWeakTable<TSPlayer, Session> Sessions = new();
    private static readonly Dictionary<string, Receipt> Receipts = new();
    private static object[] catalog;
    public static object Context()
    {
        if (Main.gameMenu) return Failure("503", "世界尚未就绪");
        catalog ??= Enumerable.Range(1, NPCID.Count - 1).Select(id => {
            var npc = TShock.Utils.GetNPCById(id);
            return (object)new { id, name = Lang.GetNPCNameValue(id), internalName = NPCID.Search.GetName(id), boss = npc.boss, town = npc.townNPC };
        }).ToArray();
        return new RestObject {
            { "worldToken", WorldFields.WorldToken },
            { "spawn", new { x = Main.spawnTileX, y = Main.spawnTileY } },
            { "world", new { width = Main.maxTilesX, height = Main.maxTilesY } },
            { "npcs", catalog },
            { "players", TShock.Players.Where(p => p != null && p.Active && p.RealPlayer).Select(p => new {
                id = p.Index, name = p.Name, token = Sessions.GetValue(p, _ => new Session()).Token,
                x = (int)(p.TPlayer.Center.X / 16f), y = (int)(p.TPlayer.Bottom.Y / 16f)
            }).ToArray() }
        };
    }
    public static object Spawn(IReadOnlyDictionary<string, string> p)
    {
        if (Main.gameMenu) return Failure("503", "世界尚未就绪");
        if (p["worldToken"] != WorldFields.WorldToken) return Failure("409", "世界已切换，请重新读取后生成");
        if (!Guid.TryParseExact(p["requestId"], "D", out var requestId)) return Failure("400", "生成请求标识无效");
        var key = requestId.ToString("D");
        var payload = string.Join("|", new[] { "worldToken", "npcId", "count", "target", "x", "y", "playerId", "playerToken" }.Select(k => p.GetValueOrDefault(k, "")));
        if (Receipts.TryGetValue(key, out var cached))
            return cached.Payload == payload ? cached.Result : Failure("409", "请求标识已用于其他生成参数");
        if (Receipts.Count >= 2048) return Failure("503", "本次插件运行已达到生成请求上限，请稍后重新加载插件");
        var id = Integer(p, "npcId"); var count = Integer(p, "count");
        if (id < 1 || id >= NPCID.Count) return Failure("400", "NPC ID 不在当前游戏版本范围内");
        if (count < 1 || count > 20) return Failure("400", "每次可生成 1 至 20 个 NPC");
        int x, y;
        string playerName = null;
        if (p["target"] == "coordinates")
        {
            var tx = Integer(p, "x"); var ty = Integer(p, "y");
            if (tx < 1 || tx >= Main.maxTilesX - 1 || ty < 1 || ty >= Main.maxTilesY - 1)
                return Failure("400", "生成坐标超出世界边界，请保留至少一格边距");
            x = tx * 16 + 8; y = ty * 16 + 16;
        }
        else if (p["target"] == "player")
        {
            var index = Integer(p, "playerId");
            var player = index >= 0 && index < TShock.Players.Length ? TShock.Players[index] : null;
            if (player == null || !player.Active || !player.RealPlayer || Sessions.GetValue(player, _ => new Session()).Token != p["playerToken"])
                return Failure("409", "目标玩家已离线或重新连接，请刷新在线玩家后重选");
            x = (int)player.TPlayer.Center.X; y = (int)player.TPlayer.Bottom.Y;
            playerName = player.Name;
        }
        else return Failure("400", "生成目标无效");
        if (x < 16 || y < 16 || x >= (Main.maxTilesX - 1) * 16 || y >= (Main.maxTilesY - 1) * 16)
            return Failure("400", "目标位置超出世界边界");
        var ids = new List<int>();
        // Reserve a receipt before invoking game code; a failed/unknown request cannot spawn twice.
        var result = new RestObject { { "requestId", key }, { "spawned", 0 }, { "requested", count }, { "npcIds", ids }, { "x", x / 16f }, { "y", y / 16f }, { "player", playerName } };
        Receipts.Add(key, new Receipt(payload, result, DateTime.UtcNow));
        try
        {
            for (var i = 0; i < count; i++)
            {
                if (!Main.npc.Any(n => n != null && !n.active)) break;
                var slot = NPC.NewNPC(new EntitySource_DebugCommand(), x, y, id);
                if (slot < 0 || slot >= Main.maxNPCs || Main.npc[slot] == null || !Main.npc[slot].active) break;
                ids.Add(slot);
                result["spawned"] = ids.Count;
                NetMessage.SendData((int)PacketTypes.NpcUpdate, -1, -1, null, slot);
            }
            result.Add("message", ids.Count == count ? "已生成并同步在线玩家" : $"已生成 {ids.Count}/{count} 个，NPC 槽位不足或生成被游戏拒绝");
        }
        catch (Exception ex)
        {
            result.Add("message", $"已确认生成 {ids.Count}/{count} 个，后续中止：{ex.Message}");
            TShock.Log.ConsoleError("[WorldInfo] NPC generation interrupted: " + ex.Message);
        }
        return result;
    }
    private static int Integer(IReadOnlyDictionary<string, string> p, string key) =>
        int.TryParse(p.GetValueOrDefault(key), NumberStyles.Integer, CultureInfo.InvariantCulture, out var value) ? value : int.MinValue;
    private static RestObject Failure(string status, string message) => new(status) { { "error", message } };
}
