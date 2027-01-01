using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using Terraria;
using Terraria.ID;
using Terraria.Localization;
using TShockAPI;

namespace TsWebStatusPanel
{
    /// <summary>
    /// 占位符（插值变量）插值实现。
    ///
    /// 正则与 26 个占位符**逐字照搬**旧版 TsWeb/plugin/StatusPanel.cs:105（正则）与 :601-643（取值表）：
    ///   正则 `(?:{{[^{\s]*?}}|{[^{\s]*?})`
    ///     - 只匹配 {…} 与 {{…}}，内容里**不能有空白与花括号** → `{ PlayerName }`（带空格）**不生效**
    ///     - `{{abc}}` → 输出字面量 `{abc}`（转义）
    ///     - 不认识的 `{xyz}` → 原样保留
    ///     - 支持在富文本标签中插值，未击败 Boss 时省略整个 Boss 召唤物图标。
    ///
    /// 与旧版的**一处刻意加固**：每个占位符取值都包在自己的 try/catch 里，
    /// 失败时返回原始 token（而不是让异常冒到渲染循环被吞掉）。
    /// 旧版一旦某个占位符抛异常（例如渔夫任务数组越界），异常会冒到
    /// TsWeb/plugin/StatusPanel.cs:454 的 `catch { }` → 该玩家整块面板**永久停更且无任何日志**。
    /// 现在：该 token 原样显示（肉眼可见有问题）+ 一条限频警告日志，其余占位符照常工作。
    /// </summary>
    public static class StatusPanelPlaceholders
    {
        /// <summary>插值正则（照搬旧版 TsWeb/plugin/StatusPanel.cs:105）</summary>
        public static readonly Regex InterpolationRegex = new(@"(?:{{[^{\s]*?}}|{[^{\s]*?})");
        private const string BossIcon = "[i:{CurrentBossSpawnItemId}]";
        // 仅渲染时整体匹配图标。ExtractTokens 仍提取标签内的原始占位符。
        private static readonly Regex RenderRegex = new(Regex.Escape(BossIcon) + "|" + InterpolationRegex);

        /// <summary>全服在线未知时的显示值：U+2014 EM DASH（与旧版 StatusPanel.cs:595 逐字一致）</summary>
        public const string UnknownAllOnline = "—";

        /// <summary>全服在线"未知"哨兵（旧版 :101 `_allOnlineTotal = -1`）</summary>
        public const int UnknownOnlineSentinel = -1;

        /// <summary>未知值显示（旧版 AllOnlineDisplay，:592-596）</summary>
        public static string AllOnlineDisplay(int allOnlineTotal)
        {
            return allOnlineTotal >= 0 ? allOnlineTotal.ToString() : UnknownAllOnline;
        }

        /// <summary>
        /// 对模板做插值替换。allOnlineTotal 为宿主机下发的全服在线总数（&lt;0 = 未知）。
        /// </summary>
        public static string Interpolate(string template, TSPlayer player, int allOnlineTotal)
            => Interpolate(template, player, allOnlineTotal, StatusPanelBoss.GetKillCount);

