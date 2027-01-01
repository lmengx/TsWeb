using System;
using System.Collections.Generic;
using Terraria;
using Terraria.ID;
using TerrariaApi.Server;
using TShockAPI;

namespace TShockData
{
    /// <summary>
    /// 反作弊包丢弃器：按玩家 + 包类型 + 时长精确丢弃客户端上行包。
    ///
    /// 相比 TShock 的 Disable()（蛛网减速 / 自动关箱子 / LastThreat 节流标记 / 限频广播等副作用），
    /// 本机制纯置 e.Handled = true，在 ServerApi.Hooks.NetGetData 最高优先级
    /// （int.MaxValue，先于 TShock.OnGetData）拦截：
    /// TShock.OnGetData 开头见 e.Handled 直接 return，Bouncer / GetDataHandlers / 各插件判定链整链跳过。
    ///
    /// 用途：反作弊判定命中后、踢出/封禁生效前，丢弃该玩家后续作弊相关上行包，
    /// 防止窗口期重复判定（重复踢/封、重复日志、重复广播）。
    ///
    /// 灵活性：包类型任意组合（预设见下，也可自定义）；时长任意（null = 持续到断开，
    /// 由 ServerLeave 自动清理）；"全部包"（空集合）支持最强冻结。
    /// </summary>
    public static class PacketDropManager
    {
        /// <summary>单条丢弃规则：包类型集合（空 = 全部）+ 到期时刻（null = 持续到断开）</summary>
        public sealed class DropRule
        {
            public HashSet<PacketTypes>? Types;
            public DateTime? ExpiresAt;

            public bool IsExpired(DateTime now) => ExpiresAt.HasValue && ExpiresAt.Value <= now;
            public bool Matches(PacketTypes type) => Types == null || Types.Count == 0 || Types.Contains(type);
        }

        // ══════════════════════════════════════════════════════════
        //  预设包集合（可按需扩展 / 自定义组合）
        // ══════════════════════════════════════════════════════════

        /// <summary>全部包（空集合 = 丢弃该玩家所有上行包，最强冻结；含 PlayerUpdate，玩家操作无响应）</summary>
        public static readonly HashSet<PacketTypes> AllTypes = new();

        /// <summary>
        /// 作弊输出类全集：弹幕/方块/液体/油漆/物品/箱子/战斗/治疗/buff/放置/传送。
        /// 不含 PlayerUpdate（移动包）—— 丢弃移动包会让客户端"操作无响应 + 服务端位置回弹"，
        /// 本身也是一种副作用；此预设为反作弊默认集，保持玩家视角最小干扰。
        /// </summary>
        public static readonly HashSet<PacketTypes> CheatOutputTypes = new()
        {
            PacketTypes.ProjectileNew,       // 创建弹幕
            PacketTypes.Tile,                // 方块编辑（破坏/放置）
            PacketTypes.LiquidSet,           // 液体
            PacketTypes.PaintTile,           // 油漆方块
            PacketTypes.PaintWall,           // 油漆墙
            PacketTypes.ItemDrop,            // 物品丢弃
            PacketTypes.UpdateItemDrop,      // 物品更新
            PacketTypes.PlayerSlot,          // 物品栏槽位
            PacketTypes.ChestItem,           // 箱子物品
            PacketTypes.ChestOpen,           // 打开箱子
            PacketTypes.ChestGetContents,    // 箱子内容
            PacketTypes.PlaceChest,          // 放置箱子
            PacketTypes.PlayerHurtV2,        // 玩家受伤
            PacketTypes.PlayerDeathV2,       // 玩家死亡
            PacketTypes.PlayerHealOther,     // 治疗他人
            PacketTypes.NpcStrike,           // NPC 受击
            PacketTypes.PlayerAddBuff,       // 玩家 buff
            PacketTypes.NpcAddBuff,          // NPC buff
            PacketTypes.PlaceObject,         // 放置物件
            PacketTypes.PlaceTileEntity,     // 放置 TileEntity
            PacketTypes.PlaceItemFrame,      // 放置物品框
            PacketTypes.MassWireOperation,   // 大规模布线
            PacketTypes.Teleport,            // 传送
            PacketTypes.PlayerTeleportPortal,// 传送门
            PacketTypes.KillPortal,          // 移除传送门
            PacketTypes.TogglePvp,           // PvP 开关
            PacketTypes.ToggleParty,         // 派对开关
            PacketTypes.PlayerTeam,          // 队伍
        };

        /// <summary>最小集：弹幕 + 方块 + 物品（覆盖三类主要作弊面）</summary>
        public static readonly HashSet<PacketTypes> MinimalTypes = new()
        {
            PacketTypes.ProjectileNew,
            PacketTypes.Tile,
            PacketTypes.ItemDrop,
            PacketTypes.UpdateItemDrop,
        };

