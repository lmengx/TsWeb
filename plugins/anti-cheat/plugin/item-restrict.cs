using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json;
using Terraria;
using TShockAPI;
using TShockAPI.DB;

namespace TShockData
{
    /// <summary>
    /// 物品限制数据类
    /// </summary>
    public class RestrictedItem
    {
        [JsonProperty("id")]
        public int ID { get; set; }

        [JsonProperty("stack")]
        public int Stack { get; set; } = 1;

        [JsonProperty("method")]
        public string Method { get; set; } = "log";

        [JsonProperty("banDurationMinutes", DefaultValueHandling = DefaultValueHandling.Ignore)]
        [JsonConverter(typeof(BanDurationConverter))]
        public int BanDurationMinutes { get; set; }

    }

    /// <summary>
    /// 扫描结果数据类
    /// </summary>
    public class CheatResult
    {
        public string PlayerName { get; set; }
        public int PlayerID { get; set; }
        public int ItemID { get; set; }
        public string ItemName { get; set; }
        public int FoundStack { get; set; }
        public int AllowedStack { get; set; }
        public string Progress { get; set; }
        public string Method { get; set; }
        public int BanDurationMinutes { get; set; }
        public int Slot { get; set; }
    }

    /// <summary>
    /// 扫描报告：统一扫描入口的返回结构（结果 + 统计）
    /// </summary>
    public class ScanReport
    {
        public List<CheatResult> Results { get; set; } = new List<CheatResult>();
        public int ScannedPlayers { get; set; }
        public long DurationMs { get; set; }
        public int ViolationCount => Results.Count;
    }

    /// <summary>
    /// 物品检测核心：背包扫描 + 丢出检测
    /// </summary>
    public static class ItemDetection
    {
        private static System.Timers.Timer? _autoScanTimer;

        public static void Initialize()
        {
            var items = RefreshRestrictedItems();
            TShock.Log.ConsoleInfo($"[ItemDetection] 物品检测已初始化，违禁物品数: {items.Count}");
            StartAutoScan();
        }

        public static void StartAutoScan()
        {
            if (_autoScanTimer != null)
            {
                _autoScanTimer.Stop();
                _autoScanTimer.Dispose();
            }

            var config = AntiCheat.GetConfig();
            if (config == null || !config.AutoScan)
            {
                TShock.Log.ConsoleInfo("[ItemDetection] 自动扫描已禁用");
                return;
            }

            int interval = config.AutoScanInterval * 1000;
            _autoScanTimer = new System.Timers.Timer(interval);
            _autoScanTimer.Elapsed += AutoScanCallback;
            _autoScanTimer.AutoReset = true;
            _autoScanTimer.Start();

            TShock.Log.ConsoleInfo($"[ItemDetection] 自动扫描已启动，间隔: {config.AutoScanInterval}秒");
        }

        private static void AutoScanCallback(object? sender, System.Timers.ElapsedEventArgs e)
        {
            try
            {
                var report = ScanAllPlayers();

                // 无违规时静默，不输出任何日志
                if (report.ViolationCount > 0)
                {
                    TShock.Log.ConsoleInfo($"[ItemDetection] 自动扫描完成，扫描 {report.ScannedPlayers} 名在线玩家，耗时 {report.DurationMs}ms，共检测到 {report.ViolationCount} 条违规");
                }
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[ItemDetection] 自动扫描出错: {ex.Message}");
            }
        }

        public static void StopAutoScan()
        {
            if (_autoScanTimer != null)
            {
                _autoScanTimer.Stop();
                _autoScanTimer.Dispose();
                _autoScanTimer = null;
                TShock.Log.ConsoleInfo("[ItemDetection] 自动扫描已停止");
            }
        }

