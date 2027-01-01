using Terraria;
using Terraria.ID;
using System.Text.Json;

// Build-time only. Use a clean player and one compatible stack at a time.
// PickAmmo handles launchers, offsets, sand variants and most arrow conversions.
Terraria.Program.SavePath = AppContext.BaseDirectory;
Main.netMode = 2;
Main.rand = new Terraria.Utilities.UnifiedRandom(0);
var player = Main.player[Main.myPlayer] = new Player();
var items = Enumerable.Range(1, ItemID.Count - 1).Select(id => new Item(id)).ToArray();
var pairs = new List<int[]>();
foreach (var weapon in items.Where(x => x.useAmmo > 0 && x.shoot > 0)) {
    player.inventory[0] = weapon;
    foreach (var ammo in items.Where(x => x.ammo == weapon.useAmmo)) {
        player.inventory[54] = new Item(ammo.type) { stack = 100 };
        int shot = weapon.shoot, damage = weapon.damage;
        float speed = weapon.shootSpeed, knockback = weapon.knockBack;
        bool ok = false;
        player.PickAmmo(weapon, ref shot, ref speed, ref ok, ref damage, ref knockback, out int used, true);
        if (!ok || used != ammo.type) throw new InvalidDataException($"PickAmmo: {weapon.type}/{ammo.type}");
        pairs.Add([weapon.type, ammo.type, shot]);
    }
}
var projectiles = Enumerable.Range(1, ProjectileID.Count - 1).Select(id => {
    var p = new Projectile();
    p.SetDefaults(id);
    return new { id, p.hostile, p.friendly, p.aiStyle, frames = Main.projFrames[id] };
}).ToArray();
var catalog = new {
    gameVersion = Main.versionNumber.TrimStart('v'), release = Main.curRelease,
    items = items.Select((x, index) => new { id = index + 1, x.type, x.shoot, x.ammo, x.useAmmo, x.accessory, x.damage,
        armor = !x.vanity && (x.headSlot != -1 || x.bodySlot != -1 || x.legSlot != -1) }),
    projectiles, pairs
};
File.WriteAllText(args[0], JsonSerializer.Serialize(catalog));
Console.WriteLine($"Terraria {catalog.gameVersion} r{catalog.release}: {items.Length} items, {projectiles.Length} projectiles, {pairs.Count} ammo combinations");
