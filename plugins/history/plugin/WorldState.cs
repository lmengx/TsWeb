using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Terraria;
using Terraria.DataStructures;
using Terraria.ObjectData;
using TShockAPI;

namespace TsWebHistory;

internal static class WorldState
{
    public static string World => (Main.ActiveWorldFileData?.UniqueId.ToString() ?? "unready") + $":{Main.maxTilesX}x{Main.maxTilesY}";
    public static bool InWorld(int x, int y) => x >= 0 && y >= 0 && x < Main.maxTilesX && y < Main.maxTilesY;
    public static string ChestShape(int x, int y) { var t = Main.tile[x, y]; return $"{(t.active() ? 1 : 0)}:{t.type}:{t.frameX}:{t.frameY}"; }
    public static Box Footprint(int x, int y)
    {
        if (!InWorld(x, y)) return new(x, y, 1, 1);
        if (TileObjectData.TryGetTileBounds(x, y, out var bounds)) return new(bounds.X, bounds.Y, bounds.Width, bounds.Height);
        return new(x, y, 1, 1);
    }
    internal static bool MatchesBlock(int x, int y, BlockFilter block)
    {
        var t = Main.tile[x, y];
        if (block.Wall.HasValue) return t.wall == block.Wall.Value;
        return t.active() && t.type == block.Tile && (!block.Style.HasValue ||
            (Main.tileFrameImportant[t.type] ? TileStyle(x, y) : 0) == block.Style.Value);
    }
    private static int TileStyle(int x, int y)
    {
        var t = Main.tile[x, y];
        var data = TileObjectData.GetTileData(t); var style = 0;
        if (data != null) { var baseData = TileObjectData.GetTileData(t.type, 0); if (baseData != null) { var sx = t.frameX / Math.Max(1, baseData.CoordinateFullWidth); var sy = t.frameY / Math.Max(1, baseData.CoordinateFullHeight); var wrap = Math.Max(1, baseData.StyleWrapLimit); style = (baseData.StyleHorizontal ? sy * wrap + sx : sx * wrap + sy) / Math.Max(1, baseData.StyleMultiplier); if (baseData.StyleLineSkip > 1) style = baseData.StyleHorizontal ? sy / baseData.StyleLineSkip * wrap + sx : sx / baseData.StyleLineSkip * wrap + sy; } }
        return style;
    }
    private static string Encode(Action<BinaryWriter> write) { using var stream = new MemoryStream(); using (var w = new BinaryWriter(stream, System.Text.Encoding.UTF8, true)) write(w); return Convert.ToBase64String(stream.ToArray()); }
    private static T Decode<T>(string s, Func<BinaryReader, T> read) { using var stream = new MemoryStream(Convert.FromBase64String(s)); using var r = new BinaryReader(stream); return read(r); }
    public static Cell Read(int x, int y)
    {
        if (!InWorld(x, y)) throw new ArgumentException("坐标超出地图");
        var t = Main.tile[x, y]; var d = new SortedDictionary<string, string>(StringComparer.Ordinal);
        void V(string k, object value) => d[k] = Convert.ToString(value, System.Globalization.CultureInfo.InvariantCulture)!;
        V("active", t.active() ? 1 : 0); V("type", t.type); V("wall", t.wall); V("frameX", t.frameX); V("frameY", t.frameY);
        V("slope", t.slope()); V("half", t.halfBrick() ? 1 : 0); V("paint", t.color()); V("wallPaint", t.wallColor());
        V("red", t.wire() ? 1 : 0); V("blue", t.wire2() ? 1 : 0); V("green", t.wire3() ? 1 : 0); V("yellow", t.wire4() ? 1 : 0); V("actuator", t.actuator() ? 1 : 0); V("inactive", t.inActive() ? 1 : 0);
        V("liquid", t.liquid); V("liquidType", t.liquidType()); V("invisible", t.invisibleBlock() ? 1 : 0); V("wallInvisible", t.invisibleWall() ? 1 : 0); V("bright", t.fullbrightBlock() ? 1 : 0); V("wallBright", t.fullbrightWall() ? 1 : 0);
        V("style", TileStyle(x, y));
        var footprint = Footprint(x, y); d["object"] = $"{footprint.X},{footprint.Y},{footprint.Width},{footprint.Height}";
        d["entity"] = TileEntity.ByPosition.TryGetValue(new Point16(x, y), out var entity) ? Encode(w => TileEntity.Write(w, entity, true)) : "0";
        var chest = t.active() && Main.tileContainer[t.type] ? Chest.FindChest(x, y) : -1;
        d["chest"] = chest >= 0 ? JsonConvert.SerializeObject(new { name = Main.chest[chest].name, items = Main.chest[chest].item.Take(Main.chest[chest].maxItems).Select(it => Encode(w => (it ?? new Item()).Serialize(w, true))).ToArray() }) : "0";
        var sign = t.active() && Main.tileSign[t.type] ? Array.Find(Main.sign, s => s != null && s.x == x && s.y == y) : null;
        d["sign"] = sign != null ? JsonConvert.SerializeObject(sign.text) : "0";
        return new(x, y, d);
    }
    public static void Write(Cell target, IEnumerable<string> fields)
    {
        var t = Main.tile[target.X, target.Y]; int N(string k) => target.Int(k); bool B(string k) => N(k) != 0;
        foreach (var k in fields) switch (k)
            {
                case "active": t.active(B(k)); break;
                case "type": t.type = (ushort)N(k); break;
                case "wall": t.wall = (ushort)N(k); break;
                case "frameX": t.frameX = (short)N(k); break;
                case "frameY": t.frameY = (short)N(k); break;
                case "slope": t.slope((byte)N(k)); break;
                case "half": t.halfBrick(B(k)); break;
                case "paint": t.color((byte)N(k)); break;
                case "wallPaint": t.wallColor((byte)N(k)); break;
                case "red": t.wire(B(k)); break;
                case "blue": t.wire2(B(k)); break;
                case "green": t.wire3(B(k)); break;
                case "yellow": t.wire4(B(k)); break;
                case "actuator": t.actuator(B(k)); break;
                case "inactive": t.inActive(B(k)); break;
                case "liquid": t.liquid = (byte)N(k); break;
                case "liquidType": t.liquidType((byte)N(k)); break;
                case "invisible": t.invisibleBlock(B(k)); break;
                case "wallInvisible": t.invisibleWall(B(k)); break;
                case "bright": t.fullbrightBlock(B(k)); break;
                case "wallBright": t.fullbrightWall(B(k)); break;
                case "entity":
                    if (TileEntity.ByPosition.TryGetValue(new Point16(target.X, target.Y), out var old)) { TileEntity.Remove(old); Terraria.NetMessage.SendData(86, -1, -1, null, old.ID); }
                    if (target.Get(k) != "0") { var restored = Decode(target.Get(k), r => TileEntity.Read(r, Main.curRelease, true)); restored.ID = TileEntity.AssignNewID(); TileEntity.Add(restored); restored.OnPlaced(); Terraria.NetMessage.SendData(86, -1, -1, null, restored.ID, restored.Position.X, restored.Position.Y); }
                    break;
                case "chest":
                    var index = Chest.FindChest(target.X, target.Y);
                    if (index >= 0 && Main.player.Any(p => p != null && p.active && p.chest == index)) throw new InvalidOperationException("箱子正在被玩家打开，请关闭后重新预览");
                    if (target.Get(k) == "0") { if (index >= 0) { Chest.RemoveChest(index); Terraria.NetMessage.SendData(34, -1, -1, null, 1, target.X, target.Y, 0, index); } }
                    else
                    {
                        var content = JObject.Parse(target.Get(k)); if (index < 0) { index = Array.FindIndex(Main.chest, c => c == null); if (index < 0) throw new InvalidOperationException("箱子数量已达上限"); }
                        var items = content["items"]!.Values<string>().Select(s => Decode(s!, r => { var it = new Item(); it.DeserializeFrom(r, true); return it; })).ToArray();
                        Chest.Assign(new Chest(index, target.X, target.Y, false, items.Length) { name = content.Value<string>("name") ?? "", item = items, _itemsGotSet = true });
                        Terraria.NetMessage.SendData(69, -1, -1, null, index, target.X, target.Y);
                        Terraria.NetMessage.SendData(155, -1, -1, null, index, items.Length);
                        for (var slot = 0; slot < items.Length; slot++) Terraria.NetMessage.SendData(32, -1, -1, null, index, slot);
                    }
                    break;
                case "sign":
                    var signIndex = Array.FindIndex(Main.sign, s => s != null && s.x == target.X && s.y == target.Y);
                    if (target.Get(k) == "0") { if (signIndex >= 0) Main.sign[signIndex] = null; }
                    else { if (signIndex < 0) signIndex = Array.FindIndex(Main.sign, s => s == null); if (signIndex < 0) throw new InvalidOperationException("告示牌数量已达上限"); Main.sign[signIndex] = new Sign { x = target.X, y = target.Y, text = JsonConvert.DeserializeObject<string>(target.Get(k)) ?? "" }; Terraria.NetMessage.SendData(47, -1, -1, null, signIndex); }
                    break;
            }
    }
    public static void Sync(Box b)
    {
        for (var x = b.X; x < b.X + b.Width; x += 32) for (var y = b.Y; y < b.Y + b.Height; y += 32)
            Terraria.NetMessage.SendTileSquare(-1, x, y, Math.Min(32, b.X + b.Width - x), Math.Min(32, b.Y + b.Height - y));
    }
    private static bool Sidecar(string key) => key is "entity" or "chest" or "sign";
    public static void Apply(List<Change> changes, bool compensate)
    {
        var ordered = compensate ? changes.AsEnumerable().Reverse() : changes;
        foreach (var c in ordered) Write(compensate ? c.Before : c.After, c.Fields.Where(k => !Sidecar(k)));
        foreach (var c in ordered) Write(compensate ? c.Before : c.After, c.Fields.Where(k => Sidecar(k) && c.Before.Get(k) != c.After.Get(k)));
    }
    public static void SyncCells(IEnumerable<Cell> cells)
    {
        foreach (var (x, y) in cells.Select(c => (c.X / 32 * 32, c.Y / 32 * 32)).Distinct()) Sync(new(x, y, Math.Min(32, Main.maxTilesX - x), Math.Min(32, Main.maxTilesY - y)));
    }
    public static object Catalog()
    {
        var rows = new List<object>(); for (var i = 1; i < Terraria.ID.ItemID.Count; i++) { var it = new Item(); it.SetDefaults(i); if (it.createTile >= 0 || it.createWall > 0) rows.Add(new { item = i, name = it.Name, tile = it.createTile, style = it.placeStyle, wall = it.createWall }); }
        return new { world = World, game = Main.curRelease, rows };
    }
    public static string? ResourceCheck(List<Change> changes)
    {
        foreach (var c in changes)
        {
            var current = Read(c.Before.X, c.Before.Y);
            if (c.Fields.Contains("chest") && current.Get("chest") != "0")
            {
                var i = Chest.FindChest(current.X, current.Y); if (i >= 0 && Main.player.Any(p => p != null && p.active && p.chest == i)) return "箱子正在被玩家打开，请关闭后重新预览";
            }
            foreach (var key in new[] { "chest", "entity" }) if (c.Fields.Contains(key))
            {
                var target = c.After.Get(key); var actual = current.Get(key);
                var sameItems = key == "chest" && target != "0" && actual != "0" && ChestContents(target).SequenceEqual(ChestContents(actual));
                if (target != actual && !sameItems && (HasItems(key, target) || HasItems(key, actual))) return "容器或展示实体的物品已转移，无法证明物品守恒；先清空当前物品，此次内容恢复不能强制执行";
            }
        }
        return null;
    }
    private static bool HasItems(string key, string data)
    {
        if (data == "0") return false;
        if (key == "chest") return JObject.Parse(data)["items"]!.Values<string>().Any(s => Decode(s!, r => { var it = new Item(); it.DeserializeFrom(r, true); return it.type > 0 && it.stack > 0; }));
        var entity = Decode(data, r => TileEntity.Read(r, Main.curRelease, true));
        return entity.GetType().GetFields(System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance).Any(f => f.GetValue(entity) switch { Item i => i.type > 0 && i.stack > 0, IEnumerable<Item> items => items.Any(i => i != null && i.type > 0 && i.stack > 0), int itemType => f.Name.Replace("_", "").Equals("itemType", StringComparison.OrdinalIgnoreCase) && itemType > 0, _ => false });
    }
    private static IEnumerable<string> ChestContents(string data) => JObject.Parse(data)["items"]!.Values<string>().Select((s, slot) => new { s, slot }).Where(v => Decode(v.s!, r => { var item = new Item(); item.DeserializeFrom(r, true); return item.type > 0 && item.stack > 0; })).Select(v => v.slot + ":" + v.s);
}
