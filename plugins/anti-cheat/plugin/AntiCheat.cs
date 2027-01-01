﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿using System;
using System.Collections.Generic;
using System.Data;
using System.IO;
using System.Linq;
using Newtonsoft.Json;
using Microsoft.Xna.Framework;
using Terraria;
using TShockAPI;
using TShockAPI.DB;
using Rests;

namespace TShockData
{
    public class AntiCheatConfig
    {
        [JsonProperty("等待初始化", DefaultValueHandling = DefaultValueHandling.Ignore)]
        public bool PendingInitialization { get; set; }

        [JsonProperty("启用")]
        public bool Enabled { get; set; } = false;

        [JsonProperty("自动扫描")]
        public bool AutoScan { get; set; } = false;

        [JsonProperty("实时审查手持物品")]
        public bool ReviewHeldItems { get; set; } = false;

        // 旧版随总开关拦截存箱和丢弃。读取缺少这些字段的配置时延续原行为。
        [JsonProperty("检测存箱")]
        public bool CheckChestItems { get; set; } = true;

        [JsonProperty("检测丢弃")]
        public bool CheckDroppedItems { get; set; } = true;

        [JsonProperty("扫描间隔")]
        public int AutoScanInterval { get; set; } = 600;

        [JsonProperty("没收违禁物品")]
        public bool ConfiscateItems { get; set; } = false;

        [JsonProperty("限制列表")]
        public List<ProgressRestriction> Restrictions { get; set; } = new List<ProgressRestriction>();
    }

    public class ProgressRestriction
    {
        [JsonProperty("进度")]
        public string Progress { get; set; } = "始终生效";

        [JsonProperty("限制物品")]
        public List<RestrictedItem> Items { get; set; } = new List<RestrictedItem>();
    }

    public static class AntiCheat
    {
        private static readonly object ConfigLock = new();
        private static volatile AntiCheatConfig _config;
        private static volatile ProjRestrictionConfig _projConfig;
        private static string ConfigPath => Path.Combine(TShock.SavePath, "TSWeb", "AntiCheat", "物品违禁.json");
        private static string ProjConfigPath => Path.Combine(TShock.SavePath, "TSWeb", "AntiCheat", "弹幕违禁.json");

        public static void Initialize()
        {
            LoadConfig();
            LoadProjConfig();

            // 统计当前清单条数（物品 / 弹幕），用于确认是否已收到后端下发的默认配置
            int totalItems = _config.Restrictions?.Where(r => r?.Items != null).Sum(r => r.Items.Count) ?? 0;
            int totalProjs = _projConfig.Restrictions?.Where(r => r?.Projectiles != null).Sum(r => r.Projectiles.Count) ?? 0;
            TShock.Log.ConsoleInfo($"[TSWeb] 反作弊模块已加载 - 启用: {_config.Enabled}, 自动扫描: {_config.AutoScan}, 违禁物: {totalItems}, 违禁弹幕: {totalProjs}");

            // 空清单是首次运行的正常状态：清单以后端下发为唯一来源，插件不再内置任何规则
            if (totalItems == 0 && totalProjs == 0)
            {
                TShock.Log.ConsoleInfo("[TSWeb] 当前未启用任何物品或弹幕限制规则，请核对方案与伤害上限设置");
            }
        }

        public static void LoadProjConfig()
        {
            try
            {
                var directory = Path.GetDirectoryName(ProjConfigPath);
                if (!Directory.Exists(directory))
                {
                    Directory.CreateDirectory(directory);
                }

                if (!File.Exists(ProjConfigPath))
                {
                    // 只有新建的占位配置允许初始化向导自动下发默认方案。
                    var emptyConfig = new ProjRestrictionConfig
                    {
                        PendingInitialization = true,
                        Enabled = false,
                        DamageLimit = 20000,
                        Restrictions = new List<ProjRestriction>()
                    };

                    WriteAtomic(ProjConfigPath, emptyConfig);
                    _projConfig = emptyConfig;
                    TShock.Log.ConsoleInfo("[TSWeb] 弹幕违禁配置不存在，已生成空配置，等待后端下发默认配置");
                }
                else
                {
                    var json = File.ReadAllText(ProjConfigPath);
                    _projConfig = JsonConvert.DeserializeObject<ProjRestrictionConfig>(json) ?? new ProjRestrictionConfig();
                    _projConfig.Restrictions ??= new List<ProjRestriction>();
                }
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[TSWeb] 加载弹幕违禁配置失败: {ex.Message}");
                _projConfig = new ProjRestrictionConfig();
            }
        }

