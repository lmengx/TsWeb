using Terraria;
using TerrariaApi.Server;
using TShockAPI;
using static TShockAPI.GetDataHandlers;

namespace Challenger;

public partial class Challenger
{
    private sealed record Seed(TileEditEventArgs Edit, int Type, int World, int Account);
    private readonly Dictionary<int, Seed> veins = new();

    private static bool Miner(TSPlayer p)
    {
        if (!config.enableChallenge || !config.enableArmorEffect || !config.MiningArmor_1 ||
            !p.Active || !p.IsLoggedIn || p.TPlayer.dead || p.IsBeingDisabled() || p.SelectedItem.pick <= 0) return false;
        var armor = new EffectiveEquipment(p.TPlayer);
        return armor[0].type is 88 or 4008 && armor[1].type == 410 && armor[2].type == 411;
    }

    private void OnTileEdit(object sender, TileEditEventArgs e)
    {
        if (e.Handled || e.Action != EditAction.KillTile || e.EditData != 0 || !Miner(e.Player)
            || !WorldGen.InWorld(e.X, e.Y, 2) || Main.tile[e.X,e.Y] is not { } tile || !tile.active()
            || !config.Tile.Contains(tile.type) || !e.Player.IsInRange(e.X, e.Y)
            || !e.Player.HasBuildPermission(e.X, e.Y, false)) return;
        // Never take over a packet. Wait for the final handler verdict and actual vanilla removal.
        veins.TryAdd(e.Player.Index, new(e, tile.type, Main.worldID, e.Player.Account.ID));
    }

    private void ProcessMining()
    {
        if (veins.Count == 0) return;
        var seeds = veins.Values.ToArray();
        veins.Clear();
        int remaining = 128;
        foreach (var seed in seeds)
        {
            var e = seed.Edit;
            var p = e.Player;
            if (remaining <= 0 || e.Handled || Main.worldID != seed.World || TShock.Players[p.Index] != p ||
                !Miner(p) || p.Account.ID != seed.Account || Main.tile[e.X,e.Y].active()) continue;
            try
            {
                // House protects packets separately from TShock regions. Do not
                // extend a vein into any house, even when its owner mines nearby.
                var house = ServerApi.Plugins.FirstOrDefault(x => x.Plugin.GetType().FullName == "TsWebHouse.HousePlugin");
                var inside = house?.Plugin.GetType().Assembly.GetType("TsWebHouse.Utils")?.GetMethod("InAreaHouse", [typeof(int), typeof(int)]);
                if (house != null && inside == null) continue;
                if (inside?.Invoke(null, [e.X, e.Y]) != null) continue;
                using var drops = balance?.Drops(p, TsWeb.Balance.ChallengerBalanceBridge.Mining);
                int count = MiningWave.Visit(e.X, e.Y, Math.Min(64, remaining), (x,y) =>
                {
                    if (!WorldGen.InWorld(x, y, 2) || Main.tile[x,y] is not { } tile || !tile.active()
                        || tile.type != seed.Type || !p.IsInRange(x,y) || !p.HasBuildPermission(x,y,false)
                        || inside?.Invoke(null, [x,y]) != null || !p.TPlayer.HasEnoughPickPowerToHurtTile(x,y)
                        || !WorldGen.CanKillTile(x,y)) return false;
                    // Native drops honor variable yields and failed kills. No speculative GiveItem.
                    WorldGen.KillTile(x,y);
                    NetMessage.SendTileSquare(-1,x,y,1);
                    return !Main.tile[x,y].active();
                });
                remaining -= count;
            }
            catch (Exception ex) { TShock.Log.ConsoleError("[挑战者] 连锁挖矿已中止：" + ex.Message); }
        }
    }
}

internal static class MiningWave
{
    internal static int Visit(int x, int y, int limit, Func<int,int,bool> remove)
    {
        var queue = new Queue<(int X,int Y)>();
        var visited = new HashSet<(int,int)> { (x,y) };
        queue.Enqueue((x,y));
        int removed = 0;
        while (queue.TryDequeue(out var cell))
            for (int dx = -1; dx <= 1; dx++)
                for (int dy = -1; dy <= 1; dy++)
                {
                    if (removed >= limit) return removed;
                    var next = (cell.X + dx, cell.Y + dy);
                    if (!visited.Add(next) || !remove(next.Item1, next.Item2)) continue;
                    removed++;
                    queue.Enqueue(next);
                }
        return removed;
    }
}
