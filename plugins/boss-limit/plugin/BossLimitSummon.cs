using TsWeb.GameInfo;
using System.Reflection;
using MonoMod.RuntimeDetour;
using Terraria;
using Terraria.ID;
using TShockAPI;
using TerrariaApi.Server;

namespace TsWebBossLimit;

public static class BossLimitSummon
{
    private static Hook? _hook;
    private static bool _initialized;
    private static TerrariaPlugin? _plugin;
    private static readonly Dictionary<string, int> EventBosses = new()
    {
        { "哀木", NPCID.MourningWood },
        { "南瓜王", NPCID.Pumpking },
        { "常绿尖叫怪", NPCID.Everscream },
        { "圣诞坦克", NPCID.SantaNK1 },
        { "冰雪女王", NPCID.IceQueen },
        { "荷兰飞盗船", NPCID.PirateShip },
        { "火星飞碟", NPCID.MartianSaucerCore },
        { "贝蒂", NPCID.DD2Betsy },
        { "黑暗魔法师", NPCID.DD2DarkMageT1 },
        { "食人魔", NPCID.DD2OgreT2 }
    };

    private delegate bool OrigHandleSpawnBoss(GetDataHandlerArgs args);

    public static void Initialize()
    {
        if (_initialized) return;

        var method = typeof(GetDataHandlers).GetMethod("HandleSpawnBoss",
            BindingFlags.NonPublic | BindingFlags.Static);
        if (method == null)
        {
            throw new InvalidOperationException("未找到 HandleSpawnBoss，Boss 召唤限制无法初始化");
        }

        _hook = new Hook(method, OnHandleSpawnBoss);
        _initialized = true;
        TShock.Log.ConsoleInfo("[BossLimitSummon] Boss 召唤限制已初始化");
    }

    public static void Dispose()
    {
        if (_plugin != null)
        {
            ServerApi.Hooks.NpcSpawn.Deregister(_plugin, OnNpcSpawn);
            _plugin = null;
        }
        if (!_initialized) return;
        _hook?.Dispose();
        _hook = null;
        _initialized = false;
        TShock.Log.ConsoleInfo("[BossLimitSummon] Boss 召唤限制已卸载");
    }

    public static void RegisterSpawnHook(TerrariaPlugin plugin)
    {
        if (_plugin != null) return;
        _plugin = plugin;
        ServerApi.Hooks.NpcSpawn.Register(plugin, OnNpcSpawn);
    }

    public static bool? GetManualPolicy(int npcNetId)
    {
        var name = GetBossName(npcNetId);
        var rules = BossConfigManager.Config.BossSummonOverrides;
        return name != null && rules != null && rules.TryGetValue(name, out var allowed) ? allowed : null;
    }

    public static string[] GetBossNames() => BossTimeLock.GetBossNames().Concat(EventBosses.Keys).ToArray();

    private static string? GetBossName(int npcNetId)
    {
        npcNetId = npcNetId switch
        {
            NPCID.SkeletronHand => NPCID.SkeletronHead,
            NPCID.PrimeCannon or NPCID.PrimeSaw or NPCID.PrimeVice or NPCID.PrimeLaser => NPCID.SkeletronPrime,
            NPCID.GolemHead or NPCID.GolemHeadFree or NPCID.GolemFistLeft or NPCID.GolemFistRight => NPCID.Golem,
            NPCID.CultistBossClone => NPCID.CultistBoss,
            NPCID.PumpkingBlade => NPCID.Pumpking,
            NPCID.PirateShipCannon => NPCID.PirateShip,
            NPCID.MartianSaucer or NPCID.MartianSaucerTurret or NPCID.MartianSaucerCannon => NPCID.MartianSaucerCore,
            NPCID.DD2DarkMageT3 => NPCID.DD2DarkMageT1,
            NPCID.DD2OgreT3 => NPCID.DD2OgreT2,
            _ => npcNetId
        };
        var name = BossTimeLock.GetBossNameByNpcId(npcNetId);
        if (name != null) return name;
        foreach (var boss in EventBosses)
            if (boss.Value == npcNetId) return boss.Key;
        return null;
    }

