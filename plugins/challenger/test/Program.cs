using Challenger;
using Challenger.BossAI;
using Challenger.BossAI.BossMods;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Terraria.ID;
using Game = Challenger.Challenger;
using Bridge = TsWeb.Balance.ChallengerBalanceBridge;

int checks = 0;
void Check(bool ok, string name)
{
    if (!ok) throw new Exception(name);
    checks++;
}
void Reject<T>(Action fn, string name) where T : Exception
{
    try { fn(); }
    catch (T) { checks++; return; }
    throw new Exception(name);
}

var file = Path.Combine(Path.GetTempPath(), "challenge-" + Guid.NewGuid().ToString("N") + ".json");
try
{
    Check(Game.ScaleNewLife(1,100,.1f)==(1,10),"positive life stays alive");
    Check(Game.ScaleNewLife(0,100,2f)==(0,200),"do not revive dead NPC");
    Check(Game.ScaleNewLife(30,100,1.5f)==(45,150),"preserve damage");
    foreach (string sample in args)
    {
        // Read only. Save/reload a copy to also check the real migration path.
        var sampleConfig = new SettingsStore(sample);
        var roundTrip = SettingsStore.Export(sampleConfig.Reload());
        var copy = new SettingsStore(file);
        File.Copy(sample,file,true);
        copy.Reload();
        copy.Save(roundTrip.ToString(),copy.Revision);
        Check(JToken.DeepEquals(roundTrip, SettingsStore.Export(copy.Reload())), "migration round trip " + Path.GetFileName(sample));
        File.Delete(file);
        File.Delete(file+".bak");
    }
    var store = new SettingsStore(file);
    var defaults = SettingsStore.Export(store.Reload());
    var fields = JArray.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "../../../../fields.json")));
    Check(fields.Count == 210 && defaults.Count == fields.Count && JObject.FromObject(new Config()).Count == fields.Count, "field coverage");
    foreach (var f in fields)
    {
        string id = (string)f["id"]!;
        var value = defaults[id]!;
        if (value is JArray) Check(JToken.DeepEquals(value,f["default"]),id);
        else if (value.Type == JTokenType.Boolean) Check((bool)value == (bool)f["default"]!,id);
        else Check(Math.Abs((double)value - (double)f["default"]!) < 0.00001,id);
        var bad = (JObject)defaults.DeepClone();
        bad[id] = JValue.CreateNull();
        Reject<JsonException>(() => SettingsStore.Validate(bad),id);
        if ((string?)f["kind"] == "list")
        {
            int max = (string?)f["domain"] switch { "tile" => TileID.Count, "item" => ItemID.Count, _ => BuffID.Count };
            Check((int)f["max"]! == max - 1,id);
            bad[id] = new JArray(max);
            Reject<JsonException>(()=>SettingsStore.Validate(bad),id);
        }
        if ((int?)f["max"] == 1135) Check((int)f["max"]! == ProjectileID.Count - 1,id);
    }
    var roster = new Dictionary<string,int[]>
    {
        ["ModSlime"] = [50], ["ModEye"] = [4], ["ModEater"] = [13,14,15], ["ModSkeleton"] = [35,36],
        ["ModTwins"] = [125,126], ["ModDestroyer"] = [134,139], ["ModPrime"] = [127,128,129,130,131]
    };
    var legacyJson = JObject.FromObject(new Config { enableBossAI = true });
    foreach (var field in fields.Where(f => ((string)f["key"]!).Contains('·') && (string?)f["section"] != "魔改"))
        legacyJson.Remove((string)field["key"]!);
    File.WriteAllText(file,legacyJson.ToString());
    var previous = store.Reload();
    Check(legacyJson.Count == 194 && previous.GelChance == 100 && previous.GelCooldown == 0 &&
        previous.BeeChance == 70 && previous.HiveChance == 30 && previous.MeteorMana == 5 &&
        previous.JungleChance == 15 && previous.SpiderCooldown == 60 && previous.TikiSpores,"1.4 defaults");
    foreach (var entry in fields.Where(f => (string?)f["section"] == "魔改"))
    {
        var bad = (JObject)defaults.DeepClone();
        bad[(string)entry["id"]!] = (string?)entry["kind"] == "switch" ? new JValue(1) : new JValue((double)entry["max"]! + 1);
        Reject<JsonException>(()=>SettingsStore.Validate(bad),"bad boss value " + entry["id"]);
        legacyJson.Remove((string)entry["key"]!);
    }
    File.WriteAllText(file,legacyJson.ToString());
    var upgraded = store.Reload();
    Check(legacyJson.Count == 149 && upgraded.enableBossAI && !upgraded.BossModEnabled && upgraded.ModPrime,"1.3 migration");
    var configured = SettingsStore.Export(upgraded);
    configured["BossModEnabled"] = true;
    configured["TwinRecovery"] = .48;
    store.Save(configured.ToString(),store.Revision);
    Check(store.Reload().BossModEnabled && store.Current.TwinRecovery == .48f,"boss persistence");
    var legacy = new Config { enableBossAI = true };
    Check(BossAIModded.LegacyAllowed(legacy,13) && !BossAIModded.Handles(legacy,13),"legacy upgrade");
    foreach (var (key,types) in roster)
    {
        var snapshot = (JObject)defaults.DeepClone();
        snapshot["enableBossAI"] = snapshot["BossModEnabled"] = true;
        var on = SettingsStore.Validate(snapshot);
        snapshot[key] = false;
        var off = SettingsStore.Validate(snapshot);
        Check(BossAIModded.LegacyAllowed(on,266),"brain still enhanced");
        foreach (int type in types)
        {
            Check(BossAIModded.Handles(on,type) && !BossAIModded.LegacyAllowed(on,type),"single owner " + type);
            Check(!BossAIModded.Handles(off,type) && !BossAIModded.LegacyAllowed(off,type),"individual off " + type);
        }
        on.enableChallenge = false;
        Check(!BossAIModded.Handles(on,types[0]),"challenge master " + key);
    }
    Check(TwinsEternity.HealTarget(10000,.6f)==6000 && TwinsEternity.HealTarget(333,.5f)==167,"twin rounding");
    Check(ProbeEternity.ScaleLife(51,100,200)==102,"probe life ratio");
    var equipment = (JObject)defaults.DeepClone();
    equipment["GelCooldown"] = 120;
    equipment["TikiSpores"] = false;
    equipment["MeteorMana"] = 0;
    store.Save(equipment.ToString(),store.Revision);
    var loaded = store.Reload();
    Check(!loaded.TikiSpores && loaded.MeteorMana == 0 && loaded.GelCooldown == 120 && loaded.TikiHealAmount == 15,"independent effects");
    var first = store.Revision;
    var edit = (JObject)defaults.DeepClone();
    edit["enableChallenge"] = false;
    store.Save(edit.ToString(),first);
    Check(!store.Reload().enableChallenge && File.Exists(file+".bak"),"write, read and backup");
    Reject<SettingsConflict>(()=>store.Save(defaults.ToString(),first),"concurrent edit");
    var old = new JObject { ["幽灵套加多少生命和魔力上限"] = 120, ["自定义字段"] = "保留" };
    File.WriteAllText(file,old.ToString());
    Reject<SettingsConflict>(()=>store.Save(defaults.ToString(),store.Revision),"external edit");
    Check(store.Reload().SpectreArmorEffect == 120 && store.Current.ArmorHealCap == 30,"legacy migration");
    store.Save(defaults.ToString(),store.Revision);
    Check((string?)JObject.Parse(File.ReadAllText(file))["自定义字段"] == "保留","preserve unknown keys");
    foreach (var (id,v) in new (string,JToken)[] {
        ("GelChance",101), ("SpiderCooldown",0), ("HiveChance",0), ("JungleChance",0), ("BeeChance",0), ("GelCooldown",-1), ("EyeRageWays", 7), ("TwinWave", 89), ("SlimeRain", 0), ("PrimeWaves", 4), ("RefillTime", 0), ("FossilArmorTime", 0.5), ("ArmorHealCap", 101), ("WormScarfImmuneList_2", 999),
        ("RoyalGelList", new JArray(1,1)), ("RefillArrow",new JArray(-1)), ("JungleArmorEffect_3",800),
        ("enableBossAI", "true"), ("RoyalGel_rand",101), ("lifeXnum",double.NaN) })
    {
        var bad = (JObject)defaults.DeepClone();
        bad[id] = v;
        Reject<JsonException>(()=>SettingsStore.Validate(bad),id);
    }
    Reject<JsonException>(()=>store.Save("{\"k\":2,\"k\":1}",store.Revision),"duplicate properties");
    File.WriteAllText(file,"{");
    Reject<JsonException>(()=>store.Reload(),"damaged file");
    Check(File.ReadAllText(file)=="{" && store.Current.enableChallenge,"invalid file preserved");
    Check(Game.RefillTarget(400,9999,99)==400 && Game.RefillTarget(0,9999,99)==0,"preserve larger and empty");
    Check(Game.RefillTarget(4,20,99)==20 && Game.RefillTarget(1,999,99)==99,"clamp and refill");
    var visited = new HashSet<(int,int)>();
    int count = MiningWave.Visit(0,0,64,(x,y)=>{Check(visited.Add((x,y)),"duplicate tile");return x<=0;});
    Check(count==64 && !visited.Contains((0,0)) && visited.All(x=>x.Item1<=1),"capped and does not cross barrier");
    Check(MiningWave.Visit(0,0,64,(_,_)=>false)==0,"failed kills give no count");
    Check(Game.ManaGain(0,20,5)==5 && Game.ManaGain(19,20,5)==1 && Game.ManaGain(99,20,5)==0,"mana gain");
    var state = new ArmorSurvivalState(0);
    state.SetArmor(3,0,5000);
    Check(!state.TryConsumeHeal(4999,5000),"heal cooldown");
    Check(!state.RegisterHit(0,3) && !state.RegisterHit(100,3) && state.Hits==1,"no hit burst");
    var owner = new object();
    using var provider = Bridge.Register(owner);
    Check(!provider.Connected && provider.Drops(null!, Bridge.Bonus) == null, "works without anti-cheat");
    int events = 0;
    using (Bridge.Listen((instance, _, source, slot, type) => {
        Check(instance == owner && source == Bridge.Royal && slot == 7 && type == 75, "royal gel receipt");
        events++;
        return null;
    }))
    {
        Check(provider.Connected, "consumer loaded later");
        provider.Spawned(Bridge.Royal, 7, 75);
    }
    Check(events == 1 && !provider.Connected, "listener removed");
    Func<object,TShockAPI.TSPlayer?,string,int,int,Action?> same = (_,_,_,_,_) => null;
    var firstSubscription = Bridge.Listen(same);
    using (Bridge.Listen(same))
    {
        firstSubscription.Dispose();
        Check(provider.Connected, "same delegate registered twice has independent leases");
    }
    Check(!provider.Connected, "latest lease detaches");
    using (Bridge.Listen((_,_,_,_,_) => () => throw new InvalidOperationException("observer failure")))
    {
        using var scope = provider.Drops(null!, Bridge.Mining);
        Check(scope != null, "failing observer is isolated");
    }
    Console.WriteLine($"PASS {checks} assertions including all {fields.Count} settings");
}
finally
{
    File.Delete(file);
    File.Delete(file+".bak");
}