        public static List<RestrictedItem> RefreshRestrictedItems()
        {
            // 自动扫描、REST 与手持事件可能并发；每次返回独立快照，禁止原地重建共享列表。
            var items = new List<RestrictedItem>();
            var config = ItemConfigHandler.GetItemConfig();
            if (config?.Restrictions == null)
                return items;

            var policy = SeedPolicy.Current;
            foreach (var restriction in config.Restrictions)
            {
                bool progressMet = RestrictionProgress.IsRestricted(restriction.Progress);

                if (progressMet)
                {
                    foreach (var item in restriction.Items)
                    {
                        int id = policy.ItemId(restriction.Progress, item.ID, item.Stack);
                        if (id == 0) continue;
                        // 规则本身也复制，避免规范化或调用方修改污染配置及其他检测。
                        items.Add(new RestrictedItem
                        {
                            ID = id,
                            Stack = item.Stack,
                            Method = NormalizeMethod(item.Method),
                            BanDurationMinutes = item.BanDurationMinutes
                        });
                    }
                }
            }
            return items;
        }

        public static void ShowRestrictedList(CommandArgs args)
        {
            var items = RefreshRestrictedItems();
            args.Player.SendInfoMessage("=== 当前生效的违禁物品列表 ===");
            args.Player.SendInfoMessage($"总数: {items.Count}");

            foreach (var item in items)
            {
                string methodDesc = item.Method switch
                {
                    "ban" => "封禁",
                    "kick" => "踢出",
                    "log" => "记录",
                    _ => $"命令: {item.Method}"
                };

                args.Player.SendInfoMessage($"物品ID: {item.ID}({AntiCheat.GetItemName(item.ID)}), 限制数量: {item.Stack}, 处理方式: {methodDesc}");
            }

            if (items.Count == 0)
            {
                args.Player.SendInfoMessage("当前没有生效的违禁物品");
            }
        }

        // 保存和重载会替换限制列表。索引仅缓存候选，不缓存进度、种子或处罚结果。
        private static readonly System.Runtime.CompilerServices.ConditionalWeakTable<List<ProgressRestriction>,
            Dictionary<int, List<(ProgressRestriction Group, RestrictedItem Item)>>> Indexes = new();

        private static string NormalizeMethod(string? method)
        {
            if (string.IsNullOrEmpty(method)) return "log";
            return IsStandardMethod(method) ? method.ToLowerInvariant() : method;
        }

        private static Dictionary<int, List<(ProgressRestriction, RestrictedItem)>> BuildIndex(List<ProgressRestriction> groups)
        {
            var index = new Dictionary<int, List<(ProgressRestriction, RestrictedItem)>>();
            void Add(int id, ProgressRestriction group, RestrictedItem item)
            {
                if (!index.TryGetValue(id, out var list)) index[id] = list = new();
                list.Add((group, item));
            }
            foreach (var group in groups)
                foreach (var item in group.Items)
                {
                    Add(item.ID, group, item);
                    // 颠倒世界的猪鲨和地牢掉落互换，两边均需索引。
                    if (item.Stack == 1 && item.ID is 157 or 2623)
                        Add(item.ID == 157 ? 2623 : 157, group, item);
                }
            return index;
        }

        public static List<RestrictedItem> CheckItem(TSPlayer player, int itemId, int stack)
        {
            var matches = new List<RestrictedItem>();
            if (player != null && player.Active &&
                (player.HasPermission("tshock.admin") || player.HasPermission("tshock.item.usebanned")))
                return matches;

            var config = AntiCheat.GetConfig();
            if (config?.Enabled != true || config.Restrictions == null ||
                !Indexes.GetValue(config.Restrictions, BuildIndex).TryGetValue(itemId, out var candidates))
                return matches;

            var policy = SeedPolicy.Current;
            foreach (var (group, item) in candidates)
            {
                if (stack < item.Stack || policy.ItemId(group.Progress, item.ID, item.Stack) != itemId ||
                    !RestrictionProgress.IsRestricted(group.Progress)) continue;
                matches.Add(new RestrictedItem
                {
                    ID = itemId, Stack = item.Stack, Method = NormalizeMethod(item.Method),
                    BanDurationMinutes = item.BanDurationMinutes
                });
            }
            return matches;
        }