    private static void OnNpcSpawn(NpcSpawnEventArgs args)
    {
        var npc = Main.npc[args.NpcId];
        if (npc == null || !npc.active || GetManualPolicy(npc.netID) != false) return;

        // 覆盖祭坛、巫毒娃娃、自然生成等不走玩家召唤包的路径。
        npc.active = false;
        npc.life = 0;
        TSPlayer.All.SendData(PacketTypes.NpcUpdate, "", args.NpcId);
        // 分段、手臂等附属 NPC 一并移除，但不为每段重复提示。
        if (npc.boss || EventBosses.Values.Contains(npc.netID))
            TShock.Utils.Broadcast($"[Boss 召唤限制] {GetBossName(npc.netID)} 已被管理员禁止召唤",
                Microsoft.Xna.Framework.Color.OrangeRed);
    }

    private static bool OnHandleSpawnBoss(OrigHandleSpawnBoss orig, GetDataHandlerArgs args)
    {
        if (args.Player == null) return orig(args);
        var pos = args.Data.Position;
        short thingType;
        try
        {
            args.Data.Seek(2, System.IO.SeekOrigin.Current);
            var buf = new byte[2];
            args.Data.Read(buf, 0, 2);
            thingType = BitConverter.ToInt16(buf, 0);
        }
        finally { args.Data.Position = pos; }

        string playerName = args.Player.Name;
        var config = BossConfigManager.Config;

        var manualPolicy = GetManualPolicy(thingType);
        if (manualPolicy == false)
        {
            args.Player.SendErrorMessage($"{GetBossName(thingType)} 已被管理员禁止召唤");
            return true;
        }
        if (manualPolicy == true)
            return orig(args);

        // 时间锁优先：未解锁档的 BOSS 召唤直接拦截（对玩家召唤包生效）
        if (BossTimeLock.TryBlockSpawn(args.Player, thingType))
            return true;

        if (thingType < 0)
            return orig(args);

        string bossName = Lang.GetNPCNameValue(thingType);

        switch (config.BossLimitMode)
        {
            case "disabled":
                return orig(args);

            case "playerlimit":
                return HandlePlayerLimitMode(orig, args, thingType, bossName, playerName, config);

            case "killrequired":
                return HandleKillRequiredMode(orig, args, thingType, bossName, playerName, config);

            default:
                return orig(args);
        }
    }

    private static bool HandlePlayerLimitMode(
        OrigHandleSpawnBoss orig, GetDataHandlerArgs args,
        short thingType, string bossName, string playerName, BossConfig config)
    {
        int killCount;
        try { killCount = BossProgress.GetKillCount(thingType); }
        catch { return orig(args); }

        if (killCount > 0)
        {
            TShock.Log.ConsoleInfo($"[BossLimitSummon] {playerName} 召唤了 {bossName}");
            return orig(args);
        }

        if (args.Player.HasPermission(Permissions.spawnboss))
        {
            TShock.Log.ConsoleInfo($"[BossLimitSummon] {playerName} 召唤了 {bossName}");
            return orig(args);
        }

        int online = GetActivePlayerCount();
        if (online >= config.BossLimitMinPlayers)
        {
            TShock.Log.ConsoleInfo($"[BossLimitSummon] {playerName} 召唤了 {bossName}");
            return orig(args);
        }

        TShock.Log.ConsoleInfo($"[BossLimitSummon] {playerName} 试图召唤 {bossName}，因人数不足({online}/{config.BossLimitMinPlayers})被阻止");
        args.Player.SendErrorMessage(
            $"当前在线人数不足 {config.BossLimitMinPlayers} 人，无法召唤未击败的 Boss");
        return true;
    }

    private static bool HandleKillRequiredMode(
        OrigHandleSpawnBoss orig, GetDataHandlerArgs args,
        short thingType, string bossName, string playerName, BossConfig config)
    {
        int killCount;
        try { killCount = BossProgress.GetKillCount(thingType); }
        catch { return orig(args); }

        if (killCount > 0)
        {
            TShock.Log.ConsoleInfo($"[BossLimitSummon] {playerName} 召唤了 {bossName}");
            return orig(args);
        }

        if (args.Player.HasPermission(Permissions.spawnboss))
        {
            TShock.Log.ConsoleInfo($"[BossLimitSummon] {playerName} 召唤了 {bossName}");
            return orig(args);
        }

        TShock.Log.ConsoleInfo($"[BossLimitSummon] {playerName} 试图召唤未击败的 {bossName}，被阻止");
        args.Player.SendErrorMessage("此 Boss 尚未被击败过，无法召唤");
        return true;
    }