        internal static string Interpolate(string template, TSPlayer player, int allOnlineTotal, Func<int, int> getKillCount)
        {
            if (string.IsNullOrEmpty(template)) return template ?? string.Empty;

            // 同一行的名称和图标共用一次查询，其他行不访问图鉴。
            StatusPanelBoss.Progress? progress = null;
            StatusPanelBoss.Progress Boss() => progress ??= StatusPanelBoss.ReadProgress(getKillCount);

            string MatchEvaluator(Match m)
            {
                try
                {
                    // {{abc}} → {abc}（旧版 :605-606）
                    if (m.Value.Length >= 2 && m.Value[1] == '{')
                        return m.Value.Substring(1, m.Value.Length - 2);

                    return m.Value switch
                    {
                        "{PlayerName}" => player.Name,
                        "{PlayerGroupName}" => player.Group.Name,
                        "{PlayerLife}" => player.TPlayer.statLife.ToString(),
                        "{PlayerMana}" => player.TPlayer.statMana.ToString(),
                        "{PlayerLifeMax}" => player.TPlayer.statLifeMax2.ToString(),
                        "{PlayerManaMax}" => player.TPlayer.statManaMax2.ToString(),
                        "{PlayerLuck}" => player.TPlayer.luck.ToString(),
                        "{PlayerCoordinateX}" => player.TileX.ToString(),
                        "{PlayerCoordinateY}" => player.TileY.ToString(),
                        "{PlayerCurrentRegion}" => player.CurrentRegion == null ? "空区域" : player.CurrentRegion.Name,
                        "{IsPlayerAlive}" => player.Dead ? "已死亡" : "存活",
                        "{RespawnTimer}" => player.RespawnTimer == 0 ? "未死亡" : player.RespawnTimer.ToString(),
                        "{OnlinePlayersCount}" => TShock.Utils.GetActivePlayerCount().ToString(),
                        "{OnlinePlayersList}" => GetOnlinePlayersList(),
                        "{AnglerQuestFishName}" => GetAnglerQuestFishName(),
                        "{AnglerQuestFishID}" => GetAnglerQuestFishId().ToString(),
                        "{AnglerQuestFishingBiome}" => GetAnglerQuestFishingBiome(),
                        "{AnglerQuestCompleted}" => IsAnglerQuestCompleted(player) ? "已完成" : "未完成",
                        "{CurrentTime}" => GetCurrentTime(),
                        "{RealWorldTime}" => DateTime.Now.ToString("HH:mm"),
                        "{WorldName}" => Main.worldName,
                        "{CurrentBiomes}" => GetFormattedBiomesList(player),
                        "{AllOnlineCount}" => AllOnlineDisplay(allOnlineTotal),
                        // {SystemTime} 与 {RealWorldTime} 在旧版**取值完全相同**（都是 DateTime.Now.ToString("HH:mm")）；
                        // 本件照旧实现（前端已把 RealWorldTime 从可见字典里移除，仅保留代码兼容）
                        "{SystemTime}" => DateTime.Now.ToString("HH:mm"),
                        "{CurrentBossName}" => Boss().Name,
                        "{CurrentBossSpawnItemId}" => Boss().SpawnItemId.ToString(),
                        BossIcon => Boss().SpawnItemId > 0 ? $"[i:{Boss().SpawnItemId}]" : string.Empty,
                        _ => m.Value,
                    };
                }
                catch (Exception ex)
                {
                    // 失败不再静默：原样保留 token（肉眼可见）+ 限频日志（不刷屏）
                    PanelLog.WarnThrottled(
                        "interp-" + m.Value,
                        $"占位符 {m.Value} 取值失败，本次原样输出：{ex.Message}",
                        120);
                    return m.Value;
                }
            }

            try
            {
                return StatusPanelGradient.Render(template, text => RenderRegex.Replace(text, MatchEvaluator));
            }
            catch (Exception ex)
            {
                PanelLog.WarnThrottled("interp-fatal", $"插值失败，该行原样输出：{ex.Message}", 120);
                return template;
            }
        }

        /// <summary>本服在线玩家名，以英文逗号连接（旧版 :623：`string.Join(',', Active 玩家名)`）</summary>
        public static string GetOnlinePlayersList()
        {
            try
            {
                return string.Join(',', TShock.Players.Where(x => x is { Active: true }).Select(x => x.Name));
            }
            catch (Exception ex)
            {
                PanelLog.WarnThrottled("online-list", $"读取本服在线玩家列表失败：{ex.Message}", 120);
                return string.Empty;
            }
        }

        /// <summary>游戏内时间 HH:mm（旧版 :648-656：Main.time/3600+4.5，夜间 +15，模 24）</summary>
        public static string GetCurrentTime()
        {
            var num = Main.time / 3600.0;
            num += 4.5;
            if (!Main.dayTime) num += 15.0;
            num %= 24.0;
            return string.Format("{0}:{1:D2}", (int)Math.Floor(num), (int)Math.Floor(num % 1.0 * 60.0));
        }

