using System.Collections;
using System.Diagnostics;
using System.Reflection;
using TShockData;
using TShockAPI;
using Terraria.GameContent.NetModules;
using TerrariaApi.Server;

class Program
{
    // 独立保存审计所得协议 ID，避免从实现生成预期值而掩盖白名单遗漏。
    static readonly HashSet<byte> Legal = new(new byte[] {
        0,4,5,7,10,12,13,14,15,17,20,21,22,24,27,29,30,32,35,39,41,44,
        45,46,50,55,56,57,59,64,65,67,68,69,70,72,74,75,76,78,79,80,81
    });
    static void Check(bool value, string message) { if (!value) throw new Exception(message); }
    static void Expect(ParticleRequestPolicy policy, int player, byte type, ParticleRequestDecision expected) =>
        Check(policy.Check(player, type) == expected, $"player {player}, type {type}: expected {expected}");
    static void Fill(ParticleRequestPolicy policy, int player, byte type)
    {
        for (int i = 0; i < 500; i++) Expect(policy, player, type, ParticleRequestDecision.Allow);
        Expect(policy, player, type, ParticleRequestDecision.RateLimited);
    }
    static void Main()
    {
        var clock = new TestClock();
        var policy = new ParticleRequestPolicy(clock);
        Check(Legal.Count == 43, "audited whitelist has 43 entries");
        for (int type = 0; type < 256; type++)
            Expect(policy, 0, (byte)type, Legal.Contains((byte)type) ? ParticleRequestDecision.Allow : ParticleRequestDecision.Illegal);
        policy.Clear();
        foreach (byte type in Legal) Fill(policy, 1, type);
        Fill(policy, 2, 5); // 玩家间独立；上面的循环同时验证所有类型间独立。
        clock.Timestamp = 999;
        for (int i = 0; i < 10000; i++) Expect(policy, 1, 5, ParticleRequestDecision.RateLimited);
        var state = (IDictionary)typeof(ParticleRequestPolicy).GetField("_accepted", BindingFlags.NonPublic | BindingFlags.Instance)!.GetValue(policy)!;
        Check(state.Values.Cast<Queue<long>>().All(queue => queue.Count <= 500), "flood storage stays bounded");
        clock.Timestamp = 1000;
        Fill(policy, 1, 5); // 恰好一秒恢复；999ms 的丢弃请求不延长封锁。
        policy.Clear();
        clock.Timestamp = 0;
        for (int i = 0; i < 250; i++) Expect(policy, 1, 5, ParticleRequestDecision.Allow);
        clock.Timestamp = 500;
        for (int i = 0; i < 250; i++) Expect(policy, 1, 5, ParticleRequestDecision.Allow);
        clock.Timestamp = 1000;
        for (int i = 0; i < 250; i++) Expect(policy, 1, 5, ParticleRequestDecision.Allow);
        Expect(policy, 1, 5, ParticleRequestDecision.RateLimited); // 只过期前半段，不能按整秒清零。
        clock.Timestamp = 1500;
        Expect(policy, 1, 5, ParticleRequestDecision.Allow);
        policy.Clear();
        clock.Timestamp = 0;
        int admitted = 0;
        for (int i = 0; i < 3000; i++)
        {
            clock.Timestamp = i;
            if (policy.Check(1, 5) == ParticleRequestDecision.Allow) admitted++;
        }
        Check(admitted == 1500, "sustained 1000/s flood still admits 500/s without starvation");
        policy.Clear();
        Fill(policy, 1, 5); Fill(policy, 2, 5);
        policy.ClearPlayer(1);
        Fill(policy, 1, 5);
        Expect(policy, 2, 5, ParticleRequestDecision.RateLimited);
        policy.Clear();
        int concurrent = 0;
        Parallel.For(0, 10000, _ => { if (policy.Check(1, 5) == ParticleRequestDecision.Allow) Interlocked.Increment(ref concurrent); });
        Check(concurrent == 500, "concurrent packets share the same limit");
        CheckSources();
        CheckAccessorySources();
        CheckLoadoutPolicy();
        CheckFrequencyPolicy();
        CheckFlintPolicy();
        CheckHook();
        CheckPeReforgeHook();
        CheckSilentPlatforms();
        CheckFrequencyHook();
        CheckFlintHook();
        CheckNewSourceHook();
        CheckRainbowBoulderHook();
        CheckRainbowBoulderConfig();
        CheckRainbowBoulderCommand();
        Console.WriteLine("particle guard checks passed");
    }

    static void CheckSources()
    {
        var player = new Terraria.Player();
        foreach (var (type, item) in new (byte, int)[] { (0,671),(10,273),(12,675),(13,368),(15,757),(41,5462),(57,1295),(59,1444),(68,1513),(72,3315),(20,3258),(21,5129),(30,5382),(55,3351) })
        {
            Check(!ParticleSourcePolicy.Allows(player, type), "empty hand denied");
            player.inventory[0] = new() { type = item, stack = 1 };
            Check(ParticleSourcePolicy.Allows(player, type), "matching weapon accepted");
            player.selectedItem = 1;
            Check(!ParticleSourcePolicy.Allows(player, type), "switched weapon denied immediately");
            player.inventory[58] = player.inventory[0];
            Check(!ParticleSourcePolicy.Allows(player, type), "unselected mouse slot cannot grant permission");
            player.selectedItem = 58;
            Check(ParticleSourcePolicy.Allows(player, type), "selected mouse slot accepted");
            player.inventory[58].stack = 0;
            Check(!ParticleSourcePolicy.Allows(player, type), "zero stack denied");
            player.selectedItem = -1;
            Check(!ParticleSourcePolicy.Allows(player, type), "invalid selection denied safely");
            player.selectedItem = 0;
        }
        player = new();
        player.armor[1] = new() { type = 1004, stack = 1 };
        player.armor[2] = new() { type = 1005, stack = 1 };
        foreach (int head in new[] { 1001,1002,1003,5524 })
        {
            player.armor[0] = new() { type = head, stack = 1 };
            Check(ParticleSourcePolicy.Allows(player, 17), "all four functional leaf crystal sets accepted without weapon");
        }
        player.armor[1].stack = 0;
        Check(!ParticleSourcePolicy.Allows(player, 17), "incomplete armor denied");
        player.armor[1].stack = 1;
        player.armor[0].type = 1;
        Check(!ParticleSourcePolicy.Allows(player, 17), "wrong helmet denied");
        player = new();
        for (int slot = 0; slot < 3; slot++) player.armor[slot + 10] = new() { type = 1003 + slot, stack = 1 };
        Check(!ParticleSourcePolicy.Allows(player, 17), "vanity set ignored");
        player.SharedArmor[0] = new() { type = 1001, stack = 1 };
        player.SharedArmor[1] = new() { type = 1004, stack = 1 };
        player.SharedArmor[2] = new() { type = 1005, stack = 1 };
        Check(ParticleSourcePolicy.Allows(player, 17), "effective shared loadout armor used");
        player.armor[13] = new() { type = 6170, stack = 1 };
        Check(!ParticleSourcePolicy.Allows(player, 10), "vanity accessory ignored");
        player.armor[8] = new() { type = 6170, stack = 1 };
        Check(!ParticleSourcePolicy.Allows(player, 10), "locked accessory slot ignored");
        player.UsableSlots.Add(8);
        Check(ParticleSourcePolicy.Allows(player, 10), "unlocked functional accessory accepted");
        player.armor[8].expertOnly = true;
        Check(!ParticleSourcePolicy.Allows(player, 10), "inactive expert accessory ignored");
        Terraria.Main.expertMode = true;
        Check(ParticleSourcePolicy.Allows(player, 10), "active expert accessory accepted");
        Terraria.Main.expertMode = false;
        player.armor[8] = new();
        player.SharedArmor[3] = new() { type = 6170, stack = 1 };
        Check(ParticleSourcePolicy.Allows(player, 10), "effective shared accessory used");
        player.inventory[0] = new() { type = 1, stack = 1, voiceSlot = 12 };
        Check(ParticleSourcePolicy.Allows(player, 46, 12), "current voice item and sound ID match");
        Check(!ParticleSourcePolicy.Allows(player, 46, 11), "wrong sound ID denied");
        Check(!ParticleSourcePolicy.Allows(player, 46, 0), "zero sound ID denied");
        player.inventory[0].voiceSlot = 0;
        Check(!ParticleSourcePolicy.Allows(player, 46, 0), "item without voice denied");
        player.inventory[0].voiceSlot = 12; player.inventory[0].stack = 0;
        Check(!ParticleSourcePolicy.Allows(player, 46, 12), "empty voice item denied");
        foreach (byte type in Legal.Except(new byte[] { 0,7,10,12,13,15,17,20,21,22,27,30,35,41,46,55,57,59,68,69,70,72,74,75,76,78,79,80,81 }))
            Check(ParticleSourcePolicy.Allows(null, type), "remaining legal types have no added source requirement");
        foreach (byte type in new byte[] { 0,7,10,12,13,15,17,20,21,22,30,35,41,46,55,57,59,68,69,70,72,74,75,76,78,79,80,81 })
            Check(!ParticleSourcePolicy.Allows(null, type), "missing player denies source restricted types");
    }