        /// <summary>战斗类：伤害/死亡/治疗/NPC 受击/buff</summary>
        public static readonly HashSet<PacketTypes> CombatTypes = new()
        {
            PacketTypes.PlayerHurtV2,
            PacketTypes.PlayerDeathV2,
            PacketTypes.PlayerHealOther,
            PacketTypes.NpcStrike,
            PacketTypes.PlayerAddBuff,
            PacketTypes.NpcAddBuff,
        };

        /// <summary>移动类（默认不丢：丢弃会让客户端操作无响应 + 服务端位置回弹）</summary>
        public static readonly HashSet<PacketTypes> MovementTypes = new()
        {
            PacketTypes.PlayerUpdate,
        };

        private static readonly Dictionary<int, List<DropRule>> Rules = new();
        private static readonly object Gate = new();
        private static TerrariaPlugin? _plugin;

        public static void Initialize(TerrariaPlugin plugin)
        {
            _plugin = plugin;
            // int.MaxValue：先于 TShock.OnGetData（默认优先级 0）执行
            ServerApi.Hooks.NetGetData.Register(plugin, OnNetGetData, int.MaxValue);
            ServerApi.Hooks.ServerLeave.Register(plugin, OnServerLeave);
            TShock.Log.ConsoleInfo("[TSWeb] 包丢弃器已加载（NetGetData int.MaxValue，先于 TShock 拦截）");
        }

        public static void Dispose()
        {
            if (_plugin == null)
                return;
            ServerApi.Hooks.NetGetData.Deregister(_plugin, OnNetGetData);
            ServerApi.Hooks.ServerLeave.Deregister(_plugin, OnServerLeave);
            lock (Gate)
            {
                Rules.Clear();
            }
            _plugin = null;
        }

        // ══════════════════════════════════════════════════════════
        //  公共 API
        // ══════════════════════════════════════════════════════════

        /// <summary>丢弃指定玩家全部上行包，持续到断开（踢出/封禁生效后由 ServerLeave 清理）</summary>
        public static void DropAll(TSPlayer player)
        {
            Drop(player, null, null);
        }

        /// <summary>丢弃指定玩家的指定包类型，持续到断开；types 为 null/空 = 全部包</summary>
        public static void Drop(TSPlayer player, IEnumerable<PacketTypes>? types)
        {
            Drop(player, null, types);
        }

        /// <summary>
        /// 丢弃指定玩家指定包类型，持续 duration；duration=null 或 types 为 null/空 = 直到断开 / 全部包。
        /// 由反作弊执行器在踢出/封禁前调用。
        /// </summary>
        public static void Drop(TSPlayer player, TimeSpan? duration, IEnumerable<PacketTypes>? types)
        {
            if (player == null || !player.ConnectionAlive)
                return;

            var rule = new DropRule
            {
                Types = types == null ? new HashSet<PacketTypes>() : new HashSet<PacketTypes>(types),
                ExpiresAt = duration.HasValue ? DateTime.UtcNow.Add(duration.Value) : (DateTime?)null,
            };

            lock (Gate)
            {
                if (!Rules.TryGetValue(player.Index, out var list) || list == null)
                {
                    list = new List<DropRule>();
                    Rules[player.Index] = list;
                }
                // 顺带清理过期规则
                list.RemoveAll(r => r.IsExpired(DateTime.UtcNow));
                list.Add(rule);
            }

            TShock.Log.ConsoleInfo($"[TSWeb] 包丢弃器: 玩家 {player.Name} 规则生效 " +
                $"({(rule.Types.Count == 0 ? "全部包" : $"{rule.Types.Count} 种包")}) " +
                $"{(duration.HasValue ? $"持续 {duration.Value.TotalSeconds:0} 秒" : "持续到断开")}");
        }

        /// <summary>主动停止丢弃指定玩家（一般由断开自动清理，无需显式调用）</summary>
        public static void Stop(TSPlayer player)
        {
            if (player == null)
                return;
            lock (Gate)
            {
                Rules.Remove(player.Index);
            }
        }

        // ══════════════════════════════════════════════════════════
        //  钩子
        // ══════════════════════════════════════════════════════════

        private static void OnNetGetData(GetDataEventArgs e)
        {
            if (e.Handled)
                return;

            var player = TShock.Players[e.Msg.whoAmI];
            if (player == null || !player.ConnectionAlive)
                return;

            lock (Gate)
            {
                if (!Rules.TryGetValue(player.Index, out var list) || list == null || list.Count == 0)
                    return;

                var now = DateTime.UtcNow;
                // 清理过期规则；全部过期则移除该玩家条目
                list.RemoveAll(r => r.IsExpired(now));
                if (list.Count == 0)
                {
                    Rules.Remove(player.Index);
                    return;
                }

                foreach (var r in list)
                {
                    if (r.Matches(e.MsgID))
                    {
                        // 丢弃：TShock.OnGetData 见 e.Handled 直接 return，判定链整链跳过
                        e.Handled = true;
                        return;
                    }
                }
            }
        }

        private static void OnServerLeave(LeaveEventArgs e)
        {
            lock (Gate)
            {
                Rules.Remove(e.Who);
            }
        }
    }
}