        /// <summary>群系列表，整体着色（旧版 :659-670）</summary>
        public static string GetFormattedBiomesList(TSPlayer plr)
        {
            var envInfo = GetBiomesInfo(plr);
            // 颜色取"第一个命中的地层关键字"（旧版 :663-667；注意这是旧版既有的优先级瑕疵，
            // 「地下沙漠」先于「地下」入列，所以它会被 Contains("地下") 先命中 → 取 FF8C00 而非 008000）
            var colorHexCode = envInfo.Contains("空岛") ? "00BFFF"
                : envInfo.Contains("地下") ? "FF8C00"
                : envInfo.Contains("洞穴") ? "A0522D"
                : envInfo.Contains("地狱") ? "FF0000"
                : "008000";
            return $"[c/{colorHexCode}:{string.Join(',', envInfo)}]";
        }

        /// <summary>群系判定（旧版 :672-705，顺序与项逐字一致）</summary>
        public static List<string> GetBiomesInfo(TSPlayer plr)
        {
            var list = new List<string>();
            var index = plr.Index;
            if (index < 0 || index >= Main.player.Length) return list;

            if (Main.player[index].ZoneDungeon) list.Add("地牢");
            if (Main.player[index].ZoneCorrupt) list.Add("腐化");
            if (Main.player[index].ZoneHallow) list.Add("神圣");
            if (Main.player[index].ZoneMeteor) list.Add("陨石");
            if (Main.player[index].ZoneJungle) list.Add("丛林");
            if (Main.player[index].ZoneSnow) list.Add("雪原");
            if (Main.player[index].ZoneCrimson) list.Add("猩红");
            if (Main.player[index].ZoneWaterCandle) list.Add("水蜡烛");
            if (Main.player[index].ZonePeaceCandle) list.Add("和平蜡烛");
            if (Main.player[index].ZoneDesert) list.Add("沙漠");
            if (Main.player[index].ZoneGlowshroom) list.Add("发光蘑菇");
            if (Main.player[index].ZoneUndergroundDesert) list.Add("地下沙漠");
            if (Main.player[index].ZoneSkyHeight) list.Add("空岛");
            if (Main.player[index].ZoneDirtLayerHeight) list.Add("地下");
            if (Main.player[index].ZoneRockLayerHeight) list.Add("洞穴");
            if (Main.player[index].ZoneUnderworldHeight) list.Add("地狱");
            if (Main.player[index].ZoneBeach) list.Add("海滩");
            if (Main.player[index].ZoneRain) list.Add("雨天");
            if (Main.player[index].ZoneSandstorm) list.Add("沙尘暴");
            if (Main.player[index].ZoneGranite) list.Add("花岗岩");
            if (Main.player[index].ZoneMarble) list.Add("大理石");
            if (Main.player[index].ZoneHive) list.Add("蜂巢");
            if (Main.player[index].ZoneGemCave) list.Add("宝石洞窟");
            if (Main.player[index].ZoneLihzhardTemple) list.Add("神庙");
            if (Main.player[index].ZoneGraveyard) list.Add("墓地");
            if (Main.player[index].ZoneShadowCandle) list.Add("阴影蜡烛");
            if (Main.player[index].ZoneShimmer) list.Add("微光");
            if (Main.player[index].ShoppingZone_Forest) list.Add("森林");
            return list;
        }

        /// <summary>当前渔夫任务鱼物品 ID（旧版 :713-716；越界时返回 0 并记限频日志，不再抛异常）</summary>
        public static int GetAnglerQuestFishId()
        {
            try
            {
                var quest = Main.anglerQuest;
                var ids = Main.anglerQuestItemNetIDs;
                if (ids == null || ids.Length == 0) return 0;
                if (quest < 0 || quest >= ids.Length)
                {
                    PanelLog.WarnThrottled(
                        "angler-quest-index",
                        $"渔夫任务下标 {quest} 越界（数组长度 {ids.Length}），本项按 0 处理",
                        300);
                    return 0;
                }
                return ids[quest];
            }
            catch (Exception ex)
            {
                PanelLog.WarnThrottled("angler-quest-id", $"读取渔夫任务鱼 ID 失败：{ex.Message}", 300);
                return 0;
            }
        }

        /// <summary>当前渔夫任务鱼名称（旧版 :707-711）</summary>
        public static string GetAnglerQuestFishName()
        {
            try
            {
                var itemId = GetAnglerQuestFishId();
                if (itemId <= 0) return string.Empty;
                return Lang.GetItemName(itemId).ToString();
            }
            catch (Exception ex)
            {
                PanelLog.WarnThrottled("angler-quest-name", $"读取渔夫任务鱼名称失败：{ex.Message}", 300);
                return string.Empty;
            }
        }

