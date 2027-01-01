using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using Newtonsoft.Json.Linq;
using TShockAPI;

namespace TsWebPromotion
{
    /// <summary>
    /// QQ 绑定快照的**只读**读取器（本件识别"该账号是否已绑定 QQ"的唯一依据）。
    ///
    /// 为什么读文件而不是引用 QqBind.dll：
    ///   docs/QQ绑定基础件设计.md §7.3（第 520 行）明确："若风控/提升未来也独立成插件 DLL，
    ///   则改为它们各自读快照文件（同一份 JSON），避免 DLL 间耦合"。本件照此实现：
    ///   既不引用 QqBind.dll（程序集耦合 + 卸载/热重载时"A 卸了 B 就崩"的风险），
    ///   也**不自己再存一份绑定关系**（那是双份权威，改名/解绑后两边会不一致）。
    ///
    /// 快照文件由 qq-bind 的游戏服半写入：&lt;TShock.SavePath&gt;/qqbind-snapshot.json
    /// （plugins/qq-bind/plugin/QqSnapshot.cs:30 定义路径）。
    /// 权威结构（本件只读其中"账号名 → 是否已绑定"这一部分）：
    ///   {
    ///     "schema": 1, "version": 12, "updatedAt": "2026-...Z",
    ///     "records": { "角色名": { "qq": "10001", "passwordHash": "..." } }
    ///   }
    /// 判定与 qq-bind 一致：数字 QQ 非空，或权威快照显式标记 bound=true（官方 OpenID 绑定）。
    ///
    /// 登录是热路径，所以做**廉价判据缓存**：文件 mtime（UTC ticks）+ 长度都没变 → 直接用上次解析结果，
    /// 不重新解析 JSON。判据不成立才重读。
    ///
    /// 失败方向必须是**安全**的：文件不存在 / 读失败 / JSON 解析失败 / 结构不符（缺 records、
    /// records 不是对象）→ 一律按"没有任何绑定"处理（即谁也不晋升），并**只告警一次**。
    /// 绝不因为解析出错就误晋升。
    /// </summary>
    public static class PromotionBindings
    {
        /// <summary>qq-bind 的绑定快照文件（与之同层）</summary>
        public static string FilePath => Path.Combine(TShock.SavePath, "qqbind-snapshot.json");

        private static readonly object Sync = new();

        /// <summary>已绑定账号集合（大小写不敏感，与 qq-bind 的比较器一致）</summary>
        private static HashSet<string> _bound = new(StringComparer.OrdinalIgnoreCase);

        /// <summary>上次成功解析时的文件指纹（mtime（UTC ticks）+ 长度）；失败时不更新，保证下次会重试</summary>
        private static long _cachedTicks = long.MinValue;
        private static long _cachedLength = -1;

        private static int _snapshotVersion;
        private static string _snapshotUpdatedAt = "";
        private static string _note = "尚未读取";
        private static string _source = "none";

        /// <summary>已告警过的原因（同一原因只告警一次；键是完整文案）</summary>
        private static readonly HashSet<string> _warned = new(StringComparer.Ordinal);

        /// <summary>当前识别的已绑定账号数</summary>
        public static int Count { get { lock (Sync) { return _bound.Count; } } }

        /// <summary>快照文件里声明的版本（0 = 从未读到过有效快照）</summary>
        public static int SnapshotVersion { get { lock (Sync) { return _snapshotVersion; } } }

        /// <summary>快照文件里声明的落盘时间（排障用）</summary>
        public static string SnapshotUpdatedAt { get { lock (Sync) { return _snapshotUpdatedAt; } } }

        /// <summary>最近一次读取的结论 / 失败原因（排障用，直接给管理员看）</summary>
        public static string Note { get { lock (Sync) { return _note; } } }

        /// <summary>数据来源：file（读到了文件）/ none（无文件）/ error（读或解析失败）</summary>
        public static string Source { get { lock (Sync) { return _source; } } }

        /// <summary>
        /// 主动读一次快照（插件 Initialize / 冷启动时调用）。
        /// 作用只是让启动日志里就有"认得出多少已绑定账号"，不必等第一个玩家登录。
        /// </summary>
        public static void Prime()
        {
            EnsureFresh();
        }

        /// <summary>
        /// 该账号名是否已被 QQ 绑定（大小写不敏感）。
        /// 登录热路径调用：命中缓存时不解析 JSON，只做一次 FileInfo 检查。
        /// </summary>
        public static bool IsBound(string? username)
        {
            if (string.IsNullOrEmpty(username)) return false;
            EnsureFresh();
            lock (Sync)
            {
                return _bound.Contains(username!);
            }
        }

        /// <summary>状态（/data/promotion/status 与排障展示用）</summary>
        public static object Status()
        {
            lock (Sync)
            {
                return new
                {
                    count = _bound.Count,
                    snapshotVersion = _snapshotVersion,
                    snapshotUpdatedAt = _snapshotUpdatedAt,
                    file = FilePath,
                    source = _source,
                    note = _note,
                };
            }
        }

        // ════════════════════════════════════════════
        //  读取（含 mtime + 长度的廉价判据）
        // ════════════════════════════════════════════