        public static ProjRestrictionConfig GetProjConfig()
        {
            return _projConfig;
        }

        public static bool SaveProjConfig(ProjRestrictionConfig config)
        {
            try
            {
                lock (ConfigLock)
                {
                    config.PendingInitialization = false;
                    WriteAtomic(ProjConfigPath, config);
                    _projConfig = config;
                    ProjDetection.RefreshRestrictedProjectiles();
                }

                TShock.Log.ConsoleInfo($"[TSWeb] 弹幕违禁配置已保存");
                return true;
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[TSWeb] 保存弹幕违禁配置失败: {ex.Message}");
                return false;
            }
        }

        public static void HandleScanCommand(CommandArgs args)
        {
            if (args.Parameters.Count == 0)
            {
                args.Player.SendInfoMessage("用法:");
                args.Player.SendInfoMessage("/scan <玩家名> - 扫描指定玩家(支持离线)");
                args.Player.SendInfoMessage("/scan * - 扫描所有玩家(包括离线)");
                return;
            }

            string target = args.Parameters[0];

            if (target == "*")
            {
                ScanAllCommand(args);
            }
            else
            {
                ScanSingleCommand(args, target);
            }
        }

        private static void ScanSingleCommand(CommandArgs args, string playerName)
        {
            var onlinePlayers = TShockAPI.TSPlayer.FindByNameOrID(playerName);
            if (onlinePlayers.Count > 0)
            {
                var player = onlinePlayers[0];
                if (!player.Active)
                {
                    args.Player.SendErrorMessage($"玩家 {playerName} 不在游戏中");
                    return;
                }

                var sw = System.Diagnostics.Stopwatch.StartNew();
                var results = ItemDetection.ScanOnlinePlayer(player);
                sw.Stop();

                if (results.Count == 0)
                {
                    args.Player.SendSuccessMessage($"玩家 {playerName} 未检测到违规物品（耗时 {sw.ElapsedMilliseconds}ms）");
                    return;
                }

                args.Player.SendInfoMessage($"=== 扫描结果: {playerName} (在线，耗时 {sw.ElapsedMilliseconds}ms) ===");
                foreach (var result in results)
                {
                    string msg = $"[警告] 物品ID:{result.ItemID}({result.ItemName}) 数量:{result.FoundStack} 限制:{result.AllowedStack}";
                    args.Player.SendInfoMessage(msg);
                    TShock.Log.ConsoleInfo($"[ItemDetection] {msg} - 玩家: {result.PlayerName}");
                }
            }
            else
            {
                var account = TShock.UserAccounts.GetUserAccountByName(playerName);
                if (account == null)
                {
                    args.Player.SendErrorMessage($"找不到玩家: {playerName}");
                    return;
                }

                var sw = System.Diagnostics.Stopwatch.StartNew();
                var results = ItemDetection.ScanOfflinePlayer(account.ID, account.Name);
                sw.Stop();

                if (results.Count == 0)
                {
                    args.Player.SendSuccessMessage($"玩家 {playerName} 未检测到违规物品（耗时 {sw.ElapsedMilliseconds}ms）");
                    return;
                }

                args.Player.SendInfoMessage($"=== 扫描结果: {playerName} (离线，耗时 {sw.ElapsedMilliseconds}ms) ===");
                foreach (var result in results)
                {
                    string msg = $"[警告] 物品ID:{result.ItemID}({result.ItemName}) 数量:{result.FoundStack} 限制:{result.AllowedStack}";
                    args.Player.SendInfoMessage(msg);
                    TShock.Log.ConsoleInfo($"[ItemDetection] {msg} - 玩家: {result.PlayerName}");
                }
            }
        }

        private static void ScanAllCommand(CommandArgs args)
        {
            // 只扫描在线玩家，命中违禁规则自动执行违规处理
            var report = ItemDetection.ScanAllPlayers();

            if (report.ViolationCount == 0)
            {
                args.Player.SendSuccessMessage($"已扫描 {report.ScannedPlayers} 名在线玩家，未检测到违规物品（耗时 {report.DurationMs}ms）");
                return;
            }

            args.Player.SendInfoMessage($"=== 批量扫描结果 (共 {report.ViolationCount} 条违规，扫描 {report.ScannedPlayers} 名在线玩家，耗时 {report.DurationMs}ms) ===");

            foreach (var result in report.Results)
            {
                string msg = $"玩家:{result.PlayerName} 物品ID:{result.ItemID}({result.ItemName}) 数量:{result.FoundStack} 限制:{result.AllowedStack}";
                args.Player.SendInfoMessage(msg);
                TShock.Log.ConsoleInfo($"[ItemDetection] {msg}");
            }
        }