        public static List<CheatResult> ScanOnlinePlayer(TSPlayer player)
        {
            List<CheatResult> results = new List<CheatResult>();

            if (player == null || !player.Active)
                return results;

            var config = AntiCheat.GetConfig();
            if (config == null || !config.Enabled)
                return results;

            bool hasPermission = player.HasPermission("tshock.admin") || player.HasPermission("tshock.item.usebanned");

            List<InventoryData> inventory = InventoryReader.GetOnlinePlayerInventory(player);
            if (inventory == null || inventory.Count == 0)
                return results;

            foreach (var item in inventory)
            {
                if (item.netID <= 0) continue;

                var matchedItems = CheckItem(player, item.netID, item.stack);
                if (matchedItems.Count > 0)
                {
                    foreach (var matchedItem in matchedItems)
                    {
                        if (hasPermission)
                        {
                            TShock.Log.ConsoleError($"[ItemDetection] [豁免] 玩家: {player.Name} 持有违禁物品但有权限豁免 - 物品ID: {item.netID}, 数量: {item.stack}, 限制: {matchedItem.Stack}");
                            AntiCheatLog.Record(player.Name, player.Account?.ID ?? 0, "item", "exempt",
                                $"持有违禁物品但权限豁免", item.netID, AntiCheat.GetItemName(item.netID));
                        }
                        else
                        {
                            TShock.Log.ConsoleError($"[ItemDetection] 检测到违禁物品! 玩家: {player.Name}, 物品ID: {item.netID}, 数量: {item.stack}, 限制: {matchedItem.Stack}, 处理方式: {matchedItem.Method}");
                            if(!Penalties.Tier(matchedItem.Method)) AntiCheatLog.Record(player.Name, player.Account?.ID ?? 0, "item", matchedItem.Method,
                                $"扫描背包命中违禁物品，持有 {item.stack} 个，限制 {matchedItem.Stack} 个",
                                item.netID, AntiCheat.GetItemName(item.netID));
                        }

                        results.Add(new CheatResult
                        {
                            PlayerName = player.Name,
                            PlayerID = player.Account?.ID ?? 0,
                            ItemID = item.netID,
                            ItemName = AntiCheat.GetItemName(item.netID),
                            FoundStack = item.stack,
                            AllowedStack = matchedItem.Stack,
                            Progress = "当前进度",
                            Method = matchedItem.Method,
                            BanDurationMinutes = matchedItem.BanDurationMinutes,
                            Slot = item.slot
                        });
                    }
                }
            }

            // 扫描完成：按处理方式聚合同一玩家的所有违规，避免逐条踢出产生多个断开包
            if (!hasPermission)
            {
                var pending = results.ToList();
                Penalties.Items(player,player.Account?.ID??0,pending,config.ConfiscateItems,true,
                    slots=>ConfiscateOnlineItems(player,slots));
                if(pending.Count>0) ExecuteAggregatedViolations(player,pending);
            }

            return results;
        }

        /// <summary>
        /// 没收在线玩家的违禁物品：将命中违禁的槽位整格清空（内存 + 数据库 + 客户端同步）。
        /// </summary>
        private static void ConfiscateOnlineItems(TSPlayer player, List<CheatResult> results)
        {
            try
            {
                var slots = results
                    .Where(r => r.Slot >= 0)
                    .Select(r => r.Slot)
                    .Distinct()
                    .ToList();
                if (slots.Count == 0)
                    return;

                // 将当前内存状态同步到 PlayerData，再清空违禁槽位
                player.PlayerData.CopyCharacter(player);
                foreach (var slot in slots)
                {
                    if (slot < player.PlayerData.inventory.Length)
                    {
                        player.PlayerData.inventory[slot] = new NetItem();
                    }
                }

                // 写入数据库
                TShock.CharacterDB.InsertPlayerData(player);

                // 同步到客户端
                player.PlayerData.RestoreCharacter(player);

                TShock.Log.ConsoleInfo($"[ItemDetection] 已没收玩家 {player.Name} 的违禁物品，共清空 {slots.Count} 个槽位");
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[ItemDetection] 没收在线玩家物品失败: {ex.Message}");
            }
        }

