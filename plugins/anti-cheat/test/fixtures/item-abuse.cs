using System.Collections.Specialized;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using TShockData;
using TShockAPI;
using TerrariaApi.Server;

internal static class Checks
{
    static void Check(bool value, string message) { if (!value) throw new Exception(message); }
    static JObject Snapshot() => JObject.FromObject(ItemAbuseProtection.GetConfigApi(new()));
    static JObject Set(params (string key, string value)[] pairs) => JObject.FromObject(ItemAbuseProtection.SetConfigApi(new() { Parameters = Make(pairs) }));
    static NameValueCollection Make((string key, string value)[] pairs) { var result = new NameValueCollection(); foreach (var (key, value) in pairs) result[key] = value; return result; }
    static TSPlayer Player(int id = 0) { var p = new TSPlayer { Index = id }; TShock.Players[id] = p; return p; }
    static GetDataHandlers.ItemDropEventArgs Drop(TSPlayer p, bool far = false, short slot = 400, short type = 1, short stacks = 1, bool handled = false, float? x = null, short prefix = 0)
    {
        var e = new GetDataHandlers.ItemDropEventArgs { Player = p, ID = slot, Type = type, Stacks = stacks, Prefix = prefix, Position = new(x ?? (far ? 100 : 0), 0), Handled = handled };
        GetDataHandlers.ItemDrop.Invoke(e); return e;
    }
    static GetDataEventArgs Chest(TSPlayer p, bool activate, short idOrX, short y = 0)
    {
        using var stream = new MemoryStream(); using var writer = new BinaryWriter(stream);
        writer.Write(idOrX); writer.Write(y);
        if (activate) { writer.Write((short)0); writer.Write((byte)0); }
        var e = new GetDataEventArgs { MsgID = activate ? PacketTypes.ChestOpen : PacketTypes.ChestGetContents, Msg = new() { whoAmI = p.Index, readBuffer = stream.ToArray() }, Length = (int)stream.Length + 1 };
        ServerApi.Hooks.NetGetData.Invoke(e); return e;
    }
    static GetDataHandlers.NewProjectileEventArgs Reel(TSPlayer p, short identity, int generation = 1, float ai = 1, short type = 1, bool handled = false, int? index = null, float catchType = 2300)
    {
        var e = new GetDataHandlers.NewProjectileEventArgs { Player = p, Owner = (byte)p.Index, Identity = identity, Generation = generation, Index = index ?? identity, Type = type, Ai = [ai, catchType], Handled = handled };
        GetDataHandlers.NewProjectile.Invoke(e); return e;
    }
    static GetDataHandlers.NewProjectileEventArgs Cast(TSPlayer p, short identity, int slot)
    {
        var e = Reel(p, identity, ai: 0, index: slot);
        // Vanilla materializes accepted projectiles after the TShock event finishes.
        if (!e.Handled) Terraria.Main.projectile[slot] = new() { active = true, bobber = true, type = 1, owner = p.Index, key = new() { Index = identity, Generation = 1 }, ai = [0, 0] };
        return e;
    }
    static GetDataHandlers.PlayerSlotEventArgs Gain(TSPlayer p, short type = 2300, short stack = 1, short slot = 0)
    {
        var e = new GetDataHandlers.PlayerSlotEventArgs { Player = p, PlayerId = (byte)p.Index, Slot = slot, Type = type, Stack = stack };
        GetDataHandlers.PlayerSlot.Invoke(e); return e;
    }
    static void AutomaticChecks()
    {
        Set(("dropRateLimit","false"),("rangeDistanceTiles","5"),("rangeViolationThreshold","10"));
        var p=Player();
        for(int i=0;i<3;i++)p.TPlayer.armor[i]=new(){type=2760+i,stack=1};
        for(short id=3453;id<=3455;id++)Check(!Drop(p,true,type:id).Handled,"Nebula pickup from hit NPC");
        for(int i=0;i<20;i++)Drop(p,true,type:3455);
        Check(p.Kicks==0 && Drop(p,true,type:3455).Handled,"bounded Nebula allowance");
        p=Player();
        for(int i=0;i<3;i++)p.TPlayer.armor[10+i]=new(){type=2760+i,stack=1};
        for(int i=0;i<10;i++)Check(Drop(p,true,type:3454).Handled,"vanity does not grant pickup");
        Check(p.Kicks==0,"unverified pickup cannot contribute to range kick");
        for(int i=0;i<3;i++)p.TPlayer.sharedArmor[i]=new(){type=2760+i,stack=1};
        Check(!Drop(p,true,type:3454).Handled,"shared functional Nebula set");
        Check(Drop(p,true,type:3454,stacks:2).Handled && Drop(p,true,type:3454,prefix:1).Handled,"malformed stacks not exempt");
        Check(Drop(p,type:3453,x:float.NaN).Handled && Drop(p,type:3453,x:2000).Handled,"invalid position");
        p=Player();p.TPlayer.armor[17]=new(){type=4001,stack=1};
        Check(Drop(p,true,type:4143).Handled,"vanity mana cloak is not an active accessory");
        p.TPlayer.armor[3]=new(){type=4001,stack=1};
        Check(!Drop(p,true,type:4143).Handled,"functional mana cloak");
        p=Player();
        var star=new Terraria.Projectile{active=true,owner=1,type=723,ai=[0,0,1],key=new(){Index=4,Generation=1},Center=new(100,0)};
        Terraria.Main.projectile[4]=star;
        Check(Drop(p,true,type:4143).Handled,"wrong owner");
        star.owner=0;
        Check(!Drop(p,true,type:4143).Handled && Drop(p,true,type:4143).Handled,"matching projectile can only authorize once");
        star.type=171;star.key.Generation++;
        Check(!Drop(p,true,type:985).Handled && Drop(p,true,type:985).Handled,"rope projectile identity");
        GetDataHandlers.ProjectileKill.Invoke(new GetDataHandlers.ProjectileKillEventArgs { Player = p, ProjectileOwner = 0, ProjectileIdentity = 4, ProjectileGeneration = 2, ProjectileIndex = 4 });
        star.key.Generation++;star.type=772;
        Check(!Drop(p,true,type:181,stacks:3).Handled && Drop(p,true,type:181,stacks:3).Handled &&
            !Drop(p,true,type:182,stacks:6).Handled && Drop(p,true,type:180,stacks:5).Handled,"two distinct geode outputs");
        Check(Drop(p,true,type:985).Handled,"a reused projectile identity cannot replay the previous generation");
        star.active=false;
        Set(("dropRateLimit","true"),("dropsPerSecond","2"));
        p=Player();
        for(int i=0;i<3;i++)p.TPlayer.armor[i]=new(){type=2760+i,stack=1};
        for(int i=0;i<3;i++)Drop(p,true,type:3453);
        Check(p.Reason=="物品丢出频率过高","global rate limit still applies");
        Set(("dropsPerSecond","10"),("rangeDistanceTiles","3"),("rangeViolationThreshold","9"));
    }
    static void LuckyCoinChecks()
    {
        Set(("dropRateLimit", "true"), ("itemFlood", "true"), ("dropsPerSecond", "10"), ("luckyCoinDropsPerSecond", "60"));
        var p = Player(); p.TPlayer.armor[3] = new() { type = 855, stack = 1 };
        int logs = AntiCheatLog.Records;
        for (int i = 0; i < 60; i++)
            Check(!Drop(p, type: (short)(71 + i % 4), x: 100000).Handled, "default shared coin budget permits sixty distant stacks");
        for (int i = 0; i < 100; i++) Check(Drop(p, true, type: 71).Handled, "excess coins silently rejected");
        Check(p.Kicks == 0 && p.Errors == 0 && p.Disables == 0 && AntiCheatLog.Records == logs, "coin flood is completely silent without punishment logs");
        for (int i = 0; i < 10; i++) Check(!Drop(p).Handled, "coins do not consume normal drop budget");
        Check(Drop(p).Handled && p.Kicks == 1, "wearing lucky coin does not exempt other items from rate checks");

        Set(("luckyCoinDropsPerSecond", "2"));
        foreach (int accessory in new[] { 855, 3034, 3035 })
        foreach (short coin in new short[] { 71, 72, 73, 74 })
        {
            p = Player(); p.TPlayer.armor[7] = new() { type = accessory, stack = 1 };
            Check(!Drop(p, true, type: coin, stacks: 999).Handled && !Drop(p, type: coin).Handled
                && Drop(p, true, type: coin).Handled && p.Kicks == 0, "each accessory supports manual and automatic coins with independent cap");
        }
        p = Player(); p.TPlayer.armor[3] = new() { type = 855, stack = 1 };
        Check(!Drop(p, true, type: 71).Handled && !Drop(p, true, type: 72).Handled && Drop(p, true, type: 74).Handled,
            "all denominations share one budget");
        var other = Player(1); other.TPlayer.armor[3] = new() { type = 3035, stack = 1 };
        Check(!Drop(other, true, type: 71).Handled, "coin budgets are per player");
        p.TPlayer.armor[3].stack = 0;
        Check(Drop(p, true, type: 71).Handled, "unequipped coin returns to range rule immediately");
        p.TPlayer.armor[3].stack = 1;
        Check(Drop(p, true, type: 71).Handled && p.Kicks == 0, "re-equipping does not reset coin budget");
        ServerApi.Hooks.ServerLeave.Invoke(new() { Who = 0 });
        Check(!Drop(p, true, type: 71).Handled, "leave clears coin budget");
        ServerApi.Hooks.ServerJoin.Invoke(new() { Who = 0 });
        Check(!Drop(p, true, type: 71).Handled, "join clears coin budget");
        p = Player(); p.TPlayer.armor[3] = new() { type = 855, stack = 1 };
        Check(!Drop(p, true, type: 71).Handled && !Drop(p, true, type: 71).Handled && Drop(p, true, type: 71).Handled,
            "reused player slot starts with its own budget");
        Set(("luckyCoinDropsPerSecond", "1"));
        Check(!Drop(p, true, type: 71).Handled && Drop(p, true, type: 71).Handled, "configuration updates reset coin counters");

        foreach (int slot in new[] { 0, 1, 2, 8, 9, 13, 19 })
        {
            p = Player(); p.TPlayer.armor[slot] = new() { type = 855, stack = 1 };
            Check(Drop(p, true, type: 71).Handled, "armor vanity and locked slots do not grant compatibility");
        }
        p = Player();
        for (int i = 0; i < 10; i++) Check(!Drop(p, type: 71).Handled, "unequipped nearby coins obey normal rate budget");
        Check(Drop(p, type: 71).Handled && p.Kicks == 1 && p.Reason == "物品丢出频率过高", "unequipped coins retain normal overrate punishment");
        p = Player(); p.TPlayer.inventory[0] = new() { type = 855, stack = 1 };
        Check(Drop(p, true, type: 71).Handled, "inventory item does not grant compatibility");
        p = Player(); p.TPlayer.armor[3] = new() { type = 855, stack = 0 };
        Check(Drop(p, true, type: 71).Handled, "empty accessory stack does not qualify");
        foreach (int slot in new[] { 8, 9 })
        {
            p = Player(); p.TPlayer.Unlocked[slot] = true; p.TPlayer.armor[slot] = new() { type = 3034, stack = 1 };
            Check(!Drop(p, true, type: 71).Handled, "unlocked extra accessory slots qualify");
        }
        p = Player(); p.TPlayer.sharedArmor[3] = new() { type = 3035, stack = 1 };
        Check(!Drop(p, true, type: 71).Handled, "effective vanilla shared loadout accessory qualifies");

        p = Player(); p.TPlayer.armor[3] = new() { type = 855, stack = 1 };
        Check(Drop(p, type: 71, x: float.NaN).Handled && Drop(p, type: 71, x: float.PositiveInfinity).Handled, "coin exemption rejects nonfinite X");
        var invalidY = new GetDataHandlers.ItemDropEventArgs { Player = p, ID = 400, Type = 71, Stacks = 1, Position = new(0, float.NaN) };
        GetDataHandlers.ItemDrop.Invoke(invalidY);
        Check(invalidY.Handled && !Drop(p, true, type: 71).Handled && p.Kicks == 0, "invalid coordinates do not consume coin budget or punish");
        p = Player(); p.TPlayer.armor[3] = new() { type = 855, stack = 1 };
        Drop(p, type: 71, handled: true); Drop(p, type: 71, slot: 5); Drop(p, type: 71, stacks: 0);
        Check(!Drop(p, true, type: 71).Handled, "handled and existing item packets do not consume coin budget");
        for (int i = 0; i < 8; i++) Check(Drop(p, true).Handled && p.Kicks == 0, "coins do not accumulate range strikes");
        Check(Drop(p, true).Handled && p.Kicks == 1 && p.Reason == "物品丢出范围不合法", "normal range punishment remains intact");

        Set(("dropRateLimit", "false"), ("itemFlood", "true"));
        p = Player(); p.TPlayer.armor[3] = new() { type = 855, stack = 1 };
        Check(!Drop(p, true, type: 71).Handled && Drop(p, true, type: 71).Handled && p.Kicks == 0, "range compatibility remains bounded with normal rate toggle off");
        Set(("dropRateLimit", "true"), ("itemFlood", "false"));
        Check(!Drop(p, true, type: 71).Handled && Drop(p, true, type: 71).Handled && p.Kicks == 0, "coin cap works with only rate protection active");
        Set(("dropRateLimit", "false"), ("itemFlood", "false"));
        for (int i = 0; i < 5; i++) Check(!Drop(p, true, type: 71).Handled, "both protections off bypass coin cap");
        foreach (string invalid in new[] { "0", "-1", "10001", "1.5", "bad" })
            Check((string?)Set(("luckyCoinDropsPerSecond", invalid))["status"] == "400" && (int)Snapshot()["luckyCoinDropsPerSecond"]! == 1,
                "invalid coin configuration is rejected atomically");
        Set(("itemFlood", "true"), ("dropRateLimit", "true"), ("luckyCoinDropsPerSecond", "60"));
    }
    public static void Main(string[] args)
    {
        TShock.SavePath = args[0];
        var window = new ItemAbuseWindow();
        Check(window.Add(0, 5000) == 1 && window.Add(4999, 5000) == 2, "range inside window");
        Check(window.Add(5000, 5000) == 2 && window.Add(10000, 5000) == 1, "range expiry boundary");
        window = new(); Check(window.Add(0, 1000) == 1 && window.Add(999, 1000) == 2 && window.Add(1000, 1000) == 2, "rate sliding boundary");
        window = new();
        Check(window.TryAdd(0, 1000, 2) && window.TryAdd(500, 1000, 2), "coin budget accepts up to limit");
        for (int i = 0; i < 100000; i++) Check(!window.TryAdd(999, 1000, 2), "coin flood rejection stays bounded");
        Check(window.TryAdd(1000, 1000, 2) && !window.TryAdd(1000, 1000, 2) && window.TryAdd(1500, 1000, 2), "coin budget recovers at exact expiry without rejected requests extending it");
        Check(ItemAbusePolicy.IsNewDrop(600, 600, 1, 1) && !ItemAbusePolicy.IsNewDrop(400, 600, 1, 1), "dynamic item sentinel");
        var reel = new FishingCatchWindow();
        Check(reel.Observe(1, 1, 0, 500, out var violation) && !violation, "first reel at zero allowed");
        Check(reel.Observe(1, 1, 1, 500, out violation) && !violation, "same bobber sync does not count twice");
        Check(!reel.Observe(2, 1, 499, 500, out violation) && violation && reel.BlockedUntil == 5499, "499ms rejects and disables for exactly five seconds");
        Check(!reel.Observe(3, 1, 5498, 500, out violation) && !violation && reel.BlockedUntil == 5499, "penalty packets do not extend disable");
        Check(!reel.Observe(2, 1, 5500, 500, out violation) && !violation, "rejected bobber never becomes valid after cooldown");
        Check(reel.Observe(4, 1, 5998, 500, out violation), "recovery honors last attempted reel");
        reel = new(); reel.Observe(1, 1, 0, 500, out _); reel.Observe(2, 1, 499, 500, out _);
        Check(reel.Observe(3, 1, 5499, 500, out violation) && !violation, "exact five-second expiry permits a new reel");
        reel = new(); Check(reel.Observe(1, 1, 0, 500, out _) && reel.Observe(1, 2, 500, 500, out _), "exact boundary and reused identity with new generation allowed");
        Check(!reel.Observe(2, 1, 1249, 750, out violation) && violation, "custom interval applied");
        var plugin = new TerrariaPlugin();
        ItemAbuseProtection.Initialize(plugin); ItemAbuseProtection.Initialize(plugin);
        Check(GetDataHandlers.ItemDrop.Count == 1 && ServerApi.Hooks.NetGetData.Count == 1, "idempotent initialization");
        Check((int)Snapshot()["rangeViolationThreshold"]! == 9 && (int)Snapshot()["dropsPerSecond"]! == 10, "defaults");
        Check((int)Snapshot()["luckyCoinDropsPerSecond"]! == 60, "default coin rate");
        Check((bool)Snapshot()["fishingReelLimit"]! && (int)Snapshot()["fishingReelIntervalMs"]! == 500, "fishing defaults");
        AutomaticChecks();
        Terraria.GameContent.ContentSamples.ProjectilesByType[1] = new() { bobber = true };
        Terraria.GameContent.ContentSamples.ProjectilesByType[2] = new() { bobber = false };
        var p = Player();
        Check(!Cast(p, 1, 20).Handled, "first cast allowed");
        var firstBobber = Terraria.Main.projectile[20];
        Check(!Cast(p, 2, 21).Handled && p.Buffs == 0, "two bobbers do not trigger ServerTools threshold");
        Check(!Cast(p, 3, 22).Handled && p.Buffs == 0, "incoming cast is not included in existing bobber count");
        Check(!Reel(p, 1, ai: 0, index: 20).Handled && p.Buffs == 1, "waiting sync with three existing bobbers applies stone without rejecting packet");
        Check(p.LastBuff == Terraria.ID.BuffID.Stoned && p.LastBuffTime == 180 && p.BuffBypass && p.Errors == 1, "multi-line penalty is three seconds of stone with a message");
        Check(firstBobber.active && TSPlayer.All.Removals == 0 && p.Disables == 0 && !Drop(p).Handled && !Gain(p).Handled, "multi-line penalty preserves bobbers and items without a reel disable");
        int buffsBefore = p.Buffs;
        Terraria.Main.projectile[22].type = 3;
        Check(!Reel(p, 1, ai: 0).Handled && p.Buffs == buffsBefore, "different bobber types are counted independently");
        Terraria.Main.projectile[22].type = 1;
        Terraria.Main.projectile[22].active = false;
        Check(!Reel(p, 1, ai: 0).Handled && p.Buffs == buffsBefore, "inactive bobbers are excluded");
        Terraria.Main.projectile[22].active = true;
        Check(!Reel(p, 2, type: 2).Handled, "unrelated projectiles left alone");
        Reel(p, 2, ai: 0, handled: true);
        Check(p.Buffs == buffsBefore, "unrelated and already handled projectiles do not apply stone");
        var otherFisher = Player(1);
        Check(!Cast(otherFisher, 1, 23).Handled && otherFisher.Buffs == 0, "another player's bobbers are excluded");
        Set(("fishingReelLimit", "false"));
        Check(!Reel(p, 1, ai: 0).Handled && p.Buffs == buffsBefore, "fishing toggle disables multi-line penalty too");
        Set(("fishingReelLimit", "true"));
        Check(!Reel(p, 1, index: 20).Handled && p.Buffs == buffsBefore && p.Disables == 0, "return sync goes through reel check independently of multi-line stone");
        Set(("fishingReelLimit", "true"));
        foreach (var active in Terraria.Main.projectile) active.active = false;
        var catchTimingPlayer = Player(3);
        Check(!Reel(catchTimingPlayer, 1).Handled, "first item catch starts interval");
        Thread.Sleep(550);
        Check(!Reel(catchTimingPlayer, 2, catchType: 0).Handled && !Reel(catchTimingPlayer, 3).Handled && catchTimingPlayer.Disables == 0,
            "empty reel after catch interval does not reset it before the next catch");
        int removalsBeforeReel = TSPlayer.All.Removals;
        for (short id = 1; id <= 12; id++)
            Check(!Reel(p, id, catchType: 0).Handled, "rapid empty reels do not count as catches");
        Check(!Reel(p, 13, ai: 2, catchType: 0).Handled && !Reel(p, 14, catchType: -1).Handled && p.Disables == 0, "broken and NPC reels do not cause a catch penalty");
        var emptyBobber = Terraria.Main.projectile[24] = new() { active = true, bobber = true, owner = 0, key = new() { Index = 24, Generation = 1 }, ai = [1, 0] };
        var emptyKill = new GetDataHandlers.ProjectileKillEventArgs { Player = p, ProjectileOwner = 0, ProjectileIdentity = 24, ProjectileGeneration = 1, ProjectileIndex = 24 };
        GetDataHandlers.ProjectileKill.Invoke(emptyKill);
        Check(!emptyKill.Handled && emptyBobber.active && p.Disables == 0, "empty kill is not counted or removed by catch limit");
        emptyBobber.active = false;
        Check(!Reel(p, 1).Handled && !Reel(p, 1).Handled && p.Disables == 0, "first reel and repeated sync allowed");
        Check(!Drop(p).Handled && !Gain(p).Handled, "allowed catch can create items and update inventory");
        Check(Reel(p, 2).Handled && p.Disables == 1 && TSPlayer.All.Removals == removalsBeforeReel + 1, "rapid second reel removed for all clients and disabled");
        Check(!Reel(p, 15, catchType: 0).Handled && p.Disables == 1, "empty return during catch penalty does not enter catch rejection");
        Check(Drop(p).Handled && Gain(p).Handled && p.Corrections == 1 && p.Kicks == 0, "rejected catch cannot create a drop or inventory gain, no kick");
        p.TPlayer.armor[3] = new() { type = 855, stack = 1 };
        Check(Drop(p, true, type: 71).Handled, "lucky coin compatibility cannot bypass a fishing penalty");
        p.TPlayer.armor[3].stack = 0;
        Check(Gain(p, slot: 100).Handled && p.Corrections == 2, "direct bank/void-bag catch is rejected and corrected");
        Check(!Gain(p, type: 42).Handled, "unrelated inventory items are not treated as rejected catches");
        Check(!Gain(p, type: 0, stack: 0).Handled && !Gain(p, slot: -1).Handled, "empty and invalid slots left to normal validation");
        Check(Reel(p, 2).Handled && p.Disables == 1, "repeated rejected sync does not repeat disable");
        Check(!Reel(Player(2), 1).Handled, "other players have independent intervals");
        Set(("fishingReelLimit", "false")); Check(!Reel(p, 3).Handled && !Reel(p, 4).Handled && !Gain(p).Handled, "fishing toggle independent");
        Set(("fishingReelLimit", "true"));
        Check(!Reel(p, 5).Handled, "config update resets fishing state");
        ServerApi.Hooks.ServerLeave.Invoke(new() { Who = 0 }); Check(!Reel(p, 6).Handled, "leave resets fishing state");
        ServerApi.Hooks.ServerJoin.Invoke(new() { Who = 0 }); Check(!Reel(p, 7).Handled, "join resets fishing state");
        p = Player(); Check(!Reel(p, 8).Handled, "slot reuse resets fishing state");
        var projectile = Terraria.Main.projectile[10] = new() { active = true, bobber = true, owner = 0, key = new() { Index = 10, Generation = 1 }, ai = [1, 2300] };
        var kill = new GetDataHandlers.ProjectileKillEventArgs { Player = p, ProjectileOwner = 0, ProjectileIdentity = 10, ProjectileGeneration = 1, ProjectileIndex = 10 };
        GetDataHandlers.ProjectileKill.Invoke(kill);
        Check(kill.Handled && !projectile.active && projectile.ai[1] == 0, "kill without return sync also enforces interval and erases catch");
        Check((string?)Set(("fishingReelIntervalMs", "0"))["status"] == "400" && (int)Snapshot()["fishingReelIntervalMs"]! == 500, "invalid interval does not replace config");
        Set(("fishingReelIntervalMs", "750"));
        LuckyCoinChecks();
        Set(("dropRateLimit", "true"), ("itemFlood", "true"), ("dropsPerSecond", "1"));
        p = Player(); p.TPlayer.inventory[0] = new() { type = 1786, stack = 1 };
        for (int j = 0; j < 3; j++) {
            Terraria.Main.tile[j, 0] = new() { type = 73 };
            Check(!Drop(p, type:1727, stacks:4, x:16*j).Handled, "sickle harvest uses distinct plant cells");
        }
        Check(!Drop(p, type:1727, stacks:4).Handled && Drop(p, type:1727, stacks:4).Handled,
            "repeated uncut cell consumes ordinary budget");
        p = Player(); p.TPlayer.inventory[0] = new() { type = 1786, stack = 1 };
        Check(!Drop(p, type:1727, stacks:5).Handled && Drop(p, type:1727, stacks:1).Handled, "invalid hay quantities not exempt");
        p = Player();
        Check(!Drop(p, type:1727, stacks:2).Handled && Drop(p, type:1727, stacks:2, x:16).Handled, "no sickle no exemption");
        Set(("rangeDistanceTiles", "4"));
        p = Player(); p.TPlayer.inventory[0] = new() { type = 1786, stack = 1 };
        Terraria.Main.tile[5, 0] = new() { type = 73 };
        Check(Drop(p, type:1727, stacks:4, x:80).Handled, "harvest still respects configured drop distance");
        Set(("rangeDistanceTiles", "3"));
        Set(("dropsPerSecond", "10"));
        Set(("dropRateLimit", "false"));
        Terraria.Main.tile[1, 1] = new() { type = 219 };
        p = Player(); p.TPlayer.inventory[0] = new() { type = 424, stack = 20 };
        Check(!Drop(p, true, type: 12).Handled, "extractinator output at the cursor bypasses only the player-distance check");
        Check(!p.TPlayer.adjTile[219], "dedicated-server extraction does not require the client crafting cache");
        Check(Drop(p, true, type: 7777).Handled, "unrelated item is still rejected beside an extractinator");
        Check(Drop(p, true, type: 12, stacks: 17).Handled, "extractinator output above the source stack cap is still rejected");
        Check(Drop(p, true, type: 12, prefix: 1).Handled, "prefixed output is not vanilla extraction");
        Check(Drop(p, type: 12, x: float.NaN).Handled && Drop(p, type: 12, x: float.PositiveInfinity).Handled, "extractinator exemption never accepts nonfinite coordinates");
        foreach (short coin in new short[] { 71, 72, 73, 74 })
        {
            short maximum = (short)(coin == 74 ? 11 : 100);
            Check(!Drop(p, true, type: coin, stacks: maximum).Handled, "all vanilla coin maxima are accepted");
            Check(ItemBalanceExtractinatorCatalog.AllowsDrop(424, coin, maximum + 1, false) == false, "coin denominations have independent stack caps");
        }
        Terraria.Main.tile[1, 1] = null;
        p = Player(); p.TPlayer.adjTile[219] = true; p.TPlayer.inventory[0] = new() { type = 424, stack = 20 };
        Check(Drop(p, true, type: 12).Handled, "extractinator outputs away from an extractinator remain range-limited");
        Terraria.Main.tile[1, 1] = new() { type = 642 };
        p = Player(); p.TPlayer.inventory[0] = new() { type = 12, stack = 20 };
        Check(!Drop(p, true, type: 699).Handled, "chlorophyte extractinator trade output is allowed at cursor position");
        Check(!ItemBalanceExtractinatorCatalog.AllowsDrop(12, 699, 1, false), "ordinary extractinator cannot exchange ore");
        Check(!ItemBalanceExtractinatorCatalog.AllowsDrop(12, 699, 2, true), "chlorophyte exchange accepts only one output per operation");
        p.TPlayer.inventory[0] = new() { type = 424, stack = 20 };
        Check(Drop(p, true, type: 364).Handled, "hardmode output cannot bypass range before hardmode");
        Terraria.Main.hardMode = true;
        foreach (short ore in new short[] { 364, 1104, 365, 1105, 366, 1106 })
            Check(!Drop(p, true, type: ore, stacks: 16).Handled, "chlorophyte extraction supports every hardmode ore");
        Terraria.Main.tile[1, 1]!.type = 219;
        Check(Drop(p, true, type: 364).Handled, "ordinary extractinator does not produce hardmode ore");
        p.TPlayer.inventory[0] = new() { type = 4354, stack = 20 };
        Check(Drop(p, true, type: 4389).Handled, "special bait requires the chlorophyte machine");
        Terraria.Main.tile[1, 1]!.type = 642;
        Check(!Drop(p, true, type: 4389).Handled, "chlorophyte machine permits special bait");
        p.TPlayer.inventory[0].stack = 0;
        Check(Drop(p, true, type: 4389).Handled, "empty held input does not grant an exemption");
        Terraria.Main.tile[1, 1] = null;
        Terraria.Main.tile[7, 1] = new() { type = 219 };
        p = Player(); p.TPlayer.inventory[0] = new() { type = 424, stack = 20 };
        Check(Drop(p, true, type: 12).Handled, "machine beyond interaction reach cannot exempt output");
        p.TPlayer.blockRange = 2;
        Check(!Drop(p, true, type: 12).Handled, "vanilla interaction range bonus permits the reachable machine");
        Set(("dropRateLimit", "true"), ("dropsPerSecond", "2"));
        p = Player(); p.TPlayer.inventory[0] = new() { type = 424, stack = 20 }; p.TPlayer.blockRange = 2;
        Check(!Drop(p, true, type: 12).Handled && !Drop(p, true, type: 12).Handled && Drop(p, true, type: 12).Handled && p.Kicks == 1 && p.Reason == "物品丢出频率过高", "exempt extraction output still obeys the drop rate limit");
        Terraria.Main.tile[7, 1] = null; Terraria.Main.hardMode = false;
        Set(("dropsPerSecond", "10"));
        p = Player();
        Set(("dropRateLimit", "true"));
        for (int i = 0; i < 8; i++) { Check(Drop(p, true).Handled, "out-of-range item rejected below threshold"); Check(p.Kicks == 0, "no early range kick"); }
        Drop(p, true); Check(p.Kicks == 1 && p.Reason == "物品丢出范围不合法", "9th range violation kicks without exposing the threshold");
        Check(AntiCheatLog.Last.Contains("9/9") && AntiCheatLog.Last.Contains("距离 6.25 格") && AntiCheatLog.Last.Contains("玩家 (0, 0)") && AntiCheatLog.Last.Contains("测试物品"),"kick evidence");
        Check(AntiCheatLog.Category == "item", "kick visible in item log filter");
        Drop(p, true); Check(p.Kicks == 1, "no duplicate kick");
        Set(("itemFlood", "false")); p = Player();
        for (int i = 0; i < 10; i++) Check(!Drop(p).Handled && p.Kicks == 0, "first ten drops allowed");
        Check(Drop(p).Handled && p.Kicks == 1 && p.Reason == "物品丢出频率过高", "eleventh drop kicks without exposing the threshold");
        Set(("dropsPerSecond", "2")); p = Player();
        for (int i = 0; i < 30; i++) { Drop(p, slot: 5); Drop(p, type: 0); Drop(p, stacks: 0); Drop(p, handled: true); }
        Check(p.Kicks == 0 && !Drop(p).Handled && !Drop(p).Handled, "updates/pickups/handled packets do not count");
        Check(Drop(p).Handled && p.Kicks == 1, "custom rate threshold");
        Set(("dropRateLimit", "false"), ("itemFlood", "true"), ("rangeViolationThreshold", "2"), ("rangeDistanceTiles", "4"));
        p = Player(); Drop(p, true); Check(p.Kicks == 0, "custom range first"); Drop(p, true); Check(p.Kicks == 1, "custom range second");
        p = Player(); Drop(p, true); ServerApi.Hooks.ServerLeave.Invoke(new() { Who = 0 }); Drop(p, true); Check(p.Kicks == 0, "leave clears count");
        ServerApi.Hooks.ServerJoin.Invoke(new() { Who = 0 }); Drop(p, true); Check(p.Kicks == 0, "join clears count");
        p = Player(); Drop(p, true); Check(p.Kicks == 0, "reused player slot clears count by identity");
        Set(("rangeViolationThreshold", "3")); Drop(p, true); Check(p.Kicks == 0, "configuration update clears old counts");
        var invalid = Set(("dropsPerSecond", "0"), ("multiChest", "false")); Check((string?)invalid["status"] == "400" && (bool)Snapshot()["multiChest"]!, "invalid update is atomic");
        Check((string?)Set(("multiChest", "nonsense"))["status"] == "400", "strict boolean parsing");
        string configPath = Path.Combine(TShock.SavePath, "TSWeb", "ItemAbuse.json");
        var disk = JObject.Parse(File.ReadAllText(configPath)); Check((int)disk["RangeViolationThreshold"]! == 3, "config persisted");
        Check((int)disk["LuckyCoinDropsPerSecond"]! == 60, "coin cap persisted");
        Directory.CreateDirectory(configPath + ".tmp");
        Check((string?)Set(("dropsPerSecond", "15"))["status"] == "500" && (int)Snapshot()["dropsPerSecond"]! == 2, "save failure does not alter active config");
        Directory.Delete(configPath + ".tmp");
        p.TPlayer.chest = -1; Check(!Chest(p, false, 1).Handled, "first chest request");
        p.TPlayer.chest = 1; Check(!Chest(p, false, 1).Handled && !Chest(p, true, 1).Handled, "same chest sync permitted");
        Check(!Chest(p, true, -1).Handled, "normal close/rename permitted");
        Check(Chest(p, false, 2).Handled && p.TPlayer.chest == -1 && p.ActiveChest == -1 && p.ClosePackets == 1, "double chest closes current chest");
        Check(Chest(p, true, 2).Handled, "unsolicited chest activation blocked");
        var other = Player(1); other.TPlayer.chest = 1; Check(Chest(p, false, 1).Handled, "occupied chest blocked");
        Check(Chest(p, false, -3).Handled, "nonexistent chest blocked");
        Set(("multiChest", "false")); Check(!Chest(p, true, 2).Handled, "multi chest disabled");
        ItemAbuseProtection.Dispose(plugin); ItemAbuseProtection.Dispose(plugin);
        Check(GetDataHandlers.ItemDrop.Count == 0 && GetDataHandlers.NewProjectile.Count == 0 && GetDataHandlers.ProjectileKill.Count == 0 && GetDataHandlers.PlayerSlot.Count == 0 && ServerApi.Hooks.NetGetData.Count == 0 && ServerApi.Hooks.ServerJoin.Count == 0 && ServerApi.Hooks.ServerLeave.Count == 0, "all handlers unloaded");
        ItemAbuseProtection.Initialize(plugin); Check((int)Snapshot()["rangeViolationThreshold"]! == 3 && !(bool)Snapshot()["multiChest"]!, "reload persisted config");
        Check((int)Snapshot()["fishingReelIntervalMs"]! == 750, "fishing interval survives reload");
        Check((int)Snapshot()["luckyCoinDropsPerSecond"]! == 60, "coin cap survives reload");
        ItemAbuseProtection.Dispose(plugin);
        var legacy = JObject.Parse(File.ReadAllText(configPath)); legacy.Remove("FishingReelLimit"); legacy.Remove("FishingReelIntervalMs"); legacy.Remove("LuckyCoinDropsPerSecond");
        File.WriteAllText(configPath, legacy.ToString()); ItemAbuseProtection.Initialize(plugin);
        Check((bool)Snapshot()["fishingReelLimit"]! && (int)Snapshot()["fishingReelIntervalMs"]! == 500 && (int)Snapshot()["rangeViolationThreshold"]! == 3, "legacy config adopts fishing defaults without resetting other values");
        Check((int)Snapshot()["luckyCoinDropsPerSecond"]! == 60, "legacy config adopts coin default");
        ItemAbuseProtection.Dispose(plugin);
        Console.WriteLine("item abuse checks passed");
    }
}