    static readonly (byte Type, int Item)[] AccessorySources = {
        (70,6166), (76,6181), (78,6180), (69,6167), (79,6167), (74,6178), (80,6178), (75,6179), (81,6179), (35,5465)
    };
    static void Equip(Terraria.Player player, byte type)
    {
        int item = AccessorySources.FirstOrDefault(source => source.Type == type).Item;
        if (item != 0) player.armor[3] = new() { type = item, stack = 1 };
        if (type == 41) player.inventory[0] = new() { type = 5462, stack = 1 };
    }
    static void CheckAccessorySources()
    {
        foreach (var (type, item) in AccessorySources)
        {
            var player = new Terraria.Player();
            player.inventory[0] = new() { type = item, stack = 1 };
            player.armor[13] = new() { type = item, stack = 1 };
            Check(!ParticleSourcePolicy.Allows(player, type), "backpack and vanity do not grant accessory effect " + type);
            player.armor[8] = new() { type = item, stack = 1 };
            Check(!ParticleSourcePolicy.Allows(player, type), "locked slot does not grant accessory effect " + type);
            player.UsableSlots.Add(8);
            Check(ParticleSourcePolicy.Allows(player, type), "unlocked matching functional accessory accepted " + type);
            player.armor[8].expertOnly = true;
            Check(!ParticleSourcePolicy.Allows(player, type), "inactive expert accessory denied " + type);
            Terraria.Main.expertMode = true;
            Check(ParticleSourcePolicy.Allows(player, type), "expert accessory effective in expert world " + type);
            Terraria.Main.expertMode = false; player.armor[8] = new();
            player.SharedArmor[3] = new() { type = item, stack = 1 };
            Check(ParticleSourcePolicy.Allows(player, type), "shared effective accessory accepted " + type);
            player.SharedArmor[3].stack = 0;
            Check(!ParticleSourcePolicy.Allows(player, type), "empty accessory does not count " + type);
            player.SharedArmor[3] = new() { type = item + 1, stack = 1 };
            Check(!ParticleSourcePolicy.Allows(player, type), "different accessory does not authorize this type " + type);
        }
        var stardust = new Terraria.Player();
        for (int slot = 0; slot < 3; slot++) stardust.armor[slot + 10] = new() { type = 3381 + slot, stack = 1 };
        Check(!ParticleSourcePolicy.Allows(stardust, 7), "vanity stardust set denied");
        for (int slot = 0; slot < 3; slot++) stardust.SharedArmor[slot] = new() { type = 3381 + slot, stack = 1 };
        Check(ParticleSourcePolicy.Allows(stardust, 7), "shared functional stardust set accepted");
        for (int slot = 0; slot < 3; slot++)
        {
            stardust.SharedArmor[slot].stack = 0;
            Check(!ParticleSourcePolicy.Allows(stardust, 7), "each stardust set piece required " + slot);
            stardust.SharedArmor[slot].stack = 1;
        }
        Check(!ParticleSourcePolicy.Allows(stardust, 22), "vampire effect denied in normal world");
        Terraria.Main.vampireSeed = true;
        Check(ParticleSourcePolicy.Allows(stardust, 22), "vampire effect accepted in vampire world");
        Terraria.Main.vampireSeed = false;
    }

    static void CheckLoadoutPolicy()
    {
        var clock = new TestClock();
        var policy = new ParticleLoadoutPolicy(clock);
        Check(!policy.Consume(1, 0), "no initial loadout credit");
        policy.Record(1, 1);
        Check(!policy.Consume(1, 0) && !policy.Consume(2, 1), "credit isolated by player and loadout");
        Check(policy.Consume(1, 1) && !policy.Consume(1, 1), "one effect per real change");
        policy.Record(1, 0); policy.Record(1, 2);
        Check(policy.Consume(1, 2) && policy.Consume(1, 0), "rapid changes retain independent credits");
        policy.Record(1, 1); clock.Timestamp = 1999;
        Check(policy.Consume(1, 1), "valid within two seconds");
        clock.Timestamp = 0; policy.Record(1, 1); clock.Timestamp = 2000;
        Check(!policy.Consume(1, 1), "expired at two seconds");
        for (int i = 0; i < 10000; i++) policy.Record(1, 1);
        int accepted = 0; while (policy.Consume(1, 1)) accepted++;
        Check(accepted == 500, "loadout credit storage bounded under switch flood");
        policy.Record(1, 1); policy.Record(2, 1); policy.ClearPlayer(1);
        Check(!policy.Consume(1, 1) && policy.Consume(2, 1), "leave clears own credits");
        policy.Record(1, 1); policy.Clear(); Check(!policy.Consume(1, 1), "dispose clears credits");
    }

    static readonly (byte[] Types, int Limit, int WindowMs)[] FrequencyGroups = {
        (new byte[] { 69,74,75 }, 10, 10000), (new byte[] { 70,76,78 }, 3, 1000), (new byte[] { 79,80,81 }, 10, 10000),
        (new byte[] { 35 }, 3, 1000)
    };
    static void FrequencyBurst(ParticleFrequencyPolicy policy, byte[] types, int count, int player = 1)
    {
        for (int i = 0; i < count; i++)
            Check(policy.Check(player, types[i % types.Length], out var violation) && violation == null, "requests within budget allowed");
    }
    static void CheckFrequencyPolicy()
    {
        foreach (var (types, limit, windowMs) in FrequencyGroups)
        {
            foreach (byte type in types)
            {
                var clock = new TestClock(); var policy = new ParticleFrequencyPolicy(clock);
                for (int i = 0; i < limit; i++)
                {
                    clock.Timestamp = i * 2; // Reproduce a 500 packets/second stream.
                    Check(policy.Check(1, type, out var v) && v == null, "within rolling budget allowed");
                }
                clock.Timestamp = limit * 2;
                Check(!policy.Check(1, type, out var violation) && violation is { Player: 1 } && violation.Value.Count == limit + 1,
                    "each tracked type kicks on first excess packet without waiting for a window");
                Check(!policy.Check(1, type, out var repeat) && repeat == null, "penalty emitted once");
                Check(!policy.Check(1, 5, out _), "all subsequent whitelist traffic blocked");
                policy.ClearPlayer(1); Check(policy.Check(1, type, out _), "reconnect clears penalty");

                policy.Clear(); clock.Timestamp = 0; FrequencyBurst(policy, new[] { type }, limit);
                clock.Timestamp = windowMs; FrequencyBurst(policy, new[] { type }, limit);
                clock.Timestamp = windowMs * 2; FrequencyBurst(policy, new[] { type }, limit);
            }
            var independent = new ParticleFrequencyPolicy(new TestClock());
            foreach (byte type in types) FrequencyBurst(independent, new[] { type }, limit);
            Check(!independent.Check(1, types[^1], out var mixed) && mixed?.Type == types[^1], "types keep independent budgets and identify offending type");
        }
        {
            var clock = new TestClock(); var policy = new ParticleFrequencyPolicy(clock);
            Check(policy.Check(1, 69, out _), "first request");
            clock.Timestamp = 9999; FrequencyBurst(policy, new byte[] { 69 }, 9);
            clock.Timestamp = 10000;
            Check(policy.Check(1, 69, out _), "only the exactly ten-second-old request expires");
            Check(!policy.Check(1, 69, out _), "rolling budget cannot reset at fixed-window boundary");
            policy.Clear(); clock.Timestamp = 0; FrequencyBurst(policy, new byte[] { 69 }, 10);
            clock.Timestamp = 9999; Check(!policy.Check(1, 69, out _), "requests younger than ten seconds still count");
            policy.Clear(); clock.Timestamp = 1234; FrequencyBurst(policy, new byte[] { 69 }, 10);
            clock.Timestamp = 1000000; FrequencyBurst(policy, new byte[] { 69 }, 10);
            Check(!policy.Check(1, 69, out _), "long pause expires old requests and starts fresh budget");
        }
        {
            var clock = new TestClock(); var policy = new ParticleFrequencyPolicy(clock);
            foreach (var (types, limit, windowMs) in FrequencyGroups)
                foreach (byte type in types)
                    foreach (int player in new[] { 1, 2 }) FrequencyBurst(policy, new[] { type }, limit, player);
            Check(!policy.Check(1, 69, out _), "player one exceeds own budget");
            Check(!policy.Check(2, 70, out var other) && other?.Group == ParticleFrequencyGroup.HarpyCharm,
                "players and groups keep independent budgets and penalties");
            policy.Clear(); Check(policy.Check(1, 69, out _), "clear removes blocked state");
        }
        {
            var clock = new TestClock(); var policy = new ParticleFrequencyPolicy(clock);
            var violations = new System.Collections.Concurrent.ConcurrentBag<ParticleFrequencyViolation>();
            int allowed = 0;
            Parallel.For(0, 10000, _ => {
                if (policy.Check(1, 69, out var v)) System.Threading.Interlocked.Increment(ref allowed);
                if (v is { } violation) violations.Add(violation);
            });
            Check(allowed == 10 && violations.Count == 1 && violations.Single().Count == 11,
                "concurrent flood admits only budget and emits exactly one immediate penalty");
        }
        {
            var policy = new ParticleFrequencyPolicy(new TestClock());
            var tracked = FrequencyGroups.SelectMany(group => group.Types).Concat(new byte[] { 7,41,50 }).ToHashSet();
            foreach (byte type in Legal.Where(type => !tracked.Contains(type))) FrequencyBurst(policy, new[] { type }, 1000);
        }
        {
            var clock = new TestClock(); var policy = new ParticleFrequencyPolicy(clock);
            FrequencyBurst(policy, new byte[] { 7 }, 30);
            for (int i = 0; i < 10000; i++) Check(!policy.Check(1, 7, out var v) && v == null, "stardust excess silently discarded without penalty");
            Check(policy.Check(1, 5, out _), "stardust never blocks other traffic");
            clock.Timestamp = 1000; FrequencyBurst(policy, new byte[] { 7 }, 30);
            policy.Clear(); clock.Timestamp = 0;
            FrequencyBurst(policy, new byte[] { 50 }, 25);
            for (int i = 26; i <= 100; i++) Check(!policy.Check(1, 50, out var v) && v == null, "boulder soft-dropped raw requests still consume hard budget");
            Check(!policy.Check(1, 50, out var violation) && violation?.Count == 101, "boulder kicks at 101st raw request");
            policy.Clear(); clock.Timestamp = 0; FrequencyBurst(policy, new byte[] { 50 }, 25);
            clock.Timestamp = 999; Check(!policy.Check(1, 50, out _), "boulder remains limited before one second");
            clock.Timestamp = 1000; FrequencyBurst(policy, new byte[] { 50 }, 25);
            Check(!policy.Check(1, 50, out _), "soft-dropped requests do not consume next forwarding quota");
            clock.Timestamp = 1999; Check(!policy.Check(1, 50, out _), "forwarded requests remain until their own timestamp expires");
            clock.Timestamp = 2000; Check(policy.Check(1, 50, out _), "forwarding budget recovers exactly after a second");
            policy.Clear(); int admitted = 0;
            for (int i = 0; i < 200; i++)
            {
                clock.Timestamp = i * 20;
                if (policy.Check(1, 50, out var v)) admitted++;
                Check(v == null, "sustained fifty/s boulder traffic does not trigger hundred/s penalty");
            }
            Check(admitted == 100, "sustained fifty/s boulder traffic continues admitting twenty-five/s without starvation");
            policy.Clear();
            int concurrentAllowed = 0; var concurrentViolations = new System.Collections.Concurrent.ConcurrentBag<ParticleFrequencyViolation>();
            Parallel.For(0, 1000, _ => {
                if (policy.Check(1, 50, out var v)) Interlocked.Increment(ref concurrentAllowed);
                if (v is { } violation) concurrentViolations.Add(violation);
            });
            Check(concurrentAllowed == 25 && concurrentViolations.Count == 1 && concurrentViolations.Single().Count == 101,
                "concurrent boulder flood shares forwarding quota and raw kick budget");
        }
    }

