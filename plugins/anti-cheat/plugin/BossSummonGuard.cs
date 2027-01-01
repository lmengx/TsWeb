using System.Buffers.Binary;
using System.Diagnostics;
using System.Threading.Channels;
using Terraria;
using Terraria.ID;
using Terraria.GameContent;
using TerrariaApi.Server;
using TShockAPI;

namespace TShockData;

/// <summary>补齐客户端召唤条件；不接管 BossLimit 的管理员规则、人数和时间锁。</summary>
internal static class BossSummonGuard
{
    private static TerrariaPlugin? plugin;
    private static readonly object StateLock = new();
    private static readonly Dictionary<int, RequestState> Requests = new();
    private static Channel<AuditEntry>? auditQueue;
    internal static Task AuditCompletion { get; private set; } = Task.CompletedTask;

    // A connection has a fixed request budget, independent of boss type or reported biome.
    internal sealed class RequestState
    {
        internal TSPlayer? Connection;
        internal long WindowStart;
        internal int Count;
        internal bool HasReport;
        internal long LastReport;
        internal int Suppressed;
        internal readonly SceneMetrics Biomes = new();
    }

    private sealed record AuditEntry(string Name, int AccountId, string Detail);

    internal static bool TakeRequest(RequestState state, long now)
    {
        if (state.Count == 0 || now - state.WindowStart >= 1000)
        {
            state.WindowStart = now;
            state.Count = 0;
        }
        if (state.Count >= 8) return false;
        state.Count++;
        return true;
    }

    internal static bool TakeReport(RequestState state, long now, out int suppressed)
    {
        suppressed = 0;
        if (state.HasReport && now - state.LastReport < 10000)
        {
            if (state.Suppressed < int.MaxValue) state.Suppressed++;
            return false;
        }
        state.HasReport = true;
        state.LastReport = now;
        suppressed = state.Suppressed;
        state.Suppressed = 0;
        return true;
    }

    private static RequestState GetState(int sender, TSPlayer connection)
    {
        if (!Requests.TryGetValue(sender, out var state) || !ReferenceEquals(state.Connection, connection))
            Requests[sender] = state = new RequestState { Connection = connection };
        return state;
    }

    internal static void Initialize(TerrariaPlugin owner)
    {
        if (plugin != null) return;
        plugin = owner;
        auditQueue = Channel.CreateBounded<AuditEntry>(new BoundedChannelOptions(32)
        {
            SingleReader = true,
            FullMode = BoundedChannelFullMode.Wait
        });
        var reader = auditQueue.Reader;
        AuditCompletion = Task.Run(async () =>
        {
            await foreach (var entry in reader.ReadAllAsync())
                AntiCheatLog.Record(entry.Name, entry.AccountId, "boss", "drop", entry.Detail);
        });
        ServerApi.Hooks.NetGetData.Register(owner, OnGetData, int.MaxValue);
        ServerApi.Hooks.NpcSpawn.Register(owner, OnNpcSpawn, int.MaxValue);
    }

    internal static void Dispose(TerrariaPlugin owner)
    {
        if (plugin != owner) return;
        ServerApi.Hooks.NetGetData.Deregister(owner, OnGetData);
        ServerApi.Hooks.NpcSpawn.Deregister(owner, OnNpcSpawn);
        lock (StateLock)
        {
            Requests.Clear();
            auditQueue?.Writer.TryComplete();
            auditQueue = null;
        }
        plugin = null;
    }

    // 头部、分段及事件首领均覆盖；不包括肉前可正常出现的独眼巨鹿和一阶撒旦军队。
    internal static bool RequiresHardmode(int type) => type is
        NPCID.Retinazer or NPCID.Spazmatism or NPCID.SkeletronPrime or
        NPCID.PrimeCannon or NPCID.PrimeSaw or NPCID.PrimeVice or NPCID.PrimeLaser or
        NPCID.TheDestroyer or NPCID.TheDestroyerBody or NPCID.TheDestroyerTail or
        NPCID.QueenSlimeBoss or NPCID.Plantera or NPCID.PlanterasHook or NPCID.PlanterasTentacle or
        NPCID.Golem or NPCID.GolemHead or NPCID.GolemHeadFree or NPCID.GolemFistLeft or NPCID.GolemFistRight or
        NPCID.DukeFishron or NPCID.HallowBoss or NPCID.CultistBoss or NPCID.CultistBossClone or
        NPCID.MoonLordCore or NPCID.MoonLordHead or NPCID.MoonLordHand or
        NPCID.LunarTowerSolar or NPCID.LunarTowerVortex or NPCID.LunarTowerNebula or NPCID.LunarTowerStardust or
        NPCID.MourningWood or NPCID.Pumpking or NPCID.PumpkingBlade or
        NPCID.Everscream or NPCID.SantaNK1 or NPCID.IceQueen or NPCID.PirateShip or NPCID.PirateShipCannon or
        NPCID.MartianSaucerCore or NPCID.MartianSaucer or NPCID.MartianSaucerTurret or NPCID.MartianSaucerCannon or
        NPCID.DD2Betsy or NPCID.DD2OgreT2 or NPCID.DD2OgreT3 or NPCID.DD2DarkMageT3 or NPCID.BloodNautilus;

