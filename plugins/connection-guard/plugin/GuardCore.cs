using System.Diagnostics;
using System.Reflection;
using MonoMod.RuntimeDetour;
using Newtonsoft.Json;
using Terraria;
using Terraria.Net;
using Terraria.Net.Sockets;
using TerrariaApi.Server;
using TShockAPI;

namespace ConnectionGuard;

public class GuardConfig
{
    [JsonProperty("enabled")] public bool Enabled { get; set; } = true;
    [JsonProperty("scanIntervalSeconds")] public int ScanIntervalSeconds { get; set; } = 1;
    [JsonProperty("handshakeTimeoutSeconds")] public int HandshakeTimeoutSeconds { get; set; } = 10;
    [JsonProperty("maxHangingPerIp")] public int MaxHangingPerIp { get; set; } = 3;
    [JsonProperty("maxHangingGlobal")] public int MaxHangingGlobal { get; set; } = 20;
    // 保留旧配置字段；无法确认旧 accept 循环退出，因此不执行主动恢复。
    [JsonProperty("restoreListening")] public bool RestoreListening { get; set; } = false;
    [JsonProperty("warnOnListenStop")] public bool WarnOnListenStop { get; set; } = true;
    [JsonProperty("logKicks")] public bool LogKicks { get; set; } = true;
    [JsonProperty("rateLimitEnabled")] public bool RateLimitEnabled { get; set; } = true;
    [JsonProperty("maxConnectionsPerWindow")] public int MaxConnectionsPerWindow { get; set; } = 10;
    [JsonProperty("rateWindowSeconds")] public int RateWindowSeconds { get; set; } = 5;
    [JsonProperty("ipWhiteList")] public List<string> IpWhiteList { get; set; } = new();
    [JsonProperty("logRejections")] public bool LogRejections { get; set; } = true;
    [JsonProperty("malformedPacketProtection")] public bool MalformedPacketProtection { get; set; } = true;
    [JsonProperty("malformedBanSeconds")] public int MalformedBanSeconds { get; set; } = 60;
    [JsonProperty("maxGlobalConnectionsPerWindow")] public int MaxGlobalConnectionsPerWindow { get; set; } = 200;
    [JsonProperty("rejectionLogIntervalSeconds")] public int RejectionLogIntervalSeconds { get; set; } = 5;
}

public static partial class GuardCore
{
    private static readonly string ConfigPath = Path.Combine(TShock.SavePath, "ConnectionGuard", "connection-guard.json");
    private static GuardConfig _config = new();
    private static TerrariaPlugin? _plugin;
    private static volatile bool _initialized;
    private static Hook? _rateHook;
    private static readonly object _scanSync = new();
    private static readonly object _sync = new();
    private static long _lastScan;
    private static bool _scanning;
    private static long _lastRatePrune;
    private static bool _lastListening = true;
    private const int MaxTrackedIps = 4096;
    private const int MaxLoggedIps = 128;
    private const int MaxCleanupLogsPerScan = 8;
    private static readonly Dictionary<string, Queue<long>> _connectTimes = new(StringComparer.OrdinalIgnoreCase);
    private static readonly Dictionary<string, int> _rejectCounts = new(StringComparer.OrdinalIgnoreCase);
    private static long _rejectTotal;
    private static readonly Dictionary<int, Suspect> _suspects = new();
    private static readonly FieldInfo? DisconnectField = typeof(Netplay).GetField("Disconnect", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static);
    private delegate void OrigOnConnectionAccepted(ISocket client);
    private sealed record Suspect(RemoteClient Client, ISocket Socket, long Since);
    private sealed record Candidate(int Slot, RemoteClient Client, ISocket Socket, string Ip, long Since);

    public static void Initialize(TerrariaPlugin plugin)
    {
        lock (_scanSync)
        {
            if (_initialized)
            {
                if (ReferenceEquals(_plugin, plugin)) return;
                throw new InvalidOperationException("ConnectionGuard 已有活动实例");
            }
            LoadConfig();
            _plugin = plugin;
            _lastScan = Stopwatch.GetTimestamp();
            _lastRatePrune = _lastScan;
            _lastListening = true;
            ServerApi.Hooks.GameUpdate.Register(plugin, OnGameUpdate);
            _initialized = true;
            if (_config.RateLimitEnabled || _config.MalformedPacketProtection) HookRateLimit();
            if (_config.MalformedPacketProtection) HookPacketGuard();
        }
        if (_config.RestoreListening)
            TShock.Log.ConsoleWarn("[ConnectionGuard] 已暂停旧配置的主动恢复监听：无法确认旧接收循环退出，重复启动可能造成连接竞争。");
        TShock.Log.ConsoleInfo($"[ConnectionGuard] 防护已启动 (扫描:{_config.ScanIntervalSeconds}s, 握手超时:{_config.HandshakeTimeoutSeconds}s, 主动恢复监听:暂停, 连接钩子:{(_rateHook != null ? "开启" : "关闭")}, 包头钩子:{(_packetHook != null ? "开启" : "关闭")})");
    }