    static void CheckFlintPolicy()
    {
        var clock = new TestClock(); var policy = new ParticleFrequencyPolicy(clock);
        FrequencyBurst(policy, new byte[] { 41 }, 10);
        clock.Timestamp = 9999;
        for (int i = 0; i < 10000; i++)
            Check(!policy.Check(1, 41, out var v) && v == null, "flint excess silently discarded without penalty");
        Check(policy.Check(1, 5, out _), "flint excess does not block other particle types");
        Check(policy.Check(2, 41, out _), "flint quota isolated by player");
        var queues = (IDictionary)typeof(ParticleFrequencyPolicy).GetField("_requests", BindingFlags.NonPublic | BindingFlags.Instance)!.GetValue(policy)!;
        Check(queues.Values.Cast<Queue<long>>().All(q => q.Count <= 10), "flint flood storage bounded");
        clock.Timestamp = 10000;
        FrequencyBurst(policy, new byte[] { 41 }, 10);
        Check(!policy.Check(1, 41, out var again) && again == null, "dropped flint requests do not extend window");
        policy.ClearPlayer(1); Check(policy.Check(1, 41, out _), "reconnect clears flint quota");
        policy.Clear(); clock.Timestamp = 0;
        int allowed = 0, violations = 0;
        Parallel.For(0, 10000, _ => {
            if (policy.Check(1, 41, out var v)) Interlocked.Increment(ref allowed);
            if (v != null) Interlocked.Increment(ref violations);
        });
        Check(allowed == 10 && violations == 0, "concurrent flint flood only admits quota without penalty");
        Check(policy.Check(1, 5, out _), "concurrent flint flood never blocks player");
        policy.Clear(); clock.Timestamp = 0;
        allowed = 0;
        for (int i = 0; i < 40; i++) {
            clock.Timestamp = i * 800;
            if (policy.Check(1, 41, out var v)) allowed++;
            Check(v == null, "repeated legal flint release never emits a kick violation");
        }
        Check(allowed > 20 && allowed < 40, "sustained flint traffic recovers quota and retains limiting");
    }

    static void CheckFlintHook()
    {
        var field = typeof(ParticleGuard).GetField("FrequencyPolicy", BindingFlags.Static | BindingFlags.NonPublic)!;
        var original = field.GetValue(null); var clock = new TestClock();
        field.SetValue(null, new ParticleFrequencyPolicy(clock));
        var plugin = new TerrariaPlugin(); ParticleGuard.Initialize(plugin);
        try {
            ParticleGuard.BlacklistKickEnabled = true; ParticleGuard.WhitelistReviewEnabled = true;
            foreach (int held in new[] { 5462, 5495, 0 }) {
                ServerApi.Hooks.ServerJoin.Fire(new() { Who = 1 }); clock.Timestamp = 0;
                TShock.Players[1] = new TSPlayer { Account = new() { ID = 42 } }; Platform(9);
                TShock.Players[1]!.TPlayer.inventory[0] = new() { type = held, stack = held == 0 ? 0 : 1 };
                TShock.Log.Messages.Clear(); AntiCheatLog.Entries.Clear();
                for (int i = 0; i < 10; i++) Check(Send(41) == (held == 5462), "only actual Flint authorizes particle 41");
                for (int i = 0; i < 1000; i++) Check(!Send(41), "flint excess is not forwarded");
                Check(TShock.Players[1]!.Kicks == 0 && AntiCheatLog.Entries.Count == 0 && TShock.Log.Messages.Count == 0,
                    "flint excess with correct, wrong or absent weapon never kicks or logs a violation");
                Check(Send(5), "flint excess leaves unrelated particles available");
                clock.Timestamp = 10000;
                Check(Send(41) == (held == 5462), "flint hook recovers after window without extending on drops");
                Check(!Send(1) && TShock.Players[1]!.Kicks == 1, "flint soft limit does not bypass blacklist protection");
            }
        } finally { ParticleGuard.Dispose(); field.SetValue(null, original); }
    }

    static void CheckFrequencyHook()
    {
        var field = typeof(ParticleGuard).GetField("FrequencyPolicy", BindingFlags.Static | BindingFlags.NonPublic)!;
        var original = field.GetValue(null);
        var clock = new TestClock();
        field.SetValue(null, new ParticleFrequencyPolicy(clock));
        var plugin = new TerrariaPlugin();
        ParticleGuard.Initialize(plugin);
        try
        {
            foreach (var (types, limit, windowMs) in FrequencyGroups.Where(group => group.Types[0] != 50))
            {
                ServerApi.Hooks.ServerJoin.Fire(new() { Who = 1 }); clock.Timestamp = 0;
                TShock.Players[1] = new TSPlayer { Account = new() { ID = 42 } }; Platform(9);
                TShock.Players[1]!.TPlayer.inventory[0] = new() { type = 5462, stack = 1 };
                TShock.Log.Messages.Clear(); AntiCheatLog.Entries.Clear();
                ParticleGuard.BlacklistKickEnabled = false; ParticleGuard.WhitelistReviewEnabled = true;
                var limiter = (ParticleRequestPolicy)typeof(ParticleGuard).GetField("RequestPolicy", BindingFlags.NonPublic | BindingFlags.Static)!.GetValue(null)!;
                foreach (byte type in types) Fill(limiter, 1, type);
                foreach (byte type in types)
                {
                    for (int i = 0; i < limit; i++)
                    {
                        clock.Timestamp = i * 2;
                        Check(!Send(type), "rate-dropped or source-dropped requests still consume independent budget");
                    }
                }
                Check(TShock.Players[1]!.Kicks == 0, "exact budget does not kick");
                clock.Timestamp = limit * 2;
                Check(!Send(types[^1]), "excess request discarded immediately");
                Check(TShock.Players[1]!.Kicks == 1 && AntiCheatLog.Entries.Count == 1 && TShock.Log.Messages.Count == 1,
                    "500/s flood kicks in receive hook without GameUpdate or window wait");
                var log = AntiCheatLog.Entries.Single();
                Check(log.Account == 42 && log.Action == "kick" && log.Detail.Contains($"粒子 {types[^1]} ")
                    && log.Detail.Contains($"第 {limit + 1} 包") && log.Detail.Contains("立即"), "logs immediate violation and actual count");
                for (int i = 0; i < 1000; i++) Check(!Send(types[^1]), "post-kick packets not forwarded");
                ServerApi.Hooks.GameUpdate.Fire(EventArgs.Empty);
                Check(TShock.Players[1]!.Kicks == 1 && AntiCheatLog.Entries.Count == 1, "no repeated kicks or logs");
                ServerApi.Hooks.ServerLeave.Fire(new() { Who = 1 });
                Equip(TShock.Players[1]!.TPlayer, types[^1]);
                Check(Send(types[^1]), "leave clears blocked slot and evidence");
            }
            ServerApi.Hooks.ServerJoin.Fire(new() { Who = 1 }); clock.Timestamp = 0;
            TShock.Players[1] = new TSPlayer { Account = new() { ID = 42 } }; Platform(9);
            TShock.Log.Messages.Clear(); AntiCheatLog.Entries.Clear();
            ParticleGuard.BlacklistKickEnabled = true; ParticleGuard.WhitelistReviewEnabled = false;
            for (int i = 0; i < 100; i++) Check(Send(69), "review off bypasses frequency kick");
            ParticleGuard.WhitelistReviewEnabled = true;
            Equip(TShock.Players[1]!.TPlayer, 74);
            for (int i = 0; i < 10; i++) Check(Send(74), "disabled traffic left no stored evidence");
            Check(TShock.Players[1]!.Kicks == 0, "blacklist only never applies whitelist penalty");
            ParticleGuard.Dispose(); ParticleGuard.Initialize(plugin);
            Equip(TShock.Players[1]!.TPlayer, 75);
            for (int i = 0; i < 10; i++) Check(Send(75), "reload clears rolling budget");
            Check(TShock.Players[1]!.Kicks == 0, "reload starts fresh");
        }
        finally
        {
            ParticleGuard.Dispose(); field.SetValue(null, original);
            ParticleGuard.BlacklistKickEnabled = ParticleGuard.WhitelistReviewEnabled = true;
        }
    }

