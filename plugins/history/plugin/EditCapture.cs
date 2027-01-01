using MonoMod.RuntimeDetour;
using Terraria;
using Terraria.DataStructures;
using Terraria.GameContent;
using Terraria.ObjectData;
using TShockAPI;

namespace TsWebHistory;

internal sealed class EditCapture : IDisposable
{
    private readonly List<Hook> hooks = new();
    private readonly Action<Edit> save;
    private readonly Action<Exception> failure;
    private readonly Func<bool>? hasPreview;
    private readonly Dictionary<TSPlayer, string> sessions = new();
    [ThreadStatic] private static Context? current;
    private readonly Dictionary<int, (int X, int Y, string Account, string Player, string World, string Session)> open = new();
    private long lastSweep;
    private sealed class Context
    {
        public readonly Dictionary<string, Cell> Before = new();
        public readonly string World = WorldState.World;
        public bool Truncated, Accepted;
        public readonly Dictionary<string, Cell> Chests = new();
        public Action<Edit>? Save;
        public void ChestAt(int x, int y)
        {
            if (!WorldState.InWorld(x, y) || Chests.ContainsKey($"{x},{y}")) return;
            Chests[$"{x},{y}"] = ChestJournal.Before(x, y, Save!);
        }
        public void Touch(int x, int y)
        {
            if (!WorldState.InWorld(x, y) || Before.ContainsKey($"{x},{y}")) return;
            if (Before.Count >= 131072) { Truncated = true; return; }
            Before[$"{x},{y}"] = WorldState.Read(x, y);
            var index = Chest.FindChest(x, y); if (index >= 0) ChestAt(x, y);
        }
        public void Area(Box b)
        {
            for (var x = Math.Max(0, b.X); x < Math.Min(Main.maxTilesX, b.X + b.Width); x++) for (var y = Math.Max(0, b.Y); y < Math.Min(Main.maxTilesY, b.Y + b.Height); y++) Touch(x, y);
        }
        public void Around(int x, int y)
        {
            Area(new(x - 1, y - 1, 3, 3));
            if (WorldState.InWorld(x, y)) { var b = WorldState.Footprint(x, y); Area(new(b.X - 1, b.Y - 1, b.Width + 2, b.Height + 2)); }
        }
    }
    private delegate void GetData(MessageBuffer self, int start, int length, out int messageType);
    private delegate bool Validate(MessageBuffer self, ref byte packet, ref int offset, ref int start, ref int length, ref int messageType, int count);
    private delegate void Kill(int x, int y, bool fail, bool effect, bool noItem);
    private delegate bool Place(int x, int y, int type, bool mute, bool forced, int player, int style);
    private delegate bool ObjectPlace(int x, int y, int type, bool mute, int style, int alternate, int random, int direction);
    private delegate void WallKill(int x, int y, bool fail);
    private delegate void WallPlace(int x, int y, int type, bool mute);
    private delegate void Wire(int x, int y);
    private delegate void TransferData(QuickStacking.SourceInventory source, List<PositionedChest> destinations, out List<int> blocked, bool smartStack);
    public EditCapture(Action<Edit> save, Action<Exception> failure, Func<bool>? hasPreview = null)
    {
        this.save = save; this.failure = failure; this.hasPreview = hasPreview;
        try
        {
            hooks.Add(new Hook(typeof(MessageBuffer).GetMethod("GetData", new[] { typeof(int), typeof(int), typeof(int).MakeByRefType() })!, Observe));
            hooks.Add(new Hook(typeof(OTAPI.Hooks.MessageBuffer).GetMethod("InvokeGetData")!, Validated));
            hooks.Add(new Hook(typeof(WorldGen).GetMethod("KillTile", new[] { typeof(int), typeof(int), typeof(bool), typeof(bool), typeof(bool) })!, KillTile));
            hooks.Add(new Hook(typeof(WorldGen).GetMethod("PlaceTile", new[] { typeof(int), typeof(int), typeof(int), typeof(bool), typeof(bool), typeof(int), typeof(int) })!, PlaceTile));
            hooks.Add(new Hook(typeof(WorldGen).GetMethod("PlaceObject", new[] { typeof(int), typeof(int), typeof(int), typeof(bool), typeof(int), typeof(int), typeof(int), typeof(int) })!, PlaceObject));
            hooks.Add(new Hook(typeof(WorldGen).GetMethod("KillWall", new[] { typeof(int), typeof(int), typeof(bool) })!, KillWall));
            hooks.Add(new Hook(typeof(WorldGen).GetMethod("PlaceWall", new[] { typeof(int), typeof(int), typeof(int), typeof(bool) })!, PlaceWall));
            hooks.Add(new Hook(typeof(QuickStacking).GetMethod("Transfer")!, Transfer));
            hooks.Add(new Hook(typeof(Wiring).GetMethod("HitWireSingle", new[] { typeof(int), typeof(int) })!, HitWire));
        }
        catch { Dispose(); throw; }
    }
    private static void Safe(Action<Context> observe) { if (current is not { } c) return; try { observe(c); } catch { c.Truncated = true; } }
    private void KillTile(Kill orig, int x, int y, bool fail, bool effect, bool noItem) => Mutation(() => Safe(c => c.Around(x, y)), () => { orig(x, y, fail, effect, noItem); return true; });
    private bool PlaceTile(Place orig, int x, int y, int type, bool mute, bool forced, int player, int style) => Mutation(() => PlaceArea(x, y, type, style, 0), () => orig(x, y, type, mute, forced, player, style));
    private bool PlaceObject(ObjectPlace orig, int x, int y, int type, bool mute, int style, int alternate, int random, int direction) => Mutation(() => PlaceArea(x, y, type, style, alternate), () => orig(x, y, type, mute, style, alternate, random, direction));
    private void KillWall(WallKill orig, int x, int y, bool fail) => Mutation(() => Safe(c => c.Around(x, y)), () => { orig(x, y, fail); return true; });
    private void PlaceWall(WallPlace orig, int x, int y, int type, bool mute) => Mutation(() => Safe(c => c.Around(x, y)), () => { orig(x, y, type, mute); return true; });
    private void HitWire(Wire orig, int x, int y) => Mutation(() => Safe(c => c.Around(x, y)), () => { orig(x, y); return true; });
    private bool Mutation(Action prime, Func<bool> original, bool chestTransfer = false)
    {
        if (current != null) { prime(); return original(); }
        if (Main.gameMenu || WorldGen.generatingWorld || Main.ActiveWorldFileData == null) return original();
        // World edits only invalidate live previews. Player packet cascades have
        // already joined their outer context above. Keep chest tracking intact.
        if (!chestTransfer && hasPreview?.Invoke() == false) return original();
        var c = new Context { Save = save }; current = c;
        try { prime(); return original(); }
        finally { current = null; Complete(c, "", "世界变化", "world", -1); }
    }
    private void Complete(Context context, string account, string player, string source, int packet)
    {
        try
        {
            if (context.Truncated || context.World != WorldState.World) throw new InvalidOperationException("编辑采集不完整或处理过程中世界切换，已停用回退，请检查 History 日志");
            if (context.Before.Count == 0 && context.Chests.Count == 0) return;
            var changes = context.Before.Values.Select(c => new Change(c, WorldState.Read(c.X, c.Y))).Where(c => c.Fields.Length > 0).ToList();
            foreach (var c in context.Before.Values.Where(c => !context.Chests.ContainsKey(c.Key)))
                if (Chest.FindChest(c.X, c.Y) >= 0) context.Chests[c.Key] = ChestJournal.Empty(c.X, c.Y);
            var operation = Guid.NewGuid().ToString("N");
            var chestChanges = context.Chests.Values.Select(c => new Change(c, ChestJournal.Read(c.X, c.Y))).Where(c => c.Fields.Length > 0).ToList();
            foreach (var c in chestChanges) ChestJournal.Accept(c.After);
            if (chestChanges.Count > 0) save(new(0, context.World, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), account, player, source, packet, chestChanges) { Domain = "chest", Operation = operation });
            changes = changes.Where(c => c.Fields.Any(k => k != "chest")).ToList();
            if (changes.Count > 0) save(new(0, context.World, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), account, player, source, packet, changes) { Operation = operation });
        }
        catch (Exception e) { failure(e); }
    }
    private static void PlaceArea(int x, int y, int type, int style, int alternate)
    {
        Safe(c => { c.Around(x, y); var d = TileObjectData.GetTileData(type, style, alternate); if (d != null) c.Area(new(x - d.Origin.X - 1, y - d.Origin.Y - 1, d.Width + 2, d.Height + 2)); });
    }
    private bool Validated(Validate original, MessageBuffer self, ref byte packet, ref int offset, ref int start, ref int length, ref int messageType, int count)
    {
        var accepted = original(self, ref packet, ref offset, ref start, ref length, ref messageType, count);
        // Prime direct tile/sidecar writes only after OTAPI/TShock validation accepted
        // the packet, and before the native switch runs. Rejected malformed packets
        // never allocate a large world read or falsely create an audit gap.
        if (accepted && current is { } context)
            try { context.Accepted = true; Prime(context, self.readBuffer, offset, length - (offset - start), packet, self.whoAmI); }
            catch (Exception e) { context.Truncated = true; failure(e); }
        return accepted;
    }
    private void Observe(GetData orig, MessageBuffer self, int start, int length, out int messageType)
    {
        var prior = current; var player = self.whoAmI >= 0 && self.whoAmI < 256 ? TShock.Players[self.whoAmI] : null;
        if (prior != null || player == null || Main.gameMenu || length < 1 || start < 0 || start >= self.readBuffer.Length) { orig(self, start, length, out messageType); return; }
        var packet = self.readBuffer[start];
        if (packet is 5 or 13) { orig(self, start, length, out messageType); return; }
        // Whole packet scope includes TShock validation and the actual Terraria mutation.
        var previousChest = Main.player[self.whoAmI].chest;
        var context = new Context { Save = save }; current = context;
        try { orig(self, start, length, out messageType); }
        finally
        {
            current = prior;
            if (!sessions.TryGetValue(player, out var session)) { foreach (var old in sessions.Keys.Where(p => !p.Active).ToArray()) sessions.Remove(old); sessions[player] = session = "session:" + Guid.NewGuid().ToString("N"); }
            var account = player.Account?.ID.ToString() ?? session; var name = player.Account?.Name ?? player.Name;
            Complete(context, account, name, "player", packet);
            if (context.Accepted) try { Access(self.whoAmI, previousChest, account, name, packet); } catch (Exception e) { failure(e); }
        }
    }
    private static void Prime(Context c, byte[] bytes, int start, int length, int packet, int player)
    {
        using var stream = new MemoryStream(bytes, start, length); using var r = new BinaryReader(stream); int x, y;
        switch (packet)
        {
            case 17: case 19: case 34: case 52: r.ReadByte(); x = r.ReadInt16(); y = r.ReadInt16(); c.Around(x, y); break;
            case 20: x = r.ReadInt16(); y = r.ReadInt16(); var w = r.ReadByte(); var h = r.ReadByte(); c.Area(new(x - 1, y - 1, w + 2, h + 2)); break;
            case 47: r.ReadInt16(); x = r.ReadInt16(); y = r.ReadInt16(); c.Around(x, y); break;
            case 31: x = r.ReadInt16(); y = r.ReadInt16(); c.Around(x, y); break;
            case 33:
                var oldChest = Main.player[player].chest;
                if (oldChest >= 0 && oldChest < Main.chest.Length && Main.chest[oldChest] is { } old) c.ChestAt(old.x, old.y);
                break;
            case 32:
            case 155:
                var chest = r.ReadInt16(); if (chest >= 0 && chest < Main.chest.Length && Main.chest[chest] is { } ch) c.ChestAt(ch.x, ch.y); break;
            case 48:
            case 59:
            case 63:
            case 64:
            case 79:
            case 87:
            case 89:
            case 123:
            case 133:
            case 156:
                x = r.ReadInt16(); y = r.ReadInt16(); c.Around(x, y); break;
            case 86: var eid = r.ReadInt32(); if (TileEntity.ByID.TryGetValue(eid, out var e)) c.Around(e.Position.X, e.Position.Y); break;
            case 121: case 124: r.ReadByte(); var id = r.ReadInt32(); if (TileEntity.ByID.TryGetValue(id, out var entity)) c.Around(entity.Position.X, entity.Position.Y); break;
            case 109:
                var x1 = r.ReadInt16(); var y1 = r.ReadInt16(); var x2 = r.ReadInt16(); var y2 = r.ReadInt16();
                // The mass-wire tool lays an L, not the entire enclosing rectangle.
                var direction = Main.player[player].direction == 1; var drawX = direction ? x1 : x2; var drawY = direction ? y2 : y1;
                for (var yy = Math.Min(y1, y2); yy <= Math.Max(y1, y2); yy++) c.Touch(drawX, yy);
                for (var xx = Math.Min(x1, x2); xx <= Math.Max(x1, x2); xx++) c.Touch(xx, drawY); break;
        }
    }
    private void Transfer(TransferData orig, QuickStacking.SourceInventory source, List<PositionedChest> destinations, out List<int> blocked, bool smartStack)
    {
        List<int> result = null!;
        Mutation(() => Safe(c => { foreach (var d in destinations) if (d.chest.index >= 0 && !d.chest.bankChest) c.ChestAt(d.chest.x, d.chest.y); }), () => { orig(source, destinations, out result, smartStack); return true; }, chestTransfer: true);
        blocked = result;
    }
    private void Access(int index, int previous, string account, string name, int packet)
    {
        var next = Main.player[index].chest;
        if (next == previous) return;
        if (previous >= 0 && previous < Main.chest.Length && Main.chest[previous] is {} old) Visit(old.x, old.y, account, name, "关闭", packet, open.TryGetValue(index, out var previousVisit) ? previousVisit.Session : "");
        open.Remove(index);
        if (next >= 0 && next < Main.chest.Length && Main.chest[next] is {} ch) { var session = Guid.NewGuid().ToString("N"); Visit(ch.x, ch.y, account, name, "打开", packet, session); open[index] = (ch.x, ch.y, account, name, WorldState.World, session); }
    }
    private void Visit(int x, int y, string account, string name, string kind, int packet, string session = "")
    {
        var cell = ChestJournal.Read(x, y);
        save(new(0, WorldState.World, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), account, name, "player", packet, new() { new(cell, cell) }) { Domain = "chest", Kind = kind, Operation = session });
    }
    public void Tick()
    {
        if (Main.gameMenu || Main.ActiveWorldFileData == null) return;
        var now = Environment.TickCount64; if (now - lastSweep < 16) return; lastSweep = now;
        try
        {
            ChestJournal.Sweep(save);
            foreach (var (index, visit) in open.ToArray()) if (visit.World != WorldState.World) open.Remove(index);
            foreach (var (index, visit) in open.ToArray()) if (TShock.Players[index] == null || !TShock.Players[index]!.Active || Main.player[index].chest < 0)
            { Visit(visit.X, visit.Y, visit.Account, visit.Player, "关闭", -1, visit.Session); open.Remove(index); }
        }
        catch (Exception e) { failure(e); }
    }
    public void Dispose() { foreach (var h in hooks.AsEnumerable().Reverse()) h.Dispose(); hooks.Clear(); }
}