        private static void EnsureFresh()
        {
            try
            {
                var fi = new FileInfo(FilePath);
                if (!fi.Exists)
                {
                    // 文件不存在：按"没有任何绑定"处理（安全方向）。
                    // 注意**不更新缓存指纹**：文件随时可能出现（qq-bind 刚下发完/正在写），
                    // 下次登录必须重新判断，不能把"不存在"缓存成结论。
                    SetNoBindings("file-missing", $"快照文件不存在（{FilePath}），按未绑定处理");
                    return;
                }

                // 廉价判据：mtime（UTC ticks）+ 长度都没变 → 沿用上次解析结果
                if (fi.LastWriteTimeUtc.Ticks == _cachedTicks && fi.Length == _cachedLength) return;

                Reload(fi);
            }
            catch (Exception ex)
            {
                SetNoBindings("error", $"快照文件检查失败（{FilePath}）: {ex.Message}");
            }
        }

        private static void Reload(FileInfo fi)
        {
            string raw;
            try
            {
                raw = File.ReadAllText(fi.FullName, Encoding.UTF8);
            }
            catch (Exception ex)
            {
                // 不更新指纹 → 下次登录会重试（qq-bind 的落盘是 tmp + Move，可能刚好撞上）
                SetNoBindings("error", $"快照文件读取失败（{FilePath}）: {ex.Message}");
                return;
            }

            var parsed = TryParse(raw, out var parseError);
            if (parsed == null)
            {
                SetNoBindings("error", $"快照文件解析失败（{FilePath}）: {parseError}");
                return;
            }

            var bound = ExtractBound(parsed, out var version, out var updatedAt, out var structureError);
            if (bound == null)
            {
                SetNoBindings("error", $"快照结构不符（{FilePath}）: {structureError}");
                return;
            }

            var note = bound.Count == 0 ? "快照有效但没有任何绑定记录" : "";
            int beforeCount;
            int beforeVersion;
            lock (Sync)
            {
                beforeCount = _bound.Count;
                beforeVersion = _snapshotVersion;
                _bound = bound;
                _snapshotVersion = version;
                _snapshotUpdatedAt = updatedAt;
                _cachedTicks = fi.LastWriteTimeUtc.Ticks;
                _cachedLength = fi.Length;
                _note = note;
                _source = "file";
            }

            // 只在"结论发生变化"时记日志，避免每次登录刷屏（热路径）
            if (beforeCount != bound.Count || beforeVersion != version)
            {
                TShock.Log.ConsoleInfo(
                    $"{Promotion.LogPrefix} 已读取绑定快照: version={version}, 已绑定 {bound.Count} 条（{FilePath}）");
            }
        }

        private static JObject? TryParse(string raw, out string error)
        {
            error = "";
            try
            {
                return JObject.Parse(raw);
            }
            catch (Exception ex)
            {
                error = ex.Message;
                return null;
            }
        }

        /// <summary>
        /// 从快照里取出"已绑定账号集合"。
        /// 只认 records 对象；键名大小写不敏感查找（防止序列化设置变化），
        /// 但**结构不符一律返回 null**（调用方按无绑定处理），不做任何猜测性兜底。
        /// </summary>
        private static HashSet<string>? ExtractBound(
            JObject root, out int version, out string updatedAt, out string error)
        {
            version = 0;
            updatedAt = "";
            error = "";

            version = root.GetValue("version", StringComparison.OrdinalIgnoreCase)?.Value<int>() ?? 0;
            updatedAt = root.GetValue("updatedAt", StringComparison.OrdinalIgnoreCase)?.Value<string>() ?? "";

            var recordsToken = root.GetValue("records", StringComparison.OrdinalIgnoreCase);
            if (recordsToken == null)
            {
                error = "缺少 records 对象（该文件可能不是 qq-bind 写的绑定快照）";
                return null;
            }
            if (recordsToken.Type != JTokenType.Object)
            {
                error = $"records 不是对象（实际为 {recordsToken.Type}）";
                return null;
            }

            var outSet = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var prop in ((JObject)recordsToken).Properties())
            {
                var username = prop.Name;
                if (string.IsNullOrEmpty(username)) continue;
                if (prop.Value is not JObject rec) continue;
                // Official identities have no numeric QQ, but remain bound.
                var qq = rec.GetValue("qq", StringComparison.OrdinalIgnoreCase)?.Value<string>() ?? "";
                if (!string.IsNullOrEmpty(qq) || rec["bound"]?.Type == JTokenType.Boolean && rec["bound"]!.Value<bool>()) outSet.Add(username);
            }

            return outSet;
        }

        /// <summary>退到"没有任何绑定"（安全方向）+ 同一原因只告警一次</summary>
        private static void SetNoBindings(string source, string note)
        {
            lock (Sync)
            {
                if (_bound.Count != 0) _bound = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                _note = note;
                _source = source;
                // 版本/时间：只在从未成功读取过时才清空，否则保留上一份有效快照的信息供排障
                if (_cachedTicks == long.MinValue)
                {
                    _snapshotVersion = 0;
                    _snapshotUpdatedAt = "";
                }
            }

            bool firstTime;
            lock (_warned)
            {
                firstTime = _warned.Add(note);
            }
            if (firstTime)
            {
                TShock.Log.ConsoleWarn(
                    $"{Promotion.LogPrefix} {note}（按未绑定处理：本次登录不晋升；本原因只提示一次）");
            }
        }
    }
}