        /// <summary>
        /// 渔夫任务的"抓捕位置"（钓鱼点）。逐行照搬旧版 :718-732：
        /// 先按当前客户端语言取任务文案，再用两种正则之一抽取括号内的地点。
        /// 白名单语言（en-US/fr-FR/es-ES/ru-RU/zh-Hans/pt-BR/pl-PL）用带语言前缀的正则，
        /// 其它语言退化为"任意括号内容"。
        /// </summary>
        private static readonly Regex FishMissionPlaceRegex = new(
            @"(?<=（抓捕位置：|\(Capturado no |\(Поймано в |\(można złapać w |\(Se trouve |\(Se encuentra en |\(Caught ).*?(?=）|\))");

        private static readonly Regex FishMissionPlaceExceptionalCasesRegex = new(@"(?<=（|\().*?(?=）|\))");

        public static string GetAnglerQuestFishingBiome()
        {
            try
            {
                var itemId = GetAnglerQuestFishId();
                if (itemId <= 0) return string.Empty;

                var itemName = ItemID.Search.GetName(itemId);
                var questText = Language.GetTextValue($"AnglerQuestText.Quest_{itemName}");
                if (string.IsNullOrEmpty(questText)) return string.Empty;

                return Language.ActiveCulture.Name switch
                {
                    "en-US" or "fr-FR" or "es-ES" or "ru-RU" or "zh-Hans" or "pt-BR" or "pl-PL" =>
                        FishMissionPlaceRegex.Match(questText).ToString(),
                    _ => FishMissionPlaceExceptionalCasesRegex.Match(questText).ToString(),
                };
            }
            catch (Exception ex)
            {
                PanelLog.WarnThrottled("angler-biome", $"读取渔夫任务钓鱼点失败：{ex.Message}", 300);
                return string.Empty;
            }
        }

        /// <summary>该玩家今天是否已完成渔夫任务（旧版 :627）</summary>
        public static bool IsAnglerQuestCompleted(TSPlayer player)
        {
            try
            {
                var finished = Main.anglerWhoFinishedToday;
                if (finished == null || player?.Name == null) return false;
                return finished.Exists(x => x == player.Name);
            }
            catch (Exception ex)
            {
                PanelLog.WarnThrottled("angler-completed", $"读取渔夫任务完成状态失败：{ex.Message}", 300);
                return false;
            }
        }

        /// <summary>
        /// 全部 26 个占位符 token（**唯一权威清单**，供 /status 自证与源码扫描测试比对）。
        /// 顺序与规格 §1.4 的表格一致。
        /// </summary>
        public static readonly string[] AllTokens =
        {
            "{PlayerName}", "{PlayerGroupName}", "{PlayerLife}", "{PlayerMana}",
            "{PlayerLifeMax}", "{PlayerManaMax}", "{PlayerLuck}",
            "{PlayerCoordinateX}", "{PlayerCoordinateY}", "{PlayerCurrentRegion}",
            "{IsPlayerAlive}", "{RespawnTimer}",
            "{OnlinePlayersCount}", "{OnlinePlayersList}",
            "{AnglerQuestFishName}", "{AnglerQuestFishID}", "{AnglerQuestFishingBiome}", "{AnglerQuestCompleted}",
            "{CurrentTime}", "{RealWorldTime}", "{WorldName}", "{CurrentBiomes}",
            "{AllOnlineCount}", "{SystemTime}",
            "{CurrentBossName}", "{CurrentBossSpawnItemId}",
        };

        /// <summary>把模板里出现的占位符 token 抽出来（排障与测试用；不做替换语义，只做出现性检查）</summary>
        public static List<string> ExtractTokens(string template)
        {
            var outList = new List<string>();
            if (string.IsNullOrEmpty(template)) return outList;
            foreach (Match m in InterpolationRegex.Matches(template))
            {
                var v = m.Value;
                if (v.Length >= 2 && v[1] == '{') continue; // {{…}} 是转义，不是占位符
                outList.Add(v);
            }
            return outList;
        }

        internal static StringBuilder AppendRaw(StringBuilder sb, string text)
        {
            sb.Append(text);
            return sb;
        }
    }
}