    static void CheckNewSourceHook()
    {
        var field = typeof(ParticleGuard).GetField("FrequencyPolicy", BindingFlags.Static | BindingFlags.NonPublic)!;
        var original = field.GetValue(null); var clock = new TestClock();
        field.SetValue(null, new ParticleFrequencyPolicy(clock));
        var plugin = new TerrariaPlugin(); ParticleGuard.Initialize(plugin);
        void Reset()
        {
            ServerApi.Hooks.ServerJoin.Fire(new() { Who = 1 }); clock.Timestamp = 0;
            TShock.Players[1] = new TSPlayer { Account = new() { ID = 42 } }; Platform(9);
            TShock.Log.Messages.Clear(); AntiCheatLog.Entries.Clear();
            ParticleGuard.BlacklistKickEnabled = ParticleGuard.WhitelistReviewEnabled = true;
        }
        try
        {
            foreach (var (type, _) in AccessorySources)
            {
                Reset();
                Check(!Send(type), "unequipped accessory packet silently dropped " + type);
                Equip(TShock.Players[1]!.TPlayer, type);
                Check(Send(type), "equipped accessory packet forwarded " + type);
                TShock.Players[1]!.TPlayer.armor[3] = new();
                Check(!Send(type) && TShock.Players[1]!.Kicks == 0 && AntiCheatLog.Entries.Count == 0, "unequipping accessory immediately drops without logging " + type);
            }
            Reset();
            for (int i = 0; i < 30; i++) Check(!Send(7), "unarmored stardust packets still count toward thirty/s");
            for (int slot = 0; slot < 3; slot++) TShock.Players[1]!.TPlayer.armor[slot] = new() { type = 3381 + slot, stack = 1 };
            Check(!Send(7) && TShock.Players[1]!.Kicks == 0 && AntiCheatLog.Entries.Count == 0, "equipping set cannot bypass stardust quota and excess never kicks");
            clock.Timestamp = 1000; Check(Send(7), "stardust with set recovers after rolling second");
            Reset(); Check(!Send(22), "vampire packet dropped in ordinary world");
            Terraria.Main.vampireSeed = true; Check(Send(22), "vampire packet forwarded only in special world");
            Terraria.Main.vampireSeed = false;
            Check(TShock.Players[1]!.Kicks == 0 && AntiCheatLog.Entries.Count == 0, "world mismatch is silent");

            Reset(); Equip(TShock.Players[1]!.TPlayer, 35);
            TShock.Players[1]!.TPlayer.position = new(1000, 1000);
            Check(Send(35, position: new(1080, 1000)), "exactly five tiles from player center allowed");
            clock.Timestamp = 1000;
            Check(!Send(35, position: new(1080.01f, 1000)) && TShock.Players[1]!.Kicks == 0, "first out-of-range packet only discarded");
            clock.Timestamp = 2000;
            Check(!Send(35, position: new(1000, 1080.01f)) && TShock.Players[1]!.Kicks == 0, "second out-of-range packet only discarded");
            clock.Timestamp = 3000; Check(Send(35, position: new(1000, 1000)), "legal packet does not reset cumulative distance violations");
            clock.Timestamp = 4000;
            Check(!Send(35, 0, 2, new(9999, 9999)), "forged invoking player discarded before distance accounting");
            Check(!Send(35, truncated: true), "truncated down-dash payload discarded");
            Check(TShock.Players[1]!.Kicks == 0, "invalid payload cannot invent position violations");
            clock.Timestamp = 5000;
            Check(!Send(35, position: new(float.NaN, 1000)) && TShock.Players[1]!.Kicks == 1, "nonfinite position is rejected as third range violation");
            Check(TShock.Players[1]!.KickReason == "恶意粒子数据" && AntiCheatLog.Entries.Count == 1 && AntiCheatLog.Entries[0].Detail.Contains("5 格"), "distance penalty uses short kick reason and detailed single log");
            for (int i = 0; i < 50; i++) Check(!Send(35), "post-distance-kick packets blocked");
            Check(TShock.Players[1]!.Kicks == 1 && AntiCheatLog.Entries.Count == 1, "distance kick recorded only once");
            ServerApi.Hooks.ServerLeave.Fire(new() { Who = 1 }); clock.Timestamp = 6000;
            Check(!Send(35, position: new(9999, 9999)) && TShock.Players[1]!.Kicks == 1, "leave clears distance evidence");
            ServerApi.Hooks.ServerJoin.Fire(new() { Who = 1 });
            Check(!Send(35, position: new(9999, 9999)) && TShock.Players[1]!.Kicks == 1, "join clears reused-slot distance evidence");
            ParticleGuard.Dispose(); ParticleGuard.Initialize(plugin);
            Check(!Send(35, position: new(9999, 9999)) && TShock.Players[1]!.Kicks == 1, "reload clears distance evidence");
            ParticleGuard.WhitelistReviewEnabled = false;
            for (int i = 0; i < 10; i++) Check(Send(35, position: new(9999, 9999)), "review off bypasses equipment frequency and distance");
        }
        finally
        {
            ParticleGuard.Dispose(); field.SetValue(null, original);
            Terraria.Main.vampireSeed = false;
            ParticleGuard.BlacklistKickEnabled = ParticleGuard.WhitelistReviewEnabled = true;
        }
    }

    static void CheckRainbowBoulderHook()
    {
        var frequencyField = typeof(ParticleGuard).GetField("FrequencyPolicy", BindingFlags.Static | BindingFlags.NonPublic)!;
        var sourceField = typeof(ParticleGuard).GetField("BoulderSourcePolicy", BindingFlags.Static | BindingFlags.NonPublic)!;
        var originalFrequency = frequencyField.GetValue(null); var originalSource = sourceField.GetValue(null);
        var clock = new TestClock();
        frequencyField.SetValue(null, new ParticleFrequencyPolicy(clock));
        sourceField.SetValue(null, new ParticleBoulderSourcePolicy(clock));
        var plugin = new TerrariaPlugin();
        ParticleGuard.Initialize(plugin);
        try
        {
            void Reset()
            {
                ServerApi.Hooks.ServerJoin.Fire(new() { Who = 1 }); clock.Timestamp = 0;
                TShock.Players[1] = new TSPlayer { Account = new() { ID = 42 } }; Platform(9);
                TShock.Log.Messages.Clear(); AntiCheatLog.Entries.Clear();
                Terraria.Main.projectile = Enumerable.Range(0, Terraria.Main.maxProjectiles).Select(_ => new Terraria.Projectile()).ToArray();
                ParticleGuard.BlacklistKickEnabled = false; ParticleGuard.WhitelistReviewEnabled = true;
            }
            void OwnBoulder() => Terraria.Main.projectile[^1] = new() { active = true, type = 1047, owner = 1 };
            foreach (var projectile in new Terraria.Projectile[] {
                new(), new() { active = false, type = 1047, owner = 1 },
                new() { active = true, type = 1047, owner = 2 },
                new() { active = true, type = 1047, owner = 255 },
                new() { active = true, type = 1090, owner = 1 },
                new() { active = true, type = 1, owner = 1 }
            })
            {
                Reset(); Terraria.Main.projectile[^1] = projectile;
                ServerApi.Hooks.GameUpdate.Fire(EventArgs.Empty);
                Check(!Send(50), "without current or historical own source first packet kicks");
                Check(TShock.Players[1]!.Kicks == 1 && TShock.Players[1]!.KickReason == "恶意粒子数据", "source violation has short reason");
                OwnBoulder();
                for (int i = 0; i < 100; i++) Check(!Send(50), "late source cannot undo penalty");
                Check(!Send(5) && AntiCheatLog.Entries.Count == 1, "source violation logs once and blocks subsequent whitelist packets");
                ServerApi.Hooks.ServerLeave.Fire(new() { Who = 1 }); Check(Send(50), "leave clears penalty");
            }
            Reset(); OwnBoulder(); forwarded = 0;
            for (int i = 0; i < 25; i++) Check(Send(50), "twenty-five requests in one rolling second allowed with source");
            Check(forwarded == 25 && TShock.Players[1]!.Kicks == 0, "twenty-fifth request does not kick");
            for (int i = 26; i <= 100; i++) Check(!Send(50), "requests 26 through 100 silently dropped with source");
            Check(TShock.Players[1]!.Kicks == 0 && AntiCheatLog.Entries.Count == 0 && TShock.Log.Messages.Count == 0 && forwarded == 25, "boulder soft drops never broadcast log or kick");
            Check(!Send(50) && TShock.Players[1]!.Kicks == 1, "101st request kicks immediately with source");
            Check(AntiCheatLog.Entries.Single().Detail.Contains("滚动 1 秒超过 100 包"), "one-second hard budget reported correctly");
            for (int i = 0; i < 100; i++) Send(50);
            Check(TShock.Players[1]!.Kicks == 1 && AntiCheatLog.Entries.Count == 1, "frequency penalty logged once");

            Reset(); OwnBoulder();
            for (int i = 0; i < 25; i++) Send(50);
            clock.Timestamp = 1000;
            Check(Send(50) && TShock.Players[1]!.Kicks == 0, "one-second-old requests expire exactly at boundary");
            Reset(); OwnBoulder(); clock.Timestamp = 999;
            for (int i = 0; i < 100; i++) Send(50);
            clock.Timestamp = 1000;
            Check(!Send(50) && TShock.Players[1]!.Kicks == 1, "crossing wall-second boundary does not reset budget");

            Reset(); OwnBoulder();
            Check(Send(50), "live source records ownership on packet");
            Terraria.Main.projectile[^1].active = false;
            clock.Timestamp = 1; Check(Send(50), "packet at exact disappearance no longer kicks");
            clock.Timestamp = 1000; ServerApi.Hooks.GameUpdate.Fire(EventArgs.Empty);
            Check(Send(50), "late packet within grace allowed");
            clock.Timestamp = 1999; Check(Send(50), "grace valid just before two seconds");
            clock.Timestamp = 2000; Check(!Send(50) && TShock.Players[1]!.Kicks == 1, "tail packets and empty ticks do not extend grace");

            Reset(); OwnBoulder(); ServerApi.Hooks.GameUpdate.Fire(EventArgs.Empty);
            Terraria.Main.projectile[^1].active = false; // No particle was sent before disappearance.
            clock.Timestamp = 1; Check(Send(50), "tick observation protects even the first particle arriving after death");
            clock.Timestamp = 1000; Check(Send(50), "tick-only history retains grace");
            clock.Timestamp = 2000; Check(!Send(50), "tick-only history still expires");

            Reset(); OwnBoulder();
            clock.Timestamp = 1500;
            var killHandler = MonoMod.RuntimeDetour.Hook.KillHandler!;
            var killOrigType = killHandler.Method.GetParameters()[0].ParameterType;
            var killOrig = Delegate.CreateDelegate(killOrigType, typeof(Program).GetMethod(nameof(OriginalKill), BindingFlags.Static | BindingFlags.NonPublic)!);
            killHandler.DynamicInvoke(killOrig, Terraria.Main.projectile[^1]);
            Check(!Terraria.Main.projectile[^1].active && Send(50), "kill hook protects first packet before any observation tick");
            clock.Timestamp = 3499; Check(Send(50), "kill observation grants full two seconds from actual destruction");
            clock.Timestamp = 3500; Check(!Send(50), "kill grace expires and is not extended by packets");

            Reset(); OwnBoulder(); ServerApi.Hooks.GameUpdate.Fire(EventArgs.Empty);
            clock.Timestamp = 1500; ServerApi.Hooks.GameUpdate.Fire(EventArgs.Empty);
            Terraria.Main.projectile[^1].active = false;
            clock.Timestamp = 3499; Check(Send(50), "continued live observations refresh history");
            clock.Timestamp = 3500; Check(!Send(50), "grace expires relative to most recent actual source observation");

            Reset(); OwnBoulder(); ServerApi.Hooks.GameUpdate.Fire(EventArgs.Empty);
            Terraria.Main.projectile[^1].active = false;
            for (int i = 0; i < 25; i++) Check(Send(50), "grace packets still use twenty-five-per-second soft budget");
            for (int i = 26; i <= 100; i++) Check(!Send(50), "grace packets above soft cap discarded");
            Check(!Send(50) && TShock.Players[1]!.Kicks == 1, "grace never bypasses 101st-packet kick");
            Check(AntiCheatLog.Entries.Single().Detail.Contains("滚动 1 秒"), "grace flood punished as frequency violation");

            Reset(); OwnBoulder();
            var limiter = (ParticleRequestPolicy)typeof(ParticleGuard).GetField("RequestPolicy", BindingFlags.NonPublic | BindingFlags.Static)!.GetValue(null)!;
            Fill(limiter, 1, 50);
            for (int i = 0; i < 100; i++) Check(!Send(50), "already dropped requests still counted");
            Check(TShock.Players[1]!.Kicks == 0, "hundred dropped attempts do not exceed hard cap");
            Check(!Send(50) && TShock.Players[1]!.Kicks == 1, "101st attempt kicks before 500/s filter");

            foreach (bool join in new[] { false, true })
            {
                Reset(); OwnBoulder(); ServerApi.Hooks.GameUpdate.Fire(EventArgs.Empty);
                Terraria.Main.projectile[^1].active = false;
                if (join) ServerApi.Hooks.ServerJoin.Fire(new() { Who = 1 });
                else ServerApi.Hooks.ServerLeave.Fire(new() { Who = 1 });
                Platform(6);
                Check(!Send(50) && TShock.Players[1]!.Kicks == 1, "connection reuse cannot inherit grace");
            }
            Reset(); OwnBoulder(); ServerApi.Hooks.GameUpdate.Fire(EventArgs.Empty);
            Terraria.Main.projectile[^1].active = false;
            ParticleGuard.Dispose(); ParticleGuard.Initialize(plugin);
            Check(!Send(50), "reload clears old grace");

            Reset(); ParticleGuard.BlacklistKickEnabled = true; ParticleGuard.WhitelistReviewEnabled = false;
            OwnBoulder(); ServerApi.Hooks.GameUpdate.Fire(EventArgs.Empty);
            for (int i = 0; i < 50; i++) Check(Send(50), "review disabled bypasses source and twenty-five/s cap");
            Terraria.Main.projectile[^1].active = false;
            ParticleGuard.WhitelistReviewEnabled = true;
            Check(!Send(50), "disabled review never captures historical grace");
            Check(!ParticleSourcePolicy.HasOwnedRainbowBoulder(-1) && !ParticleSourcePolicy.HasOwnedRainbowBoulder(255), "invalid owner does not grant source");
        }
        finally
        {
            ParticleGuard.Dispose(); frequencyField.SetValue(null, originalFrequency); sourceField.SetValue(null, originalSource);
            ParticleGuard.BlacklistKickEnabled = ParticleGuard.WhitelistReviewEnabled = true;
        }
    }