    // 世纪之花本身的自然解锁要求三机械；光女按本服明确要求纳入花后底线。
    // 光女及南瓜月/霜月按正常本世界资源解锁归入花后；猪龙鱼和史莱姆皇后保留肉后越级。
    internal static bool RequiresAllMechs(int type) => type is
        NPCID.Plantera or NPCID.PlanterasHook or NPCID.PlanterasTentacle or NPCID.HallowBoss or
        NPCID.Golem or NPCID.GolemHead or NPCID.GolemHeadFree or NPCID.GolemFistLeft or NPCID.GolemFistRight or
        NPCID.CultistBoss or NPCID.CultistBossClone or
        NPCID.MoonLordCore or NPCID.MoonLordHead or NPCID.MoonLordHand or
        NPCID.LunarTowerSolar or NPCID.LunarTowerVortex or NPCID.LunarTowerNebula or NPCID.LunarTowerStardust or
        NPCID.MartianSaucerCore or NPCID.MartianSaucer or NPCID.MartianSaucerTurret or NPCID.MartianSaucerCannon or
        NPCID.DD2Betsy or NPCID.DD2OgreT3 or NPCID.DD2DarkMageT3 or
        NPCID.MourningWood or NPCID.Pumpking or NPCID.PumpkingBlade or
        NPCID.Everscream or NPCID.SantaNK1 or NPCID.IceQueen;

    private static bool RequiresGolem(int type) => type is
        NPCID.CultistBoss or NPCID.CultistBossClone or
        NPCID.MoonLordCore or NPCID.MoonLordHead or NPCID.MoonLordHand or
        NPCID.LunarTowerSolar or NPCID.LunarTowerVortex or NPCID.LunarTowerNebula or NPCID.LunarTowerStardust or
        NPCID.MartianSaucerCore or NPCID.MartianSaucer or NPCID.MartianSaucerTurret or NPCID.MartianSaucerCannon or
        NPCID.DD2Betsy or NPCID.DD2OgreT3 or NPCID.DD2DarkMageT3;

    internal static string? CheckWorldConditions(int type)
    {
        if (!Main.hardMode && (RequiresHardmode(type) || type is -16 or -8 or -7 or -6 or -5 or -4 or -3 or -2))
            return "肉山尚未击败，不能召唤困难模式 Boss 或事件";
        if ((RequiresAllMechs(type) || type is -8 or -7 or -5 or -4) &&
            !(NPC.downedMechBoss1 && NPC.downedMechBoss2 && NPC.downedMechBoss3))
            return "三大机械 Boss 尚未全部击败，不能召唤世纪之花及花后 Boss";
        if (type is NPCID.Golem or NPCID.GolemHead or NPCID.GolemHeadFree or NPCID.GolemFistLeft or NPCID.GolemFistRight &&
            !NPC.downedPlantBoss)
            return "世纪之花尚未击败，不能召唤石巨人";
        if ((RequiresGolem(type) || type is -8 or -7) && !NPC.downedGolemBoss)
            return "石巨人尚未击败，不能召唤该 Boss 或事件";
        if (type is NPCID.CultistBoss or NPCID.CultistBossClone && !NPC.downedBoss3)
            return "骷髅王尚未击败，不能开始拜月教徒仪式";
        if (type == NPCID.DD2OgreT2 && !(NPC.downedMechBoss1 || NPC.downedMechBoss2 || NPC.downedMechBoss3))
            return "尚未击败任何机械 Boss，不能生成二阶食人魔";
        return null;
    }