        /// <summary>
        /// 聚合执行同一玩家一次扫描产生的全部违规：
        /// 标准档（log/kick/ban）按本次扫描的最高处理结果统一执行一次（ban &gt; kick &gt; log），
        /// 公屏播报统一列出所有非法物品；自定义命令条目无法聚合，保持逐条执行原逻辑。
        /// </summary>
        internal static void ExecuteAggregatedViolations(TSPlayer player, List<CheatResult> results, string? operation = null)
        {
            // 自定义命令条目：逐条执行原逻辑（含各自处理），不参与最高档聚合
            var commandResults = results.Where(r => !IsStandardMethod(r.Method)).ToList();
            foreach (var r in commandResults)
            {
                ViolationExecutor.ExecuteOnlineViolation(player, r.Method,
                    playerName: player.Name,
                    itemId: r.ItemID,
                    itemName: r.ItemName,
                    stack: r.FoundStack,
                    allowedStack: r.AllowedStack, operation: operation);
            }

            // 标准档条目（log/kick/ban）：统一按最高处理结果执行一次 + 统一播报
            var standard = results.Where(r => IsStandardMethod(r.Method)).ToList();
            if (standard.Count == 0)
                return;

            // 本次扫描最高处理结果：ban(封禁) > kick(踢出) > log(记录)
            string topMethod = standard.Any(r => IsMethod(r, "ban")) ? "ban"
                             : standard.Any(r => IsMethod(r, "kick")) ? "kick"
                             : "log";

            var entries = standard.DistinctBy(r => (r.ItemID, r.Slot)).Select(r => new ViolationEntry
            {
                ItemId = r.ItemID,
                ItemName = r.ItemName,
                FoundStack = r.FoundStack,
                AllowedStack = r.AllowedStack
            }).ToList();

            int banDurationMinutes = BanDuration.Longest(standard.Where(r => IsMethod(r, "ban")).Select(r => r.BanDurationMinutes));
            ViolationExecutor.ExecuteOnlineViolations(player, topMethod, entries, player.Name, banDurationMinutes, operation);
        }

        /// <summary>
        /// 是否为标准处理方式（log / kick / ban）；null 或空视为 log
        /// </summary>
        private static bool IsStandardMethod(string method)
        {
            return string.IsNullOrEmpty(method)
                || "log".Equals(method, StringComparison.OrdinalIgnoreCase)
                || "kick".Equals(method, StringComparison.OrdinalIgnoreCase)
                || "ban".Equals(method, StringComparison.OrdinalIgnoreCase);
        }

        private static bool IsMethod(CheatResult r, string method)
        {
            return method.Equals(r.Method, StringComparison.OrdinalIgnoreCase);
        }

