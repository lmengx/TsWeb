using System;
using System.Collections.Concurrent;
using TShockAPI;

namespace TsWebStatusPanel
{
    /// <summary>
    /// 日志等级。取值与旧版前端下拉框逐字一致
    /// （TsWeb/frontend/src/views/console/settings/StatusPanelSettingsView.vue:60 `['NONE','ERROR','WARNING','INFO','DEBUG']`）。
    ///
    /// 旧版（TsWeb/plugin/StatusPanel.cs:39-41）里 logLevel 是**死字段**：只有声明、REST 读出、REST 写入三处，
    /// 没有任何过滤逻辑（手写注释自称"仅用于过滤日志输出"，但过滤并未实现）。
    /// 本件把它做成**真正生效**：所有本插件自己的日志都经本类输出，按等级过滤（见交付报告的差异表）。
    /// </summary>
    public enum StatusPanelLogLevel
    {
        NONE = 0,
        ERROR = 1,
        WARNING = 2,
        INFO = 3,
        DEBUG = 4,
    }

    /// <summary>
    /// 本插件的日志出口（带等级过滤 + 限频去重）。
    ///
    /// 为什么需要"限频/去重"：渲染循环每 tick 都会遍历玩家，若某个玩家的行配置有问题
    /// （例如 updateInterval 写成了非数字），旧版在 catch{} 里静默吞掉异常
    /// （TsWeb/plugin/StatusPanel.cs:454）→ 该玩家面板永久停更且无日志；
    /// 而如果改成"每次都打日志"，一秒钟就会刷满控制台。所以这里提供 WarnOnce（同 key 只打一次）
    /// 与 WarnThrottled（同 key 每 N 秒最多一次），既让故障可见又不刷屏。
    /// </summary>
    public static class PanelLog
    {
        public const string Prefix = "[StatusPanel]";

        private static StatusPanelLogLevel _level = StatusPanelLogLevel.INFO;

        /// <summary>当前等级（由配置 logLevel 驱动；未知值回落 INFO）</summary>
        public static StatusPanelLogLevel Level
        {
            get => _level;
            set => _level = value;
        }

        /// <summary>
        /// 解析配置里的 logLevel 字符串：大小写不敏感，认 NONE/ERROR/WARNING/INFO/DEBUG；
        /// 其它任何值（含 null/空串）→ INFO（与旧版默认值一致，且不会因为写错就静默关掉全部日志）。
        /// </summary>
        public static StatusPanelLogLevel Parse(string? raw)
        {
            var s = (raw ?? string.Empty).Trim();
            if (s.Length == 0) return StatusPanelLogLevel.INFO;
            return Enum.TryParse<StatusPanelLogLevel>(s, true, out var parsed)
                ? parsed
                : StatusPanelLogLevel.INFO;
        }

        /// <summary>把等级字符串归一成标准写法（未知值 → "INFO"），供 REST 回显</summary>
        public static string Normalize(string? raw)
        {
            return Parse(raw).ToString();
        }

        public static void Error(string message)
        {
            if (_level >= StatusPanelLogLevel.ERROR) TShock.Log.ConsoleError($"{Prefix} {message}");
        }

        public static void Warn(string message)
        {
            if (_level >= StatusPanelLogLevel.WARNING) TShock.Log.ConsoleWarn($"{Prefix} {message}");
        }

        public static void Info(string message)
        {
            if (_level >= StatusPanelLogLevel.INFO) TShock.Log.ConsoleInfo($"{Prefix} {message}");
        }

        public static void Debug(string message)
        {
            if (_level >= StatusPanelLogLevel.DEBUG) TShock.Log.ConsoleInfo($"{Prefix} [DEBUG] {message}");
        }

        /// <summary>同 key 只输出一次的警告（用于渲染循环里的"配置有问题"类故障）</summary>
        public static void WarnOnce(string key, string message)
        {
            if (!OnceKeys.TryAdd(key, 0)) return;
            Warn(message);
        }

        /// <summary>同 key 每 intervalSeconds 秒最多输出一次的警告（用于持续发生的运行期故障）</summary>
        public static void WarnThrottled(string key, string message, int intervalSeconds = 60)
        {
            var now = DateTime.UtcNow;
            var last = ThrottleKeys.GetOrAdd(key, now);
            if ((now - last).TotalSeconds < intervalSeconds) return;
            // 只有真的到期才更新时间戳：并发下最多多打一两条，不会刷屏
            ThrottleKeys[key] = now;
            Warn(message);
        }

        /// <summary>清空去重/限频状态（配置重载或插件重载时调用，让新配置下的问题重新可见）</summary>
        public static void ResetDedup()
        {
            OnceKeys.Clear();
            ThrottleKeys.Clear();
        }

        private static readonly ConcurrentDictionary<string, byte> OnceKeys = new();
        private static readonly ConcurrentDictionary<string, DateTime> ThrottleKeys = new();
    }
}