    static void OriginalKill(Terraria.Projectile projectile) => projectile.active = false;

    static void CheckRainbowBoulderConfig()
    {
        var frequencyField = typeof(ParticleGuard).GetField("FrequencyPolicy", BindingFlags.Static | BindingFlags.NonPublic)!;
        var sourceField = typeof(ParticleGuard).GetField("BoulderSourcePolicy", BindingFlags.Static | BindingFlags.NonPublic)!;
        var originalFrequency = frequencyField.GetValue(null); var originalSource = sourceField.GetValue(null);
        var clock = new TestClock();
        frequencyField.SetValue(null, new ParticleFrequencyPolicy(clock));
        sourceField.SetValue(null, new ParticleBoulderSourcePolicy(clock));
        BugFixes.ApplyConfig(new() { Enabled = true });
        try
        {
            TShock.Log.Messages.Clear(); AntiCheatLog.Entries.Clear();
            ServerApi.Hooks.ServerJoin.Fire(new() { Who = 1 });
            TShock.Players[1] = new TSPlayer(); Platform(9);
            Terraria.Main.projectile = Enumerable.Range(0, Terraria.Main.maxProjectiles).Select(_ => new Terraria.Projectile()).ToArray();
            Terraria.Main.projectile[0] = new() { active = true, type = 1047, owner = 1 };
            for (int i = 0; i < 10; i++) Check(Send(50), "first half of live-source budget allowed");
            Terraria.Main.projectile[0].active = false;
            int disposals = MonoMod.RuntimeDetour.Hook.Disposals;
            clock.Timestamp = 100;
            BugFixes.ApplyConfig(new() { Enabled = true, ChestFix = false });
            Check(Send(50) && TShock.Players[1]!.Kicks == 0, "changing chest fix preserves legitimate boulder tail");
            BugFixes.ApplyConfig(new() { Enabled = true, ChestFix = false, MinionLimit = false });
            for (int i = 0; i < 14; i++) Check(Send(50), "changing minion limit preserves remaining forwarding budget");
            BugFixes.ApplyConfig(new() { Enabled = true, ChestFix = false, MinionLimit = false });
            Check(MonoMod.RuntimeDetour.Hook.Disposals == disposals, "unrelated and identical saves keep particle hooks mounted");
            Check(ServerApi.Hooks.GameUpdate.Count == 1, "config saves do not duplicate particle update hooks");
            for (int i = 26; i <= 100; i++) Check(!Send(50), "config saves preserve soft limit");
            Check(TShock.Players[1]!.Kicks == 0 && AntiCheatLog.Entries.Count == 0, "soft cap stays silent after config saves");
            Check(!Send(50) && TShock.Players[1]!.Kicks == 1, "config saves cannot reset hundred-per-second raw budget");
            BugFixes.ApplyConfig(new() { Enabled = true });
            Check(!Send(50) && TShock.Players[1]!.Kicks == 1, "config save retains penalty without kicking twice");

            ServerApi.Hooks.ServerJoin.Fire(new() { Who = 1 });
            TShock.Players[1] = new TSPlayer(); Platform(9);
            Terraria.Main.projectile[0].active = true;
            Check(Send(50), "new connection starts with a live source");
            Terraria.Main.projectile[0].active = false;
            clock.Timestamp = 2099;
            BugFixes.ApplyConfig(new() { Enabled = true, ChestFix = false });
            Check(Send(50), "tail remains allowed just before original grace expiry");
            clock.Timestamp = 2100;
            Check(!Send(50) && TShock.Players[1]!.Kicks == 1, "config save does not extend original grace deadline");

            BugFixes.ApplyConfig(new() { Enabled = false });
            Check(ServerApi.Hooks.GameUpdate.Count == 0 && MonoMod.RuntimeDetour.Hook.Disposals == disposals + 4,
                "master off still unmounts particle hooks");
            BugFixes.ApplyConfig(new() { Enabled = true });
            TShock.Players[1] = new TSPlayer(); Platform(9);
            Check(!Send(50) && TShock.Players[1]!.Kicks == 1, "real disable and reenable clears old source history");
        }
        finally
        {
            BugFixes.ApplyConfig(new() { Enabled = false });
            frequencyField.SetValue(null, originalFrequency); sourceField.SetValue(null, originalSource);
            ParticleGuard.BlacklistKickEnabled = ParticleGuard.WhitelistReviewEnabled = true;
        }
    }