        public static List<CheatResult> ScanOfflinePlayer(int accountId, string playerName, bool executeViolations = true)
        {
            List<CheatResult> results = new List<CheatResult>();

            var config = AntiCheat.GetConfig();
            if (config == null || !config.Enabled)
                return results;

            List<InventoryData> inventory = InventoryReader.GetOfflinePlayerInventory(accountId);
            if (inventory == null)
                return results;

            foreach (var item in inventory)
            {
                if (item.netID <= 0) continue;

                var matchedItems = CheckItem(null, item.netID, item.stack);
                if (matchedItems.Count > 0)
                {
                    foreach (var matchedItem in matchedItems)
                    {
                        TShock.Log.ConsoleError($"[ItemDetection] 检测到违禁物品! 玩家: {playerName}, 物品ID: {item.netID}, 数量: {item.stack}, 限制: {matchedItem.Stack}, 处理方式: {matchedItem.Method}");
                        if(!executeViolations || !Penalties.Tier(matchedItem.Method)) AntiCheatLog.Record(playerName, accountId, "item", matchedItem.Method,
                            $"扫描离线背包命中违禁物品，持有 {item.stack} 个，限制 {matchedItem.Stack} 个",
                            item.netID, AntiCheat.GetItemName(item.netID));

                        // A scan can hit several ban rules and slots. Apply its strongest ban once below.
                        if (executeViolations && !Penalties.Tier(matchedItem.Method) && !"ban".Equals(matchedItem.Method, StringComparison.OrdinalIgnoreCase))
                        {
                            System.Threading.Tasks.Task.Run(() =>
                            {
                                System.Threading.Thread.Sleep(new Random().Next(200, 500));
                                ViolationExecutor.ExecuteViolation(playerName, matchedItem.Method, itemId: item.netID, itemName: AntiCheat.GetItemName(item.netID), stack: item.stack, allowedStack: matchedItem.Stack, banDurationMinutes: matchedItem.BanDurationMinutes);
                            });
                        }

                        results.Add(new CheatResult
                        {
                            PlayerName = playerName,
                            PlayerID = accountId,
                            ItemID = item.netID,
                            ItemName = AntiCheat.GetItemName(item.netID),
                            FoundStack = item.stack,
                            AllowedStack = matchedItem.Stack,
                            Progress = "当前进度",
                            Method = matchedItem.Method,
                            BanDurationMinutes = matchedItem.BanDurationMinutes,
                            Slot = item.slot
                        });
                    }
                }
            }

            var pending=results.ToList();
            if(executeViolations)
                Penalties.Items(null,accountId,pending,config.ConfiscateItems,true,slots=>ConfiscateOfflineItems(accountId,slots));
            var ban = BanDuration.StrongestBan(pending, r => r.Method, r => r.BanDurationMinutes);
            if (executeViolations && ban != null)
                ViolationExecutor.ExecuteViolation(playerName, "ban", itemId: ban.ItemID, itemName: ban.ItemName,
                    stack: ban.FoundStack, allowedStack: ban.AllowedStack, banDurationMinutes: ban.BanDurationMinutes);

            return results;
        }

        /// <summary>
        /// 没收离线玩家的违禁物品：将命中违禁的槽位整格清空（直接写入 tsCharacter 表）。
        /// </summary>
        private static void ConfiscateOfflineItems(int accountId, List<CheatResult> results)
        {
            try
            {
                var slots = results
                    .Where(r => r.Slot >= 0)
                    .Select(r => r.Slot)
                    .Distinct()
                    .ToList();
                if (slots.Count == 0)
                    return;

                var data = TShock.CharacterDB.GetPlayerData(null, accountId);
                if (data == null || data.inventory == null)
                    return;

                int cleared = 0;
                foreach (var slot in slots)
                {
                    if (slot < data.inventory.Length && data.inventory[slot].NetId > 0)
                    {
                        data.inventory[slot] = new NetItem();
                        cleared++;
                    }
                }

                if (cleared == 0)
                    return;

                string finalinv = string.Join("~", data.inventory);
                TShock.DB.Query("UPDATE tsCharacter SET Inventory = @0 WHERE Account = @1", finalinv, accountId);

                TShock.Log.ConsoleInfo($"[ItemDetection] 已没收离线玩家(ID:{accountId})的违禁物品，共清空 {cleared} 个槽位");
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[ItemDetection] 没收离线玩家物品失败: {ex.Message}");
            }
        }