    /// <summary>
    /// 处理 /bosslimit summon 子命令
    /// args.Parameters = ["summon", "mode", ...] 或 ["summon"]
    /// </summary>
    public static void HandleCommand(CommandArgs args)
    {
        var config = BossConfigManager.Config;

        // 只有 "summon" 无后续参数 → 显示状态
        if (args.Parameters.Count < 2)
        {
            ShowStatus(args, config);
            return;
        }

        string subCmd = args.Parameters[1].ToLower();

        switch (subCmd)
        {
            case "mode":
            case "模式":
                HandleModeCommand(args, config);
                break;

            case "playernum":
            case "人数":
                HandlePlayerNumCommand(args, config);
                break;

            case "on":
                config.BossLimitMode = "playerlimit";
                config.BossLimitEnabled = true;
                BossConfigManager.SaveConfig();
                args.Player.SendSuccessMessage($"Boss 召唤限制已开启（模式: playerlimit，最低人数: {config.BossLimitMinPlayers}）");
                TShock.Log.ConsoleInfo($"[BossLimitSummon] {args.Player.Name} 开启了 Boss 召唤限制（playerlimit）");
                break;

            case "off":
                config.BossLimitMode = "disabled";
                config.BossLimitEnabled = false;
                BossConfigManager.SaveConfig();
                args.Player.SendSuccessMessage("Boss 召唤限制已关闭");
                TShock.Log.ConsoleInfo($"[BossLimitSummon] {args.Player.Name} 关闭了 Boss 召唤限制");
                break;

            default:
                args.Player.SendErrorMessage("无效参数");
                ShowHelp(args);
                break;
        }
    }

    public static void ShowStatus(CommandArgs args, BossConfig config)
    {
        string modeDesc = config.BossLimitMode switch
        {
            "disabled" => "[c/ff0000:关闭]",
            "playerlimit" => $"[c/00ff00:人数限制]（最低 {config.BossLimitMinPlayers} 人）",
            "killrequired" => "[c/00ff00:需击败过]",
            _ => "[c/ffff00:未知]"
        };
        args.Player.SendInfoMessage($"[BOSS 召唤限制] 模式: {modeDesc}");
    }

    public static void ShowHelp(CommandArgs args)
    {
        args.Player.SendInfoMessage("  summon mode disabled       — 不做任何限制");
        args.Player.SendInfoMessage("  summon mode playerlimit    — 按最低人数限制");
        args.Player.SendInfoMessage("  summon mode killrequired   — 不允许召唤未击败的 Boss");
        args.Player.SendInfoMessage("  summon playernum <人数>    — 设置最低在线人数（仅 playerlimit 模式）");
        args.Player.SendInfoMessage("  summon on                  — 快速开启（切换到 playerlimit 模式）");
        args.Player.SendInfoMessage("  summon off                 — 关闭召唤限制");
    }

    private static void HandleModeCommand(CommandArgs args, BossConfig config)
    {
        if (args.Parameters.Count < 3)
        {
            args.Player.SendInfoMessage($"当前模式: {config.BossLimitMode}");
            args.Player.SendInfoMessage("可用模式: disabled / playerlimit / killrequired");
            return;
        }

        var newMode = args.Parameters[2].ToLower();
        if (newMode != "disabled" && newMode != "playerlimit" && newMode != "killrequired")
        {
            args.Player.SendErrorMessage("无效模式！可用模式: disabled / playerlimit / killrequired");
            return;
        }

        config.BossLimitMode = newMode;
        config.BossLimitEnabled = newMode != "disabled";
        BossConfigManager.SaveConfig();

        string modeName = newMode switch
        {
            "disabled" => "不做任何限制",
            "playerlimit" => "按最低人数限制",
            "killrequired" => "不允许召唤未击败的 Boss",
            _ => newMode
        };
        args.Player.SendSuccessMessage($"Boss 召唤限制模式已设置为: {modeName}");
        TShock.Log.ConsoleInfo($"[BossLimitSummon] {args.Player.Name} 设置了模式为 {newMode}");
    }

    private static void HandlePlayerNumCommand(CommandArgs args, BossConfig config)
    {
        if (args.Parameters.Count < 3 || !int.TryParse(args.Parameters[2], out var num) || num <= 0)
        {
            args.Player.SendErrorMessage("用法: summon playernum <人数>，人数必须为正整数");
            return;
        }
        config.BossLimitMinPlayers = num;
        BossConfigManager.SaveConfig();
        args.Player.SendSuccessMessage($"Boss 召唤限制最低人数已更新为: {num} 人");
        TShock.Log.ConsoleInfo($"[BossLimitSummon] {args.Player.Name} 设置最低人数为 {num}");
    }

    private static int GetActivePlayerCount()
    {
        int count = 0;
        foreach (var player in TShock.Players)
            if (player != null && player.Active) count++;
        return count;
    }
}