    static void CheckRainbowBoulderCommand()
    {
        Array.Clear(TShock.Players);
        Terraria.Main.projectile = Enumerable.Range(0, Terraria.Main.maxProjectiles).Select(_ => new Terraria.Projectile()).ToArray();
        Terraria.NetMessage.Sent.Clear();
        var player = TShock.Players[1] = new TSPlayer { Name = "tester", Index = 1 };
        player.TPlayer.position = new(160, 320);
        var other = TShock.Players[2] = new TSPlayer { Name = "other", Index = 2 };
        var console = new TSPlayer { Index = 255 };
        void Run(TSPlayer sender, params string[] parameters) => RainbowBoulderTestCommand.Run(new() { Player = sender, Parameters = parameters.ToList() });
        Run(player);
        Check(player.Messages.Last().Contains("没有找到") && Terraria.NetMessage.Sent.Count == 0, "default command only searches own boulders");
        Run(player, "生成");
        var spawned = Terraria.Main.projectile.Single(p => p.active);
        Check(spawned.owner == 1 && spawned.type == 1047 && spawned.damage == 0 && spawned.originalDamage == 0,
            "command creates one harmless real rainbow boulder owned by target");
        Check(spawned.Center.X == 224 && spawned.Center.Y == 256 && spawned.Finalized,
            "spawn occurs near target and uses vanilla finalization");
        var sent = Terraria.NetMessage.Sent.Single();
        Check(sent.Type == 27 && sent.Owner == 1 && sent.Key.Spawner == 1 && sent.Key.Index == 1000,
            "first and only broadcast already carries actual player ownership in network key");
        Check(spawned.key.TryGet(out var registered) && ReferenceEquals(registered, spawned), "vanilla setup registers lookup before sync");
        Check(ParticleSourcePolicy.HasOwnedRainbowBoulder(1) && !ParticleSourcePolicy.HasOwnedRainbowBoulder(2), "spawn satisfies live source predicate only for target");
        ParticleGuard.Initialize(new TerrariaPlugin());
        try { for (int i = 0; i < 6; i++) Check(Send(50), "test boulder passes actual particle hook beyond five packets"); }
        finally { ParticleGuard.Dispose(); }
        Run(player, "spawn");
        Check(Terraria.NetMessage.Sent.Count == 1 && Terraria.Main.projectile.Count(p => p.active) == 1, "repeated command finds existing boulder without duplicates");
        Run(console, "find", "tester");
        Check(console.Messages.Last().Contains("tester") && console.Messages.Last().Contains("14,16"), "find reports owner and tile coordinates");
        Run(console, "spawn", "other");
        Check(Terraria.Main.projectile.Count(p => p.active && p.owner == 2) == 1, "console can spawn for named online player");
        Run(console, "查找", "all");
        Check(console.Messages.Any(m => m.Contains("找到 2 颗")), "find all includes all owners");
        int count = Terraria.NetMessage.Sent.Count;
        Run(console, "spawn"); Run(player, "bad"); Run(player, "spawn", "missing"); Run(player, "spawn", "other", "extra");
        Check(Terraria.NetMessage.Sent.Count == count, "console without target and invalid parameters cannot spawn");
        TShock.Players[3] = new TSPlayer { Name = "other2", Index = 3 };
        Run(player, "spawn", "othe");
        Check(Terraria.NetMessage.Sent.Count == count, "ambiguous player match cannot spawn");

        int generation = spawned.key.Generation;
        spawned.active = false;
        Run(player, "spawn");
        var replacement = Terraria.Main.projectile.Single(p => p.active && p.owner == 1);
        Check(replacement.key.Generation == generation + 1 && replacement.key.TryGet(out registered)
            && ReferenceEquals(registered, replacement), "respawn advances network generation and lookup");
        replacement.type = 1;
        count = Terraria.NetMessage.Sent.Count;
        Run(player, "spawn");
        Check(Terraria.NetMessage.Sent.Count == count, "active test identity in another type is never overwritten");
        foreach (var p in Terraria.Main.projectile) { p.active = true; p.type = 1; p.key = default; }
        Run(player, "spawn");
        Check(Terraria.NetMessage.Sent.Count == count && Terraria.Main.projectile.All(p => p.type == 1), "full pool refuses spawn without evicting existing entities");
    }

    static int forwarded;
    static byte expectedType, expectedPayload = 123;
    static bool originalResult = true;
    static bool Original(NetParticlesModule self, BinaryReader reader, int userId)
    {
        Check(reader.BaseStream.Position == 2, "original reader position restored");
        Check(reader.ReadByte() == expectedType, "original receives unchanged type");
        Check(reader.ReadByte() == expectedPayload, "original receives unchanged payload");
        forwarded++;
        return originalResult;
    }
    static bool Send(byte type, int? unique = null, byte invokingPlayer = 1, Microsoft.Xna.Framework.Vector2? position = null, bool truncated = false)
    {
        using var stream = new MemoryStream();
        using (var writer = new BinaryWriter(stream, System.Text.Encoding.UTF8, leaveOpen: true))
        {
            writer.Write(new byte[] { 99, 99, type });
            if (!truncated && (unique.HasValue || type == 35))
            {
                var point = position ?? new Microsoft.Xna.Framework.Vector2(BitConverter.Int32BitsToSingle(123), 0);
                writer.Write(point.X); writer.Write(point.Y); writer.Write(0f); writer.Write(0f);
                writer.Write(unique ?? 0); writer.Write(invokingPlayer);
            }
            else writer.Write((byte)123);
        }
        using var reader = new BinaryReader(stream);
        reader.BaseStream.Position = 2;
        expectedType = type;
        expectedPayload = stream.GetBuffer()[3];
        var handler = MonoMod.RuntimeDetour.Hook.Handler!;
        var origType = handler.Method.GetParameters()[0].ParameterType;
        var orig = Delegate.CreateDelegate(origType, typeof(Program).GetMethod(nameof(Original), BindingFlags.Static | BindingFlags.NonPublic)!);
        return (bool)handler.DynamicInvoke(orig, new NetParticlesModule(), reader, 1)!;
    }
    static bool switchAccepted = true;
    static void OriginalSwitch(Terraria.Player player, int index)
    {
        if (switchAccepted && index >= 0 && index < player.Loadouts.Length) player.CurrentLoadoutIndex = index;
    }
    static void SwitchLoadout(int index, bool accepted = true, Terraria.Player? player = null)
    {
        switchAccepted = accepted;
        var handler = MonoMod.RuntimeDetour.Hook.LoadoutHandler!;
        var origType = handler.Method.GetParameters()[0].ParameterType;
        var orig = Delegate.CreateDelegate(origType, typeof(Program).GetMethod(nameof(OriginalSwitch), BindingFlags.Static | BindingFlags.NonPublic)!);
        handler.DynamicInvoke(orig, player ?? TShock.Players[1]!.TPlayer, index);
    }
    static void CheckHook()
    {
        var plugin = new TerrariaPlugin();
        TShock.Players[1] = new TSPlayer { Account = new() { ID = 42 } };
        ParticleGuard.Initialize(plugin);
        Check(ServerApi.Hooks.ServerJoin.Count == 1 && ServerApi.Hooks.ServerLeave.Count == 1, "lifecycle registered");
        ParticleGuard.Initialize(plugin);
        Check(ServerApi.Hooks.ServerLeave.Count == 1, "initialize idempotent");
        TShock.Log.Messages.Clear(); AntiCheatLog.Entries.Clear();
        Check(!Send(27, 0), "current loadout alone gives no permission");
        SwitchLoadout(0); Check(!Send(27, 0), "unchanged loadout gives no credit");
        SwitchLoadout(1, accepted: false); Check(!Send(27, 1), "rejected switch gives no credit");
        SwitchLoadout(1);
        Check(!Send(27, 0) && !Send(27, -1) && !Send(27, 3), "wrong loadout IDs discarded");
        Check(!Send(27, 1, 2), "loadout cannot target another player");
        Check(Send(27, 1) && !Send(27, 1), "accepted switch grants one matching packet");
        SwitchLoadout(2, player: new Terraria.Player { whoAmI = 1 });
        Check(!Send(27, 2), "unrelated player object cannot grant credit");
        SwitchLoadout(2); Check(!Send(27), "truncated loadout payload discarded");
        Check(Send(27, 2), "truncation does not consume valid credit");
        SwitchLoadout(1); ServerApi.Hooks.ServerLeave.Fire(new() { Who = 1 });
        Check(!Send(27, 1), "leave clears pending effects");
        SwitchLoadout(2); ServerApi.Hooks.ServerJoin.Fire(new() { Who = 1 });
        Check(!Send(27, 2), "join clears pending effects");
        foreach (var (type, item) in new (byte, int)[] { (20,3258),(21,5129),(30,5382),(55,3351) })
        {
            TShock.Players[1]!.TPlayer.inventory[0] = new();
            Check(!Send(type), "new melee particle requires current weapon");
            TShock.Players[1]!.TPlayer.inventory[0] = new() { type = item, stack = 1 };
            Check(Send(type), "new melee particle allowed with source");
        }
        TShock.Players[1]!.TPlayer.inventory[0] = new() { type = 1, stack = 1, voiceSlot = 12 };
        Check(!Send(46) && !Send(46, 11) && !Send(46, 12, 2), "malformed, wrong, or spoofed sound denied");
        Check(Send(46, 12), "matching sound payload forwarded unchanged");
        TShock.Players[1]!.TPlayer.inventory[0] = new();
        Check(!Send(46, 12), "switching away from voice item denies sound");
        Check(TShock.Log.Messages.Count == 0 && AntiCheatLog.Entries.Count == 0 && TShock.Players[1]!.Kicks == 0,
            "all new source mismatches are silent without kicks");
        forwarded = 0;
        long start = Stopwatch.GetTimestamp();
        for (int i = 0; i < 500; i++) Check(Send(5), "first 500 packets forwarded");
        for (int i = 0; i < 1000; i++) Check(!Send(5), "over limit discarded");
        Check(Stopwatch.GetElapsedTime(start).TotalSeconds < 1, "hook burst fits within one second");
        Check(forwarded == 500, "rate limited packets never call original / broadcast");
        Check(TShock.Log.Messages.Count == 0 && AntiCheatLog.Entries.Count == 0 && TShock.Players[1]!.Kicks == 0,
            "over limit is silent in console and database, without kicks");
        Check(!Send(15), "missing source silently discarded");
        TShock.Players[1]!.TPlayer.inventory[0] = new() { type = 757, stack = 1 };
        Check(Send(15) && Send(44) && Send(45) && Send(67), "reported legal types independently accepted with source");
        TShock.Players[1]!.TPlayer.inventory[0] = new();
        for (int i = 0; i < 600; i++) Check(!Send(0), "bad source discarded before admission");
        Check(TShock.Log.Messages.Count == 0 && AntiCheatLog.Entries.Count == 0 && TShock.Players[1]!.Kicks == 0,
            "source mismatch is silent and never kicks");
        TShock.Players[1]!.TPlayer.inventory[0] = new() { type = 671, stack = 1 };
        for (int i = 0; i < 500; i++) Check(Send(0), "source mismatch did not consume quota");
        Check(!Send(0), "valid source remains limited");
        int before = forwarded;
        Platform(6);
        foreach (int type in Enumerable.Range(0, 256).Where(type => !Legal.Contains((byte)type)))
            Check(!Send((byte)type), $"non-whitelist {type} discarded");
        Check(forwarded == before, "illegal packets never forwarded");
        Check(TShock.Players[1]!.Kicks == 212 && AntiCheatLog.Entries.Count == 212, "all illegal types except PE reforge kick and record violation");
        Check(AntiCheatLog.Entries.All(entry => entry.Account == 42 && entry.Action == "kick"), "kick logs use account ID");
        ParticleGuard.WhitelistReviewEnabled = false;
        Check(Send(27, 0) && Send(46, 99), "review off bypasses operation and voice checks");
        SwitchLoadout(1); // 不审查时不积累后续可复用的凭证。
        Check(Send(5) && Send(15), "blacklist only skips rate and source checks");
        Check(!Send(61), "blacklist only still kicks");
        ParticleGuard.BlacklistKickEnabled = false;
        ParticleGuard.WhitelistReviewEnabled = true;
        Check(!Send(27, 1), "disabled review did not accumulate switch credits");
        int kicks = TShock.Players[1]!.Kicks, logs = TShock.Log.Messages.Count;
        Check(Send(61), "review only passes blacklist to vanilla");
        Check(!Send(15) && !Send(5), "review only still checks source and frequency");
        Check(TShock.Players[1]!.Kicks == kicks && TShock.Log.Messages.Count == logs, "ordinary source and 500/s rejection remains silent");
        ParticleGuard.WhitelistReviewEnabled = false;
        Check(Send(61), "disabled guard bypasses policy");
        originalResult = false;
        Check(!Send(61), "original return value preserved");
        ParticleGuard.BlacklistKickEnabled = ParticleGuard.WhitelistReviewEnabled = true;
        originalResult = true;
        ServerApi.Hooks.ServerLeave.Fire(new() { Who = 1 });
        Check(Send(5), "leave clears limit");
        var policy = (ParticleRequestPolicy)typeof(ParticleGuard).GetField("RequestPolicy", BindingFlags.NonPublic | BindingFlags.Static)!.GetValue(null)!;
        policy.Clear(); Fill(policy, 1, 5);
        ServerApi.Hooks.ServerJoin.Fire(new() { Who = 1 });
        Check(Send(5), "join clears reused slot");
        policy.Clear(); Fill(policy, 1, 5);
        SwitchLoadout(2);
        ParticleGuard.Dispose(); ParticleGuard.Dispose();
        Check(ServerApi.Hooks.ServerJoin.Count == 0 && ServerApi.Hooks.ServerLeave.Count == 0 && ServerApi.Hooks.GameUpdate.Count == 0, "hooks removed");
        Check(MonoMod.RuntimeDetour.Hook.Disposals == 4, "all four detours disposed once");
        ParticleGuard.Initialize(plugin);
        Check(!Send(27, 2), "reinitialize has no stale switch credits");
        Check(Send(5), "reinitialize has no stale limit");
        ParticleGuard.Dispose();
    }