        /// <summary>
        /// 全服扫描：仅扫描在线且已登录的玩家（含违禁检测与违规处理执行）。
        /// </summary>
        public static ScanReport ScanAllPlayers()
        {
            var sw = System.Diagnostics.Stopwatch.StartNew();
            List<CheatResult> allResults = new List<CheatResult>();
            int scannedPlayers = 0;

            // 只扫描在线且已登录的玩家（离线玩家数据不参与扫描）
            foreach (var player in TShock.Players)
            {
                if (player == null || !player.Active || !player.IsLoggedIn)
                    continue;

                scannedPlayers++;
                var results = ScanOnlinePlayer(player);
                allResults.AddRange(results);
            }

            sw.Stop();
            return new ScanReport
            {
                Results = allResults,
                ScannedPlayers = scannedPlayers,
                DurationMs = sw.ElapsedMilliseconds
            };
        }

        /// <summary>
        /// 按物品 ID 查询持有者，默认在线；includeOffline 时包含已有角色存档的离线账号。
        /// 每个玩家聚合为一条结果，FoundStack 为该玩家背包中该物品的总数量。
        /// </summary>
        public static ScanReport ScanOnlinePlayersByItem(int itemId, bool includeOffline = false)
        {
            var sw = System.Diagnostics.Stopwatch.StartNew();
            List<CheatResult> allResults = new List<CheatResult>();
            int scannedPlayers = 0;
            var scannedAccounts = new HashSet<int>();

            void QueryInventory(int accountId, string accountName, List<InventoryData> inventory)
            {
                if (inventory == null) return;
                scannedPlayers++;
                int totalStack = inventory.Where(item => item.netID == itemId && item.stack > 0).Sum(item => item.stack);
                if (totalStack <= 0) return;
                allResults.Add(new CheatResult
                {
                    PlayerName = accountName,
                    PlayerID = accountId,
                    ItemID = itemId,
                    ItemName = AntiCheat.GetItemName(itemId),
                    FoundStack = totalStack,
                    AllowedStack = 0,
                    Progress = "当前进度",
                    Method = "query",
                    Slot = 0
                });
            }

            foreach (var player in TShock.Players)
            {
                if (player == null || !player.Active || !player.IsLoggedIn || player.Account == null)
                    continue;
                if (!scannedAccounts.Add(player.Account.ID)) continue;
                QueryInventory(player.Account.ID, player.Account.Name, InventoryReader.GetOnlinePlayerInventory(player));
            }

            if (includeOffline)
            {
                // 一次读取角色库存；Users 仅提供详情页所需的账号名。
                using (var reader = TShock.DB.QueryReader(
                    "SELECT c.Account, u.Username, c.Inventory FROM tsCharacter c INNER JOIN Users u ON u.ID = c.Account"))
                {
                    while (reader.Read())
                    {
                        int accountId = reader.Get<int>("Account");
                        if (!scannedAccounts.Add(accountId)) continue;
                        var inventory = new List<InventoryData>();
                        var slots = reader.Get<string>("Inventory").Split('~');
                        for (int slot = 0; slot < Math.Min(slots.Length, NetItem.MaxInventory); slot++)
                        {
                            var item = NetItem.Parse(slots[slot]);
                            inventory.Add(new InventoryData(item.NetId, item.PrefixId, item.Stack, slot, item.Favorited));
                        }
                        QueryInventory(accountId, reader.Get<string>("Username"), inventory);
                    }
                }
            }

            sw.Stop();
            return new ScanReport
            {
                Results = allResults,
                ScannedPlayers = scannedPlayers,
                DurationMs = sw.ElapsedMilliseconds
            };
        }
    }

    /// <summary>
    /// 物品限制功能：丢弃和存箱分别按当前配置拦截
    /// </summary>
    public static class ItemRestrict
    {
        private static bool _initialized = false;

        public static void Initialize()
        {
            if (_initialized) return;
            GetDataHandlers.ItemDrop.Register(OnItemDrop);
            GetDataHandlers.ChestItemChange.Register(OnChestItemChange);
            _initialized = true;
            TShock.Log.ConsoleInfo("[TSWeb] 已注册物品丢弃和存箱事件");
        }

