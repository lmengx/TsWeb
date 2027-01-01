using System;
using System.IO;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Rests;
using TShockAPI;

namespace TsWebBossLimit
{
    /// <summary>时间锁解锁计划项：某进度档在开服后第 N 天的 HH:mm 解锁（纯按时间，不看击杀）</summary>
    public class TimeScheduleItem
    {
        [JsonProperty("Name")]
        public string Name { get; set; } = "";

        [JsonProperty("Day")]
        public int Day { get; set; } = 1;

        [JsonProperty("Time")]
        public string Time { get; set; } = "12:00";
    }

    public class BossConfig
    {
        [JsonProperty("Boss限制模式")]
        public string BossLimitMode { get; set; } = "disabled";

        [JsonProperty("BOSS限制")]
        public bool BossLimitEnabled { get; set; } = false;

        [JsonProperty("新BOSS召唤最低人数")]
        public int BossLimitMinPlayers { get; set; } = 7;

        /// <summary>按 Boss 名保存手动召唤设置：true=允许，false=禁止，未配置=按原规则。</summary>
        [JsonProperty("BossSummonOverrides", ObjectCreationHandling = ObjectCreationHandling.Replace)]
        public Dictionary<string, bool> BossSummonOverrides { get; set; } = new();

        [JsonProperty("QuitLimitEnabled")]
        public bool QuitLimitEnabled { get; set; } = false;

        [JsonProperty("LateCompEnabled")]
        public bool LateCompEnabled { get; set; } = false;

        // ═══════════════════════════════════════════
        // 进度锁 · BOSS 死亡幽灵模式
        // 取代旧的"重进击杀"（退出惩罚施加织网+石化）：
        // BOSS 存活时，打过 BOSS 的玩家死亡即变幽灵，倒计时结束才满血复活；
        // 倒计时按绝对到期时刻计时，退出重进不重置。
        // ═══════════════════════════════════════════

        /// <summary>BOSS 存活时，打过 BOSS 的玩家死亡后的幽灵复活倒计时（秒）</summary>
        [JsonProperty("GhostRespawnSeconds")]
        public int GhostRespawnSeconds { get; set; } = 60;

        // ═══════════════════════════════════════════
        // 进度锁 · 按时间锁（叠加开关：开启后，配置了时间的档在击杀判定基础上叠加时间解锁）
        // ═══════════════════════════════════════════

        /// <summary>按时间锁开关：false=纯击杀进度（默认）；true=配置了时间的档按时间解锁（叠加，不看击杀）</summary>
        [JsonProperty("TimeLockEnabled")]
        public bool TimeLockEnabled { get; set; } = false;

        /// <summary>最近一次记录的地图 ID（无论开关，每次启动都记录；变化视为重新开服）</summary>
        [JsonProperty("WorldId")]
        public string WorldId { get; set; } = "";

        /// <summary>开服时间（ISO yyyy-MM-dd HH:mm:ss）；地图 ID 变化时重置为当前时间，管理员也可手动指定</summary>
        [JsonProperty("ServerStartTime")]
        public string ServerStartTime { get; set; } = "";

        /// <summary>解锁计划（通用表）：档名 → 开服后第 N 天 HH:mm 解锁</summary>
        // 读取时替换列表，避免 JSON.NET 向默认两项后追加配置中的计划。
        [JsonProperty("TimeSchedule", ObjectCreationHandling = ObjectCreationHandling.Replace)]
        public List<TimeScheduleItem> TimeSchedule { get; set; } = new()
        {
            // 默认配置：开服后第二天中午 12:00 开肉山，第三天早上 06:00 开教徒
            new TimeScheduleItem { Name = "血肉墙", Day = 2, Time = "12:00" },
            new TimeScheduleItem { Name = "拜月教教徒", Day = 3, Time = "06:00" }
        };

        /// <summary>按时间锁开启时，是否拦截未解锁档 BOSS 的生成/召唤（含自然生成），默认开启</summary>
        [JsonProperty("BlockLockedBossSpawn")]
        public bool BlockLockedBossSpawn { get; set; } = true;
    }

}