    static void RawData(Terraria.MessageBuffer self, int start, int length, out int messageType)
        => self.GetData(start, length, out messageType);

    static void Platform(byte id, byte sender = 1, byte declared = 0)
    {
        var handler = MonoMod.RuntimeDetour.Hook.DataHandler!;
        var orig = Delegate.CreateDelegate(handler.Method.GetParameters()[0].ParameterType,
            typeof(Program).GetMethod(nameof(RawData), BindingFlags.NonPublic | BindingFlags.Static)!);
        var packet = new Terraria.MessageBuffer { readBuffer = [3, 4, 164, sender, id, declared, 0] };
        object?[] args = [orig, packet, 2, 5, null];
        handler.DynamicInvoke(args);
        Check((int)args[4]! == 164, "platform observer forwards original packet");
    }

    static void CheckSilentPlatforms()
    {
        var field = typeof(ParticleGuard).GetField("FrequencyPolicy", BindingFlags.Static | BindingFlags.NonPublic)!;
        var old = field.GetValue(null);
        var clock = new TestClock();
        field.SetValue(null, new ParticleFrequencyPolicy(clock));
        ParticleGuard.BlacklistKickEnabled = ParticleGuard.WhitelistReviewEnabled = true;
        ParticleGuard.Initialize(new TerrariaPlugin());
        try
        {
            foreach(int platform in new[] { -1, 0, 7, 8, 10, 254 })
            {
                ServerApi.Hooks.ServerJoin.Fire(new() { Who = 1 });
                var p = TShock.Players[1] = new TSPlayer();
                if (platform >= 0) Platform((byte)platform);
                Platform(6, sender: 2); Platform(9, declared: 3);
                TShock.Log.Messages.Clear(); AntiCheatLog.Entries.Clear();
                clock.Timestamp = 0;
                Equip(p.TPlayer, 35);
                Check(Send(35) && Send(35) && Send(35), "three normal rune effects");
                int n = forwarded;
                for(int i=0;i<1000;i++) Check(!Send(35), "fourth rune and excess effects filtered");
                Check(!Send(1) && !Send(50), "blacklist and missing boulder filtered");
                Check(forwarded == n && Send(5), "no leak or connection-wide block");
                clock.Timestamp = 1000;
                Check(Send(35), "rune window recovers");
                for(int i=2;i<=5;i++) {
                    clock.Timestamp = i*1000;
                    Check(!Send(35, position:new(200,500)), "distance still checked");
                }
                Check(Send(35) && Send(5), "distance rejection doesn't lock connection");
                Check(p.Kicks==0 && AntiCheatLog.Entries.Count==0 && TShock.Log.Messages.Count==0, "PE and unknown silent");
                Platform(6);
                Check(!Send(1) && p.Kicks==1, "identified desktop still kicks");
                TShock.Players[1] = new TSPlayer();
                Check(!Send(1) && TShock.Players[1]!.Kicks==0, "slot reuse cannot inherit desktop");
                Platform(9);
                ServerApi.Hooks.ServerLeave.Fire(new() { Who = 1 });
                Check(!Send(1) && TShock.Players[1]!.Kicks==0, "leave clears platform");
            }
        }
        finally { ParticleGuard.Dispose(); field.SetValue(null, old); }
    }

    static void CheckPeReforgeHook()
    {
        var plugin = new TerrariaPlugin();
        ParticleGuard.Initialize(plugin);
        try
        {
            var requestPolicy = (ParticleRequestPolicy)typeof(ParticleGuard)
                .GetField("RequestPolicy", BindingFlags.NonPublic | BindingFlags.Static)!.GetValue(null)!;
            var accepted = (IDictionary)typeof(ParticleRequestPolicy)
                .GetField("_accepted", BindingFlags.NonPublic | BindingFlags.Instance)!.GetValue(requestPolicy)!;
            var frequencyPolicy = (ParticleFrequencyPolicy)typeof(ParticleGuard)
                .GetField("FrequencyPolicy", BindingFlags.NonPublic | BindingFlags.Static)!.GetValue(null)!;
            var requests = (IDictionary)typeof(ParticleFrequencyPolicy)
                .GetField("_requests", BindingFlags.NonPublic | BindingFlags.Instance)!.GetValue(frequencyPolicy)!;
            Check(!ParticleRequestPolicy.IsAllowed(18), "PE reforge is not a broadcast whitelist entry");
            foreach (var (blacklist, review) in new[] { (true, true), (true, false), (false, true), (false, false) })
            {
                ParticleGuard.BlacklistKickEnabled = blacklist;
                ParticleGuard.WhitelistReviewEnabled = review;
                ServerApi.Hooks.ServerJoin.Fire(new() { Who = 1 });
                TShock.Players[1] = new TSPlayer { Account = new() { ID = 42 } };
                TShock.Log.Messages.Clear(); AntiCheatLog.Entries.Clear();
                forwarded = 0;
                originalResult = true;
                bool enabled = blacklist || review;
                Check(Send(18) == !enabled, "PE reforge respects guard switch combination");
                Check(forwarded == (enabled ? 0 : 1), "PE reforge only calls original when guard is disabled");
                Check(TShock.Players[1]!.Kicks == 0 && TShock.Log.Messages.Count == 0 && AntiCheatLog.Entries.Count == 0,
                    "PE reforge never kicks or records violations");
                if (!enabled)
                {
                    originalResult = false;
                    Check(!Send(18) && forwarded == 2, "disabled guard preserves original result for PE reforge");
                    originalResult = true;
                    continue;
                }

                forwarded = 0;
                foreach (byte type in new byte[] { 5, 5, 18, 18, 18 })
                    Check(Send(type, unique: 0) == (type == 5), "PE perfect reforge only forwards its two ID 5 packets");
                Check(forwarded == 2, "all three ID 18 reforge packets bypass original and broadcast");
                ServerApi.Hooks.ServerJoin.Fire(new() { Who = 1 });
                forwarded = 0;
                for (int i = 0; i < 10000; i++)
                    Check(!Send(18), "PE reforge flood is silently discarded");
                Check(!Send(18, unique: 0, invokingPlayer: 2, position: new(float.NaN, float.PositiveInfinity)),
                    "untrusted ID 18 payload is discarded without rendering or source checks");
                Check(forwarded == 0 && accepted.Count == 0 && requests.Count == 0,
                    "discarded PE reforge packets never forward or allocate request evidence");
                Check(Send(5) && forwarded == 1, "discarded PE reforge flood does not block ID 5");
                Check(TShock.Players[1]!.Kicks == 0 && TShock.Log.Messages.Count == 0 && AntiCheatLog.Entries.Count == 0,
                    "PE perfect reforge and flood remain silent");
                Platform(9);
                Check(Send(61) == !blacklist && TShock.Players[1]!.Kicks == (blacklist ? 1 : 0),
                    "other blacklist types still obey their existing switch");
                Check(TShock.Log.Messages.Count == (blacklist ? 1 : 0) && AntiCheatLog.Entries.Count == (blacklist ? 1 : 0),
                    "only other illegal particles create violation logs");
            }
        }
        finally
        {
            originalResult = true;
            ParticleGuard.Dispose();
            ParticleGuard.BlacklistKickEnabled = ParticleGuard.WhitelistReviewEnabled = true;
        }
    }
}

sealed class TestClock : TimeProvider
{
    public long Timestamp;
    public override long TimestampFrequency => 1000;
    public override long GetTimestamp() => Timestamp;
}

