using System.Collections.Specialized;
using System.Text.Json;
using TShockData;
using Bridge = TsWeb.Balance.ChallengerBalanceBridge;
using TShockAPI;
using Terraria;
using TerrariaApi.Server;

internal static class Checks
{
    static void Check(bool value, string message) { if (!value) throw new Exception(message); }
    static JsonElement Logs(params (string key, string value)[] filters)
    {
        var args = new Rests.RestRequestArgs();
        foreach (var (key, value) in filters) args.Parameters[key] = value;
        return JsonSerializer.SerializeToElement(AntiCheatLog.GetLogsApi(args));
    }
    static long Total() => Logs().GetProperty("total").GetInt64();
    static void Tick(int count = 180) { for (int i = 0; i < count; i++) ServerApi.Hooks.GamePostUpdate.Invoke(EventArgs.Empty); }
    static TSPlayer Player(int account = 7)
    {
        var p = new TSPlayer { Account = new() { ID = account } };
        TShock.Players[0] = p;
        TShockAPI.Hooks.PlayerHooks.Login(p);
        return p;
    }
    static GetDataHandlers.PlayerSlotEventArgs Slot(TSPlayer p, int slot, int type, int stack, byte prefix = 0)
    {
        var e = new GetDataHandlers.PlayerSlotEventArgs { Player = p, PlayerId = (byte)p.Index, Slot = (short)slot, Type = (short)type, Stack = (short)stack, Prefix = prefix };
        GetDataHandlers.PlayerSlot.Invoke(e);
        p.TPlayer.Slots[slot] = new() { type = type, stack = stack, prefix = prefix };
        Check(!e.Handled, "monitor must never handle inventory packets");
        return e;
    }
    static void Retention()
    {
        var session = new ItemAudit.Session(1, 42, "test", "A");
        var saved = new List<ItemAudit.Entry>();
        var window = new ItemAuditWindow(saved.Add);
        long seq=0;
        ItemAudit.Entry Delta(long ms, int type, int count, int slot=0, string kind="slot") =>
            new(session, ms, ms, ++seq, new(kind, slot,
                count < 0 ? new(type,0,-count) : default, count > 0 ? new(type,0,count) : default, Result:"verified"));
        void At(long time, params ItemAudit.Entry[] events) => window.Flush(events.ToList(), time);
        At(100,Delta(100,9,1));
        At(200,Delta(200,7,1000),Delta(200,7,-1000,1));
        At(300,Delta(300,74,-1),Delta(300,73,100));
        At(400,Delta(400,8,-1700,1));
        At(450,Delta(450,8,1700));
        At(500,Delta(500,10,1234));
        At(550,Delta(550,10,-1234,1));
        At(600,Delta(600,11,-9999,5,"chest"));
        At(650,Delta(650,11,9999));
        At(700,Delta(700,12,-1200,0,"pickup"));
        At(750,Delta(750,12,1200));
        At(1400);
        Check(saved.Count==0,"no rows for transfers, pickups, chest withdrawals or normal exchange");
        At(1500,Delta(1500,11,9999));
        At(2050);
        Check(saved.Count==1 && saved[0].Fact.Unmatched==9999,"never reuse a matched debit");
        saved.Clear();
        window = new(saved.Add);
        At(10,Delta(10,9,45));At(11,Delta(11,9,45));At(10010,Delta(10010,9,10));
        window.Finish();
        Check(saved.Count==1 && saved[0].Fact.Trigger=="repeated" && saved[0].Fact.Amount==100,"store one repeated alert, no background events");
        saved.Clear();
        window = new(saved.Add);
        At(101,Delta(101,73,-100));
        At(210,Delta(210,74,2));
        At(215,Delta(215,15,5));
        window.Finish();
        window.Finish();
        Check(saved.Count==2 && saved[0].Fact.Finding=="cost" && saved[1].Fact.Finding=="exchange","only relevant coin pair, once");
    }
    static void Review()
    {
        var session = new ItemAudit.Session(1,42,"test","A");
        long seq=0;
        ItemAudit.Entry Change(long ms,int from,int to,int slot=0,string kind="slot",int type=9,int prefix=0) =>
            new(session,ms,ms,++seq,new(kind,slot,from==0?default:new(type,prefix,from),
                to==0?default:new(type,prefix,to),Result:"verified"));
        ItemAudit.Entry[] Run(params ItemAudit.Entry[] events) {
            var saved=new List<ItemAudit.Entry>();
            var window=new ItemAuditWindow(saved.Add);
            foreach(var frame in events.GroupBy(x=>x.Tick))window.Flush(frame.ToList(),frame.Last().Time);
            window.Finish();
            return saved.ToArray();
        }
        foreach(var source in new[]{"slot","chest","pickup"})
        foreach(var delay in new[]{0,1,250,251,3000,3001})
        foreach(var quantity in new[]{999,1000,9999}) {
            var forward=Run(Change(1,quantity,0,1,source),Change(1+delay,0,quantity));
            Check(forward.Length==(delay>3000?1:0),"forward source window "+source+delay);
            var reverse=Run(Change(1,0,quantity),Change(1+delay,quantity,0,1,source));
            Check(reverse.Length==(delay>250?1:0),"reverse source window "+source+delay);
        }
        Check(Run(Change(1,0,49)).Length==0 && Run(Change(1,0,50)).Single().Fact.Finding=="new_stack","new stack boundary");
        Check(Run(Change(1,1000,1998)).Length==0 && Run(Change(1,1000,1999)).Single().Fact.Unmatched==999,"large addition boundary");
        Check(Run(Change(1,999,0,1,"chest",prefix:1),Change(2,0,999)).Length==1,"different prefixes");
        Check(Run(Change(1,2000,0,1,"chest"),Change(2,0,1000),Change(3,0,1000,3)).Length==0,"split withdrawal");
        Check(Run(Change(1,600,0,1),Change(2,600,0,2),Change(3,0,1200)).Length==0,"merge");
        Check(Run(Change(1,500,0,1),Change(2,0,1499)).Single().Fact.Unmatched==999,"partial credit");
        Check(Run(Change(1,0,1000),Change(1,0,1200,2),Change(1,1200,0,3)).Single().Fact.Unmatched==1000,"same frame move must not hide another gain");
        Check(Run(Change(1,0,999),Change(1,999,0)).Length==1,"immediate use does not erase same-slot gain");
        Check(Run(Change(1,0,45),Change(2,0,45,1),Change(10002,0,10,2)).Length==0,"expired repeat");
        Check(Run(Change(1,0,45),Change(2,0,45,1),Change(3,10,0,2,"pickup"),Change(4,0,10,2)).Length==0,"matched pickup cannot cause repeat");
        Check(Run(Change(1,0,40),Change(2,500,0,1),Change(3,0,500),Change(4,0,40,2),Change(5,0,20,3)).Single().Fact.Trigger=="repeated","moves must not suppress later gains");
        Check(Run(Change(1,0,999),Change(2,0,1,1),Change(3,0,2,2)).Length==1,"a large gain is counted only once");
        Check(Run(Change(1,10,100)).Single().Fact.Finding=="jump" && Run(Change(1,11,100)).Length==0,"integer jump");
        Check(Run(Change(1,1,10,type:74)).Single().Fact.Unmatched==9000000,"currency units");
        Check(Run(Change(1,100,0,type:73),Change(2,0,1,type:74)).Length==0,"ordinary conversion");
        Check(Run(Change(1,0,1,type:74),Change(1,100,0,1,type:73)).Length==0,"same frame reverse change");
        var series=Run(Change(1,1,0,3,"pickup",72),Change(2,100,0,type:73),Change(3,0,2,2,type:74),
            Change(4,100,0,1,type:73),Change(5,2,4,2,type:74));
        Check(series.Count(x=>x.Fact.Finding=="exchange" && x.Fact.Unmatched==1000000)==2,"consecutive exchanges cannot borrow the next debit");
        Check(Run(Change(1,0,999,1),Change(2,999,0,1)).Length==1,"no self-match");
        Check(Run(Change(1,465,0),Change(375,0,465)).Length==0,"restore same stack");
        Check(Run(Change(1,2,21)).Single().Fact.Finding=="jump","non-integral tenfold gain below 100");
        Check(Run(Change(1,2,4),Change(60001,4,8)).Single().Fact.Steps?.Length==2,"inclusive doubling interval");
        Check(Run(Change(1,2,4),Change(60002,4,8)).Length==0,"expired doubling");
        Check(Run(Change(1,2,4),Change(2,4,0),Change(3,0,4),Change(4,4,8)).Length==0,"interrupted doubling");
        var initial=Change(1,0,0,kind:"session");
        var baseline=Change(1,0,2,kind:"baseline");
        Check(Run(initial,baseline,Change(2,0,2,1),Change(3,0,4,2)).Single().Fact.Trigger=="total_chain","personal total doubling");
        Check(Run(initial,baseline,Change(2,0,1,1),Change(2,0,1,2),Change(3,0,2,3),Change(3,0,2,4))
            .Single().Fact.Trigger=="total_chain","frame totals over multiple simultaneous slots");
        Check(Run(initial,baseline,Change(2,0,18,1)).Single().Fact.Trigger=="total_jump","personal total x10");
        Check(Run(initial,baseline,Change(2,0,2,1),Change(3,0,4,2,prefix:1)).Length==0,"totals respect prefixes");
        Check(Run(Change(1,0,2,1),Change(2,0,4,2)).Length==0,"no totals without baseline");
        var step=Change(2,2,4);
        Check(Run(step with { Fact=step.Fact with { Result="accepted" } },Change(2,4,8)).Single().Fact.Trigger=="stack_chain","same tick doubling");
        Check(Run(Change(1,1,0,3),Change(2,2,4,type:94),Change(3,2,0,3),Change(4,4,8,type:94)).Length==0,"wood platforms have material evidence");
        Check(Run(Change(1,460,0,2,type:93),Change(1200,12,127)).Length==0,"walls to wood");
        Check(Run(Change(1,459,0,2,type:93),Change(1200,12,127)).Single().Fact.Finding=="jump","insufficient material");
        foreach (int low in new[]{71,72,73})
        {
            long value=low==71?1:low==72?100:10000;
            Check(Run(Change(1,100,0,type:low),Change(501,0,2,1,type:low+1)).Last().Fact.Unmatched==100*value,"all currency upgrades");
            Check(Run(Change(1,1,0,type:low+1),Change(2,0,101,1,type:low)).Last().Fact.Unmatched==value,"all change directions");
            Check(Run(Change(1,1,0,type:low+1),Change(2,0,100,1,type:low)).Length==0,"exact change");
            Check(Run(Change(1,100,0,type:low),Change(2,0,1,1,type:low+1)).Length==0,"exact exchange");
            var split=Run(Change(1,1,0,type:low+1),Change(2,0,100,1,type:low),Change(3,100,0,1,type:low),Change(4,0,2,type:low+1));
            Check(split.Length==2 && split.Last().Fact.Recycled==100*value,"split then combine");
        }
        Check(Run(Change(1,70,0,type:72),Change(2,30,0,1,type:72),Change(3,0,2,2,type:73)).Length==3,"split cost proof");
        Check(Run(Change(1,1,0,1,type:72),Change(1,100,0,type:71),Change(1,0,2,2,type:72)).Length==0,"same-tick difference balanced");
        Check(Run(Change(1,100,0,type:72),Change(502,0,2,type:73)).Length==0,"exchange window expires");
        Check(Run(Change(1,999,0,1)).Length==0 && Run(Change(2,0,999)).Length==1,"separate login windows");
    }
    static void Main(string[] args)
    {
        Retention();
        Review();
        TShock.SavePath = args[0];
        AntiCheatLog.Initialize();
        var plugin = new TerrariaPlugin();
        ItemBalanceMonitor.Initialize(plugin);
        ItemBalanceMonitor.Initialize(plugin); // idempotent
        var p = Player();
        Slot(p, 139, 7, 42); // Reserved, inaccessible in a 40-slot bank.
        Slot(p, 800, 9, 10);
        Slot(p, 800, 9, 0);
        Slot(p, 5, 999, 10).Handled = true;
        Slot(p, 499, 7, 12);
        Slot(p, 499, 3, 2);
        Tick();
        var challenger = new Challenger.Challenger();
        ServerApi.Plugins.Add(new(challenger));
        using var bridge = Bridge.Register(challenger);
        p.TPlayer.Slots[54] = new() { type = 40, stack = 4, consumable = true, ammo = 1 };
        using (bridge.Refill(p, 54, 99)) p.TPlayer.Slots[54].stack = 99;
        p.Deliver = () => { p.TPlayer.Slots[1] = new() { type = 3322, stack = 4 }; return true; };
        Check(Commands.RunItem(new(p, 3322, 4)), "item success");
        Tick();
        p.Deliver = () => { p.TPlayer.Slots[1].stack += 3; return true; };
        Check(Commands.Run(new(p, 3322, 3)), "give success");
        Tick();
        var owner = new TsWebShopUI.ShopUIPlugin();
        ServerApi.Plugins.Add(new(owner));

        using var provider = TsWeb.Balance.ShopPurchaseBridge.Register(owner);
        GetDataHandlers.PlayerSlotEventArgs Purchase(int delivered, long quote, int slot = 58)
        {
            // A bank gold coin becomes 75 silver in the original destination;
            // the actual delivery is redirected to the cursor.
            p.TPlayer.Slots[99] = new() { type = 73, stack = 1 };
            p.TPlayer.Slots[3] = new();
            p.TPlayer.Slots[58] = new();
            var packet = new GetDataHandlers.PlayerSlotEventArgs { Player = p, Slot = 3, Type = 3322, Stack = 8 };
            GetDataHandlers.PlayerSlot.Invoke(packet);
            packet.Handled = true;
            p.TPlayer.Slots[99] = new();
            p.TPlayer.Slots[3] = new() { type = 72, stack = 75 };
            p.TPlayer.Slots[slot] = new() { type = 3322, stack = delivered };
            (int, Item)[] snapshot = [(99, new() { type = 73, stack = 1 }), (3, new()), (58, new())];
            provider.Commit(packet, slot, 8, quote, snapshot);
            provider.Commit(packet, slot, 8, quote, snapshot);
            return packet;
        }
        Purchase(8, 2500);
        Purchase(10, 2500);
        var chest = new Chest { item = [new Item { type=9, stack=11 }] };
        Terraria.GameContent.CraftingRequests.HandleRequest(0, [new(9,3)], [chest]);
        Terraria.Main.item[0] = new() { type=8, stack=3 };
        new MessageBuffer { readBuffer=[151,0,0] }.GetData(0,3,out _);
        Terraria.Main.item[1] = new() { type=7, stack=2, whoAmI=1 };
        Terraria.Main.item[1].MakeInstanced(who=>true);
        Terraria.Main.projectile[0]=new(){active=true,bobber=true,owner=0,type=21};
        GetDataHandlers.NewProjectile.Invoke(new(){Player=p,Owner=0,Index=0,Type=21,Identity=3,Generation=12,Ai=[0,2675]});
        Tick();
        Slot(p,4,129,3800);
        Tick();
        TShockAPI.Hooks.PlayerHooks.Logout(p);
        var second=Player(8);
        Slot(second,2,12,1000);
        Tick();
        Check(Total() == 0, "observations are not violation rows");
        AntiCheatLog.Record(p.Name, 7, "item", "log", "secret text", 21);
        ItemBalanceMonitor.Dispose(plugin);
        JsonElement Page(params (string key, string value)[] query)
        {
            var req = new Rests.RestRequestArgs();
            foreach (var (k, val) in query) req.Parameters[k] = val;
            return JsonSerializer.SerializeToElement(ItemAudit.Read(req));
        }
        var page = Page();
        var rows = page.GetProperty("rows").EnumerateArray().Reverse().ToArray();
        var facts = rows.Select(r => JsonSerializer.Deserialize<ItemAudit.Fact>(r.GetProperty("data").GetString()!,
            new JsonSerializerOptions(JsonSerializerDefaults.Web))).ToArray();
        Check(facts.Length==3 && facts.Count(f=>f.Kind=="slot" && f.Finding=="gain")==2,
            "database only contains reviewable changes, no moves, session, pickups, successful deliveries or duplicate rule logs");
        Check(facts.Single(f=>f.Source=="ShopUI").Delivered==10 && facts.Single(f=>f.Kind=="delivery").Result=="review",
            "only overdelivery survives, not normal ShopUI, commands or refills");
        Check(rows.Where((r,i)=>facts[i].Kind is not ("action" or "collector_start")).Select(r => r.GetProperty("session").GetString()).Distinct().Count() == 2, "login boundary");
        var target = rows[2].GetProperty("id").ToString();
        var focused = Page(("focus",target));
        Check(focused.GetProperty("player").GetString()==p.Name && focused.GetProperty("rows").EnumerateArray().Any(r=>r.GetProperty("id").ToString()==target), "event lookup with context");
        var first = Page(("size","2"));
        Check(first.GetProperty("rows").GetArrayLength() == 2 && first.GetProperty("total").GetInt32() == rows.Length, "count");
        var next = Page(("before",first.GetProperty("rows")[1].GetProperty("id").ToString()));
        Check(next.GetProperty("rows").GetArrayLength() == rows.Length-2, "keyset pagination");
        Check(Page(("player", "unknown")).GetProperty("total").GetInt32() == 0, "exact player filter");
        var report = ItemReview.Build("Data Source="+Path.Combine(TShock.SavePath,"AntiCheatEvents.sqlite"),
            Terraria.Main.worldID,DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),default);
        Check(report.conflicts==1 && report.deliveries==1 && report.cases.Any(x=>x.source=="ShopUI" && x.reason=="conflict"),
            "separate overdelivery from confirmed ShopUI, commands and challenger");
        Terraria.Main.worldID++;
        Check(Page().GetProperty("total").GetInt32() == 0, "world boundary");
        string traceDir=Path.Combine(TShock.SavePath,ItemCoverage.DirectoryName);
        Check(!Directory.Exists(traceDir),"no opt-in, no capture");
        string marker=Path.Combine(TShock.SavePath,ItemCoverage.Marker);
        File.WriteAllText(marker,"");
        ItemBalanceMonitor.Initialize(plugin);
        var trial=Player(123);
        ItemBalanceMonitor.RecordBlockedDrop(trial,3455,1,0,"range",false,1,2,3,4,float.NaN,100,float.NaN,1,10,5,1,15);
        Slot(trial,1,9,2); Tick();
        Slot(trial,1,0,0);Slot(trial,2,9,2);Tick();
        Slot(trial,3,7,1000);Tick();
        Thread.Sleep(850);
        ItemBalanceMonitor.Dispose(plugin);
        var input=new List<JsonElement>();var outputs=new List<JsonElement>();var blocked=new List<JsonElement>();
        foreach(var file in Directory.GetFiles(traceDir,"*.jsonl.gz")){
            using var gzip=new System.IO.Compression.GZipStream(File.OpenRead(file),System.IO.Compression.CompressionMode.Decompress);
            using var reader=new StreamReader(gzip);
            while(reader.ReadLine() is string line){
                var record=JsonSerializer.Deserialize<JsonElement>(line);
                var entry=record.GetProperty("entry");
                if(record.GetProperty("stream").GetString()=="input")input.Add(entry);
                if(record.GetProperty("stream").GetString()=="finding")outputs.Add(entry);
                if(record.GetProperty("stream").GetString()=="blocked")blocked.Add(entry);
            }
        }
        Check(blocked.Single().GetProperty("fact").GetProperty("rejection").GetProperty("rangeCount").GetInt32()==1,"blocked drop preserved separately");
        Check(input.Count(x=>x.GetProperty("fact").GetProperty("kind").GetString()=="slot")==4,"normal moves in trace");
        Check(outputs.Count==1 && outputs[0].GetProperty("fact").GetProperty("unmatched").GetInt64()==1000,"record one verdict");
        Check(input.Count(x=>x.GetProperty("seq").GetInt64()==outputs[0].GetProperty("seq").GetInt64() &&
            x.GetProperty("session").GetProperty("id").GetString()==outputs[0].GetProperty("session").GetProperty("id").GetString())==1,"trace can be joined");
        Check(Page().GetProperty("total").GetInt32()==1,"only the finding enters the review DB");
        File.Delete(marker);
        ItemAudit.Start();ItemAudit.Stop();
        Check(!ItemCoverage.Enabled && Page().GetProperty("total").GetInt32()==1,"ending trial preserves findings");
        Console.WriteLine("item balance checks passed");
    }
}

