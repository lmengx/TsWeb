using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json;
using TShockAPI;

namespace TShockData
{
    public class ProjRestrictionConfig
    {
        [JsonProperty("等待初始化", DefaultValueHandling = DefaultValueHandling.Ignore)]
        public bool PendingInitialization { get; set; }

        [JsonProperty("启用")]
        public bool Enabled { get; set; } = false;

        [JsonProperty("伤害上限")]
        public int DamageLimit { get; set; } = 20000;

        // 旧配置没有这两项，沿用永久封禁。命令保留原始大小写和占位符。
        [JsonProperty("伤害处理方式")]
        public string DamageMethod { get; set; } = "ban";

        [JsonProperty("伤害封禁分钟")]
        [JsonConverter(typeof(BanDurationConverter))]
        public int DamageBanDurationMinutes { get; set; }

        [JsonProperty("限制列表")]
        public List<ProjRestriction> Restrictions { get; set; } = new List<ProjRestriction>();
    }

    public class ProjRestriction
    {
        [JsonProperty("进度")]
        public string Progress { get; set; } = "始终生效";

        [JsonProperty("限制弹幕")]
        public List<RestrictedProj> Projectiles { get; set; } = new List<RestrictedProj>();
    }

    public class RestrictedProj
    {
        [JsonProperty("id")]
        public int ID { get; set; }

        [JsonProperty("method")]
        public string Method { get; set; } = "log";

        [JsonProperty("banDurationMinutes", DefaultValueHandling = DefaultValueHandling.Ignore)]
        [JsonConverter(typeof(BanDurationConverter))]
        public int BanDurationMinutes { get; set; }

    }

    public static class ProjDetection
    {
        // 索引只跟配置变化。种子、进度与开关在命中候选后即时判断，避免切换后沿用旧世界的结果。
        private static volatile Dictionary<int, List<(string Stage, RestrictedProj Rule)>> _candidates = new();

        public static void Initialize()
        {
            RefreshRestrictedProjectiles();
            TShock.Log.ConsoleInfo($"[ProjDetection] 弹幕检测已初始化，违禁弹幕数: {ActiveRules().Count}");
        }

        public static void ShowRestrictedList(CommandArgs args)
        {
            var active = ActiveRules();
            args.Player.SendInfoMessage("=== 当前生效的违禁弹幕列表 ===");
            args.Player.SendInfoMessage($"总数: {active.Count}");

            foreach (var proj in active)
            {
                string methodDesc = proj.Method switch
                {
                    "ban" => "封禁",
                    "kick" => "踢出",
                    "log" => "记录",
                    _ => $"命令: {proj.Method}"
                };

                args.Player.SendInfoMessage($"弹幕ID: {proj.ID}, 处理方式: {methodDesc}");
            }

            if (active.Count == 0)
            {
                args.Player.SendInfoMessage("当前没有生效的违禁弹幕");
            }
        }

        public static void RefreshRestrictedProjectiles()
        {
            var next = new Dictionary<int, List<(string Stage, RestrictedProj Rule)>>();
            void Add(int id, string stage, RestrictedProj rule)
            {
                if (!next.TryGetValue(id, out var rules)) next[id] = rules = new();
                rules.Add((stage, rule));
            }

            foreach (var group in AntiCheat.GetProjConfig()?.Restrictions ?? [])
            {
                foreach (var rule in group.Projectiles)
                {
                    Add(rule.ID, group.Progress, rule);
                    int alternate = SeedPolicy.AlternateProjectile(group.Progress, rule.ID);
                    if (alternate != 0) Add(alternate, group.Progress, rule);
                }
            }
            _candidates = next;
        }