        public static void LoadConfig()
        {
            try
            {
                var directory = Path.GetDirectoryName(ConfigPath);
                if (!Directory.Exists(directory))
                {
                    Directory.CreateDirectory(directory);
                }

                if (!File.Exists(ConfigPath))
                {
                    // 只有新建的占位配置允许初始化向导自动下发默认方案。
                    var emptyConfig = new AntiCheatConfig
                    {
                        PendingInitialization = true,
                        Enabled = false,
                        AutoScan = true,
                        AutoScanInterval = 10,
                        ConfiscateItems = false,
                        Restrictions = new List<ProgressRestriction>()
                    };

                    WriteAtomic(ConfigPath, emptyConfig);
                    _config = emptyConfig;
                    TShock.Log.ConsoleInfo("[TSWeb] 物品违禁配置不存在，已生成空配置，等待后端下发默认配置");
                }
                else
                {
                    var json = File.ReadAllText(ConfigPath);
                    _config = JsonConvert.DeserializeObject<AntiCheatConfig>(json) ?? new AntiCheatConfig();
                    _config.Restrictions ??= new List<ProgressRestriction>();

                }
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[TSWeb] 加载物品违禁配置失败: {ex.Message}");
                _config = new AntiCheatConfig();
            }
        }

        // 同目录替换，只有文件提交成功才切换检测快照。异常由 REST 调用方报告。
        private static void WriteAtomic(string path, object value)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            var temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                File.WriteAllText(temp, JsonConvert.SerializeObject(value, Formatting.Indented));
                File.Move(temp, path, overwrite: true);
            }
            finally
            {
                if (File.Exists(temp)) File.Delete(temp);
            }
        }

        public static void SaveConfig(AntiCheatConfig config)
        {
            lock (ConfigLock)
            {
                config.PendingInitialization = false;
                WriteAtomic(ConfigPath, config);
                _config = config;
            }
        }

        public static AntiCheatConfig GetConfig()
        {
            return _config;
        }

        public static string GetItemName(int itemId)
        {
            try
            {
                var item = TShock.Utils.GetItemById(itemId);
                return item != null && item.type > 0 ? item.Name : $"Item_{itemId}";
            }
            catch
            {
                return $"Item_{itemId}";
            }
        }

        /// <summary>
        /// 获取弹幕名称（TShock 引用的原版 Terraria API：Lang.GetProjectileName）。
        /// 越界 / 无名称 / 异常时回退为 "弹幕ID:{projId}"。
        /// 用途：公屏播报等需要人类可读名称的场合；日志仍只记录 ID，前端自建表转名称。
        /// </summary>
        public static string GetProjectileName(int projId)
        {
            try
            {
                if (projId > 0)
                {
                    var name = Lang.GetProjectileName(projId).Value;
                    if (!string.IsNullOrEmpty(name))
                        return name;
                }
                return $"弹幕ID:{projId}";
            }
            catch
            {
                return $"弹幕ID:{projId}";
            }
        }

        /// <summary>
        /// POST /data/anticheat/enable — 反作弊轻量开关（仅开关，不动配置列表）
        /// 参数：itemEnabled（物品违禁总开关）/ projEnabled（弹幕违禁总开关），缺省保持原值
        /// </summary>
        public static object SetEnableApi(RestRequestArgs args)
        {
            try
            {
                lock (ConfigLock)
                {
                    var itemEnabled = args.Parameters["itemEnabled"];
                    if (!string.IsNullOrEmpty(itemEnabled))
                    {
                        var next = JsonConvert.DeserializeObject<AntiCheatConfig>(JsonConvert.SerializeObject(_config))!;
                        next.Enabled = bool.Parse(itemEnabled);
                        WriteAtomic(ConfigPath, next);
                        _config = next;
                    }

                    var projEnabled = args.Parameters["projEnabled"];
                    if (!string.IsNullOrEmpty(projEnabled))
                    {
                        var next = JsonConvert.DeserializeObject<ProjRestrictionConfig>(JsonConvert.SerializeObject(_projConfig))!;
                        next.Enabled = bool.Parse(projEnabled);
                        WriteAtomic(ProjConfigPath, next);
                        _projConfig = next;
                        ProjDetection.RefreshRestrictedProjectiles();
                    }
                }

                // 注意：不能写 { "status", "200" } —— RestObject 构造函数已预置 status 键，
                // 集合初始化器再 Add 同键会抛 ArgumentException（被 TShock 兜成 500 Internal server error）
                return new RestObject
                {
                    { "itemEnabled", _config.Enabled },
                    { "projEnabled", _projConfig.Enabled }
                };
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[TSWeb] 反作弊开关更新失败: {ex.Message}");
                return new RestObject("500") { { "error", ex.Message } };
            }
        }
    }

    /// <summary>
    /// 单条违规条目（聚合执行时使用）：一次扫描中同一玩家命中的一条违禁物品记录
    /// </summary>
    public class ViolationEntry
    {
        public int ItemId { get; set; }
        public string ItemName { get; set; } = "";
        public int FoundStack { get; set; }
        public int AllowedStack { get; set; }
    }

    public static class ViolationExecutor
    {
        /// <summary>
        /// 聚合执行违规处理：同一次扫描中同一玩家的所有违规条目聚合成一次处理（不再逐条踢出，
        /// 避免客户端连续收到多个断开包）。method 为本次扫描的最高处理结果（ban > kick > log），
        /// 公屏区分持有即违规与数量超限，使用图标与实际命中数量。
        /// </summary>
        /// <param name="player">违规玩家（在线）</param>
        /// <param name="method">本次扫描最高处理方式：ban / kick / log</param>
        /// <param name="entries">该玩家的全部违规条目（本次扫描所有非法物品）</param>
        /// <param name="playerName">玩家名（缺省取 player.Name）</param>
        public static void ExecuteViolations(TSPlayer player, string method, List<ViolationEntry> entries, string? playerName = null, int banDurationMinutes = 0)
            => ExecuteOnlineViolations(player, method, entries, playerName, banDurationMinutes);

        // 操作来源仅在插件内部传递，保留供已有插件调用的公开方法签名。
        internal static void ExecuteOnlineViolations(TSPlayer player, string method, List<ViolationEntry> entries, string? playerName = null, int banDurationMinutes = 0, string? operation = null)
        {
            string name = playerName ?? player?.Name ?? "未知";
            string captureMethod = method;
            var banTarget = string.Equals(captureMethod, "ban", StringComparison.OrdinalIgnoreCase)
                ? AntiCheatBan.Capture(player, name) : null;

            System.Threading.Tasks.Task.Run(() =>
            {
                try
                {
                    string reason = BuildReason(entries);
                    string held = BuildViolationTagText(entries, operation);
                    var banResult = string.Equals(captureMethod, "ban", StringComparison.OrdinalIgnoreCase)
                        ? ExecuteBan(banTarget!, reason, banDurationMinutes) : null;

                    // 统一公屏播报：玩家名 + 物品图标标签列表（本次扫描所有非法物品）+ 触发物品限制 + 本次最高处理结果
                    string actionWord = captureMethod?.ToLower() switch
                    {
                        "ban" => banResult!.ActionWord,
                        "kick" => "已踢出",
                        _ => "已记录"
                    };
                    string report = $"{BroadcastText.Player(name)}{held}，{actionWord}。";
                    TShock.Utils.Broadcast($"[反作弊] {report}", Color.Red);

                    switch (captureMethod?.ToLower())
                    {
                        case "ban":
                            DisconnectBannedPlayer(player, banTarget!, reason, banResult!);
                            break;
                        case "kick":
                            if (player != null)
                            {
                                // 先冻结：丢弃其作弊相关上行包（持续到断开），防止踢出生效前窗口期重复判定
                                PacketDropManager.Drop(player, PacketDropManager.CheatOutputTypes);
                                player.Kick(reason, true, true);
                                TShock.Log.ConsoleError($"[反作弊] 已踢出玩家: {name}, 原因: {reason}");
                            }
                            else
                            {
                                TShock.Log.ConsoleError($"[反作弊] 违规记录 - 离线玩家: {name}, 原因: {reason}");
                            }
                            break;
                        default:
                            TShock.Log.ConsoleError($"[反作弊] 违规记录 - 玩家: {name}, 原因: {reason}");
                            break;
                    }
                }
                catch (Exception ex)
                {
                    TShock.Log.ConsoleError($"[反作弊] 执行违规处理失败: {ex.Message}");
                }
            });
        }

        /// <summary>
        /// 公屏按物品归并命中格，物品本身受限时优先描述持有违规。
        /// </summary>
        private static string BuildViolationTagText(List<ViolationEntry> entries, string? operation = null)
        {
            if (entries == null || entries.Count == 0) return "持有违禁品";
            var items = entries.GroupBy(e => e.ItemId).Select(group => new
            {
                Excess = group.All(e => e.AllowedStack > 1),
                Tag = BroadcastText.Tag(group.Key, group.Sum(e => (long)e.FoundStack)) +
                    (group.Count() > 1 ? $"（{group.Count()} 格合计）" : "")
            });
            return string.Join("，", items.GroupBy(i => i.Excess).OrderBy(g => g.Key)
                .Select(g => BroadcastText.Item(string.Join(" ", g.Select(i => i.Tag)), g.Key, operation)));
        }

        private static string DescribeItems(List<ViolationEntry> entries)
        {
            if (entries == null || entries.Count == 0)
                return "";

            return string.Join("、", entries.GroupBy(e => e.ItemId).Select(group =>
            {
                var first = group.First();
                var quantity = group.Count() == 1
                    ? ItemQuantity(first.FoundStack, first.AllowedStack)
                    : $"×{group.Sum(e => (long)e.FoundStack)}（{group.Count()} 格合计）";
                var name = string.IsNullOrEmpty(first.ItemName) ? $"Item_{first.ItemId}" : first.ItemName;
                return name + quantity;
            }));
        }

        private static string ItemQuantity(int stack, int threshold)
        {
            if (stack <= 0) return "";
            return $"×{stack}" + (threshold > 0 ? $"（单格阈值 {threshold}）" : "");
        }

        /// <summary>
        /// 单个物品的聊天标签，客户端 ItemTagHandler 会渲染成物品图标。
        /// 数量 > 1 时带 /s（与 TShock Utils.ItemTag 的生成规则一致），数量为 1 时省略，
        /// 两种写法客户端都会按数量 1 渲染。
        /// </summary>
        private static string FormatItemTag(int itemId, int stack)
        {
            return stack > 1 ? $"[i/s{stack}:{itemId}]" : $"[i:{itemId}]";
        }

        /// <summary>
        /// 单条违规的公屏播报文本（物品图标版）：物品类统一用图标标签，格式与聚合播报
        /// ExecuteViolations 保持一致（玩家名 + 持有的物品图标 + 处理结果），使单数路径
        /// （丢出/存箱拦截、自定义命令）与背包扫描路径的公屏表现一致。
        /// 弹幕类没有对应物品图标，返回 null，由调用方回退到纯文字播报。
        /// </summary>
        private static string? BuildItemBroadcastReport(string name, int itemId, int stack, int allowedStack, string actionWord, string? operation)
        {
            if (itemId <= 0)
                return null;

            string detail = BroadcastText.Item(BroadcastText.Tag(itemId, stack), allowedStack > 1, operation);
            return $"{BroadcastText.Player(name)}{detail}，{actionWord}。";
        }

        /// <summary>
        /// 公屏播报的动作词。标准档直接映射；处理方式为自定义命令时按命令首词判断，
        /// 使面板的三个预设都有一条中文图标播报：
        /// 广播公告 /bc、/broadcast、/say → 已公告；踢出玩家 /kick → 已踢出；
        /// 封禁玩家 /banp、TShock /ban → 已封禁。
        /// 其余自定义命令语义未知（插件不代为公告），log 档维持不公告，均返回 null。
        /// 仅在判断处理方式时转小写，执行时保留命令原文。
        /// </summary>
        private static string? ResolveActionWord(string? method)
        {
            if (string.IsNullOrWhiteSpace(method))
                return null;

            string m = method.Trim().ToLowerInvariant();
            if (m == "ban")
                return "已封禁";
            if (m == "kick")
                return "已踢出";
            if (m == "log")
                return null;

            string token = FirstCommandToken(m);
            switch (token)
            {
                // 面板「封禁玩家」预设 /banp，以及 TShock 的 /ban
                case "ban":
                case "banp":
                    return "已封禁";
                // 面板「踢出玩家」预设 /kick
                case "kick":
                    return "已踢出";
                // 面板「广播公告」预设 /bc，以及 TShock broadcast 的两个别名
                // （Commands.cs 中 Broadcast 注册为 "broadcast", "bc", "say"）
                case "bc":
                case "broadcast":
                case "say":
                    return "已公告";
                // 其余自定义命令语义未知，插件不代为公告
                default:
                    return null;
            }
        }

        /// <summary>
        /// 取命令首词：跳过前导的命令前缀符与空白，截到第一个空白为止
        /// （如 "/bc \"{playername}违规使用{itemname}\"" → bc）
        /// 前缀符不写死：TShock 的命令前缀符可配置（Commands.Specifier，默认 "/"，
        /// 另有静默前缀符），因此统一跳过开头的非字母数字字符。
        /// </summary>
        private static string FirstCommandToken(string command)
        {
            string s = command.TrimStart();
            int start = 0;
            while (start < s.Length && !char.IsLetterOrDigit(s[start]))
                start++;
            s = s.Substring(start);

            int end = 0;
            while (end < s.Length && !char.IsWhiteSpace(s[end]))
                end++;
            return s.Substring(0, end);
        }

        /// <summary>
        /// 踢出和封禁界面使用纯文本，数量口径与公屏一致。
        /// </summary>
        private static string BuildReason(List<ViolationEntry> entries)
        {
            string detail = DescribeItems(entries);
            return detail.Length == 0 ? "检测到作弊行为" : $"持有{detail}，触发物品限制";
        }

        public static void ExecuteViolation(TSPlayer player, string method, string? playerName = null, int itemId = 0, string? itemName = null, int projId = 0, int stack = 0, int allowedStack = 0, int banDurationMinutes = 0)
            => ExecuteOnlineViolation(player, method, playerName, itemId, itemName, projId, stack, allowedStack, banDurationMinutes);

        internal static void ExecuteOnlineViolation(TSPlayer player, string method, string? playerName = null, int itemId = 0, string? itemName = null, int projId = 0, int stack = 0, int allowedStack = 0, int banDurationMinutes = 0, string? operation = null)
        {
            string name = playerName ?? player?.Name ?? "未知";
            string captureMethod = method;
            var banTarget = string.Equals(captureMethod, "ban", StringComparison.OrdinalIgnoreCase)
                ? AntiCheatBan.Capture(player, name) : null;

            System.Threading.Tasks.Task.Run(() =>
            {
                try
                {
                    string reason = BuildReason(name, itemId, itemName, projId, stack, allowedStack);
                    var banResult = string.Equals(captureMethod, "ban", StringComparison.OrdinalIgnoreCase)
                        ? ExecuteBan(banTarget!, reason, banDurationMinutes) : null;

                    // 内置封禁先写入并确认结果，再播报；随后只断开仍属于原身份的连接。
                    // 物品类统一用物品图标标签（客户端渲染为图标），弹幕类没有对应物品图标，退回文字。
                    // 处理方式为自定义命令时同样由插件公告（动作词按命令首词判断，见 ResolveActionWord），
                    // 广播公告 /bc、踢出玩家 /kick 等自定义命令保留已有图标播报，
                    // 不再依赖管理员模板里的 {itemname} 文字；命令本身照旧执行。
                    // log 档与语义未知的自定义命令不公告（actionWord 为 null）。
                    string? actionWord = banResult?.ActionWord ?? ResolveActionWord(captureMethod);
                    // 公告条件：player 非空且连接仍在。
                    // player 为空（离线/已断开）时不公告，与本次改动前一致；
                    // ConnectionAlive 用于吃掉同一批违规的后续条目：首次处理时 Kick 已让连接进入待终止
                    // 状态（原版发送断开包 msgType==2 即置 PendingTermination，见
                    // 反编译参考源码 Terraria/NetMessage.cs SendData 末尾），而存箱/丢出拦截是
                    // 逐条命中调用的（同一物品可命中多个进度条目），不加这个判断会重复刷屏。
                    // 例外：/bc 这类不含断开动作的自定义命令吃不掉后续条目，同一物品命中多条
                    // 进度条目时仍会各发一条（与命令本身逐条执行、逐条广播的既有行为一致）。
                    if (actionWord != null && player != null && player.ConnectionAlive)
                    {
                        string pubReport = BuildItemBroadcastReport(name, itemId, stack, allowedStack, actionWord, operation)
                            ?? BroadcastText.Player(name) + (projId > 0
                                ? BroadcastText.Projectile(AntiCheat.GetProjectileName(projId), operation == "弹幕伤害超限")
                                : "，" + reason) + $"，{actionWord}。";
                        TShock.Utils.Broadcast($"[反作弊] {pubReport}", Color.Red);
                    }

                    switch (captureMethod?.ToLower())
                    {
                        case "ban":
                            DisconnectBannedPlayer(player, banTarget!, reason, banResult!);
                            break;
                        case "kick":
                            if (player != null)
                            {
                                // 先冻结：丢弃其作弊相关上行包（持续到断开），防止踢出生效前窗口期重复判定
                                PacketDropManager.Drop(player, PacketDropManager.CheatOutputTypes);
                                // 文字版仅用于踢出界面与日志（那里渲染不了聊天标签）；公屏公告已由上方统一发出
                                string kickReport = $"{name}{reason}，已踢出";
                                // 直接调 Kick，不走 /kick 命令：TShock 的 kick 命令内部固定传 silent=false
                                // （Commands.cs:{0}kick → players[0].Kick(reason, ..., false, ...)），
                                // 会额外产生一条英文全服播报。此处 silent=true，与聚合路径保持一致。
                                player.Kick(kickReport, true, true);
                                TShock.Log.ConsoleError($"[反作弊] 已踢出玩家: {name}, 原因: {reason}");
                            }
                            else
                            {
                                TShock.Log.ConsoleError($"[反作弊] 违规记录 - 离线玩家: {name}, 原因: {reason}");
                            }
                            break;
                        case "log":
                            TShock.Log.ConsoleError($"[反作弊] 违规记录 - 玩家: {name}, 原因: {reason}");
                            break;
                        default:
                            string command = ReplacePlaceholders(captureMethod, name, itemId, itemName, projId, stack);
                            ExecuteCommand(command);
                            TShock.Log.ConsoleError($"[反作弊] 违规记录 - 玩家: {name}, 原因: {reason}");
                            break;
                    }
                }
                catch (Exception ex)
                {
                    TShock.Log.ConsoleError($"[反作弊] 执行违规处理失败: {ex.Message}");
                }
            });
        }

        public static void ExecuteViolation(string playerName, string method, int itemId = 0, string? itemName = null, int projId = 0, int stack = 0, int allowedStack = 0, int banDurationMinutes = 0)
        {
            string captureMethod = method;
            var banTarget = string.Equals(captureMethod, "ban", StringComparison.OrdinalIgnoreCase)
                ? AntiCheatBan.Capture(null, playerName) : null;

            System.Threading.Tasks.Task.Run(() =>
            {
                try
                {
                    string reason = BuildReason(playerName, itemId, itemName, projId, stack, allowedStack);

                    switch (captureMethod?.ToLower())
                    {
                        case "ban":
                            ExecuteBan(banTarget!, reason, banDurationMinutes);
                            break;
                        case "kick":
                            TShock.Log.ConsoleError($"[反作弊] 违规记录 - 离线玩家: {playerName}, 原因: {reason}");
                            break;
                        case "log":
                            TShock.Log.ConsoleError($"[反作弊] 违规记录 - 玩家: {playerName}, 原因: {reason}");
                            break;
                        default:
                            string command = ReplacePlaceholders(captureMethod, playerName, itemId, itemName, projId, stack);
                            ExecuteCommand(command);
                            TShock.Log.ConsoleError($"[反作弊] 违规记录 - 玩家: {playerName}, 原因: {reason}");
                            break;
                    }
                }
                catch (Exception ex)
                {
                    TShock.Log.ConsoleError($"[反作弊] 执行违规处理失败: {ex.Message}");
                }
            });
        }

        private static string BuildReason(string playerName, int itemId, string? itemName, int projId, int stack = 0, int allowedStack = 0)
        {
            if (projId > 0)
            {
                // 公屏/踢出界面消息用 TShock 侧弹幕名称（日志仍只记 ID，前端自建表转名称）
                return $"使用违禁弹幕{AntiCheat.GetProjectileName(projId)}";
            }
            if (itemId > 0)
            {
                string name = !string.IsNullOrEmpty(itemName) ? itemName : $"Item_{itemId}";
                return $"持有违禁品{name}{ItemQuantity(stack, allowedStack)}";
            }
            return "检测到作弊行为";
        }

        /// <summary>
        /// 清洗将要插入「自定义命令模板」的占位符值（{playername} / {itemname}）。
        ///
        /// 处理方式：只把 \ 与 " 转义，其余字符（含空格）原样保留。
        ///
        /// 为什么不能加引号：模板由管理员在反作弊配置里自定义，而项目内置的预设
        /// 已经自带引号（如 `/banp "{playername}" "违规使用{itemname}"`，
        /// 见 ItemSearchDialog.vue / ItemRestrictView.vue）。若再补一对引号会变成
        /// `""名字""`，反而解析错乱。
        ///
        /// 为什么不能把空白换成下划线：占位符已处于管理员写的引号内，
        /// 引号内的空白本就不切分参数；替换掉空白会把「张 三」这类真名改坏，
        /// 导致封禁查不到账户而失效。保留空白即可，安全性由「引号内」保证。
        ///
        /// 安全性依据：转义后该值既无法闭合管理员写的引号，也无法吞掉后一字符，
        /// 因此无法跳出参数位置去改变命令结构。
        /// </summary>
        private static string SanitizeCommandArg(string value)
        {
            if (string.IsNullOrEmpty(value))
                return string.Empty;

            return value.Replace("\\", "\\\\").Replace("\"", "\\\"");
        }

        internal static string ReplacePlaceholders(string command, string playerName, int itemId, string? itemName, int projId, int stack = 0)
        {
            if (string.IsNullOrEmpty(command))
                return string.Empty;

            // 玩家名与物品名属外部数据（角色名可被玩家任意设置），插入模板前必须清洗；
            // itemid / projid 为 int，天然安全，保持原样以免改变既有模板行为。
            // {itemtag} 由本插件生成（形如 [i/s24:356]），只含数字与固定字符，同样无需清洗。
            //
            // 必须「单遍」替换：写成一串 string.Replace 会把已经替换进去的值再扫一遍，
            // 玩家只要把角色名取成 {itemtag}（或 {itemname}），名字里那串字符就会被再次展开，
            // 凭空多出一个物品图标。这里只扫描模板原文，替换结果不再参与匹配；
            // 不认识的 {xxx} 原样保留（与逐次替换的行为一致）。
            var result = new System.Text.StringBuilder(command.Length + 32);
            int pos = 0;
            while (true)
            {
                int open = command.IndexOf('{', pos);
                int close = open < 0 ? -1 : command.IndexOf('}', open + 1);
                if (close < 0)
                {
                    result.Append(command, pos, command.Length - pos);
                    return result.ToString();
                }

                result.Append(command, pos, open - pos);
                switch (command.Substring(open, close - open + 1))
                {
                    case "{playername}":
                        result.Append(SanitizeCommandArg(playerName));
                        break;
                    case "{itemid}":
                        result.Append(itemId.ToString());
                        break;
                    case "{itemname}":
                        result.Append(SanitizeCommandArg(itemName ?? ""));
                        break;
                    case "{projid}":
                        result.Append(projId.ToString());
                        break;
                    case "{itemtag}":
                        // 公屏播报类自定义命令（如 /bc）用它输出物品图标，客户端渲染为图标；
                        // 物品 ID 缺失（弹幕类）时退回物品名文本，避免输出空串。
                        result.Append(itemId > 0 ? FormatItemTag(itemId, stack) : SanitizeCommandArg(itemName ?? ""));
                        break;
                    default:
                        result.Append(command, open, close - open + 1);
                        break;
                }

                pos = close + 1;
            }
        }

        internal static AntiCheatBan.Result ExecuteBan(AntiCheatBan.Target target, string reason, int banDurationMinutes)
        {
            var result = AntiCheatBan.Execute(target, reason, banDurationMinutes);
            TShock.Log.ConsoleError($"[反作弊] {result.ActionWord}玩家: {target.DisplayName}, 原因: {reason}，时长: {BanDuration.Label(banDurationMinutes)}，封禁标识 {result.Applied}/{result.Requested}"
                + (result.Error == null ? "" : $"，错误: {result.Error}"));
            return result;
        }

        internal static void DisconnectBannedPlayer(TSPlayer? player, AntiCheatBan.Target target, string reason, AntiCheatBan.Result result)
        {
            // Never disconnect a replacement player or a different login when the worker finishes late.
            if (player == null || !player.ConnectionAlive || player.Index < 0 || player.Index >= TShock.Players.Length
                || !ReferenceEquals(TShock.Players[player.Index], player)
                || player.UUID != target.Uuid || player.IP != target.Ip
                || (player.IsLoggedIn ? player.Account?.ID : null) != target.AccountId) return;
            PacketDropManager.Drop(player, PacketDropManager.CheatOutputTypes);
            if (player.Kick($"检测到作弊行为: {reason}", true, true) && !result.Success)
                TShock.Log.ConsoleError($"[反作弊] {target.DisplayName} 封禁未完整完成，已踢出；请检查封禁错误");
        }

        internal static void ExecuteCommand(string command)
        {
            if (string.IsNullOrEmpty(command))
                return;

            string finalCommand = command.Trim();
            if (!finalCommand.StartsWith("/"))
            {
                finalCommand = "/" + finalCommand;
            }

            TShock.Log.ConsoleInfo($"[反作弊] 执行命令: {finalCommand}");
            TShockAPI.Commands.HandleCommand(TShockAPI.TSPlayer.Server, finalCommand);
        }
    }

}