        public static void Dispose()
        {
            if (!_initialized) return;
            GetDataHandlers.ItemDrop.UnRegister(OnItemDrop);
            GetDataHandlers.ChestItemChange.UnRegister(OnChestItemChange);
            _initialized = false;
        }

        // 保留逐条命中日志和独立命令。每次事件只执行一次最重的标准处罚。
        private static void Dispatch(TSPlayer player, int type, int stack, List<RestrictedItem> rules, string operation)
        {
            var name = AntiCheat.GetItemName(type);
            if (rules.Any(r=>Penalties.Tier(r.Method))){
                var pending=rules.Select(rule=>new CheatResult{PlayerName=player.Name,ItemID=type,ItemName=name,
                    FoundStack=stack,AllowedStack=rule.Stack,Method=rule.Method,BanDurationMinutes=rule.BanDurationMinutes}).ToList();
                Penalties.Items(player,player.Account?.ID??0,pending,false,false,null,operation);
                if(pending.Count>0)ItemDetection.ExecuteAggregatedViolations(player,pending,operation);
                return;
            }
            var strongest = BanDuration.StrongestBan(rules, r => r.Method, r => r.BanDurationMinutes)
                ?? rules.FirstOrDefault(r => r.Method == "kick")
                ?? rules.FirstOrDefault(r => r.Method == "log");
            void Execute(RestrictedItem rule) =>
                ViolationExecutor.ExecuteOnlineViolation(player, rule.Method,
                    playerName: player.Name, itemId: type, itemName: name, stack: stack,
                    allowedStack: rule.Stack, banDurationMinutes: rule.BanDurationMinutes, operation: operation);

            foreach (var rule in rules)
            {
                TShock.Log.ConsoleError($"[TSWeb] {operation}! 玩家: {player.Name}, 物品ID: {type}, 数量: {stack}, 限制: {rule.Stack}, 处理: {rule.Method}");
                AntiCheatLog.Record(player.Name, player.Account?.ID ?? 0, "item", rule.Method,
                    $"{operation}，数量 {stack} 个，限制 {rule.Stack} 个", type, name);
                if (rule.Method is not ("ban" or "kick" or "log")) Execute(rule);
            }
            if (strongest != null) Execute(strongest);
        }

        private static void OnItemDrop(object? sender, GetDataHandlers.ItemDropEventArgs e)
        {
            if (e.Player == null || e.Type <= 0 || AntiCheat.GetConfig()?.CheckDroppedItems != true) return;
            var rules = ItemDetection.CheckItem(e.Player, e.Type, e.Stacks);
            if (rules.Count == 0) return;

            e.Handled = true;
            if (e.ID >= 0 && e.ID < Main.item.Length)
            {
                Main.item[e.ID].TurnToAir();
                NetMessage.SendData(21, -1, -1, null, e.ID, 0, 0);
            }
            Dispatch(e.Player, e.Type, e.Stacks, rules, "阻止丢出违禁物品");
        }

        private static void OnChestItemChange(object? sender, GetDataHandlers.ChestItemEventArgs e)
        {
            if (e.Player == null || e.Type <= 0 || AntiCheat.GetConfig()?.CheckChestItems != true) return;
            var rules = ItemDetection.CheckItem(e.Player, e.Type, e.Stacks);
            if (rules.Count == 0) return;

            e.Handled = true;
            if (e.ID >= 0 && e.ID < Main.chest.Length && Main.chest[e.ID] is { } chest
                && e.Slot >= 0 && e.Slot < chest.item.Length)
            {
                var original = chest.item[e.Slot];
                e.Player.SendData(PacketTypes.ChestItem, "", e.ID, e.Slot, original.stack, original.prefix, original.type);
            }
            e.Player.SendErrorMessage($"违禁物品({AntiCheat.GetItemName(e.Type)})无法存入箱子!");
            Dispatch(e.Player, e.Type, e.Stacks, rules, "阻止存入箱子违禁物品");
        }
    }
}