        private static List<RestrictedProj> ActiveRules(int? type = null)
        {
            var candidates = _candidates;
            var policy = SeedPolicy.Current;
            var result = new List<RestrictedProj>();
            void Collect(int id, List<(string Stage, RestrictedProj Rule)> rules)
            {
                foreach (var (stage, rule) in rules)
                {
                    if (id == 0 || policy.ProjectileId(stage, rule.ID) != id ||
                        !RestrictionProgress.IsRestricted(stage)) continue;
                    result.Add(new RestrictedProj
                    {
                        ID = id,
                        Method = rule.Method?.StartsWith("/") == true ? rule.Method : rule.Method?.ToLowerInvariant() ?? "log",
                        BanDurationMinutes = rule.BanDurationMinutes
                    });
                }
            }
            if (type is int target)
            {
                if (candidates.TryGetValue(target, out var rules)) Collect(target, rules);
            }
            else
                foreach (var (id, rules) in candidates) Collect(id, rules);
            return result;
        }

        public static bool CheckProjectile(TSPlayer player, short type, short damage)
        {
            if (player == null || !player.Active || !player.IsLoggedIn)
                return false;

            if (player.HasPermission("tshock.admin.projectileban"))
                return false;

            var config = AntiCheat.GetProjConfig();
            if (config == null || !config.Enabled)
                return false;

            if (damage > config.DamageLimit || damage < -10)
            {
                TShock.Log.ConsoleError($"[ProjDetection] 检测到异常伤害弹幕! 玩家: {player.Name}, 弹幕ID: {type}, 伤害: {damage}");
                string method = string.IsNullOrWhiteSpace(config.DamageMethod) ? "ban" : config.DamageMethod.Trim();
                if(!Penalties.Tier(method)) AntiCheatLog.Record(player.Name, player.Account?.ID ?? 0, "proj", method,
                    $"异常伤害弹幕，伤害 {damage}，上限 {config.DamageLimit}", projId: type);

                if (player.HasPermission("tshock.projectiles.usebanned"))
                    return true;

                if(Penalties.Tier(method)){
                    Penalties.Projectiles(player,type,[method],0,true);
                    return true;
                }
                ViolationExecutor.ExecuteOnlineViolation(player, method, projId: type, operation: "弹幕伤害超限",
                    banDurationMinutes: string.Equals(method, "ban", StringComparison.OrdinalIgnoreCase)
                        ? config.DamageBanDurationMinutes : 0);
                return true;
            }

            if (!_candidates.ContainsKey(type)) return false;
            var confirmedProjs = ActiveRules(type);
            if (confirmedProjs.Count == 0) return false;
            if (player.HasPermission("tshock.projectiles.usebanned"))
                return true;

            var ban = BanDuration.StrongestBan(confirmedProjs, r => r.Method, r => r.BanDurationMinutes);
            var tiers = confirmedProjs.Where(r=>Penalties.Tier(r.Method)).Select(r=>r.Method).ToList();
            var wins = Penalties.Projectiles(player,type,tiers,confirmedProjs.Max(r=>Penalties.Rank(r.Method,r.BanDurationMinutes)));
            foreach (var confirmedProj in confirmedProjs)
            {
                TShock.Log.ConsoleError($"[ProjDetection] 检测到违禁弹幕! 玩家: {player.Name}, 弹幕ID: {type}, 伤害: {damage}, 处理方式: {confirmedProj.Method}");
                if(!Penalties.Tier(confirmedProj.Method)) AntiCheatLog.Record(player.Name, player.Account?.ID ?? 0, "proj", confirmedProj.Method,
                    $"使用违禁弹幕，伤害 {damage}", projId: type);
                if(Penalties.Tier(confirmedProj.Method) || ((wins||ban!=null)&&confirmedProj.Method=="kick") || (wins&&confirmedProj.Method=="ban"))continue;
                if ("ban".Equals(confirmedProj.Method, StringComparison.OrdinalIgnoreCase) && !ReferenceEquals(confirmedProj, ban))
                    continue;
                ViolationExecutor.ExecuteOnlineViolation(player, confirmedProj.Method, projId: type, banDurationMinutes: confirmedProj.BanDurationMinutes);
            }
            return true;
        }
    }
}