namespace TShockData
{
    static class AntiCheatLog
    {
        public static List<(int Account, string Action, string Detail)> Entries = new();
        public static void Record(string name, int account, string type, string action, string detail) => Entries.Add((account, action, detail));
    }
}
namespace MonoMod.RuntimeDetour
{
    public record DetourConfig(string id, int priority);
    public class Hook : IDisposable
    {
        public static Delegate? Handler, LoadoutHandler, KillHandler, DataHandler;
        public Hook(MethodBase source, Delegate target, DetourConfig config) { DataHandler = target; }
        public static int Disposals;
        public Hook(MethodBase source, Delegate target)
        {
            if (source.Name == "Deserialize") Handler = target;
            else if (source.Name == "Kill") KillHandler = target;
            else LoadoutHandler = target;
        }
        public void Dispose() => Disposals++;
    }
}
namespace TerrariaApi.Server
{
    public class TerrariaPlugin { }
    public class JoinEventArgs : EventArgs { public int Who; }
    public class LeaveEventArgs : EventArgs { public int Who; }
    public class EventHook<T>
    {
        readonly List<Action<T>> handlers = new();
        public int Count => handlers.Count;
        public void Register(TerrariaPlugin plugin, Action<T> handler) => handlers.Add(handler);
        public void Deregister(TerrariaPlugin plugin, Action<T> handler) => handlers.Remove(handler);
        public void Fire(T args) { foreach (var handler in handlers.ToArray()) handler(args); }
    }
    public static class ServerApi { public static HooksStub Hooks = new(); }
    public class HooksStub
    {
        public EventHook<EventArgs> GameUpdate = new();
        public EventHook<JoinEventArgs> ServerJoin = new();
        public EventHook<LeaveEventArgs> ServerLeave = new();
    }
}
namespace TShockAPI
{
    public static class TShock { public static TSPlayer?[] Players = new TSPlayer?[256]; public static Logger Log = new(); }
    public class Logger
    {
        public List<string> Messages = new();
        public void ConsoleInfo(string message) => Messages.Add(message);
        public void ConsoleError(string message) => Messages.Add(message);
    }
    public class AccountStub { public int ID; }
    public class TSPlayer
    {
        public string Name = "test";
        public AccountStub? Account;
        public int Kicks;
        public string? KickReason;
        public int Index = 1;
        public bool Active = true;
        public Terraria.Player TPlayer = new() { whoAmI = 1 };
        public List<string> Messages = new();
        public void Kick(string message, bool force) { Kicks++; KickReason = message; }
        public static List<TSPlayer> FindByNameOrID(string text) => TShock.Players.Where(p => p != null && p.Active && (p.Name.Contains(text) || p.Index.ToString() == text)).Cast<TSPlayer>().ToList();
        public void SendErrorMessage(string text) => Messages.Add(text);
        public void SendInfoMessage(string text) => Messages.Add(text);
        public void SendSuccessMessage(string text) => Messages.Add(text);
        public void SendMultipleMatchError(IEnumerable<string> text) => Messages.Add(string.Join(",", text));
    }
    public class CommandArgs { public TSPlayer Player = new(); public List<string> Parameters = new(); }
}
namespace Microsoft.Xna.Framework
{
    public struct Vector2
    {
        public float X, Y;
        public Vector2(float x, float y) { X = x; Y = y; }
        public static Vector2 operator +(Vector2 a, Vector2 b) => new(a.X + b.X, a.Y + b.Y);
    }
    public struct Color { public uint PackedValue; public Color(int r, int g, int b) { PackedValue = 0; } }
}
namespace Terraria
{
    public class MessageBuffer
    {
        public int whoAmI = 1;
        public byte[] readBuffer = [];
        public void GetData(int start, int length, out int messageType) => messageType = readBuffer[start];
    }
    public static class Main
    {
        public const int maxPlayers = 255, maxProjectiles = 1000;
        public static Random rand = new(); public static bool expertMode, vampireSeed;
        public static Projectile[] projectile = Enumerable.Range(0, maxProjectiles).Select(_ => new Projectile()).ToArray();
    }
    public class Projectile
    {
        public bool active, Finalized;
        public int type, owner, whoAmI, damage, originalDamage;
        public float knockBack;
        public Microsoft.Xna.Framework.Vector2 Center, velocity;
        public Terraria.DataStructures.ProjectileKey key;
        static readonly Dictionary<Terraria.DataStructures.ProjectileKey, int> lookup = new();
        internal static Projectile NewProjectileSetup(Terraria.DataStructures.ProjectileKey key)
        {
            int index = Array.FindIndex(Main.projectile, p => !p.active);
            if (index < 0) throw new Exception("full pool");
            var p = Main.projectile[index]; p.key = key; p.whoAmI = index; lookup[key] = index; return p;
        }
        public static bool TryLookup(Terraria.DataStructures.ProjectileKey key, out Projectile projectile)
        {
            projectile = lookup.TryGetValue(key, out int index) ? Main.projectile[index] : new();
            return projectile.key == key;
        }
        public void SetDefaults(int value) { type = value; active = true; owner = 255; originalDamage = 1234; }
        public void FinalizeProjectile() => Finalized = true;
        public void Kill() => active = false;
    }
    public static class NetMessage
    {
        public static List<(int Type, int Owner, Terraria.DataStructures.ProjectileKey Key)> Sent = new();
        public static void SendData(int type, int remote = -1, int ignore = -1, object? text = null, int number = 0)
        {
            var p = Main.projectile[number]; Sent.Add((type, p.owner, p.key));
        }
    }
    public class Item { public int type, stack, voiceSlot; public bool expertOnly; public bool IsAir => type <= 0 || stack <= 0; }
    public class Player
    {
        public Microsoft.Xna.Framework.Vector2 position;
        public Microsoft.Xna.Framework.Vector2 Center => position;
        public int selectedItem, whoAmI, CurrentLoadoutIndex;
        public object[] Loadouts = new object[3];
        public void TrySwitchingLoadout(int index) {}
        public Item[] inventory = Enumerable.Range(0, 59).Select(_ => new Item()).ToArray();
        public Item[] armor = Enumerable.Range(0, 20).Select(_ => new Item()).ToArray();
        public Item[] SharedArmor = Enumerable.Range(0, 20).Select(_ => new Item()).ToArray();
        public HashSet<int> UsableSlots = new(Enumerable.Range(0, 8));
        public Item HeldItem => inventory[selectedItem];
        public Item GetEffectiveArmor(int slot) => armor[slot].IsAir ? SharedArmor[slot] : armor[slot];
        public bool IsItemSlotUnlockedAndUsable(int slot) => UsableSlots.Contains(slot);
    }
}
namespace Terraria.Net
{
    public class NetManager
    {
        public static NetManager Instance = new();
        public void SendToClient(object packet, int target) { }
        public void Broadcast(object packet) { }
    }
}
namespace Terraria.DataStructures
{
    public readonly record struct ProjectileKey(int Spawner, int Index, int Generation)
    {
        public bool TryGet(out Terraria.Projectile projectile) => Terraria.Projectile.TryLookup(this, out projectile);
    }
}
namespace Terraria.ID
{
    public static class MessageID { public const int SyncProjectile = 27; }
}
namespace Terraria.GameContent.NetModules
{
    public class NetParticlesModule
    {
        public bool Deserialize(BinaryReader reader, int userId) => true;
        public static object Serialize(Terraria.GameContent.Drawing.ParticleOrchestraType type, Terraria.GameContent.Drawing.ParticleOrchestraSettings settings) => new();
    }
}
namespace Terraria.GameContent.Drawing
{
    public struct ParticleOrchestraSettings
    {
        public Microsoft.Xna.Framework.Vector2 PositionInWorld, MovementVector;
        public int UniqueInfoPiece;
        public byte IndexOfPlayerWhoInvokedThis;
        public void DeserializeFrom(BinaryReader reader)
        {
            PositionInWorld = new(reader.ReadSingle(), reader.ReadSingle());
            MovementVector = new(reader.ReadSingle(), reader.ReadSingle());
            UniqueInfoPiece = reader.ReadInt32(); IndexOfPlayerWhoInvokedThis = reader.ReadByte();
        }
    }
    // Terraria 1.4.5.8 协议枚举快照；另用实际 API 编译确认引用兼容性。
    public enum ParticleOrchestraType : byte
    {
        Keybrand, FlameWaders, StellarTune, WallOfFleshGoatMountFlames, BlackLightningHit,
        RainbowRodHit, BlackLightningSmall, StardustPunch, PrincessWeapon, PaladinsHammer,
        NightsEdge, SilverBulletSparkle, TrueNightsEdge, Excalibur, TrueExcalibur, TerraBlade,
        ChlorophyteLeafCrystalPassive, ChlorophyteLeafCrystalShot, BestReforge, PetExchange,
        SlapHand, FlyMeal, VampireOnFire, GasTrap, ItemTransfer, ShimmerArrow, TownSlimeTransform,
        LoadoutChange, ShimmerBlock, Digestion, WaffleIron, PooFly, ShimmerTownNPC,
        ShimmerTownNPCSend, DeadCellsMushroomBoiExplosion, DeadCellsDownDashExplosion,
        DeadCellsBarnacleShotFiring, BlueLightningSmall, ShadowOrbExplosion, UFOLaser,
        DeadCellsBeheadedEffect, DeadCellsFlint, DeadCellsBarrelExplosion, DeadCellsMushroomBoiTargetFound,
        MoonLordWhipHit, MoonLordWhipEye, PlayerVoiceOverrideSound, RainbowBoulder1, RainbowBoulder2,
        RainbowBoulder3, RainbowBoulder4, FakeFish, LakeSparkle, NatureFly, FakeFishJump, ClassyCane,
        MagnetSphereBolt, HeatRay, ShadowbeamHostile, ShadowbeamFriendly, RainbowBoulderPetBounce,
        StormLightning, StormlightningWindup, PaladinsShieldHit, HeroicisSetSpawnSound,
        BlueLightningSmallLong, InScreenDungeonSpawn, CattivaHit, PaladinsHammerShockwave,
        SnappingStone, HarpyCharm, ArcSurge, FormatC, SporeCloud, SnappingStoneMelee,
        SnappingStoneSummon, PhoenixQuiver, RedLightningSmall, SeraphNecklace,
        SnappingStoneRecharge, PyroclasticStoneRecharge, ArmletOfRuinRecharge, Count
    }
}
