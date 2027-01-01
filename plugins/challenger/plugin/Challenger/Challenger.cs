using ChalleAnger;
using TsWeb.Balance;
using Challenger.BossAI;
using Microsoft.Xna.Framework;
using OTAPI;
using System.Text;
using Terraria;
using Terraria.GameContent.Events;
using Terraria.Localization;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.Hooks;
using static OTAPI.Hooks.NPC;
using static TShockAPI.GetDataHandlers;

namespace Challenger;

[ApiVersion(2, 1)]
public partial class Challenger : TerrariaPlugin
{
    internal static Config config = new Config();

    public static long Timer = 0L;


    public override string Author => "z枳 星夜神花 羽学";

    public override string Description => "增强游戏难度，更好的游戏体验";

    public override string Name => System.Reflection.Assembly.GetExecutingAssembly().GetName().Name!;
    public override Version Version => new(1, 5, 2);
    private BossAIModded? bossModule;
    private ChallengerBalanceBridge.Registration? balance;

    public Challenger(Main game)
        : base(game)
    {
    }

    public override void Initialize()
    {
        try { Register(); }
        catch
        {
            // Even a failure between two hook registrations must not retain a hot-loaded DLL.
            if (live) Dispose(true);
            else StopPanel();
            throw;
        }
    }

