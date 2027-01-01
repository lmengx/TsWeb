using DropSlotFix;
using TerrariaApi.Server;
using System.Runtime.CompilerServices;
using Terraria;
using Terraria.ID;
using Terraria.GameContent;
using Microsoft.Xna.Framework;
using M = Terraria.Main;
using Terraria.DataStructures;
using MonoMod.RuntimeDetour;

try
{
    Terraria.Program.SavePath = AppContext.BaseDirectory;
    M.netMode = 2; M.dedServ = true; M.myPlayer = 255; M.gameMenu = false; M.showItemText = false;
    M.player = Enumerable.Range(0, 256).Select(i => new Player { whoAmI = i, position = new Vector2(1600, 1600) }).ToArray();
    Lang.InitializeLegacyLocalization();
    Recipe.SetupRecipeGroups();
    M.recipe = Enumerable.Range(0, Recipe.maxRecipes).Select(i => new Recipe()).ToArray();
    for (int k = 0; k < ItemID.Count; k++) ContentSamples.ItemsByType[k] = new Item(k);
    ItemID.Sets.PostSetupContent();
    Recipe.SetupRecipes();
    M.rand = new Terraria.Utilities.UnifiedRandom(12345);
    M.mouseItem = new Item();
    M.projectile = Enumerable.Range(0, 1001).Select(i => new Projectile()).ToArray();
    Console.WriteLine($"{typeof(Item).Assembly.FullName} item={M.item.Length} lock={M.timeItemSlotCannotBeReusedFor.Length}");
    var sent = new List<(int packet, int slot, int flags)>();
    using var sink = new Hook(typeof(NetMessage).GetMethod("SendData")!, (Action<int, int, int, Terraria.Localization.NetworkText, int, float, float, float, int, int, int>)((a, b, c, d, e, f, g, h, i, j, k) => sent.Add((a, e, (int)f))));
    void Check(bool ok, string reason) { if (!ok) throw new Exception(reason); }
    void Reset(int n, int age, int locked = 0)
    {
        M.netMode = 2; M.myPlayer = 255; M.player[0].active = M.player[1].active = false;
        Array.Clear(M.timeItemSlotCannotBeReusedFor);
        M.item = Enumerable.Range(0, 401).Select(i =>
        {
            var w = new WorldItem(i < n ? new Item(1) : new Item()) { whoAmI = i, position = new Vector2(5000, 5000), playerIndexTheItemIsReservedFor = 255, timeSinceItemSpawned = i < n ? age : 0 };
            if (i < n) w.stack = w.maxStack;
            if (i >= n && i < n + locked) M.timeItemSlotCannotBeReusedFor[i] = 5000;
            return w;
        }).ToArray();
        sent.Clear();
    }
    int Spawn(int type) => Item.NewItem(new EntitySource_Sync(), M.player[1].Center, type, 1, 0, NewItemOwnership.None, Vector2.Zero, null, noBroadcast: false);
    void Fill(int n)
    {
        Reset(0, 0);
        for (int i = 0; i < n; i++)
        {
            var k = Item.NewItem(new EntitySource_Sync(), new Vector2(5000, 5000), 1, ContentSamples.ItemsByType[1].maxStack, 0, NewItemOwnership.None, Vector2.Zero, null, noBroadcast: false);
            Check(k == i, $"fill {i} returned {k}");
        }
        sent.Clear();
    }
    void TryPickup(int slot, bool expect)
    {
        var receiver = M.player[1];
        Check(receiver.active && M.item[slot].playerIndexTheItemIsReservedFor == 1, "assignment");

        M.myPlayer = 1; M.netMode = 1;
        var before = receiver.inventory.Sum(x => x.type == 3000 ? x.stack : 0);
        var it = M.item[slot];
        Check(receiver.Hitbox.Intersects(it.Hitbox), "overlap");
        receiver.GrabItems(1);
        var gained = receiver.inventory.Sum(x => x.type == 3000 ? x.stack : 0) - before;
        Console.WriteLine($"pickup slot={slot} gained={gained} left={it.type} expected={(expect ? 1 : 0)}");
        Check(gained == (expect ? 1 : 0), "inventory gain");
        M.myPlayer = 255; M.netMode = 2;
    }

    var game = (M)RuntimeHelpers.GetUninitializedObject(typeof(M));
    var bf = System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public |
             System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance;
    var hooks = (HookManager)Activator.CreateInstance(typeof(HookManager), true)!;
    typeof(ServerApi).GetProperty("Hooks", bf)!.SetValue(null, hooks);
    void Tick() => typeof(HookManager).GetMethod("InvokeGameUpdate", bf)!.Invoke(hooks, null);

    // Prove both failures on the installed dependencies before loading the patch.
    Fill(400);
    M.player[1].active = true;
    int initial = Spawn(3000);
    Check(initial == 400, "baseline must reproduce");
    TryPickup(initial, false);
    M.item[5].TurnToAir();
    var tsType = typeof(TShockAPI.TShock);
    var config = new TShockAPI.Configuration.TShockConfig();
    tsType.GetProperty("Config", bf)!.SetValue(null, config);
    tsType.GetField("Log", bf)!.SetValue(null, System.Reflection.DispatchProxy.Create<TShockAPI.ILog, QuietLog>());
    var bouncer = tsType.Assembly.GetType("TShockAPI.Bouncer", true)!;
    var b = System.Runtime.CompilerServices.RuntimeHelpers.GetUninitializedObject(bouncer);
    var handler = bouncer.GetMethod("OnItemDrop", bf)!;
    var p = (TShockAPI.TSPlayer)System.Runtime.CompilerServices.RuntimeHelpers.GetUninitializedObject(typeof(TShockAPI.TSPlayer));
    var e = new TShockAPI.GetDataHandlers.ItemDropEventArgs();
    void Arg(string key, object value) { var prop = e.GetType().GetProperty(key)!; prop.SetValue(e, Convert.ChangeType(value, prop.PropertyType)); }
    Arg("Player", p); Arg("ID", 400); Arg("Type", 2999); Arg("Stacks", 1); Arg("Position", p.TPlayer.Center); Arg("Velocity", Vector2.Zero);
    object Empty(Type t) => RuntimeHelpers.GetUninitializedObject(t);
    var bans = tsType.GetField("ItemBans", bf)!;
    var database = bans.FieldType.GetField("DataModel", bf)!;
    var manager = Empty(database.FieldType);
    var items = database.FieldType.GetField("ItemBans", bf)!;
    items.SetValue(manager, Activator.CreateInstance(items.FieldType));
    var banInstance = Empty(bans.FieldType);
    database.SetValue(banInstance, manager);
    bans.SetValue(null, banInstance);
    bool Rejected()
    {
        e.Handled = false;
        handler.Invoke(b, [null, e]);
        return e.Handled;
    }
    Check(Rejected(), "baseline Bouncer mismatch");
    // A previous subscriber owns its choice. The patch must not cause
    // the vanilla algorithm (which mutates stack state) to run a second time.
    void OtherPlugin(object? sender, HookEvents.Terraria.Item.PickAnItemSlotToSpawnItemOnEventArgs args)
    {
        args.HookReturnValue = 19;
        args.ContinueExecution = false;
    }
    HookEvents.Terraria.Item.PickAnItemSlotToSpawnItemOn += OtherPlugin;
    using var patch = new DropSlotFixPlugin(game);
    patch.Initialize();
    patch.Initialize();
    Tick();
    Check(Item.PickAnItemSlotToSpawnItemOn() == 19, "respect prior handler");
    HookEvents.Terraria.Item.PickAnItemSlotToSpawnItemOn -= OtherPlugin;
    Check(!M.item[400].active && !Rejected(), "stale marker fixed");
    Arg("Stacks", 0);
    Check(Rejected(), "Bouncer must still reject invalid stacks");
    Console.WriteLine("PASS Bouncer different type accepted, invalid stack rejected");
    Reset(0, 0);
    M.netMode = 1; M.myPlayer = 0;
    var actor = M.player[0]; actor.active = true;
    actor.inventory[0] = new Item(3000) { stack = 1 };
    actor.DropSelectedItem(0, ref actor.inventory[0]);
    var request = sent.Single(x => x.packet == 21);
    var drop = M.item[request.slot];
    Tick();
    Check(M.item[400].active, "preserve client marker");
    Check(request.slot == 400 && actor.inventory[0].IsAir && drop.type == 3000, "client drop");
    Console.WriteLine($"client sourceEmpty={actor.inventory[0].IsAir} slot={request.slot} type={drop.type} flags={request.flags}");
    M.netMode = 2; M.myPlayer = 255;
    Netplay.Clients[0] = new RemoteClient { State = 10 };
    var mb = new MessageBuffer { whoAmI = 0 };
    void ReceiveDrop()
    {
        using var stream = new MemoryStream(mb.readBuffer);
        using var w = new BinaryWriter(stream);
        w.Write((byte)21); w.Write((short)request.slot);
        w.Write(drop.position.X); w.Write(drop.position.Y); w.Write(drop.velocity.X); w.Write(drop.velocity.Y);
        w.Write((short)drop.stack); w.Write(drop.prefix);
        w.Write((byte)(request.flags | (drop.enemyGrabDelayTime > 0 ? 8 : 0))); w.Write((short)drop.type);
        if (drop.enemyGrabDelayTime > 0) w.Write((byte)drop.enemyGrabDelayTime);
        w.Flush(); mb.GetData(0, (int)stream.Position, out int t);
        Check(t == 21, "receive");
    }
    foreach (bool manual in new[] { false, true })
        foreach (int count in new[] { 399, 400 })
        {
            Fill(count);
            M.player[1].active = true;
            if (manual) { actor.active = true; ReceiveDrop(); }
            else Spawn(3000);
            int slot = Array.FindIndex(M.item, w => w.type == 3000);
            Check(slot >= 0 && slot < 400 && !M.item[400].active, "valid slot");
            Check(sent.Any(x => x.packet == 21 && x.slot == slot) && !sent.Any(x => x.slot == 400), "server sync");
            if (count == 400) Check(sent[0].packet == 151 && sent[0].slot == slot, "old item desync");
            Console.WriteLine($"manual={manual} count={count}");
            TryPickup(slot, true);
        }

    Reset(400, 0);
    M.item[217].timeSinceItemSpawned = 1;
    Check(Spawn(3000) == 217, "one older slot");
    Reset(400, 100);
    Check(Spawn(3000) == 0 && Spawn(2999) == 1, "vanilla oldest");
    Reset(360, 10);
    for (int i = 0; i < 2; i++) M.item[i] = new WorldItem(new Item(2) { stack = 1 })
    {
        whoAmI = i,
        timeSinceItemSpawned = i == 0 ? 3000 : 10,
        position = new Vector2(1600 + i * 1600, 1600),
        playerIndexTheItemIsReservedFor = 255
    };
    Check(Spawn(3000) == 0 && M.item[1].stack == 2, "vanilla emergency merge");
    Console.WriteLine("PASS older slot and emergency merge");

    Reset(398, 0, 2);
    var slots = new HashSet<int>();
    for (int i = 0; i < 398; i++) Check(slots.Add(Item.NewItem(new EntitySource_Sync(), new Vector2(5000, 5000), 1, ContentSamples.ItemsByType[1].maxStack, 0, NewItemOwnership.None, Vector2.Zero, null, false)), "same-tick rotation");
    Check(slots.All(i => i < 398) && M.timeItemSlotCannotBeReusedFor[398] == 5000, "cooldown");
    Reset(400, 0);
    foreach (var it in M.item.Take(400)) it.playerIndexTheItemIsReservedFor = 0;
    M.item[21].playerIndexTheItemIsReservedFor = 255;
    Check(Spawn(3000) == 21, "prefer unreserved");
    Check(Spawn(2999) != 21 && M.item[21].type == 3000, "immediate overwrite of newest drop");
    Reset(400, 0);
    M.item[400] = new WorldItem(M.item[73].inner) { whoAmI = 400, playerIndexTheItemIsReservedFor = 1 };
    Tick();
    Check(M.item[73].active && !M.item[400].active && M.item[400].playerIndexTheItemIsReservedFor == 255,
        "cleanup must not mutate an aliased item or retain its owner");
    Console.WriteLine("PASS newest drop retained and marker detached");
    Reset(400, 0);
    foreach (var w in M.item.Take(400)) w.beingGrabbed = true;
    M.item[124].beingGrabbed = false;
    Check(Spawn(3000) == 124, "avoid active pickup");
    Reset(400, 0);
    foreach (var it in M.item.Take(400))
    {
        it.playerIndexTheItemIsReservedFor = 0;
        it.timeToKeepReservation = 15;
    }
    M.item[328].timeToKeepReservation = 0;
    Check(Spawn(3000) == 328, "prefer expired reservation to fresh reservation");
    Reset(1, 0, 399);
    Check(Spawn(3000) == 0 && Spawn(2999) == 0, "use sole unlocked slot when no alternative exists");
    Check(M.timeItemSlotCannotBeReusedFor[1] == 5000 && M.timeItemSlotCannotBeReusedFor[399] == 5000, "untouched lock boundaries");
    Console.WriteLine("PASS fresh reservation protected and sole unlocked slot reusable");
    Reset(0, 0, 400);
    Check(Item.PickAnItemSlotToSpawnItemOn() == 400 && M.timeItemSlotCannotBeReusedFor.Take(400).All(x => x == 5000), "preserve instance slots");
    M.timeItemSlotCannotBeReusedFor[400] = 12;
    Tick();
    Check(M.timeItemSlotCannotBeReusedFor[400] == 0 && M.timeItemSlotCannotBeReusedFor[399] == 5000, "marker lock only");
    Console.WriteLine("PASS rotation, reservation and instance locks");

    patch.Dispose();
    patch.Dispose();
    Reset(400, 0);
    Check(Spawn(3000) == 400, "unhook selection");
    Tick();
    Check(M.item[400].active, "unhook update");
    using var reload = new DropSlotFixPlugin(game);
    reload.Initialize();
    Tick();
    Check(!M.item[400].active && Spawn(3000) < 400, "hot reload");
    Console.WriteLine("PASS unload and reload");
}
catch (Exception ex) { Console.Error.WriteLine(ex); Environment.ExitCode = 1; }
public class QuietLog : System.Reflection.DispatchProxy
{
    protected override object? Invoke(System.Reflection.MethodInfo? m, object?[]? a)
    {
        if (m?.Name == "ConsoleDebug") Console.WriteLine("Bouncer: " + a?[0]);
        return m?.ReturnType == typeof(void) ? null : m!.ReturnType.IsValueType ? Activator.CreateInstance(m.ReturnType) : null;
    }
}