    internal static string? CheckRequest(int type, Player player, SceneMetrics? biomes = null)
    {
        var worldReason = CheckWorldConditions(type);
        if (worldReason != null) return worldReason;
        if (type is NPCID.PrimeCannon or NPCID.PrimeSaw or NPCID.PrimeVice or NPCID.PrimeLaser)
            return "机械骷髅王武器不能由客户端单独召唤";
        if (type is NPCID.EyeofCthulhu or NPCID.SkeletronHead or NPCID.Retinazer or NPCID.Spazmatism or
            NPCID.TheDestroyer or NPCID.SkeletronPrime && Main.IsItDay())
            return "该 Boss 只能在夜晚召唤";
        if (type is NPCID.Retinazer or NPCID.Spazmatism or NPCID.TheDestroyer or NPCID.SkeletronPrime &&
            SpecialSeedFeatures.Mechdusa)
            return "当前世界禁用单独机械 Boss 召唤，请使用奥库瑞姆剃刀召唤机械美杜莎";
        if (type is NPCID.EaterofWorldsHead or NPCID.BrainofCthulhu or NPCID.QueenBee or NPCID.QueenSlimeBoss or NPCID.Deerclops)
        {
            // Packet 36 controls Player.Zone*. Scan server tiles with vanilla rules instead.
            // Keep this instance separate from the player's/global visual metrics.
            biomes ??= new SceneMetrics();
            biomes.Scan(new SceneMetricsScanSettings { BiomeScanCenterPositionInWorld = player.Center });
        }
        if (type == NPCID.EaterofWorldsHead && !biomes!.ZoneCorrupt)
            return "世界吞噬怪只能在腐化之地召唤";
        if (type == NPCID.BrainofCthulhu && !biomes!.ZoneCrimson)
            return "克苏鲁之脑只能在猩红之地召唤";
        if (type == NPCID.QueenBee && !biomes!.ZoneJungle)
            return "憎恶之蜂只能在丛林召唤蜂王";
        if (type == NPCID.QueenSlimeBoss && !biomes!.ZoneHallow)
            return "史莱姆皇后只能在神圣之地召唤";
        if (type == NPCID.Deerclops && !biomes!.ZoneSnow)
            return "独眼巨鹿只能在雪原召唤";
        if (type == -16 && !SpecialSeedFeatures.Mechdusa)
            return "当前世界不支持召唤机械美杜莎";
        return null;
    }

    private static void OnGetData(GetDataEventArgs args)
    {
        if (args.Handled || (args.MsgID != PacketTypes.SpawnBossorInvasion &&
            args.MsgID != PacketTypes.FishOutNPC && args.MsgID != PacketTypes.NpcSpecial)) return;
        int sender = args.Msg.whoAmI;
        if (sender < 0 || sender >= TShock.Players.Length) return;
        var player = TShock.Players[sender];
        if (player == null || !player.Active) return;
        // Length 含包类型字节，Index 指向 payload；先校验边界再读取。
        bool fishing = args.MsgID == PacketTypes.FishOutNPC;
        bool special = args.MsgID == PacketTypes.NpcSpecial;
        int payloadLength = special ? 2 : fishing ? 6 : 4;
        if (args.Length < payloadLength + 1 || args.Index < 0 || args.Index > args.Msg.readBuffer.Length - payloadLength)
        {
            args.Handled = true;
            return;
        }
        var data = args.Msg.readBuffer.AsSpan(args.Index, payloadLength);
        if (special && data[1] != 1) return; // 51/1 为老人诅咒；其他 NPC 特殊动作保持原处理。
        if (!special && !fishing && BinaryPrimitives.ReadInt16LittleEndian(data) != sender) return; // 交给 TShock 的身份检查。
        int type = special ? NPCID.SkeletronHead : BinaryPrimitives.ReadInt16LittleEndian(data.Slice(fishing ? 4 : 2));
        // 钓鱼包携带的是生成坐标，不套用召唤道具的群系和昼夜规则。
        string? reason;
        int suppressed;
        lock (StateLock)
        {
            var state = GetState(sender, player);
            long now = (long)Stopwatch.GetElapsedTime(0).TotalMilliseconds;
            reason = !TakeRequest(state, now) ? "Boss 召唤请求过于频繁"
                : fishing ? CheckWorldConditions(type)
                : CheckRequest(type, Main.player[sender], state.Biomes);
            if (reason == null) return;
            args.Handled = true; // Every violation stays blocked, including suppressed reports.
            if (!TakeReport(state, now, out suppressed)) return;
            auditQueue?.Writer.TryWrite(new AuditEntry(player.Name, player.Account?.ID ?? 0,
                $"拦截异常召唤，目标 {type}：{reason}；此前另拦截 {suppressed} 次（同连接汇总）"));
        }
        player.SendErrorMessage(reason);
    }

    private static void OnNpcSpawn(NpcSpawnEventArgs args)
    {
        if (args.Handled || args.NpcId < 0 || args.NpcId >= Main.npc.Length) return;
        var npc = Main.npc[args.NpcId];
        if (npc == null || !npc.active) return;
        var reason = CheckWorldConditions(npc.type);
        if (reason == null) return;
        args.Handled = true;
        npc.active = false;
        npc.life = 0;
        TSPlayer.All.SendData(PacketTypes.NpcUpdate, "", args.NpcId);
        // 此路径没有可靠的召唤者证据，不把目标玩家当作作弊者。
        if (npc.boss)
            lock (StateLock)
            {
                // Slot -1 is a single bounded report bucket for un-attributed spawns.
                var state = GetState(-1, TSPlayer.All);
                if (TakeReport(state, (long)Stopwatch.GetElapsedTime(0).TotalMilliseconds, out int suppressed))
                    auditQueue?.Writer.TryWrite(new AuditEntry("", 0,
                        $"拦截越级 Boss 生成，NPC {npc.type}：{reason}，未归因玩家；此前另拦截 {suppressed} 次"));
            }
    }
}