    private void Register()
    {
        StartPanel();
        balance = ChallengerBalanceBridge.Register(this);
        bossModule = new BossAIModded(this);
        bossModule.Initialize();
        Commands.ChatCommands.Add(new Command("bossaimod.admin", BossCommand, "bossai")
        {
            HelpText = "/bossai 切换七组 Boss 魔改，/bossai status 查看当前状态"
        });
        // 热切换时旧 DLL 可能已应用生命倍率。保留现存 NPC 的血量，只在新实例上缩放。
        foreach (var npc in Main.npc)
            if (npc is { active: true } && (uint)npc.whoAmI < Collect.cnpcs.Length)
                existingNpcs[npc.whoAmI] = (npc.generation, npc.type);
        // 热加载时在线玩家不会再触发进服事件。
        foreach (var player in TShock.Players)
        {
            if (player != null && player.Active && (uint)player.Index < Collect.cplayers.Length)
                Collect.cplayers[player.Index] = new CPlayer(player, tips: true);
        }
        GetDataHandlers.TileEdit += this.OnTileEdit!;
        GeneralHooks.ReloadEvent += new GeneralHooks.ReloadEventD(LoadConfig);
        ServerApi.Hooks.GameUpdate.Register(this, this.OnGameUpdate);
        GetDataHandlers.PlayerDamage.Register(this.PlayerSufferDamage, (HandlerPriority) 3, false);
        GetDataHandlers.NewProjectile.Register(this.OnProjSpawn, (HandlerPriority) 3, false);
        ServerApi.Hooks.ProjectileAIUpdate.Register(this, this.OnProjAIUpdate);
        GetDataHandlers.ProjectileKill.Register(this.OnProjKilled, (HandlerPriority) 3, false);
        ServerApi.Hooks.NpcAIUpdate.Register(this, this.OnNPCAI);
        Hooks.NPC.Killed += this.OnNPCKilled;
        ServerApi.Hooks.NpcStrike.Register(this, this.OnNpcStrike);
        GetDataHandlers.PlayerSlot.Register(this.OnHoldItem, (HandlerPriority) 3, false);
        ServerApi.Hooks.NetGreetPlayer.Register(this, this.OnGreetPlayer);
        ServerApi.Hooks.ServerLeave.Register(this, this.OnServerLeave);
        Commands.ChatCommands.Add(new Command("challenger.enable", new CommandDelegate(this.EnableModel), new string[1] { "cenable" })
        {
            HelpText = "输入 /cenable  来启用挑战模式，再次使用取消"
        });
        Commands.ChatCommands.Add(new Command("challenger.tip", new CommandDelegate(this.EnableTips), new string[1] { "ctip" })
        {
            HelpText = "输入 /ctip  来启用内容提示，如各种物品的强化文字提示，再次使用取消"
        });
        Commands.ChatCommands.Add(new Command("challenger.fun", new CommandDelegate(this.Function), new string[1] { "cf" })
        {
            HelpText = "输入 /cf  来实现某些技能的或状态的切换"
        });
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            balance?.Dispose();
            balance = null;
            StopPanel();
            bossModule?.Dispose();
            BloodBagProj.ClearAll();
            foreach (var cp in Collect.cplayers)
                if (cp != null && cp.isActive) StopArmorEffects(cp);
            foreach (var proj in Collect.cprojs)
                if (proj != null && proj.isActive) proj.CKill();
            GeneralHooks.ReloadEvent -= new GeneralHooks.ReloadEventD(LoadConfig);
            GetDataHandlers.TileEdit -= this.OnTileEdit!;
            ServerApi.Hooks.GameUpdate.Deregister(this, this.OnGameUpdate);
            GetDataHandlers.PlayerDamage.UnRegister(this.PlayerSufferDamage);
            GetDataHandlers.NewProjectile.UnRegister(this.OnProjSpawn);
            ServerApi.Hooks.ProjectileAIUpdate.Deregister(this, this.OnProjAIUpdate);
            GetDataHandlers.ProjectileKill.UnRegister(this.OnProjKilled);
            ServerApi.Hooks.NpcAIUpdate.Deregister(this, this.OnNPCAI);
            Hooks.NPC.Killed -= this.OnNPCKilled;
            ServerApi.Hooks.NpcStrike.Deregister(this, this.OnNpcStrike);
            GetDataHandlers.PlayerSlot.UnRegister(this.OnHoldItem);
            ServerApi.Hooks.NetGreetPlayer.Deregister(this, this.OnGreetPlayer);
            ServerApi.Hooks.ServerLeave.Deregister(this, this.OnServerLeave);

            Commands.ChatCommands.RemoveAll(x =>
                x.CommandDelegate == BossCommand ||
                x.CommandDelegate == this.EnableModel ||
                x.CommandDelegate == this.EnableTips ||
                x.CommandDelegate == this.Function
            );
        }
        base.Dispose(disposing);
    }

    public void TouchedAndBeSucked(PlayerDamageEventArgs e)
    {
        var val = Main.npc[e.PlayerDeathReason._sourceNPCIndex];
        var num = (e.Damage > 1500) ? 1500 : e.Damage;
        var val2 = NearestWeakestNPC(val.Center, 4000000f);
        var num2 = e.PlayerDeathReason._sourceNPCIndex;
        float num3;
        if ((val2 != null && !val2.boss) || val2 == null)
        {
            num3 = ((num * 0.8f) + (val.lifeMax * 0.05f)) * config.BloodAbsorptionRatio;
        }
        else
        {
            num3 = ((num * 0.5f) + (val.lifeMax * 0.008f)) * config.BloodAbsorptionRatioForBoss;
            num2 = val2.whoAmI;
        }
        var center = Main.player[e.Player.Index].Center;
        float num4 = (num - Main.player[e.Player.Index].statDefense >= 0) ? (num - Main.player[e.Player.Index].statDefense) : 0;
        num4 = (1f - Main.player[e.Player.Index].endurance) * num4 * 0.6f;
        if (num4 > 400f)
        {
            num4 = 400f;
        }
        else if (num4 < 0f)
        {
            num4 = 0f;
        }
        BloodBagProj.NewCProjectile(center, Vector2.Zero, e.Player.Index, 0, new float[8] { num4, 0f, 0f, num2, num3, 0f, 0f, 0f });
    }

    public void ProjAndBeSucked(PlayerDamageEventArgs e)
    {
        var center = Main.player[e.Player.Index].Center;
        var val = NearestWeakestNPC(center, 9000000f);
        var num = (e.Damage > 1500) ? 1500 : e.Damage;
        var num2 = (val == null || !val.boss) ? (num * config.BloodAbsorptionRatio) : ((num + (val.lifeMax * 0.008f)) * config.BloodAbsorptionRatioForBoss);
        float num3 = (num - Main.player[e.Player.Index].statDefense >= 0) ? (num - Main.player[e.Player.Index].statDefense) : 0;
        num3 = (1f - Main.player[e.Player.Index].endurance) * num3 * 0.6f;
        if (num3 > 400f)
        {
            num3 = 400f;
        }
        else if (num3 < 0f)
        {
            num3 = 0f;
        }
        BloodBagProj.NewCProjectile(center, Vector2.Zero, e.Player.Index, 0, new float[8] { num3, 0f, 0f, -1f, num2, 0f, 0f, 0f });
    }

    public void AnglerArmorEffect(Player player)
    {
        if (config != null && config.AnglerArmorEffectList != null)
        {
            var armor = new EffectiveEquipment(player);
            // 检查玩家是否装备了全套钓鱼套装
            if (armor[0].type == 2367 && armor[1].type == 2368 && armor[2].type == 2369 && Timer % 120 == 0)
            {
                foreach (var buffId in config.AnglerArmorEffectList)
                {
                    TShock.Players[player.whoAmI].SetBuff(buffId, 180, false);
                }
            }
        }
    }

    public void NinjaArmorEffect(PlayerDamageEventArgs e)
    {
        if (config.NinjaArmorEffect)
        {
            var any = config.NinjaArmorEffect_2;
            var any2 = config.NinjaArmorEffect_3;
            var any3 = config.NinjaArmorEffect_4;
            var any4 = config.NinjaArmorEffect_5;
            var armor = new EffectiveEquipment(Main.player[e.Player.Index]);
            if (armor[0].type == 256 && armor[1].type == 257 && armor[2].type == 258 && Main.rand.Next(any) == 0)
            {
                var index = Collect.MyNewProjectile(null, Main.player[e.Player.Index].Center, -Vector2.UnitY, any2, any3, any4, e.Player.Index);
                CProjectile.Update(index);
                NetMessage.SendData(62, -1, -1, null, e.Player.Index, 1f, 0f, 0f, 0, 0, 0);
                NetMessage.SendData(16, -1, -1, NetworkText.Empty, e.Player.Index, 0f, 0f, 0f, 0, 0, 0);
                SendPlayerText(e.Damage, Color.Green, Main.player[e.Player.Index].Center);
                if (config.EnableConsumptionMode)
                {
                    SendPlayerText("闪避锁血成功！", Color.White, Main.player[e.Player.Index].Center + new Vector2(Main.rand.Next(-60, 61), Main.rand.Next(61)));
                }
            }
        }
    }

    public void FossilArmorEffect(Player player)
    {
        var cp = Collect.cplayers[player.whoAmI];
        int index = cp.FossilArmorEffectProjIndex;
        var orb = (uint)index < Collect.cprojs.Length ? Collect.cprojs[index] as FossiArmorProj : null;
        bool valid = orb is { isActive: true } && orb.proj.owner == player.whoAmI;
        var armor = new EffectiveEquipment(player);
        if (!config.FossilArmorEffect || armor[0].type != 3374 || armor[1].type != 3375 || armor[2].type != 3376)
        {
            if (valid) orb!.CKill();
            cp.FossilArmorEffectProjIndex = -1;
        }
        else if (!valid)
            cp.FossilArmorEffectProjIndex = FossiArmorProj.NewCProjectile(
                player.Center, Vector2.Zero, player.whoAmI, [], 0)?.proj.whoAmI ?? -1;
    }

    public void CrimsonArmorEffect(NpcStrikeEventArgs args)
    {
        var any = config.CrimsonArmorEffect;
        var any2 = config.CrimsonArmorEffect_2;
        var any3 = config.CrimsonArmorEffect_3;
        var any4 = config.CrimsonArmorEffect_4;

        var cPlayer = Collect.cplayers[args.Player.whoAmI];
        if (EffectiveEquipment.GetArmor(args.Player, 0).type != 792 || EffectiveEquipment.GetArmor(args.Player, 1).type != 793 || EffectiveEquipment.GetArmor(args.Player, 2).type != 794 || !args.Critical || Timer - cPlayer.CrimsonArmorEffectTimer <= any4 || !args.Npc.CanBeChasedBy(null, false))
        {
            return;
        }
        var array = NearAllHostileNPCs(args.Player.Center, 102400f);
        if (!array.Any())
        {
            return;
        }
        var num = 0;
        var array2 = array;
        foreach (var val in array2)
        {
            var num2 = (10 - num > 0) ? (10 - num) : 0;
            num++;
            if (num2 == 0)
            {
                break;
            }
            Projectile.NewProjectile(null, val.Center, Vector2.Zero, any, any2, any3, -1, args.Player.whoAmI, num2, 0f);
        }
        cPlayer.CrimsonArmorEffectTimer = (int) Timer;
    }

    public void ShadowArmorEffect(NpcStrikeEventArgs args)
    {
        var any = config.ShadowArmorEffect;
        var any2 = config.ShadowArmorEffect_2;
        var any3 = config.ShadowArmorEffect_3;
        var any4 = config.ShadowArmorEffect_4;

        var armor = new EffectiveEquipment(args.Player);
        if ((armor[0].type == 102 || armor[0].type == 956) && (armor[1].type == 101 || armor[1].type == 957) && (armor[2].type == 100 || armor[2].type == 958) && args.Critical && Timer - Collect.cplayers[args.Player.whoAmI].ShadowArmorEffectTimer >= any4)
        {
            var num = Main.rand.Next(2, 6);
            for (var i = 0; i < num; i++)
            {
                var num2 = Collect.MyNewProjectile(null, args.Player.Center, new Vector2((float) Math.Cos(Main.rand.NextDouble() * 6.2831854820251465), (float) Math.Sin(Main.rand.NextDouble() * 6.2831854820251465)), any, any2, any3, args.Player.whoAmI);
                if ((uint)num2 >= Collect.cprojs.Length) break;
                var obj = Main.projectile[num2];
                obj.scale *= 0.5f;
                CProjectile.Update(num2);
            }
            Collect.cplayers[args.Player.whoAmI].ShadowArmorEffectTimer = (int) Timer;
        }
    }

    public void MeteorArmorEffect(NpcStrikeEventArgs? args, Player? player)
    {
        if (args != null)
        {
            var armor = new EffectiveEquipment(args.Player);
            if (armor[0].type == 123 && armor[1].type == 124 && armor[2].type == 125 && args.Critical && args.Npc.CanBeChasedBy(null, false))
            {
                if (config.EnableConsumptionMode)
                {
                    int previous = args.Player.statMana;
                    HealPlayerMana(args.Player, config.MeteorMana, visible: false);
                    if (args.Player.statMana > previous) SendPlayerText(TShock.Players[args.Player.whoAmI], $"陨石回魔 + {args.Player.statMana - previous}", new Color(6, 0, 255), args.Player.Center);
                }
                else
                {
                    HealPlayerMana(args.Player, config.MeteorMana);
                }
            }
        }
        else if (player != null)
        {
            var any = config.MeteorArmorEffect_2;
            var any2 = config.MeteorArmorEffect_3;
            var any3 = config.MeteorArmorEffect_4;
            var any4 = config.MeteorArmorEffect_5;

            if (config.MeteorArmorEffect)
            {
                var armor2 = new EffectiveEquipment(player);
                if (armor2[0].type == 123 && armor2[1].type == 124 && armor2[2].type == 125 && Timer % any4 == 0)
                {
                    var index = Collect.MyNewProjectile(null, player.Center + new Vector2(Main.rand.Next(-860, 861), -600f), Terraria.Utils.RotateRandom(Vector2.UnitY, 0.3) * any3, any, any2, 0f, player.whoAmI);
                    CProjectile.Update(index);
                }
            }
        }
    }

    public void JungleArmorEffect(Player player)
    {
        if (config.JungleArmorEffect)
        {
            var any = config.JungleArmorEffect_2;
            var any2 = config.JungleArmorEffect_3;
            var any3 = config.JungleArmorEffect_4;
            var any4 = config.JungleArmorEffect_5;
            var any5 = config.JungleArmorEffect_6;
            var any6 = config.JungleArmorEffect_7;

            var armor = new EffectiveEquipment(player);
            if ((armor[0].type == 228 || armor[0].type == 960) && (armor[1].type == 229 || armor[1].type == 961) && (armor[2].type == 230 || armor[2].type == 962) && Main.rand.Next(config.JungleChance) == 0 && Timer % any6 == 0)
            {
                var index = Collect.MyNewProjectile(player.GetProjectileSource_Accessory(armor[0]), player.Center, Terraria.Utils.RotatedByRandom(Vector2.One, 6.2831854820251465) * any, Main.rand.Next(any2, any3), any4, any5, player.whoAmI);
                CProjectile.Update(index);
            }
        }
    }

    public void BeeArmorEffect(Player player)
    {
        if (config.BeeArmorEffect)
        {
            var any = config.BeeArmorEffectTime;
            var any2 = config.BeeArmorEffect_1;

            var armor = new EffectiveEquipment(player);
            if (armor[0].type == 2361 && armor[1].type == 2362 && armor[2].type == 2363 && Timer % any2 == 0)
            {
                foreach (var buffId in config.BeeArmorEffectList)
                {
                    TShock.Players[player.whoAmI].SetBuff(buffId, any, false);
                }
            }
            if (armor[0].type == 2361 && armor[1].type == 2362 && armor[2].type == 2363 && Main.rand.Next(config.BeeChance) == 0)
            {
                Honey.NewCProjectile(player.Center, -Terraria.Utils.RotatedByRandom(Vector2.UnitY, 0.7853981852531433) * 5.5f, 1, player.whoAmI, new float[1]);
            }
        }
    }

    public void NecroArmor(PlayerDamageEventArgs? e, NpcStrikeEventArgs? args)
    {
        if (config.NecroArmor)
        {
            var any = config.NecroArmor_2;
            var any2 = config.NecroArmor_3;
            var any3 = config.NecroArmor_4;
            var time = config.NecroArmor_Time;

            var any4 = config.NecroArmor_5;
            var any5 = config.NecroArmor_6;
            var any6 = config.NecroArmor_7;
            var time2 = config.NecroArmor_Time2;

            if (e != null)
            {
                var armor = new EffectiveEquipment(Main.player[e.Player.Index]);
                if ((armor[0].type == 151 || armor[0].type == 959) && armor[1].type == 152 && armor[2].type == 153 && Timer % time == 0)
                {
                    for (var i = 0; i < 8; i++)
                    {
                        var velocity = Terraria.Utils.RotatedBy(Vector2.UnitY, (double) (((float) Math.PI / 4f * i) + ((float) Math.PI / 8f)), default) * 4f;
                        var index = Collect.MyNewProjectile(null, Main.player[e.Player.Index].Center, velocity, any, any2, any3, e.Player.Index);
                        CProjectile.Update(index);
                    }
                }
            }
            else if (args != null)
            {
                var armor2 = new EffectiveEquipment(args.Player);
                if ((armor2[0].type == 151 || armor2[0].type == 959) && armor2[1].type == 152 && armor2[2].type == 153 && Main.rand.Next(3) == 0 && Timer % time2 == 0)
                {
                    var val = args.Player.Center + (Terraria.Utils.RotatedByRandom(Vector2.One, 3.1415927410125732) * 0.1f * Main.rand.Next(0, 500));
                    var index2 = Collect.MyNewProjectile(null, val, (args.Npc.Center + new Vector2(0f, -10f) - val) * 0.02f, any4, any5, any6, args.Player.whoAmI);
                    CProjectile.Update(index2);
                }
            }
        }
    }

    // This passive also works when custom boss AI is disabled. Reserve only one
    // extra loot roll, bound to this NPC generation and this login, not a player name.
    private sealed record LootMark(int Generation, TSPlayer Player, int Account);
    private readonly Dictionary<int, LootMark> bonusLoot = new();
    private static bool CanDropExtra(NPC npc) => config.enableArmorEffect && config.ObsidianArmorEffect &&
        !npc.boss && !npc.SpawnedFromStatue && !npc.friendly && npc.realLife < 0 &&
        npc.rarity <= config.ObsidianArmorEffect_1 && npc.lifeMax <= 7000;

    private void ObsidianArmorEffect(NpcStrikeEventArgs args)
    {
        var npc = args.Npc;
        if (!CanDropExtra(npc) || !npc.CanBeChasedBy()) return;
        var armor = new EffectiveEquipment(args.Player);
        var owner = TShock.Players[args.Player.whoAmI];
        if (owner?.Account == null || !owner.IsLoggedIn || armor[0].type != 3266 || armor[1].type != 3267 || armor[2].type != 3268) return;
        bonusLoot[npc.whoAmI] = new(npc.generation, owner, owner.Account.ID);
    }

    public void MoltenArmor(Player player, Config config)
    {
        var any = config.MoltenArmor;

        var armor = new EffectiveEquipment(player);
        if (armor[0].type == 231 && armor[1].type == 232 && armor[2].type == 233 && Timer % 120 == 0)
        {
            foreach (var effect in any)
            {
                TShock.Players[player.whoAmI].SetBuff(effect, 180, false);
            }
        }
    }

    #region  箭袋无限弹药方法
    // 定义一个方法用于为玩家补充箭矢
    internal static int RefillTarget(int count, int maxStack, int target) =>
        count <= 0 ? count : Math.Max(count, Math.Min(maxStack, target));

    private void RefillArrow(Player player)
    {
        if (config.RefillEnabled && Timer % config.RefillTime == 0 && player.controlUseItem)
        {
            var seen = new HashSet<int>();
            // Ammo slots have priority. Do not alter the cursor, duplicate stacks or stacks over target.
            foreach (var i in Enumerable.Range(54, 4).Concat(Enumerable.Range(0, 54)))
            {
                var item = player.inventory[i];
                if (item.IsAir || !item.consumable || item.ammo <= 0 || !config.RefillArrow.Contains(item.type)
                    || !seen.Add(item.type)) continue;
                int next = RefillTarget(item.stack, item.maxStack, config.Refillstack);
                if (next == item.stack) continue;
                using (balance?.Refill(TShock.Players[player.whoAmI], i, next))
                    item.stack = next;
                TShock.Players[player.whoAmI].SendData(PacketTypes.PlayerSlot, null, player.whoAmI, i);
            }
        }
        foreach (var effect in config.RefillBuff)
        {
            TShock.Players[player.whoAmI].SetBuff(effect, 180, false);
        }
    }
    #endregion

    #region 新加挖矿套永久BUFF效果 + 连锁挖矿

    public void MiningArmor(Player player, Config config)
    {
        var any = config.MiningArmor;

        var armor = new EffectiveEquipment(player);
        if ((armor[0].type == 88 || armor[0].type == 4008) && armor[1].type == 410 && armor[2].type == 411)
        {
            foreach (var effect in any)
            {
                TShock.Players[player.whoAmI].SetBuff(effect, 180, false);
            }
        }
    }

    #endregion

    public void SpiderArmorEffect(NpcStrikeEventArgs? args, Player? player)
    {
        if (args != null)
        {
            var any = config.SpiderArmorEffect;
            var any2 = config.SpiderArmorEffect_2;
            var any3 = config.SpiderArmorEffect_3;
            var any4 = config.SpiderArmorEffect_4;
            var armor = new EffectiveEquipment(args.Player);
            if (armor[0].type == 2370 && armor[1].type == 2371 && armor[2].type == 2372)
            {
                args.Npc.AddBuff(any, any2, false);
                args.Npc.AddBuff(any3, any4, false);
            }
            return;
        }
        if (player == null || !config.SpiderShot) return;
        var armor2 = new EffectiveEquipment(player);
        if (armor2[0].type == 2370 && armor2[1].type == 2371 && armor2[2].type == 2372 && Timer - Collect.cplayers[player.whoAmI].SpiderArmorEffectTimer >= config.SpiderCooldown && player.controlUp)
        {
            var val = NearestHostileNPC(player.Center, 360000f);
            if (val != null)
            {
                SpiderArmorProj.NewCProjectile(player.Center, Terraria.Utils.SafeNormalize(val.Center - player.Center, Vector2.Zero) * 17f, 0, player.whoAmI, Array.Empty<float>());
            }
            else
            {
                SpiderArmorProj.NewCProjectile(player.Center, Vector2.Zero, 0, player.whoAmI, Array.Empty<float>());
            }
            Collect.cplayers[player.whoAmI].SpiderArmorEffectTimer = (int) Timer;
        }
    }

    public void CrystalAssassinArmorEffect(Player? player, GetDataHandlers.PlayerDamageEventArgs? e)
    {
        if (config.CrystalAssassinArmorEffect)
        {
            EffectiveEquipment armor;
            Vector2 center;
            int num;
            int num2;
            var any = config.CrystalAssassinArmorEffect_5;

            if (player != null)
            {
                armor = new EffectiveEquipment(player);
                center = player.Center;
                num = config.CrystalAssassinArmorEffect_2; //自定义弹幕ID
                num2 = player.whoAmI;
            }
            else
            {
                armor = new EffectiveEquipment(Main.player[e!.Player.Index]);
                center = Main.player[e.Player.Index].Center;
                num = config.CrystalAssassinArmorEffect_3;//自定义弹幕ID
                num2 = e.Player.Index;
            }
            if (armor[0].type == 4982 && armor[1].type == 4983 && armor[2].type == 4984 && (Timer % any == 0L || e != null) && (NearestHostileNPC(Main.player[num2].Center, 360000f) != null || e != null))
            {
                for (var i = 0; i < 20; i++)
                {
                    var velocity = Terraria.Utils.RotatedBy(Vector2.UnitY, (double) (((float) Math.PI / 10f * i) + ((float) Math.PI / 20f)), default) * ((num == 94) ? 4 : 5);
                    var index = Collect.MyNewProjectile(Main.player[num2].GetProjectileSource_Item(armor[0]), center, velocity, num, (num == 94) ? 70 : 40, 5f, num2);
                    CProjectile.Update(index);
                }
            }
        }
    }

    public void ForbiddenArmorEffect(Player player)
    {
        if (config.ForbiddenArmorEffect)
        {
            var any = config.ForbiddenArmorEffect_2;
            var any2 = config.ForbiddenArmorEffect_3;
            var any3 = config.ForbiddenArmorEffect_4;
            var any4 = config.ForbiddenArmorEffect_5;

            var armor = new EffectiveEquipment(player);
            if (armor[0].type == 3776 && armor[1].type == 3777 && armor[2].type == 3778 && Main.rand.Next(any3) == 0)
            {
                var val = NearestHostileNPC(player.Center, 1000000f);
                var postion = player.Center + (Terraria.Utils.RotatedByRandom(Vector2.UnitX, 6.2831854820251465) * Main.rand.Next(any4));
                var index = (val == null) ? Collect.MyNewProjectile(null, postion, Vector2.Zero, any, any2, 0f, player.whoAmI, -2f) : Collect.MyNewProjectile(null, postion, Vector2.Zero, any, any2, 0f, player.whoAmI, val.whoAmI);
                CProjectile.Update(index);
            }
        }
    }

    public void FrostArmorEffect(Player player)
    {
        if (config.FrostArmorEffect)
        {
            var any = config.FrostArmorEffect_2;
            var any2 = config.FrostArmorEffect_3;
            var any3 = config.FrostArmorEffect_4;
            var any4 = config.FrostArmorEffect_5;

            var armor = new EffectiveEquipment(player);
            if (armor[0].type == 684 && armor[1].type == 685 && armor[2].type == 686 && Timer % any4 == 0)
            {
                var postion = player.Center + new Vector2(Main.rand.Next(-860, 861), -600f);
                var index = Collect.MyNewProjectile(null, postion, Vector2.UnitY, any, any2, any3, player.whoAmI, 0f, Main.rand.Next(3));
                CProjectile.Update(index);
            }
        }
    }

    public void HallowedArmorEffect(NpcStrikeEventArgs args)
    {
        var any = config.HallowedArmorEffect;
        var any2 = config.HallowedArmorEffect_2;
        var any3 = config.HallowedArmorEffect_3;
        var any4 = config.HallowedArmorEffect_Time;

        if (args.KnockBack == 1.14514f || Main.player[args.Player.whoAmI].ownedProjectileCounts[any2] + Main.player[args.Player.whoAmI].ownedProjectileCounts[any3] >= 75)
        {
            return;
        }
        var armor = new EffectiveEquipment(args.Player);
        if ((armor[1].type == 551 || armor[1].type == 4900) && (armor[2].type == 552 || armor[2].type == 4901) && (armor[0].type == 559 || armor[0].type == 553 || armor[0].type == 558 || armor[0].type == 4873 || armor[0].type == 4896 || armor[0].type == 4897 || armor[0].type == 4898 || armor[0].type == 4899) && Timer % any4 == 0)
        {
            if (Collect.cplayers[args.Player.whoAmI].HallowedArmorState)
            {
                var damage = (int) (args.Damage * any);
                var num = Main.rand.NextDouble();
                var val = args.Npc.Center + (new Vector2((float) Math.Cos(num * 6.2831854820251465), (float) Math.Sin(num * 6.2831854820251465)) * 300f);
                var velocity = Terraria.Utils.SafeNormalize(args.Npc.Center - val, Vector2.Zero) * 20f;
                var index = Collect.MyNewProjectile(null, val, velocity, any2, damage, 1.14514f, args.Player.whoAmI);
                CProjectile.Update(index);
            }
            else
            {
                var damage = (int) (args.Damage * any);
                var num2 = Main.rand.NextDouble();
                var val2 = args.Npc.Center + (new Vector2((float) Math.Cos(num2 * 6.2831854820251465), (float) Math.Sin(num2 * 6.2831854820251465)) * 300f);
                var velocity2 = Terraria.Utils.SafeNormalize(args.Npc.Center - val2, Vector2.Zero) * 18f;
                var index2 = Collect.MyNewProjectile(null, val2, velocity2, any3, damage, 1.14514f, args.Player.whoAmI);
                CProjectile.Update(index2);
            }
        }
    }

    public void TurtleArmorEffect(Player player)
    {
        var Any2 = config.TurtleArmorEffect_2;//海龟套弹幕ID
        var Any3 = config.TurtleArmorEffect_3;//海龟套弹幕伤害
        var Any4 = config.TurtleArmorEffect_4;//海龟套弹幕间隔

        var armor = new EffectiveEquipment(player);
        var flag = armor[0].type == 1316 && armor[1].type == 1317 && armor[2].type == 1318;
        if (flag && Timer % (Any4 * 60) == 0)
        {
            var num = Main.rand.Next(15, 25);
            for (var i = 0; i < num; i++)
            {
                var val = Terraria.Utils.RotatedBy(Vector2.UnitY, (double) (((float) Math.PI * 2f / num * i) + ((float) Math.PI * 2f / (num * 2))), default) * ((Terraria.Utils.NextFloat(Main.rand) * 3f) + 9f);
                if (val.Y > 0f)
                {
                    val.Y *= 0.5f;
                }
                var index = Collect.MyNewProjectile(Projectile.GetNoneSource(), player.Center, val, Any2, Any3, 5f, player.whoAmI);
                CProjectile.Update(index);
            }
        }
    }

    public void TikiArmorEffect(Player? pl, ProjectileAiUpdateEventArgs? args, int mode = 0)
    {
        var Any2 = config.TikiArmorEffect_2;
        var Any3 = config.TikiArmorEffect_3;
        var Any4 = config.TikiArmorEffect_4;

        if (args != null)
        {
            var armor = new EffectiveEquipment(Main.player[args.Projectile.owner]);
            var val = Main.player[args.Projectile.owner];
            var flag = armor[0].type == 1159 && armor[1].type == 1160 && armor[2].type == 1161;
            int num;
            int num2;
            if (mode == 0)
            {
                num = 13;
                num2 = 48;
            }
            else
            {
                num = 20;
                num2 = 70;
            }
            if (flag && args.Projectile.ai[0] >= num && args.Projectile.ai[0] <= num2 && args.Projectile.ai[0] % 3f == 0f && Timer % Any4 == 0)
            {
                var list = new List<Vector2>();
                Projectile.FillWhipControlPoints(args.Projectile, list);
                if (list.Count < 2) return;
                var val2 = list[^2];
                var index = Collect.MyNewProjectile(null, val2, (val2 - val.Center) * 0.004f, Any2, (int) (args.Projectile.damage * Any3), 0f, val.whoAmI);
                CProjectile.Update(index);
            }
            return;
        }
    }

    public void BeetleArmorEffect(Player? player, PlayerDamageEventArgs? e, NpcStrikeEventArgs? args)
    {
        var any2 = config.BeetleArmorEffect_2;
        var any4 = config.BeetleArmorEffect_4;
        var any6 = Math.Max(1, config.BeetleArmorEffect_6);
        if (player != null) return;
        if (e != null)
        {
            TryBeetleHealing(e);
            return;
        }
        if (!config.BeetleStrike) return;
        var armor3 = new EffectiveEquipment(args!.Player);
        var flag2 = armor3[0].type == 2199 && (armor3[1].type == 2200 || armor3[1].type == 2201) && armor3[2].type == 2202;
        var flag3 = false;
        for (var i = 3; i < 10; i++)
        {
            if (armor3[i].type == 938 || armor3[i].type == 3998 || armor3[i].type == 3997)
            {
                flag3 = true;
                break;
            }
        }
        if (flag2 && args.KnockBack != 20.114f && Timer % any6 == 0)
        {
            var num2 = Main.rand.NextDouble();
            var val = args.Npc.Center + (new Vector2((float) Math.Cos(num2 * 6.2831854820251465), (float) Math.Sin(num2 * 6.2831854820251465)) * 250f);
            var velocity = Terraria.Utils.SafeNormalize(args.Npc.Center - val, Vector2.Zero) * 20f;
            var index = Collect.MyNewProjectile(Projectile.GetNoneSource(), val, velocity, any4, flag3 ? ((int) (args.Damage * any2)) : ((int) (args.Damage * 0.45f)), 20.114f, args.Player.whoAmI);
            CProjectile.Update(index);
        }
    }

    public void ShroomiteArmorEffect(Projectile? projectile, NpcStrikeEventArgs? args)
    {
        if (config.ShroomiteArmorEffect)
        {
            var any4 = config.ShroomiteArmorEffect_4;
            if (Timer % any4 == 0)
            {
                var any = config.ShroomiteArmorEffect_1;
                var any2 = config.ShroomiteArmorEffect_2;
                var any3 = config.ShroomiteArmorEffect_3;

                Vector2 val;
                if (projectile != null)
                {
                    if (Main.player[projectile.owner].ownedProjectileCounts[any] >= 100 || projectile.knockBack == any3)
                    {
                        return;
                    }
                    var armor = new EffectiveEquipment(Main.player[projectile.owner]);
                    var flag = (armor[0].type == 1546 || armor[0].type == 1547 || armor[0].type == 1548) && armor[1].type == 1549 && armor[2].type == 1550;
                    var flag2 = projectile.type == 90 || projectile.type == 92 || projectile.type == 640 || projectile.type == 631;
                    if (!(!flag2 && flag) || !projectile.ranged)
                    {
                        return;
                    }
                    val = projectile.Center - Main.player[projectile.owner].Center;
                    if (((Vector2) val).LengthSquared() <= 921600f)
                    {
                        var num = Main.rand.Next(1, 5);
                        for (var i = 0; i < num; i++)
                        {
                            var unitY = Vector2.UnitY;
                            var num2 = (double) ((float) Math.PI * 2f / num * i) + (Main.time % 3.0);
                            val = default;
                            var velocity = Terraria.Utils.RotatedBy(unitY, num2, val) * 20f;
                            var index = Collect.MyNewProjectile(Projectile.GetNoneSource(), projectile.Center, velocity, any, (int) (projectile.damage * any2), any3, projectile.owner);
                            CProjectile.Update(index);
                        }
                    }

                }
                else
                {
                    if (args!.Player.ownedProjectileCounts[any] >= 100 || args.KnockBack == any3)
                    {
                        return;
                    }
                    var armor2 = new EffectiveEquipment(args.Player);
                    if ((armor2[0].type == 1546 || armor2[0].type == 1547 || armor2[0].type == 1548) && armor2[1].type == 1549 && armor2[2].type == 1550)
                    {
                        var num3 = Main.rand.Next(1, 4);
                        for (var j = 0; j < num3; j++)
                        {
                            var unitY2 = Vector2.UnitY;
                            var num4 = (double) ((float) Math.PI * 2f / num3 * j) + (Main.time % 3.14);
                            val = default;
                            var val2 = Terraria.Utils.RotatedBy(unitY2, num4, val) * 70f;
                            var index2 = Collect.MyNewProjectile(null, args.Npc.Center + val2, Vector2.Zero, any, (int) (args.Damage * any2), any3, args.Player.whoAmI);
                            CProjectile.Update(index2);
                        }
                    }
                }
            }
        }
    }

    public void SpectreArmorEffect(Player player)
    {
        var cp = Collect.cplayers[player.whoAmI];
        var armor = new EffectiveEquipment(player);
        bool set = !player.dead && armor[1].type == 1504 && armor[2].type == 1505;
        bool hood = set && armor[0].type == 1503;
        bool mask = set && armor[0].type == 2189;
        if (hood || mask)
            foreach (var buff in config.SpectreArmorEffectList)
                cp.me.SetBuff(buff, 180, false);

        int mana = mask && config.EnableSpectreArmorEffect_2 ? Math.Clamp(config.SpectreArmorEffect, 0, 200) : 0;
        if (cp.ExtraMana != mana)
        {
            RemoveSpectreMana(cp);
            if (mana > 0)
            {
                player.statManaMax += mana;
                cp.ExtraMana = mana;
                NetMessage.SendData(42, -1, -1, null, player.whoAmI);
            }
        }

        bool enabled = hood && config.EnableSpectreArmorEffect_1 || mask && config.EnableSpectreArmorEffect_2;
        int index = cp.SpectreArmorEffectProjIndex;
        var existing = index >= 0 && index < Collect.cprojs.Length ? Collect.cprojs[index] : null;
        bool valid = existing is SpectreArmorProj && existing.isActive && existing.proj.owner == player.whoAmI;
        if (!enabled)
        {
            if (valid) existing!.CKill();
            cp.SpectreArmorEffectProjIndex = -1;
        }
        else if (!valid)
        {
            cp.SpectreArmorEffectProjIndex = SpectreArmorProj.NewCProjectile(
                player.Center + Vector2.UnitY * 100f, Vector2.Zero, player.whoAmI, Array.Empty<float>(), 1)?.proj.whoAmI ?? -1;
        }
    }

    public void SpookyArmorEffect(ProjectileAiUpdateEventArgs args, int mode = 0)
    {
        if (config.SpookyArmorEffect)
        {
            var any = config.SpookyArmorEffect_2; //阴森套白天弹幕
            var any2 = config.SpookyArmorEffect_3; //阴森套晚上弹幕
            var any3 = config.SpookyArmorEffect_4; //阴森套弹幕伤害
            var any4 = config.SpookyArmorEffect_5; //阴森套弹幕间隔

            var armor = new EffectiveEquipment(Main.player[args.Projectile.owner]);
            var val = Main.player[args.Projectile.owner];
            var flag = armor[0].type == 1832 && armor[1].type == 1833 && armor[2].type == 1834;
            var num = (mode == 0) ? 13 : 35;
            var num2 = (mode == 0) ? 48 : 70;
            var type = Main.dayTime ? any : any2;
            if (flag && args.Projectile.ai[0] >= num && args.Projectile.ai[0] <= num2 && args.Projectile.ai[0] % 4f == 0f && Timer % any4 == 0)
            {
                var list = new List<Vector2>();
                Projectile.FillWhipControlPoints(args.Projectile, list);
                if (list.Count < 2) return;
                var val2 = list[^2];
                var index = Collect.MyNewProjectile(null, val2, (val2 - val.Center) * 0.008f, type, (int) (args.Projectile.damage * any3), 0f, val.whoAmI);
                CProjectile.Update(index);
            }
        }
    }


    public void HivePack(Player player)
    {
        if (config.HivePack)
        {
            var any7 = config.HivePack_Time1;
            if (Timer % any7 == 0 && Timer % 4 == 0 && Main.rand.Next(config.HiveChance) == 0)
            {
                Honey.NewCProjectile(player.Center, -Terraria.Utils.RotatedByRandom(Vector2.UnitY, 1.5707963705062866) * 7f, 2, player.whoAmI, new float[1]);
            }
        }
    }

    public void RoyalGel(Player player)
    {
        if (config.RoyalGel && config.RoyalGelList.Length > 0 && Timer % config.RoyalGel_Timer == 0)
        {
            if (Main.rand.Next(1, 101) <= config.RoyalGel_rand)
            {
                var itemList = config.RoyalGelList;
                var list = itemList[Main.rand.Next(itemList.Length)];

                {
                    var spawnPos = player.Center + new Vector2(Main.rand.Next(-860, 861), -600f);
                    if (!WorldGen.InWorld((int)spawnPos.X / 16, (int)spawnPos.Y / 16, 2)) return;
                    var num = Item.NewItem(null, spawnPos, list, 1, 0, NewItemOwnership.None, null, null, false);
                    if ((uint)num >= Main.maxItems || !Main.item[num].active) return;
                    balance?.Spawned(ChallengerBalanceBridge.Royal, num, list);
                    Main.item[num].color = new Color(Main.rand.Next(256), Main.rand.Next(256), Main.rand.Next(256));
                    TSPlayer.All.SendData((PacketTypes) 88, null, num, 1f, 0f, 0f, 0);
                }
            }
        }
    }

    public void CthulhuShield(Player player)
    {
        var time = config.CthulhuShieldTime;

        if (player.dashDelay == -1 && Timer - Collect.cplayers[player.whoAmI].CthulhuShieldTime >= (time * 60))
        {
            NetMessage.SendData(62, -1, -1, null, player.whoAmI, 2f, 0f, 0f, 0, 0, 0);
            Collect.cplayers[player.whoAmI].CthulhuShieldTime = (int) Timer;
        }
        if (Timer - Collect.cplayers[player.whoAmI].CthulhuShieldTime == (time * 60))
        {
            SendPlayerText(TShock.Players[player.whoAmI], "冲刺类饰品冷却完成", new Color(255, 183, 183), player.Center);
        }
    }

    public void WormScarf(Player player, Config config)
    {
        if (config.EnableWormScarf)//是否关闭蠕虫围巾免疫
        {
            if (player == null || !config.EnableWormScarf)
            {
                return;
            }

            var c = Math.Min(config.WormScarfImmuneList_2, Math.Min(player.buffType.Length, player.buffTime.Length)); //遍历前多少个数量
            var List = config.WormScarfImmuneList; //免疫的BUFFID
            var flag = false;
            for (var i = 0; i < c; i++)
            {
                if (List.Contains(player.buffType[i]))
                {
                    flag = true;
                    player.buffType[i] = 0;
                    player.buffTime[i] = 0;
                }
            }
            if (flag) { TShock.Players[player.whoAmI].SendData((PacketTypes) 50, "", player.whoAmI, 0f, 0f, 0f, 0); }
        }
        foreach (var effect in config.WormScarfSetBuff) { TShock.Players[player.whoAmI].SetBuff(effect, 180, false); }
    }

    private void VolatileGelatin(NpcStrikeEventArgs args)
    {
        var cp = Collect.cplayers[args.Player.whoAmI];
        if (!config.GelDrops || config.GelChance == 0 || Timer < cp.NextGelDrop || config.VolatileGelatin.Length == 0 || !args.Npc.CanBeChasedBy() || args.Npc.SpawnedFromStatue)
        {
            return;
        }

        if (config.GelChance < 100 && Main.rand.Next(100) >= config.GelChance) return;
        var randomIndex = Main.rand.Next(config.VolatileGelatin.Length);
        var itemId = config.VolatileGelatin[randomIndex];

        // 创建掉落物，使用随机选中的itemId
        int slot = Item.NewItem(null, args.Npc.Center, itemId, 1, 0, NewItemOwnership.None, null, null, false);
        if ((uint)slot < Main.maxItems && Main.item[slot] is { active: true } item && item.type == itemId)
        {
            cp.NextGelDrop = Timer + config.GelCooldown;
            balance?.Spawned(ChallengerBalanceBridge.VolatileGel, slot, itemId);
        }
    }



    public void DisplayTips(TSPlayer tsplayer, short type)
    {
        switch (type)
        {
            case 88:
            case 4008:
            case 410:
            case 411:
                SendPlayerText(tsplayer, "【挖矿套装】\n挑战模式奖励：给予永久的挖矿、糖果冲刺Buff\n启用连锁挖矿能力", new Color(91, 101, 132), Main.player[tsplayer.Index].Center + new Vector2(0f, -24f));
                break;
            case 2367:
            case 2368:
            case 2369:
                SendPlayerText(tsplayer, "【垂钓套装】\n挑战模式奖励：给予永久的声纳、钓鱼、宝匣、镇\n定Buff", new Color(91, 101, 132), Main.player[tsplayer.Index].Center + new Vector2(0f, -24f));
                break;
            case 256:
            case 257:
            case 258:
                SendPlayerText(tsplayer, "【忍者套装】\n挑战模式奖励：有四分之一概率闪避非致命伤害并\n释放烟雾", Color.Black, Main.player[tsplayer.Index].Center + new Vector2(0f, -24f));
                break;
            case 3374:
            case 3375:
            case 3376:
                SendPlayerText(tsplayer, "【化石套装】\n挑战模式奖励：在头上召唤一个琥珀光球，向敌人\n抛出极快的闪电矢", new Color(232, 205, 119), Main.player[tsplayer.Index].Center + new Vector2(0f, -32f));
                break;
            case 792:
            case 793:
            case 794:
                SendPlayerText(tsplayer, "【猩红套装】\n挑战模式奖励：暴击时从周围每个敌怪处吸取一定\n血量随着敌怪数目增多吸血量-1，冷却 5秒", new Color(209, 46, 93), Main.player[tsplayer.Index].Center + new Vector2(0f, -24f));
                break;
            case 100:
            case 101:
            case 102:
            case 956:
            case 957:
            case 958:
                SendPlayerText(tsplayer, "【暗影套装】\n挑战模式奖励：暴击时从玩家周围生成吞噬怪飞弹\n攻击周围敌人，冷却 1秒", new Color(95, 91, 207), Main.player[tsplayer.Index].Center + new Vector2(0f, -24f));
                break;
            case 123:
            case 124:
            case 125:
                SendPlayerText(tsplayer, "【陨石套装】\n挑战模式奖励：暴击时恢复些许魔力，间歇地降下\n高伤害落星攻击敌人", new Color(128, 15, 12), Main.player[tsplayer.Index].Center + new Vector2(0f, -24f));
                break;
            case 228:
            case 229:
            case 230:
            case 960:
            case 961:
            case 962:
                SendPlayerText(tsplayer, "【丛林套装】\n挑战模式奖励：间歇地从玩家周围生成伤害性的孢子", new Color(101, 151, 8), Main.player[tsplayer.Index].Center + new Vector2(0f, -16f));
                break;
            case 151:
            case 152:
            case 153:
            case 959:
                SendPlayerText(tsplayer, "【死灵套装】\n挑战模式奖励：受到伤害时，向四周飞溅骨头；攻\n击时偶尔发射骨箭", new Color(113, 113, 36), Main.player[tsplayer.Index].Center + new Vector2(0f, -24f));
                break;
            case 2361:
            case 2362:
            case 2363:
                SendPlayerText(tsplayer, "【蜜蜂套装】\n挑战模式奖励：给予永久的蜂蜜增益；不间断地向\n四周撒蜂糖罐，玩家接触后回血并给予15秒蜂蜜增\n益；对玩家自身的治疗量略低于对其他玩家", new Color(232, 229, 74), Main.player[tsplayer.Index].Center + new Vector2(0f, -32f));
                break;
            case 3266:
            case 3267:
            case 3268:
                SendPlayerText(tsplayer, "【黑曜石套装】\n挑战模式奖励：因为盗贼的祝福，掉落物会尝试掉落两次\n(仅对非boss生物和非高血量怪物有效)", new Color(90, 83, 160), Main.player[tsplayer.Index].Center + new Vector2(0f, -24f));
                break;
            case 231:
            case 232:
            case 233:
                SendPlayerText(tsplayer, "【狱炎套装】\n挑战模式奖励：免疫岩浆，给予永久的地狱火增益", new Color(255, 27, 0), Main.player[tsplayer.Index].Center + new Vector2(0f, -16f));
                break;
            case 2370:
            case 2371:
            case 2372:
                SendPlayerText(tsplayer, "【蜘蛛套装】\n挑战模式奖励：攻击时，给予敌人中毒和剧毒减益\n，按“up”键生成一个毒牙药水瓶，砸中敌人时爆炸", new Color(184, 79, 29), Main.player[tsplayer.Index].Center + new Vector2(0f, -32f));
                break;
            case 4982:
            case 4983:
            case 4984:
                SendPlayerText(tsplayer, "【水晶刺客套装】\n挑战模式奖励：当有敌人在附近时，自身释放出水\n晶碎片；若玩家被击中，释放出更强大的碎片", new Color(221, 83, 146), Main.player[tsplayer.Index].Center + new Vector2(0f, -24f));
                break;
            case 3776:
            case 3777:
            case 3778:
                SendPlayerText(tsplayer, "【禁戒套装】\n挑战模式奖励：释放自动寻的灵焰魂火攻击附近的\n敌人", new Color(222, 171, 26), Main.player[tsplayer.Index].Center + new Vector2(0f, -24f));
                break;
            case 684:
            case 685:
            case 686:
                SendPlayerText(tsplayer, "【寒霜套装】\n挑战模式奖励：你周围开始下雪", new Color(31, 193, 229), Main.player[tsplayer.Index].Center + new Vector2(0f, -16f));
                break;
            case 551:
            case 552:
            case 553:
            case 558:
            case 559:
            case 4873:
            case 4896:
            case 4897:
            case 4898:
            case 4899:
            case 4900:
            case 4901:
                SendPlayerText(tsplayer, "【神圣套装】\n挑战模式奖励：击中敌人时召唤光与暗剑气，输入\n“/cf”切换剑气类型", new Color(179, 179, 203), Main.player[tsplayer.Index].Center + new Vector2(0f, -16f));
                break;
            case 1001:
            case 1002:
            case 1003:
            case 1004:
            case 1005:
            case 5524:
                SendPlayerText(tsplayer, "【叶绿套装】\n挑战模式奖励：释放不精确的叶绿水晶矢，丛林之\n力给予持续再生增益", new Color(103, 209, 0), Main.player[tsplayer.Index].Center + new Vector2(0f, -24f));
                break;
            case 1316:
            case 1317:
            case 1318:
                SendPlayerText(tsplayer, "【海龟套装】\n挑战模式奖励：给予持续铁皮增益，自动在附近释放爆\n炸碎片", new Color(169, 104, 69), Main.player[tsplayer.Index].Center + new Vector2(0f, -24f));
                break;
            case 1159:
            case 1160:
            case 1161:
                SendPlayerText(tsplayer, "【提基套装】\n挑战模式奖励：有效命中蓄力治疗自身，在鞭子的轨迹上留\n下孢子", Color.Green, Main.player[tsplayer.Index].Center + new Vector2(0f, -24f));
                break;
            case 2199:
            case 2200:
            case 2201:
            case 2202:
                SendPlayerText(tsplayer, "【甲虫套装】\n挑战模式奖励：受伤后限额治疗附近同队玩家并给予增益；\n治疗有冷却，保留攻击弹幕及圣骑士盾联动", new Color(101, 75, 120), Main.player[tsplayer.Index].Center + new Vector2(0f, -32f));
                break;
            case 1546:
            case 1547:
            case 1548:
            case 1549:
            case 1550:
                SendPlayerText(tsplayer, "【蘑菇套装】\n挑战模式奖励：射弹会不稳定地留下蘑菇", new Color(47, 36, 237), Main.player[tsplayer.Index].Center + new Vector2(0f, -16f));
                break;
            case 1503:
            case 1504:
            case 1505:
            case 2189:
                SendPlayerText(tsplayer, "【幽魂套装】\n挑战模式奖励：兜帽有效命中蓄力治疗自身或同队玩家；\n保留幽魂攻击，面具魔力加成由配置决定", new Color(166, 169, 218), Main.player[tsplayer.Index].Center + new Vector2(0f, -24f));
                break;
            case 1832:
            case 1833:
            case 1834:
                SendPlayerText(tsplayer, "【阴森套装】\n挑战模式奖励：使用鞭子时，甩出蝙蝠或南\n瓜头", new Color(85, 75, 126), Main.player[tsplayer.Index].Center + new Vector2(0f, -24f));
                break;
            case 3090:
                SendPlayerText(tsplayer, "【皇家凝胶】\n挑战模式奖励：天空开始下凝胶小雨", new Color(0, 189, 238), Main.player[tsplayer.Index].Center + new Vector2(0f, 0f));
                break;
            case 3097:
                SendPlayerText(tsplayer, string.Format("【克苏鲁之盾】\n挑战模式奖励：冲刺时获得一小段无敌时间，冷却\n{0}秒", config.CthulhuShieldTime), new Color(255, 199, 199), Main.player[tsplayer.Index].Center + new Vector2(0f, 0f));
                break;
            case 977:
                SendPlayerText(tsplayer, string.Format("【分趾袜】\n挑战模式奖励：冲刺时获得一小段无敌时间，冷却\n{0}秒", config.CthulhuShieldTime), new Color(255, 199, 199), Main.player[tsplayer.Index].Center + new Vector2(0f, 0f));
                break;
            case 984:
                SendPlayerText(tsplayer, string.Format("【忍者大师装备】\n挑战模式奖励：冲刺时获得一小段无敌时间，冷却\n{0}秒", config.CthulhuShieldTime), new Color(255, 199, 199), Main.player[tsplayer.Index].Center + new Vector2(0f, 0f));
                break;
            case 3223:
                SendPlayerText(tsplayer, "【混乱之脑】\n挑战模式奖励：输入“/cf”混乱周围所有敌怪", new Color(241, 108, 108), Main.player[tsplayer.Index].Center + new Vector2(0f, 0f));
                break;
            case 3224:
                SendPlayerText(tsplayer, "【蠕虫围巾】\n挑战模式奖励：免疫寒冷，霜火，灵液和咒火", new Color(166, 127, 231), Main.player[tsplayer.Index].Center + new Vector2(0f, 0f));
                break;
            case 5113:
                SendPlayerText(tsplayer, "【收音机零件】\n挑战模式奖励：输入“/cf”收听天气预报，在困难\n模式中可以收听世界先知预报", new Color(167, 218, 251), Main.player[tsplayer.Index].Center + new Vector2(0f, 0f));
                break;
            case 3333:
                SendPlayerText(tsplayer, "【蜜蜂背包】\n挑战模式奖励：不间断地向四周扔出毒蜂罐，爆炸\n后释放一只蜜蜂", new Color(232, 229, 74), Main.player[tsplayer.Index].Center);
                break;
            case 1321:
            case 4002:
            case 4006:
                SendPlayerText(tsplayer, "【箭袋】\n挑战模式奖励：无限补充弹药，额外获得BUFF", new Color(232, 229, 74), Main.player[tsplayer.Index].Center);
                break;
            case 4987:
                SendPlayerText(tsplayer, "【挥发明胶】\n挑战模式奖励：击中敌人有概率掉落碎魔晶，珍珠\n石，凝胶等", new Color(232, 229, 74), Main.player[tsplayer.Index].Center);
                break;
        }
    }

    private void OnGreetPlayer(GreetPlayerEventArgs args)
    {
        if ((uint)args.Who >= Collect.cplayers.Length || TShock.Players[args.Who] is not { } session) return;
        if (Collect.cplayers[args.Who] is not { isActive: true } current || !ReferenceEquals(current.me, session))
        {
            Collect.cplayers[args.Who] = new CPlayer(session, tips: true);
        }
        if (config.enableChallenge)
        {
            TShock.Players[args.Who].SendMessage("世界已开启挑战模式，祝您好运！", new Color(255, 82, 165));
        }
        else
        {
            TShock.Players[args.Who].SendMessage("世界已关闭挑战模式，快乐游玩吧", new Color(82, 155, 119));
        }
    }

    private void OnServerLeave(LeaveEventArgs args)
    {
        if (args != null)
        {
            veins.Remove(args.Who);
            foreach (var pair in bonusLoot)
                if (pair.Value.Player.Index == args.Who) bonusLoot.Remove(pair.Key);
            BloodBagProj.ClearAll(args.Who);
        }
        if (args == null || TShock.Players[args.Who] == null)
        {
            return;
        }
        try
        {
            if (Collect.cplayers[args.Who] != null)
            {
                StopArmorEffects(Collect.cplayers[args.Who]);
                for (var i = 0; i < 1000; i++)
                {
                    if (Collect.cprojs[i] != null && Collect.cprojs[i].isActive && Collect.cprojs[i].proj.owner == args.Who)
                    {
                        Collect.cprojs[i].CKill();
                    }
                }
                Collect.cplayers[args.Who].isActive = false;
            }
        }
        catch (Exception ex)
        {
            Console.WriteLine("Challenger.OnServerLeave异常3：" + ex.Message);
            TShock.Log.Error("Challenger.OnServerLeave异常3：" + ex.Message);
        }

    }

    private void OnGameUpdate(EventArgs args)
    {
        Drain();
        ProcessMining();
        BloodBagProj.UpdateAll();
        Timer++;
        foreach (var cp in Collect.cplayers)
        {
            if (cp == null || !cp.isActive) continue;
            UpdateArmorSurvival(cp.me.TPlayer);
            if (!config.enableChallenge || !config.enableArmorEffect || cp.me.TPlayer.dead) StopArmorEffects(cp);
            else if (Timer % 5 == 0) SpectreArmorEffect(cp.me.TPlayer);
        }
        if (!config.enableChallenge || !config.enableArmorEffect) { return; }
        if (Collect.worldevent != 0)
        {
            switch (Collect.worldevent)
            {
                case 1:
                    if (Main.time == 1.0 && !Main.dayTime)
                    {
                        TSPlayer.Server.SetFullMoon();
                        Collect.worldevent = 0;
                    }
                    break;
                case 2:
                    if (Main.time == 1.0 && !Main.dayTime)
                    {
                        TSPlayer.Server.SetBloodMoon(true);
                        Collect.worldevent = 0;
                    }
                    break;
                case 3:
                    if (Main.time == 1.0 && Main.dayTime)
                    {
                        TSPlayer.Server.SetEclipse(true);
                        Collect.worldevent = 0;
                    }
                    break;
                case 4:
                    if (Main.time == 1.0 && !Main.dayTime)
                    {
                        if (!LanternNight.LanternsUp) LanternNight.ToggleManualLanterns();
                        Collect.worldevent = 0;
                    }
                    break;
                case 5:
                    if (Main.time == 1.0 && !Main.dayTime)
                    {
                        WorldGen.spawnMeteor = false;
                        WorldGen.dropMeteor();
                        Collect.worldevent = 0;
                    }
                    break;
            }
        }
        var players = TShock.Players;
        if (players != null)
        {
            foreach (var val in players)
            {
                if (val == null || !val.Active || !val.IsLoggedIn || val.TPlayer.dead || Collect.cplayers[val.Index] == null || !Collect.cplayers[val.Index].isActive)
                {
                    continue;
                }
                var tPlayer = val.TPlayer;
                var stringBuilder = new StringBuilder();
                stringBuilder.Append(EffectiveEquipment.GetArmor(tPlayer, 0).type).Append(EffectiveEquipment.GetArmor(tPlayer, 1).type).Append(EffectiveEquipment.GetArmor(tPlayer, 2).type);
                switch (stringBuilder.ToString())
                {
                    case "228229230":
                    case "960961962":
                    case "228961230":
                    case "228229962":
                    case "960229230":
                    case "960961230":
                    case "960229962":
                    case "228961962":
                        this.JungleArmorEffect(tPlayer);
                        break;
                    case "231232233":
                        this.MoltenArmor(tPlayer, config);
                        break;
                    case "236723682369":
                        this.AnglerArmorEffect(tPlayer);
                        break;
                    case "236123622363":
                        this.BeeArmorEffect(tPlayer);
                        break;
                    case "123124125":
                        this.MeteorArmorEffect(null, tPlayer);
                        break;
                    case "237023712372":
                        this.SpiderArmorEffect(null, tPlayer);
                        break;
                    case "377637773778":
                        this.ForbiddenArmorEffect(tPlayer);
                        break;
                    case "498249834984":
                        this.CrystalAssassinArmorEffect(tPlayer, null);
                        break;
                    case "684685686":
                        this.FrostArmorEffect(tPlayer);
                        break;
                    default:
                        if (Timer % 5 == 0)
                        {
                            this.MiningArmor(tPlayer, config);
                            if (config.TurtleShards) this.TurtleArmorEffect(tPlayer);
                        }
                        break;
                }
                if (Timer % 5 == 0) this.FossilArmorEffect(tPlayer);
                bool refilled = false;
                var armor = new EffectiveEquipment(tPlayer);
                for (var j = 3; j < 10; j++)
                {
                    int accessory = armor[j].type;
                    if (Timer % 4 != 0 && accessory is not (1321 or 4002 or 4006 or 3090 or 3333)) continue;
                    switch (accessory)
                    {
                        case 1321:
                        case 4002:
                        case 4006:
                            if (!refilled) this.RefillArrow(tPlayer);
                            refilled = true;
                            break;
                        case 3333:
                            this.HivePack(tPlayer);
                            break;
                        case 3090:
                            this.RoyalGel(tPlayer);
                            break;
                        case 3224:
                            this.WormScarf(tPlayer, config);
                            break;
                        case 3097:
                        case 977:
                        case 984:
                            this.CthulhuShield(tPlayer);
                            break;
                    }
                }
            }
        }
    }

    private void OnHoldItem(object? sender, PlayerSlotEventArgs e)
    {
        if (e.Handled || e.Player.Index < 0 || e.Player.Index >= 255 || e.PlayerId != e.Player.Index)
            return;
        var cp = Collect.cplayers[e.Player.Index];
        if (e.Slot == 58 && e.Stack != 0 && config.enableChallenge && config.enableArmorEffect && cp != null && cp.isActive && cp.tips)
        {
            this.DisplayTips(e.Player, e.Type);
        }
    }

    private void OnNpcStrike(NpcStrikeEventArgs args)
    {
        if (!config.enableChallenge)
        {
            return;
        }
        if (args.Handled || args.Damage <= 0 || args.Player == null || args.Player.dead || !args.Player.active ||
            (uint)args.Player.whoAmI >= Collect.cplayers.Length || Collect.cplayers[args.Player.whoAmI] is not { isActive: true }
            || (uint)args.Npc.whoAmI >= Collect.cnpcs.Length) return;
        if (config.enableArmorEffect) OnEquipmentStrike(args);
        if (BossAIModded.LegacyAllowed(config, args.Npc.type) && Collect.cnpcs[args.Npc.whoAmI] is { isActive: true } ai)
            ai.WhenHurtByPlayer(args);
    }

    private void OnEquipmentStrike(NpcStrikeEventArgs args)
    {
        TryArmorHitHealing(args);
        switch (EffectiveEquipment.GetArmor(args.Player, 2).type)
        {
            case 794:
                if (config.CrimsonBurst) this.CrimsonArmorEffect(args);
                break;
            case 100:
            case 958:
                if (config.ShadowBurst) this.ShadowArmorEffect(args);
                break;
            case 125:
                this.MeteorArmorEffect(args, null);
                break;
            case 3268:
                this.ObsidianArmorEffect(args);
                break;
            case 153:
                this.NecroArmor(null, args);
                break;
            case 2372:
                if (config.SpiderDebuffs) this.SpiderArmorEffect(args, null);
                break;
            case 552:
            case 4901:
                if (config.HallowedBlades) this.HallowedArmorEffect(args);
                break;
            case 2202:
                this.BeetleArmorEffect(null, null, args);
                break;
            case 1550:
                this.ShroomiteArmorEffect(null, args);
                break;
        }
        var armor = new EffectiveEquipment(args.Player);
        for (var i = 3; i < 10; i++)
        {
            var type = armor[i].type;
            var num = type;
            if (num == 4987)
            {
                VolatileGelatin(args);
                break;
            }
        }
    }

    private void OnNPCKilled(object? sender, KilledEventArgs e)
    {
        if (config.enableChallenge && (uint)e.Npc.whoAmI < Collect.cnpcs.Length)
        {
            var npc = e.Npc;
            if (bonusLoot.Remove(npc.whoAmI, out var mark) && mark.Generation == npc.generation && CanDropExtra(npc)
                && mark.Player.Active && mark.Player.IsLoggedIn && TShock.Players[mark.Player.Index] == mark.Player
                && mark.Player.Account?.ID == mark.Account)
            {
                using (balance?.Drops(mark.Player, ChallengerBalanceBridge.Bonus))
                    npc.NPCLoot_DropItems(mark.Player.TPlayer);
            }
            if (BossAIModded.LegacyAllowed(config, npc.type) && Collect.cnpcs[npc.whoAmI] != null && Collect.cnpcs[npc.whoAmI].isActive)
            {
                Collect.cnpcs[npc.whoAmI].OnKilled();
            }
        }
    }

    private readonly Dictionary<int,(byte Generation,int Type)> existingNpcs = new();

    internal static (int Life, int Max) ScaleNewLife(int life, int maximum, float multiplier)
    {
        int scaled = (int)Math.Clamp(maximum * (double)multiplier, 1, int.MaxValue / 4);
        return (life <= 0 ? 0 : (int)Math.Clamp((long)life * scaled / maximum, 1L, scaled), scaled);
    }

    private void OnNPCAI(NpcAiUpdateEventArgs args)
    {
        if (!config.enableChallenge)
        {
            return;
        }
        if ((uint)args.Npc.whoAmI >= Collect.cnpcs.Length) return;
        if (BossAIModded.LegacyAllowed(config, args.Npc.type))
        {
            if (Collect.cnpcs[args.Npc.whoAmI] == null || !Collect.cnpcs[args.Npc.whoAmI].isActive)
            {
                bool existing = existingNpcs.Remove(args.Npc.whoAmI, out var original)
                    && original == (args.Npc.generation, args.Npc.type);
                if (!existing && args.Npc.lifeMax > 5 && !args.Npc.friendly && !args.Npc.townNPC && !Collect.noneedlifeNPC.Contains(args.Npc.type))
                {
                    (args.Npc.life, args.Npc.lifeMax) = ScaleNewLife(args.Npc.life, args.Npc.lifeMax, config.lifeXnum);
                    args.Npc.netUpdate = true;
                }
                Collect.cnpcs[args.Npc.whoAmI] = args.Npc.type switch
                {
                    // 史莱姆王和克眼只由内置 Boss AI 模块接管。
                    5 => new EyeofCthulhu_DemonEye(args.Npc),
                    266 => new BrainofCthulhu(args.Npc),
                    267 => new Creeper(args.Npc),
                    13 => new EaterofWorldsHead(args.Npc),
                    14 => new EaterofWorldsBody(args.Npc),
                    15 => new EaterofWorldsTail(args.Npc),
                    668 => new Deerclops(args.Npc),
                    35 => new Skeletron(args.Npc),
                    36 => new SkeletronHand(args.Npc),
                    34 => new Skeletron_Surrand(args.Npc),
                    222 => new QueenBee(args.Npc),
                    114 => new WallofFleshEye(args.Npc),
                    113 => new WallofFlesh(args.Npc),
                    _ => new CNPC(args.Npc),
                };
            }
            else
            {
                Collect.cnpcs[args.Npc.whoAmI].NPCAI();
            }
        }
    }
    private void OnProjSpawn(object? sender, NewProjectileEventArgs e)
    {
        if (e.Handled || !config.enableChallenge || !config.enableArmorEffect || e.Type != 227) return;
        // TShock 在原版入槽前通知，SearchProjectile 未命中时返回 1000。
        // 保留原版收包流程，未匹配的弹幕不触发额外效果。
        int index = e.Index;
        if ((uint)index >= (uint)Collect.cprojs.Length || (uint)index >= (uint)Main.projectile.Length) return;
        var projectile = Main.projectile[index];
        if (Collect.cprojs[index] is CrystalLeafShot { isActive: true }) return;
        if (projectile == null || !projectile.active || projectile.type != e.Type ||
            projectile.owner != e.Player.Index || projectile.whoAmI != index) return;
        var shot = new CrystalLeafShot(projectile);
        Collect.cprojs[index] = shot;
        shot.MyEffect();
    }

    private void OnProjAIUpdate(ProjectileAiUpdateEventArgs args)
    {
        if ((uint)args.Projectile.whoAmI >= Collect.cprojs.Length) return;
        Collect.ObserveServerProjectile(args.Projectile);
        if (!config.enableChallenge || !config.enableArmorEffect || (uint)args.Projectile.owner >= Collect.cplayers.Length)
        {
            return;
        }
        if (Collect.cprojs[args.Projectile.whoAmI] != null && Collect.cprojs[args.Projectile.whoAmI].isActive)
        {
            Collect.cprojs[args.Projectile.whoAmI].ProjectileAI();
            return;
        }
        switch (args.Projectile.type)
        {
            case 841:
            case 912:
            case 913:
            case 914:
            case 952:
            case 1028:  // 蛛网鞭
            case 1029:  // 魂笞
            case 1030:  // 脉管
            case 1031:  // 星坠
            case 1032:  // 花儿的粗暴展示
            case 1033:  // 电鳗
            case 1034:  // 星座
            case 1035:  // 支配之鞭
            case 1104:  // 史莱姆鞭
            case 847:
            case 848:
            case 849:
            case 915:
                if (config.TikiSpores) this.TikiArmorEffect(null, args);
                this.SpookyArmorEffect(args);
                if (config.TikiSpores) this.TikiArmorEffect(null, args, 1);
                this.SpookyArmorEffect(args, 1);
                break;
        }
    }

    private void OnProjKilled(object? sender, ProjectileKillEventArgs e)
    {
        if (e.Handled || (uint)e.ProjectileIndex >= Collect.cprojs.Length)
        {
            return;
        }
        var projectile = Main.projectile[e.ProjectileIndex];
        if (!projectile.active || projectile.owner != e.Player.Index) return;
        if (config.enableChallenge && config.enableArmorEffect)
        {
            if (Collect.cprojs[e.ProjectileIndex] is { isActive: true } cp) cp.PreProjectileKilled();
            this.ShroomiteArmorEffect(projectile, null);
        }
    }

    private void PlayerSufferDamage(object? sender, PlayerDamageEventArgs e)
    {
        if (!config.enableChallenge)
        {
            return;
        }
        if (e.ID != e.Player.Index || e.PlayerDeathReason == null || e.Player.TPlayer.dead || e.PVP) return;
        int source = e.PlayerDeathReason._sourceNPCIndex;
        if (e.Handled || (uint)e.Player.Index >= Collect.cplayers.Length || Collect.cplayers[e.Player.Index] is not { isActive: true } || e.Damage <= 0 || source < -1 || source >= Collect.cnpcs.Length ||
            (source >= 0 && !Main.npc[source].active)) return;
        if (!e.PVP && config.enableMonsterSucksBlood)
        {
            if (e.PlayerDeathReason._sourceNPCIndex != -1)
            {
                this.TouchedAndBeSucked(e);
            }
            else if (e.PlayerDeathReason._sourceProjectileType != -1)
            {
                this.ProjAndBeSucked(e);
            }
        }
        if (!e.PVP && e.PlayerDeathReason._sourceNPCIndex != -1)
        {
            var sourceNPCIndex = e.PlayerDeathReason._sourceNPCIndex;
            if (BossAIModded.LegacyAllowed(config, Main.npc[sourceNPCIndex].type) && Collect.cnpcs[sourceNPCIndex] != null && Collect.cnpcs[sourceNPCIndex].isActive)
            {
                Collect.cnpcs[sourceNPCIndex].OnHurtPlayers(e);
            }
        }
        if (!e.PVP && config.enableArmorEffect)
        {
            switch (EffectiveEquipment.GetArmor(Main.player[e.Player.Index], 2).type)
            {
                case 153:
                    this.NecroArmor(e, null);
                    break;
                case 258:
                    this.NinjaArmorEffect(e);
                    break;
                case 4984:
                    this.CrystalAssassinArmorEffect(null, e);
                    break;
                case 2202:
                    this.BeetleArmorEffect(null, e, null);
                    break;
            }
        }
    }

    private static bool HasSession(TSPlayer p) => (uint)p.Index < Collect.cplayers.Length && p.Active && p.IsLoggedIn
        && Collect.cplayers[p.Index] is { isActive: true } cp && ReferenceEquals(cp.me, p);
    private long nextForecast;

    private void EnableTips(CommandArgs args)
    {
        if (!HasSession(args.Player)) { args.Player.SendInfoMessage("请在游戏中登录后使用"); return; }
        if (args.Parameters.Any())
        {
            args.Player.SendInfoMessage("输入 /ctip 来启用内容提示，如各种物品装备的修改文字提示，再次使用取消");
        }
        else if (!config.enableChallenge)
        {
            args.Player.SendInfoMessage("挑战模式已关闭，无法开启文字提示");
        }
        else if (Collect.cplayers[args.Player.Index] != null && Collect.cplayers[args.Player.Index].isActive && Collect.cplayers[args.Player.Index].tips)
        {
            Collect.cplayers[args.Player.Index].tips = false;
            args.Player.SendMessage("文字提示已取消", new Color(45, 187, 45));
        }
        else if (Collect.cplayers[args.Player.Index] != null && Collect.cplayers[args.Player.Index].isActive && !Collect.cplayers[args.Player.Index].tips)
        {
            Collect.cplayers[args.Player.Index].tips = true;
            args.Player.SendMessage("文字提示已启用", new Color(45, 187, 45));
        }
    }

    private void Function(CommandArgs args)
    {
        if (!config.enableChallenge)
        {
            args.Player.SendInfoMessage("未启用挑战模式！");
            return;
        }
        if (!config.enableArmorEffect)
        {
            args.Player.SendInfoMessage("盔甲加强已关闭，无可切换的套装技能");
            return;
        }
        if (!HasSession(args.Player) || args.Player.TPlayer.dead || args.Player.IsBeingDisabled())
        {
            args.Player.SendInfoMessage("请在游戏里使用该指令");
            return;
        }
        try
        {
            var armor = new EffectiveEquipment(args.Player.TPlayer);
            if ((armor[1].type == 551 || armor[1].type == 4900) && (armor[2].type == 552 || armor[2].type == 4901) && (armor[0].type == 559 || armor[0].type == 553 || armor[0].type == 558 || armor[0].type == 4873 || armor[0].type == 4896 || armor[0].type == 4897 || armor[0].type == 4898 || armor[0].type == 4899))
            {
                Collect.cplayers[args.Player.Index].HallowedArmorState = !Collect.cplayers[args.Player.Index].HallowedArmorState;
                if (Collect.cplayers[args.Player.Index].HallowedArmorState)
                {
                    SendPlayerText(args.Player, "神圣剑辉已启用", new Color(255, 255, 0), args.Player.TPlayer.Center);
                    args.Player.SendMessage("神圣剑辉已启用", new Color(255, 255, 0));
                }
                else
                {
                    SendPlayerText(args.Player, "永夜剑辉已启用", new Color(255, 0, 255), args.Player.TPlayer.Center);
                    args.Player.SendMessage("永夜剑辉已启用", new Color(255, 0, 255));
                }
                return;
            }
            for (var i = 3; i < 10; i++)
            {
                switch (armor[i].type)
                {
                    case 3223:
                    {
                        var cp = Collect.cplayers[args.Player.Index];
                        if (Timer < cp.NextConfusion) { args.Player.SendInfoMessage("混乱之脑冷却中"); return; }
                        cp.NextConfusion = Timer + 300;
                        var array = NearAllHostileNPCs(args.Player.TPlayer.Center, 360000f);
                        var num2 = 0;
                        var array2 = array;
                        foreach (var val in array2)
                        {
                            if (val.active)
                            {
                                num2++;
                                NetMessage.SendData(53, -1, -1, null, val.whoAmI, 31f, 300f, 0f, 0, 0, 0);
                            }
                        }
                        args.Player.SendMessage(string.Format("你发动了混乱之脑迷惑，成功迷惑了附近 {1}个敌人", args.Player.Name, num2), new Color(241, 108, 108));
                        return;
                    }
                    case 5113:
                    {
                        if (!args.Player.HasPermission("challenger.weather"))
                        { args.Player.SendErrorMessage("没有修改全服天气与世界事件的权限"); return; }
                        if (Timer < nextForecast || Collect.worldevent != 0)
                        { args.Player.SendInfoMessage("天气广播冷却中或已有预定事件"); return; }
                        nextForecast = Timer + 3600;
                        var num = Main.rand.Next(Main.hardMode ? 19 : 23);
                        if (num >= 6 && num <= 10 && !Main.hardMode)
                        {
                            num = 15;
                        }
                        switch (num)
                        {
                            case 0:
                            case 11:
                                Main.StartRain();
                                TSPlayer.All.SendMessage(string.Format("{0} 收听了 {1} 天气预报收音广播：即将下雨", args.Player.Name, Main.worldName), new Color(167, 218, 251));
                                TSPlayer.All.SendData((PacketTypes) 7, "", 0, 0f, 0f, 0f, 0);
                                break;
                            case 1:
                            case 12:
                                Main.StopRain();
                                TSPlayer.All.SendMessage(string.Format("{0} 收听了 {1} 天气预报收音广播：不会下雨", args.Player.Name, Main.worldName), new Color(167, 218, 251));
                                TSPlayer.All.SendData((PacketTypes) 7, "", 0, 0f, 0f, 0f, 0);
                                break;
                            case 2:
                            case 13:
                                Main.windSpeedTarget = 0f;
                                Main.windSpeedCurrent = 0f;
                                TSPlayer.All.SendMessage(string.Format("{0} 收听了 {1} 天气预报收音广播：不会有风", args.Player.Name, Main.worldName), new Color(167, 218, 251));
                                TSPlayer.All.SendData((PacketTypes) 7, "", 0, 0f, 0f, 0f, 0);
                                break;
                            case 3:
                            case 14:
                                Main.windSpeedTarget = 1f;
                                Main.windSpeedCurrent = 1f;
                                TSPlayer.All.SendMessage($"{args.Player.Name} 收听了 {Main.worldName} 天气预报收音广播：即将挂起风", new Color(167, 218, 251));
                                TSPlayer.All.SendData((PacketTypes) 7, "", 0, 0f, 0f, 0f, 0);
                                break;
                            case 4:
                                Main.windSpeedTarget = 2f;
                                Main.windSpeedCurrent = 2f;
                                TSPlayer.All.SendMessage($"{args.Player.Name} 收听了 {Main.worldName} 天气预报收音广播：即将挂起狂风", new Color(167, 218, 251));
                                TSPlayer.All.SendData((PacketTypes) 7, "", 0, 0f, 0f, 0f, 0);
                                break;
                            case 5:
                                if (Sandstorm.Happening)
                                {
                                    Sandstorm.StopSandstorm();
                                    TSPlayer.All.SendMessage($"{args.Player.Name} 收听了 {Main.worldName} 天气预报收音广播：不会有沙尘暴", new Color(167, 218, 251));
                                }
                                else
                                {
                                    Sandstorm.StartSandstorm();
                                    TSPlayer.All.SendMessage($"{args.Player.Name} 收听了 {Main.worldName} 天气预报收音广播：即将刮起沙尘暴", new Color(167, 218, 251));
                                }
                                break;
                            case 6:
                                Collect.worldevent = 1;
                                TSPlayer.All.SendMessage($"{args.Player.Name} 收听了 {Main.worldName} 世界先知广播：{(Main.dayTime ? "今晚" : "明晚")}满月", new Color(72, 182, 252));
                                break;
                            case 7:
                                Collect.worldevent = 2;
                                TSPlayer.All.SendMessage($"{args.Player.Name} 收听了 {Main.worldName} 世界先知广播：{(Main.dayTime ? "今晚" : "明晚")}血月", new Color(72, 182, 252));
                                break;
                            case 8:
                                Collect.worldevent = 3;
                                TSPlayer.All.SendMessage($"{args.Player.Name} 收听了 {Main.worldName} 世界先知广播：明天日食", new Color(72, 182, 252));
                                break;
                            case 9:
                                Collect.worldevent = 4;
                                TSPlayer.All.SendMessage($"{args.Player.Name} 收听了 {Main.worldName} 世界先知广播：{(Main.dayTime ? "今晚" : "明晚")}灯笼夜", new Color(72, 182, 252));
                                break;
                            case 10:
                                Collect.worldevent = 5;
                                TSPlayer.All.SendMessage($"{args.Player.Name} 收听了 {Main.worldName} 世界先知广播：{(Main.dayTime ? "今晚" : "明晚")}有流星", new Color(72, 182, 252));
                                break;
                            default:
                                Collect.worldevent = 0;
                                TSPlayer.All.SendMessage($"{args.Player.Name} 收听了 {Main.worldName} 天气预报收音广播：顺其自然，不会发生任何事件", new Color(167, 218, 251));
                                break;
                        }
                        return;
                    }
                }
            }
            args.Player.SendInfoMessage("没有套装效果启用");
        }
        catch (Exception ex)
        {
            args.Player.SendErrorMessage("状态异常，请联系管理员查看游戏服日志");
            Console.WriteLine(ex.ToString());
            TShock.Log.Error(ex.ToString());
        }
    }

    public static NPC? NearestHostileNPC(Vector2 pos, float distanceSquared)
    {
        NPC? result = null;
        var npc = Main.npc;
        foreach (var val in npc)
        {
            if (val.active && val.CanBeChasedBy(null, false))
            {
                var num = distanceSquared;
                var val2 = val.Center - pos;
                if (num > ((Vector2) val2).LengthSquared())
                {
                    val2 = val.Center - pos;
                    distanceSquared = ((Vector2) val2).LengthSquared();
                    result = val;
                }
            }
        }
        return result;
    }

    public static NPC? NearestWeakestNPC(Vector2 pos, float distanceSquared)
    {
        NPC? val = null;
        var flag = false;
        var num = 0f;
        var num2 = 1000f;
        var num3 = distanceSquared;
        var num4 = -1;
        var npc = Main.npc;
        foreach (var val2 in npc)
        {
            var val3 = val2.Center - pos;
            var num5 = ((Vector2) val3).LengthSquared();
            if (val2.boss && val2.active && distanceSquared > num5 && val2.value >= num)
            {
                num = val2.value;
                val = val2;
                flag = true;
            }
            if (val2.active && !flag && val2.CanBeChasedBy(null, false) && distanceSquared > num5 && val2.life * 1f / val2.lifeMax <= num2)
            {
                if (val2.lifeMax - val2.life > 1)
                {
                    num2 = val2.life * 1f / val2.lifeMax;
                    val = val2;
                }
                else if (num3 > num5)
                {
                    num3 = num5;
                    num4 = val2.whoAmI;
                }
            }
        }
        if (val == null && num4 != -1)
        {
            val = Main.npc[num4];
        }
        return val;
    }

    public static NPC[] NearAllHostileNPCs(Vector2 pos, float distanceSquared)
    {
        var list = new List<NPC>();
        var npc = Main.npc;
        foreach (var val in npc)
        {
            if (val.active && val.CanBeChasedBy(null, false))
            {
                var val2 = val.Center - pos;
                if (distanceSquared > ((Vector2) val2).LengthSquared())
                {
                    list.Add(val);
                }
            }
        }
        return list.ToArray();
    }

    public static Player? NearWeakestPlayer(Vector2 pos, float distanceSquared, Player? dontHealPlayer = null)
    {
        Player? result = null;
        var num = 0;
        var player = Main.player;
        foreach (var val in player)
        {
            if (!val.dead)
            {
                var val2 = val.Center - pos;
                if (((Vector2) val2).LengthSquared() < distanceSquared && val.statLifeMax - val.statLife > num && (dontHealPlayer == null || dontHealPlayer.whoAmI != val.whoAmI))
                {
                    result = val;
                    num = val.statLifeMax - val.statLife;
                }
            }
        }
        return result;
    }

    public static void HealPlayer(Player player, int num, bool visible = true)
    {
        if (!player.active || player.dead) return;
        num = ArmorSurvivalState.HealingAmount(player.statLife, LifeMaximum(player), num, int.MaxValue);
        if (num <= 0) return;
        player.statLife += num;
        if (visible)
        {
            var val = new Rectangle((int) player.position.X, (int) player.position.Y, player.width, player.height);
            CombatText.NewText(val, CombatText.HealLife, num, false, false);
            var healLife = CombatText.HealLife;
            NetMessage.SendData(81, -1, -1, null, (int) healLife.PackedValue, val.Center.X, val.Center.Y, num, 0, 0, 0);
        }
        NetMessage.SendData(16, -1, -1, NetworkText.Empty, player.whoAmI, 0f, 0f, 0f, 0, 0, 0);
    }

    internal static int ManaGain(int current, int maximum, int requested) =>
        current < 0 || maximum <= current || requested <= 0 ? 0 : Math.Min(maximum - current, requested);

    public static void HealPlayerMana(Player player, int num, bool visible = true)
    {
        if (!player.active || player.dead) return;
        num = ManaGain(player.statMana, Math.Max(player.statManaMax, player.statManaMax2), num);
        if (num <= 0) return;
        player.statMana += num;
        if (visible)
        {
            var val = new Rectangle((int) player.position.X, (int) player.position.Y, player.width, player.height);
            CombatText.NewText(val, CombatText.HealMana, num, false, false);
            var healMana = CombatText.HealMana;
            NetMessage.SendData(81, -1, -1, null, (int) healMana.PackedValue, val.Center.X, val.Center.Y, num, 0, 0, 0);
        }
        NetMessage.SendData(42, -1, -1, NetworkText.Empty, player.whoAmI, 0f, 0f, 0f, 0, 0, 0);
    }

    public static void SendPlayerText(TSPlayer player, string text, Color color, Vector2 position)
    {
        player.SendData((PacketTypes) 119, text, (int) color.packedValue, position.X, position.Y, 0f, 0);
    }

    public static void SendPlayerText(string text, Color color, Vector2 position)
    {
        TSPlayer.All.SendData((PacketTypes) 119, text, (int) color.packedValue, position.X, position.Y, 0f, 0);
    }

    public static void SendPlayerText(TSPlayer player, int text, Color color, Vector2 position)
    {
        player.SendData((PacketTypes) 81, null, (int) color.packedValue, position.X, position.Y, text, 0);
    }

    public static void SendPlayerText(int text, Color color, Vector2 position)
    {
        TSPlayer.All.SendData((PacketTypes) 81, null, (int) color.packedValue, position.X, position.Y, text, 0);
    }
}
