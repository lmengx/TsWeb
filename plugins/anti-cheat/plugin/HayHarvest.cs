using Terraria;
using TShockAPI;

namespace TShockData;

// Player.ItemCheck sends the new hay stack before the tile kill. A 16x16 WorldItem
// centered on the plant has its top left at the tile origin.
internal static class HayHarvest
{
    internal static bool TryLocate(GetDataHandlers.ItemDropEventArgs e, out (int X, int Y) cell)
    {
        cell = default;
        if (e.ID != Main.maxItems || e.Type != 1727 || e.Prefix != 0 || e.Stacks is < 1 or > 4
            || e.Player.SelectedItem.type != 1786 || e.Player.SelectedItem.stack <= 0) return false;
        float x = e.Position.X, y = e.Position.Y;
        if (!float.IsFinite(x) || !float.IsFinite(y) || x % 16 != 0 || y % 16 != 0
            || x < 0 || y < 0 || x >= Main.maxTilesX * 16 || y >= Main.maxTilesY * 16) return false;
        var center = e.Player.TPlayer.Center;
        float dx = center.X - (x + 8), dy = center.Y - (y + 8);
        if (!float.IsFinite(dx) || !float.IsFinite(dy) || dx * dx + dy * dy > 96 * 96) return false;
        cell = ((int)x / 16, (int)y / 16);
        var tile = Main.tile[cell.X, cell.Y];
        return tile != null && tile.active() && (tile.type switch
        {
            3 or 24 or 61 or 110 or 201 or 529 or 637 => e.Stacks <= 2,
            73 or 74 or 113 => e.Stacks >= 2,
            _ => false
        });
    }
}