namespace Microsoft.Xna.Framework
{
    public struct Vector2(float x, float y)
    {
        public float X = x, Y = y;
        public static Vector2 operator +(Vector2 a, Vector2 b) => new(a.X + b.X, a.Y + b.Y);
        public static float DistanceSquared(Vector2 a, Vector2 b) => (a.X-b.X)*(a.X-b.X) + (a.Y-b.Y)*(a.Y-b.Y);
    }
}
namespace Terraria
{
    public static class Main { public const int maxItems = 400, maxTilesX = 100, maxTilesY = 100; public static bool hardMode; public static Tile?[,] tile = new Tile?[maxTilesX,maxTilesY]; public static Projectile[] projectile = Enumerable.Range(0,1000).Select(_ => new Projectile()).ToArray(); }
    public class Tile { public ushort type; public bool active() => true; }
    public class Item { public int type, stack, prefix, tileBoost; public bool IsAir => type <= 0 || stack <= 0; }
    public class ProjectileKey { public int Index, Generation; }
    public class Projectile { public Microsoft.Xna.Framework.Vector2 Center; public bool noDropItem; public bool active, bobber; public int owner, type; public ProjectileKey key = new(); public float[] ai = [0,0,0]; }
    public class Player
    {
        public int chest = -1, selectedItem, blockRange, width = 20, height = 42;
        public bool[] adjTile = new bool[800];
        public Microsoft.Xna.Framework.Vector2 Center, velocity, position;
        public Item[] inventory = Enumerable.Range(0,59).Select(_ => new Item()).ToArray();
        public Item[] additionalSlots = Enumerable.Range(0,341).Select(_ => new Item()).ToArray();
        public Item[] armor = Enumerable.Range(0,20).Select(_ => new Item()).ToArray();
        public Item[] sharedArmor = Enumerable.Range(0,20).Select(_ => new Item()).ToArray();
        public bool[] Unlocked = Enumerable.Range(0,20).Select(slot => slot != 8 && slot != 9).ToArray();
        public bool IsItemSlotUnlockedAndUsable(int slot) => Unlocked[slot];
        public Item GetEffectiveArmor(int slot) => armor[slot].IsAir ? sharedArmor[slot] : armor[slot];
    }
    public static class Chest { public static int FindChest(int x, int y) => x is >= 0 and < 10 ? x : -1; }
}
namespace Terraria.GameContent { public static class ContentSamples { public static Dictionary<int, Terraria.Projectile> ProjectilesByType = new(); } }
namespace Terraria.DataStructures
{
    public struct TileReachCheckSettings
    {
        public static readonly TileReachCheckSettings Simple = new();
        public void GetTileRegion(Terraria.Player p, out int left, out int top, out int right, out int bottom, int boost = 0)
        {
            left = (int)(p.position.X / 16) - 5 - boost; top = (int)(p.position.Y / 16) - 4 - boost;
            right = (int)Math.Ceiling((p.position.X + p.width) / 16f) - 1 + 5 + boost;
            bottom = (int)Math.Ceiling((p.position.Y + p.height) / 16f) - 1 + 4 + boost;
        }
    }
}
namespace Terraria.ID
{
    public static class ItemID
    {
        public const int Count = 8000;
        public static class Sets
        {
            public static int[] ExtractinatorMode = CreateModes();
            private static int[] CreateModes()
            {
                var modes = Enumerable.Repeat(-1, Count).ToArray();
                modes[424] = 0; modes[1103] = 0; modes[3347] = 1; modes[2339] = 2;
                modes[4354] = 3; modes[5395] = 4; modes[1124] = 5; modes[4090] = 6;
                return modes;
            }
        }
    }
    public static class BuffID { public const int Stoned = 156; }
    public static class PlayerItemSlotID
    {
        public const int Count = 400;
        public readonly struct SlotReference(Terraria.Player player, int slot)
        {
            public Terraria.Item Item => slot < player.inventory.Length ? player.inventory[slot] : player.additionalSlots[slot - player.inventory.Length];
        }
    }
}
namespace Rests { public class RestRequestArgs { public NameValueCollection Parameters = new(); } }
namespace TerrariaApi.Server
{
    public class TerrariaPlugin { }
    public class JoinEventArgs { public int Who; }
    public class LeaveEventArgs { public int Who; }
    public class Message { public int whoAmI; public byte[] readBuffer = []; }
    public class GetDataEventArgs { public bool Handled; public int Index, Length; public Message Msg = new(); public PacketTypes MsgID; }
    public class Hook<T>
    {
        readonly List<Action<T>> handlers = new(); public int Count => handlers.Count;
        public void Register(TerrariaPlugin plugin, Action<T> handler, int priority = 0) => handlers.Add(handler);
        public void Deregister(TerrariaPlugin plugin, Action<T> handler) => handlers.Remove(handler);
        public void Invoke(T args) { foreach (var handler in handlers) handler(args); }
    }
    public static class ServerApi { public static class Hooks { public static Hook<GetDataEventArgs> NetGetData = new(); public static Hook<JoinEventArgs> ServerJoin = new(); public static Hook<LeaveEventArgs> ServerLeave = new(); } }
}
namespace TShockAPI
{
    public enum PacketTypes { ChestOpen = 33, ChestGetContents = 31, PlayerSlot = 5 }
    public class Account { public int ID; }
    public class TSPlayer
    {
        public static TSPlayer All = new();
        public int Index, Kicks, ClosePackets, Disables, Removals, Corrections, ActiveChest = -1;
        public int Buffs, LastBuff, LastBuffTime, Errors;
        public bool BuffBypass;
        public bool Active = true;
        public string Name = "test", Reason = "";
        public Account? Account;
        public Terraria.Player TPlayer = new();
        public Terraria.Item SelectedItem => TPlayer.inventory[TPlayer.selectedItem];
        public void Kick(string reason, bool a, bool b) { Kicks++; Reason = reason; }
        public void Disable(string reason) { Disables++; Reason = reason; }
        public void SetBuff(int type, int time, bool bypass = false) { Buffs++; LastBuff = type; LastBuffTime = time; BuffBypass = bypass; }
        public void SendErrorMessage(string text) { Errors++; }
        public void RemoveProjectile(int id, int owner, int generation) { Removals++; }
        public void SendData(PacketTypes type, string text, int id, float number2 = 0, float number3 = 0) { if (type == PacketTypes.PlayerSlot) Corrections++; else ClosePackets++; }
    }
    public static class TShock { public static TSPlayer?[] Players = new TSPlayer?[256]; public static string SavePath = ""; public static class Log { public static void ConsoleError(string message) { } } }
    public static class GetDataHandlers
    {
        public class ItemDropEventArgs { public TSPlayer Player = null!; public bool Handled; public short ID, Type, Stacks, Prefix; public Microsoft.Xna.Framework.Vector2 Position; }
        public class NewProjectileEventArgs { public TSPlayer Player = null!; public bool Handled; public short Identity, Type; public int Generation, Index; public byte Owner; public float[] Ai = []; }
        public class ProjectileKillEventArgs { public TSPlayer Player = null!; public bool Handled; public int ProjectileIdentity, ProjectileOwner, ProjectileIndex, ProjectileGeneration; }
        public class PlayerSlotEventArgs { public TSPlayer Player = null!; public bool Handled; public byte PlayerId; public short Slot, Type, Stack; }
        public class HandlerList<T>
        {
            readonly List<EventHandler<T>> handlers = new(); public int Count => handlers.Count;
            public void Register(EventHandler<T> handler) => handlers.Add(handler);
            public void UnRegister(EventHandler<T> handler) => handlers.Remove(handler);
            public void Invoke(T args) { foreach (var handler in handlers) handler(null, args); }
        }
        public static HandlerList<ItemDropEventArgs> ItemDrop = new();
        public static HandlerList<NewProjectileEventArgs> NewProjectile = new();
        public static HandlerList<ProjectileKillEventArgs> ProjectileKill = new();
        public static HandlerList<PlayerSlotEventArgs> PlayerSlot = new();
    }
}
namespace TShockData
{
    internal readonly record struct BalanceItem(int Type, int Prefix);
    internal sealed record BalanceDifference(BalanceItem Item, long Quantity);
    internal sealed class LootAllowance(int itemId, Dictionary<int, long> remaining, string source)
    {
        public int ItemId => itemId;
    }
    public static class ItemBalanceMonitor { public static void RecordBlockedDrop(params object[] args) { } }
    public static class AntiCheat { public static string GetItemName(int id)=>"测试物品"; }
    public static class AntiCheatLog { public static string Last = ""; public static string Category = ""; public static int Records; public static void Record(string name, int id, string category, string method, string detail, int item,string itemName="") { Last=detail; Category = category; Records++; } }
}