    public static void Dispose()
    {
        // 与扫描串行，保证卸载完成后不会继续修改连接。
        lock (_scanSync)
        {
            if (!_initialized) return;
            _initialized = false;
            if (_plugin != null) ServerApi.Hooks.GameUpdate.Deregister(_plugin, OnGameUpdate);
            _plugin = null;
            _suspects.Clear();
        }
        // 不持有扫描锁释放 detour，避免等待正在执行的 hook 时形成锁依赖。
        try { _rateHook?.Dispose(); }
        catch (Exception ex) { TShock.Log.ConsoleWarn($"[ConnectionGuard] 卸载限流钩子失败: {ex.Message}"); }
        _rateHook = null;
        try { _packetHook?.Dispose(); }
        catch (Exception ex) { TShock.Log.ConsoleWarn($"[ConnectionGuard] 卸载包头钩子失败: {ex.Message}"); }
        _packetHook = null;
        lock (_sync)
        {
            _connectTimes.Clear();
            _rejectCounts.Clear();
            _rejectTotal = 0;
            ClearPacketProtectionState();
        }
    }

    public static void LoadConfig()
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(ConfigPath)!);
            var config = new GuardConfig();
            if (File.Exists(ConfigPath))
            {
                var json = File.ReadAllText(ConfigPath);
                config = JsonConvert.DeserializeObject<GuardConfig>(json) ?? config;
            }
            config.ScanIntervalSeconds = Math.Clamp(config.ScanIntervalSeconds, 1, 3600);
            config.HandshakeTimeoutSeconds = Math.Clamp(config.HandshakeTimeoutSeconds, 1, 86400);
            config.MaxHangingPerIp = Math.Max(1, config.MaxHangingPerIp);
            config.MaxHangingGlobal = Math.Max(1, config.MaxHangingGlobal);
            config.RateWindowSeconds = Math.Clamp(config.RateWindowSeconds, 1, 3600);
            config.MaxConnectionsPerWindow = Math.Clamp(config.MaxConnectionsPerWindow, 1, 10000);
            config.MaxGlobalConnectionsPerWindow = Math.Clamp(config.MaxGlobalConnectionsPerWindow, 1, 10000);
            config.MalformedBanSeconds = Math.Clamp(config.MalformedBanSeconds, 0, 86400);
            config.RejectionLogIntervalSeconds = Math.Clamp(config.RejectionLogIntervalSeconds, 1, 3600);
            config.IpWhiteList ??= new();
            _config = config;
            if (!File.Exists(ConfigPath)) SaveConfig();
        }
        catch (Exception ex)
        {
            _config = new();
            TShock.Log.ConsoleError($"[ConnectionGuard] 加载配置失败: {ex.Message}");
        }
    }

    public static void SaveConfig()
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(ConfigPath)!);
            File.WriteAllText(ConfigPath, JsonConvert.SerializeObject(_config, Formatting.Indented));
        }
        catch (Exception ex) { TShock.Log.ConsoleError($"[ConnectionGuard] 保存配置失败: {ex.Message}"); }
    }

    private static void OnGameUpdate(EventArgs args)
    {
        if (!Monitor.TryEnter(_scanSync)) return;
        // Monitor 允许同线程递归进入，需要额外防止回调间接触发重复扫描。
        if (_scanning) { Monitor.Exit(_scanSync); return; }
        _scanning = true;
        try
        {
            if (!_initialized) return;
            var now = Stopwatch.GetTimestamp();
            var config = _config;
            if (Stopwatch.GetElapsedTime(_lastScan, now).TotalSeconds < config.ScanIntervalSeconds) return;
            _lastScan = now;
            if (!config.Enabled || !IsServerReady())
            {
                _suspects.Clear();
                return;
            }
            DoScan(now, config);
        }
        catch (Exception ex) { TShock.Log.ConsoleError($"[ConnectionGuard] 扫描异常: {ex.Message}"); }
        finally { _scanning = false; Monitor.Exit(_scanSync); }
    }

    private static void DoScan(long now, GuardConfig config)
    {
        var candidates = new List<Candidate>();
        var hangingByIp = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        int maxSlots = Math.Min(Main.maxNetPlayers, Netplay.Clients.Length);
        for (int i = 0; i < maxSlots; i++)
        {
            var client = Netplay.Clients[i];
            var socket = client?.Socket;
            if (client == null || socket == null || client.State != 0 || client.PendingTermination || !IsConnected(socket))
            {
                _suspects.Remove(i);
                continue;
            }
            string? ip;
            try { ip = GetIp(socket.GetRemoteAddress()); }
            catch { _suspects.Remove(i); continue; }
            if (ip == null || IsWhiteListed(ip, config))
            {
                _suspects.Remove(i);
                continue;
            }
            // 新 socket 不能继承相同槽位上旧连接的超时。
            if (!_suspects.TryGetValue(i, out var suspect) || !ReferenceEquals(suspect.Client, client) || !ReferenceEquals(suspect.Socket, socket))
                _suspects[i] = suspect = new(client, socket, now);
            candidates.Add(new(i, client, socket, ip, suspect.Since));
            hangingByIp[ip] = hangingByIp.GetValueOrDefault(ip) + 1;
        }
        foreach (int slot in _suspects.Keys.Where(slot => slot >= maxSlots).ToArray()) _suspects.Remove(slot);

        // 优先清理等待最久的连接，保留刚进入的正常握手机会。
        candidates.Sort((a, b) => a.Since.CompareTo(b.Since));
        int remaining = candidates.Count;
        int globalLimit = Math.Min(config.MaxHangingGlobal, Math.Max(1, maxSlots - 1));
        int kicked = 0;
        foreach (var candidate in candidates)
        {
            string? reason = null;
            if (Stopwatch.GetElapsedTime(candidate.Since, now).TotalSeconds >= config.HandshakeTimeoutSeconds) reason = "握手超时";
            else if (hangingByIp[candidate.Ip] > config.MaxHangingPerIp) reason = "同IP挂起连接超限";
            else if (remaining > globalLimit) reason = "全局挂起连接超限";
            if (reason == null || !RequestTermination(candidate)) continue;
            _suspects.Remove(candidate.Slot);
            hangingByIp[candidate.Ip]--;
            remaining--;
            kicked++;
            if (config.LogKicks && kicked <= MaxCleanupLogsPerScan)
                TShock.Log.ConsoleInfo($"[ConnectionGuard] 请求清理挂起连接 槽位:{candidate.Slot} IP:{candidate.Ip} 原因:{reason}");
        }
        if (kicked > 0 && config.LogKicks) TShock.Log.ConsoleInfo($"[ConnectionGuard] 本次请求清理挂起连接 {kicked} 个");
        FlushRateStats(now, config);
        bool listening = Netplay.IsListening;
        if (config.WarnOnListenStop && !listening && _lastListening)
            TShock.Log.ConsoleWarn("[ConnectionGuard] 监听标志已关闭；为避免重复接收循环，本插件不主动重启监听。");
        _lastListening = listening;
    }

    private static bool RequestTermination(Candidate candidate)
    {
        var client = Netplay.Clients[candidate.Slot];
        if (!ReferenceEquals(client, candidate.Client) || !ReferenceEquals(client.Socket, candidate.Socket) ||
            client.State != 0 || client.PendingTermination || !IsConnected(candidate.Socket)) return false;
        // 不提前 Close：保留地址与 socket，由主线程批准断开、ServerLoop.Reset 关闭。
        // 提前 Close 会使槽位在退出完成前被重用，LinuxTcpSocket 还会把远端地址置空。
        client.PendingTermination = true;
        return true;
    }

    private static void HookRateLimit()
    {
        try
        {
            var method = typeof(Netplay).GetMethod("OnConnectionAccepted", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static,
                null, new[] { typeof(ISocket) }, null);
            if (method == null) throw new MissingMethodException("Netplay.OnConnectionAccepted");
            _rateHook = new Hook(method, OnConnectionAcceptedHook);
        }
        catch (Exception ex) { TShock.Log.ConsoleWarn($"[ConnectionGuard] 限流钩子注册失败: {ex.Message}"); }
    }

    private static void OnConnectionAcceptedHook(OrigOnConnectionAccepted orig, ISocket client)
    {
        var config = _config;
        bool allow = true;
        string? ip = null;
        try
        {
            ip = GetIp(client.GetRemoteAddress());
            if (_initialized && config.Enabled && ip != null && !IsWhiteListed(ip, config))
            {
                var now = Stopwatch.GetTimestamp();
                allow = !IsTemporarilyBlocked(ip, now);
                if (allow && config.RateLimitEnabled) allow = CheckRate(ip, now, config);
            }
        }
        catch { Interlocked.Increment(ref _guardErrors); }
        if (allow) { orig(client); return; }
        try { client.Close(); }
        catch { Interlocked.Increment(ref _guardErrors); }
        lock (_sync)
        {
            _rejectTotal++;
            if (_rejectCounts.ContainsKey(ip!) || _rejectCounts.Count < MaxLoggedIps)
                _rejectCounts[ip!] = _rejectCounts.GetValueOrDefault(ip!) + 1;
        }
    }

    private static bool CheckRate(string ip, long now, GuardConfig config)
    {
        lock (_sync)
        {
            if (!_connectTimes.TryGetValue(ip, out var queue))
            {
                if (_connectTimes.Count >= MaxTrackedIps)
                {
                    if (Stopwatch.GetElapsedTime(_lastRatePrune, now).TotalSeconds >= 1)
                    {
                        PruneRates(now, config.RateWindowSeconds);
                        _lastRatePrune = now;
                    }
                    // 缓存满时拒绝未跟踪的新来源，不让轮换IP绕过限流。
                    if (_connectTimes.Count >= MaxTrackedIps) return false;
                }
                _connectTimes[ip] = queue = new();
            }
            while (queue.Count > 0 && Stopwatch.GetElapsedTime(queue.Peek(), now).TotalSeconds >= config.RateWindowSeconds) queue.Dequeue();
            if (queue.Count >= config.MaxConnectionsPerWindow) return false;
            // 已被单IP限流拒绝的请求不消耗全局额度，避免一个来源挤掉正常玩家。
            if (!CheckGlobalRate(now, config)) return false;
            queue.Enqueue(now);
            return true;
        }
    }

    private static void PruneRates(long now, int windowSeconds)
    {
        foreach (var pair in _connectTimes.ToArray())
            if (pair.Value.Count == 0 || Stopwatch.GetElapsedTime(pair.Value.Last(), now).TotalSeconds >= windowSeconds) _connectTimes.Remove(pair.Key);
    }

    private static void FlushRateStats(long now, GuardConfig config)
    {
        string? message = null;
        lock (_sync)
        {
            PruneRates(now, config.RateWindowSeconds);
            PruneBans(now);
            if (Stopwatch.GetElapsedTime(_lastProtectionLog, now).TotalSeconds < config.RejectionLogIntervalSeconds) return;
            _lastProtectionLog = now;
            var errors = Interlocked.Exchange(ref _guardErrors, 0);
            if (config.LogRejections && (_rejectTotal > 0 || _malformedTotal > 0 || errors > 0))
                message = $"[ConnectionGuard] 防护汇总: 拒绝连接 {_rejectTotal}, 非法包断开 {_malformedTotal}, 防护异常 {errors}; " + string.Join(" ", _rejectCounts.Take(8).Select(pair => $"{pair.Key}×{pair.Value}"));
            _rejectCounts.Clear();
            _rejectTotal = 0;
            _malformedTotal = 0;
        }
        // 日志可能阻塞，不在限流锁内输出。
        if (message != null) TShock.Log.ConsoleInfo(message);
    }

    private static bool IsServerReady()
    {
        try { return Main.netMode == 2 && Netplay.TcpListener != null && !(DisconnectField?.GetValue(null) is true); }
        catch { return false; }
    }

    private static bool IsConnected(ISocket socket)
    {
        try { return socket.IsConnected(); }
        catch { return false; }
    }

    private static bool IsWhiteListed(string ip, GuardConfig config)
    {
        if (!System.Net.IPAddress.TryParse(ip, out var address)) return false;
        if (address.IsIPv4MappedToIPv6) address = address.MapToIPv4();
        if (System.Net.IPAddress.IsLoopback(address)) return true;
        return config.IpWhiteList.Any(entry =>
        {
            if (!System.Net.IPAddress.TryParse(entry?.Trim(), out var trusted)) return false;
            if (trusted.IsIPv4MappedToIPv6) trusted = trusted.MapToIPv4();
            return trusted.Equals(address);
        });
    }

    private static string? GetIp(RemoteAddress? address)
    {
        // 解析失败时不合并成同一个 "?" IP，也不手工切 IPv6 字符串。
        if (address is not TcpAddress tcp) return null;
        return (tcp.Address.IsIPv4MappedToIPv6 ? tcp.Address.MapToIPv4() : tcp.Address).ToString();
    }
}