namespace Rests { public class RestRequestArgs { public NameValueCollection Parameters = new(); } }
namespace Terraria
{
    public class Item { public bool consumable; public int ammo, maxStack = 9999; public int GetStoreValue() => value; public int value = 100; public int type, stack, createTile = -1, createWall = -1, playerIndexTheItemIsReservedFor; public bool IsAir => type <= 0 || stack <= 0; public byte prefix; public string Name => $"Item{type}"; public void netDefaults(int id) { type = id; } public void Prefix(int id) { prefix = (byte)id; } }
    public class Projectile { public bool active, bobber; public int owner, type; }
    public class NPC {
        public int type;
        public bool active = true;
        public (float X,float Y) Center;
        public static bool downedGolemBoss, downedMechBossAny, downedPlantBoss, downedMartians, downedMoonlord;
    }
    public class Tile { public bool Active = true; public ushort type; public bool active() => Active; }
    public class Player { public Chest bank=new(){item=new Item[40]}, bank2=new(){item=new Item[40]}, bank3=new(){item=new Item[40]}, bank4=new(){item=new Item[200]}; public int talkNPC = -1, anglerQuestsFinished; public bool discountAvailable; public (float X, float Y) Center; public int whoAmI, FishingLevel = 100; public bool active = true; public Dictionary<int, Item> Slots = new(); public FishingConditions GetFishingConditions() => new() { FinalFishingLevel = FishingLevel }; public bool HasItemInInventoryOrOpenVoidBag(int type) => Slots.Values.Any(i => i.type == type && i.stack > 0); }
    public class FishingConditions { public int FinalFishingLevel; }
    public class WorldItem : Item
    {
        public bool active = true;
        public int whoAmI;
        [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
        public void MakeInstanced(Predicate<Player> recipients, int lifetime = 0)
        {
            if (Main.netMode != 2) return;
            Main.timeItemSlotCannotBeReusedFor[whoAmI] = lifetime > 0 ? lifetime : 54000;
            foreach (var p in TShock.Players) if (p != null && p.TPlayer.active) _ = recipients(p.TPlayer);
            type = stack = 0;
        }
    }
    public class Chest { public Item[] item = []; public int maxItems => item.Length; }
    public enum PacketTypes { }
    public class MessageBuffer
    {
        public int whoAmI; public byte[] readBuffer = []; public bool ApplyPickup = true;
        public GetDataEventArgs? LastEvent;
        [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
        public void GetData(int start, int length, out int messageType)
        {
            messageType = readBuffer[start];
            LastEvent = new() { MsgID = (PacketTypes)messageType, Index = start + 1, Length = length, Msg = this };
            ServerApi.Hooks.NetGetData.Invoke(LastEvent);
            if (messageType != 151 || !ApplyPickup || LastEvent.Handled) return;
            int id = System.Buffers.Binary.BinaryPrimitives.ReadInt16LittleEndian(readBuffer.AsSpan(start + 1, 2));
            var old = Main.item[id];
            if (Main.timeItemSlotCannotBeReusedFor[id] <= 0 && old.playerIndexTheItemIsReservedFor == whoAmI)
                old.type = old.stack = 0;
        }
    }
    public class Recipe
    {
        public static int numRecipes;
        public Item createItem = new(); public RequiredItemEntry[] requiredItemQuickLookup = [];
        public readonly record struct RequiredItemEntry(int itemIdOrRecipeGroup, int stack)
        {
            public bool IsRecipeGroup => itemIdOrRecipeGroup == 10001;
            public bool Matches(int type) => IsRecipeGroup ? type is 9 or 619 : type == itemIdOrRecipeGroup;
        }
    }
    public static class Main { public static bool hardMode; public static int anglerQuest; public static int[] travelShop = [], anglerQuestItemNetIDs = [2451]; public static NPC[] npc = [new()]; public const int maxTilesX = 100, maxTilesY = 100; public static Tile?[,] tile = new Tile?[100,100]; public static int netMode = 2, worldID = 1, maxItems = 2; public static int[] timeItemSlotCannotBeReusedFor = new int[2]; public static WorldItem[] item = [new(), new()]; public static Projectile[] projectile = [new(), new()]; public static Chest[] chest = [new()]; public static Recipe[] recipe = []; }
}
namespace Terraria.GameContent
{
    public class ShopHelper {
        public class Settings { public float PriceAdjustment = 1; }
        public Settings GetShoppingSettings(Player player, NPC npc) => new();
    }
    public static class CraftingRequests
    {
        [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
        public static void HandleRequest(int who, List<Recipe.RequiredItemEntry> items, List<Chest> chests)
        {
            if (!items.All(req => chests.Sum(c => c.item.Where(i => req.Matches(i.type)).Sum(i => i.stack)) >= req.stack)) return;
            foreach (var req in items)
            {
                int remaining = req.stack;
                foreach (var item in chests.SelectMany(c => c.item).Where(i => req.Matches(i.type)))
                {
                    int take = Math.Min(remaining, item.stack); item.stack -= take; remaining -= take;
                }
            }
        }
    }
}
namespace Terraria.ID
{
    public static class ItemID
    {
        public const int Count = 10000, Heart = 58, Star = 184, CandyApple = 1734, CandyCane = 1735, SoulCake = 1867, SugarPlum = 1868, ManaCloakStar = 4143;
        public static class Sets
        {
            public static bool[] NebulaPickup = new bool[Count];
            public static int[] ExtractinatorMode = CreateExtractinatorModes();
            private static int[] CreateExtractinatorModes()
            {
                var modes = Enumerable.Repeat(-1, Count).ToArray();
                modes[424] = 0; modes[1103] = 0; modes[3347] = 1;
                modes[2339] = 2; modes[2338] = 2; modes[2337] = 2;
                modes[4354] = 3; modes[4389] = 3; modes[4377] = 3; modes[4378] = 3; modes[5127] = 3; modes[5128] = 3;
                modes[5395] = 4; modes[1124] = 5; modes[4090] = 6; modes[173] = 6;
                return modes;
            }
        }
    }
    public static class PlayerItemSlotID
    {
        public const int Count = 990, TrashItem = 499, InventoryMouseItem = 58, Bank1_0 = 99, Bank2_0 = 299, Bank3_0 = 500, Bank4_0 = 700, Loadout1_Armor_0 = 900;
        public readonly struct SlotReference(Player player, int slot) { public Item Item => player.Slots.GetValueOrDefault(slot) ?? new(); }
    }
}
namespace TerrariaApi.Server
{
    public class TerrariaPlugin { }
    public class LeaveEventArgs : EventArgs { public int Who; }
    public class GetDataEventArgs : EventArgs { public PacketTypes MsgID; public int Index, Length; public MessageBuffer Msg = new(); public bool Handled; }
    public class Hook<T> where T : EventArgs { private event Action<T>? Handlers; public void Register(TerrariaPlugin p, Action<T> handler) => Handlers += handler; public void Deregister(TerrariaPlugin p, Action<T> handler) => Handlers -= handler; public void Invoke(T e) => Handlers?.Invoke(e); }
    public static class ServerApi { public static List<PluginContainer> Plugins = new(); public record PluginContainer(TerrariaPlugin Plugin); public static class Hooks { public static Hook<EventArgs> GamePostUpdate = new(); public static Hook<LeaveEventArgs> ServerLeave = new(); public static Hook<GetDataEventArgs> NetGetData = new(); } }
}
namespace TShockAPI
{
    public class Account { public int ID; }
    public record CommandArgs(TSPlayer Player, int Type, int Stack);
    public static class Commands {
        public static Func<CommandArgs, bool> Run = Give, RunItem = Item;
        [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
        private static bool Item(CommandArgs args) => args.Player.GiveItemCheck(args.Type, "", args.Stack, 0);
        [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
        private static bool Give(CommandArgs args) => args.Player.GiveItemCheck(args.Type, "", args.Stack, 0);
    }
    public class TSPlayer {
        public int Calls;
        public Func<bool> Deliver = () => false;
        public bool GiveItemCheck(int type, string name, int stack, int prefix) { Calls++; return Deliver(); }
        public int Index, Kicks, Messages; public string Name = "测试玩家"; public bool Active = true, IsLoggedIn = true, HasSentInventory = true, IgnoreSSCPackets; public Account? Account; public Player TPlayer = new(); public Item SelectedItem = new(); public void Kick(string s) => Kicks++; public void SendMessage(string s) => Messages++; }
    public class LogBan { public string Identifier = ""; public DateTime BanDateTime, ExpirationDateTime; }
    public class LogBanManager { public Dictionary<int, LogBan> Bans = new(); }
    public class LogAccount { public int ID; public string Name = "", UUID = ""; }
    public class LogAccountManager { public List<LogAccount> GetUserAccounts() => []; }
    public static class TShock { public static string SavePath = ""; public static TSPlayer?[] Players = new TSPlayer?[2]; public static Logger Log = new(); public static LogBanManager Bans = new(); public static LogAccountManager UserAccounts = new(); }
    public class Logger { public void ConsoleInfo(string s) { } public void ConsoleError(string s) => throw new Exception(s); }
    public class GetDataHandledEventArgs : EventArgs { public TSPlayer Player = null!; public bool Handled; }
    public class Handler<T> where T : GetDataHandledEventArgs { private event EventHandler<T>? Handlers; public void Register(EventHandler<T> handler) => Handlers += handler; public void UnRegister(EventHandler<T> handler) => Handlers -= handler; public void Invoke(T e) => Handlers?.Invoke(null, e); }
    public static class GetDataHandlers
    {
        public class PlayerSlotEventArgs : GetDataHandledEventArgs { public short Slot, Type, Stack; public byte Prefix, PlayerId; }
        public class NewProjectileEventArgs : GetDataHandledEventArgs { public short Identity, Type; public byte Owner; public int Index, Generation; public float[] Ai = []; }
        public class ChestItemEventArgs : GetDataHandledEventArgs { public short ID, Type, Stacks; public byte Slot, Prefix; }
        public class ItemDropEventArgs : GetDataHandledEventArgs { public (float X,float Y) Position; public short ID, Type, Stacks; public byte Prefix; }
        public class PlaceItemFrameEventArgs : GetDataHandledEventArgs { public short ItemID, Stack, X, Y; public byte Prefix; }
        public class DisplayDollItemSyncEventArgs : GetDataHandledEventArgs { public Item OldItem = new(), NewItem = new(); }
        public enum EditAction { KillTile, PlaceTile, ReplaceTile, PlaceWall, ReplaceWall }
        public class TileEditEventArgs : GetDataHandledEventArgs { public EditAction Action; public int X, Y, EditData; }
        public static Handler<PlayerSlotEventArgs> PlayerSlot = new(); public static Handler<NewProjectileEventArgs> NewProjectile = new(); public static Handler<ChestItemEventArgs> ChestItemChange = new();
        public static Handler<ItemDropEventArgs> ItemDrop = new(); public static Handler<PlaceItemFrameEventArgs> PlaceItemFrame = new();
        public static Handler<DisplayDollItemSyncEventArgs> DisplayDollItemSync = new(); public static Handler<TileEditEventArgs> TileEdit = new();
    }
}
namespace TShockAPI.Hooks
{
    public class PlayerPostLoginEventArgs { public TSPlayer Player = null!; }
    public class PlayerLogoutEventArgs { public TSPlayer Player = null!; }
    public static class PlayerHooks { public static event Action<PlayerPostLoginEventArgs>? PlayerPostLogin; public static event Action<PlayerLogoutEventArgs>? PlayerLogout; public static void Login(TSPlayer p) => PlayerPostLogin?.Invoke(new() { Player = p }); public static void Logout(TSPlayer p) => PlayerLogout?.Invoke(new() { Player = p }); }
}
namespace TShockData
{
}

namespace TsWebShopUI { public sealed class ShopUIPlugin : TerrariaPlugin { } }

namespace Challenger { public sealed class Challenger : TerrariaPlugin { } }
