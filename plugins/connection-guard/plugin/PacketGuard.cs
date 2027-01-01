using System.Diagnostics;
using System.Reflection;
using MonoMod.RuntimeDetour;
using Terraria;
using TShockAPI;

namespace ConnectionGuard;

public static partial class GuardCore
{
    private static Hook? _packetHook;
    private delegate void OrigCheckBytes(int bufferIndex);
    private static readonly Dictionary<string, long> _blockedUntil = new(StringComparer.OrdinalIgnoreCase);
    private static readonly Queue<long> _globalConnectTimes = new();
    private static long _malformedTotal;
    private static long _guardErrors;
    private static long _lastProtectionLog;

    private static void HookPacketGuard()
    {
        try
        {
            var method = typeof(NetMessage).GetMethod("CheckBytes", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static,
                null, new[] { typeof(int) }, null);
            if (method == null) throw new MissingMethodException("NetMessage.CheckBytes");
            _packetHook = new Hook(method, CheckBytesHook);
        }
        catch (Exception ex)
        {
            TShock.Log.ConsoleError($"[ConnectionGuard] 包头防护未生效: {ex.Message}");
        }
    }

    private static void CheckBytesHook(OrigCheckBytes orig, int bufferIndex)
    {
        var config = _config;
        if (!_initialized || !config.Enabled || !config.MalformedPacketProtection || Main.netMode != 2 ||
            (uint)bufferIndex >= 256 || (uint)bufferIndex >= Netplay.Clients.Length ||
            (uint)bufferIndex >= NetMessage.buffer.Length)
        {
            orig(bufferIndex);
            return;
        }
        var client = Netplay.Clients[bufferIndex];
        var buffer = NetMessage.buffer[bufferIndex];
        if (client == null || buffer == null || client.PendingTermination)
        {
            orig(bufferIndex);
            return;
        }
        var socket = client.Socket;
        bool rejected = false;
        // 与 ReceiveBytes 和原解析器共用缓冲锁。不能修改缓冲后解锁再解析，否则
        // 收包回调能在校验与解析之间追加非法帧。Monitor 对原解析器的重入加锁安全。
        lock (buffer)
        {
            if (_initialized && ReferenceEquals(client, Netplay.Clients[bufferIndex]) &&
                ReferenceEquals(socket, client.Socket) && !client.PendingTermination && buffer.checkBytes &&
                FindInvalidFrame(buffer.readBuffer, buffer.totalData) != -1)
            {
                buffer.totalData = 0;
                buffer.checkBytes = false;
                client.PendingTermination = true;
                rejected = true;
            }
            if (!rejected)
            {
                orig(bufferIndex);
                return;
            }
        }
        // 保留 Socket 与远端地址，由原 CheckBytes 批准退出、网络线程 Reset。
        // 断开回调可能调用其他插件，不能在持有接收缓冲锁时触发。
        // 不从收包回调输出日志，避免畸形包放大控制台阻塞。
        string? ip = null;
        try { ip = GetIp(socket?.GetRemoteAddress()); }
        catch { Interlocked.Increment(ref _guardErrors); }
        RecordMalformed(ip, Stopwatch.GetTimestamp(), config);
        orig(bufferIndex);
    }

    // -1 表示有效帧或尚未收全的 TCP 分片，-2 表示缓冲元数据损坏。
    // 所有完整帧边界均校验，包含粘包中跟在合法帧后的非法长度；不扫描负载。
    internal static int FindInvalidFrame(byte[] bytes, int count)
    {
        if (count < 0 || count > bytes.Length) return -2;
        int offset = 0;
        while (count - offset >= 2)
        {
            int length = bytes[offset] | (bytes[offset + 1] << 8);
            if (length < 3) return length;
            if (length > count - offset) return -1;
            offset += length;
        }
        return -1;
    }

    private static void RecordMalformed(string? ip, long now, GuardConfig config)
    {
        lock (_sync)
        {
            _malformedTotal++;
            // 白名单仅免除连接限制，仍须遵守协议，防止回环/跨服坏帧进入原解析器。
            if (ip == null || config.MalformedBanSeconds == 0 || IsWhiteListed(ip, config)) return;
            if (_blockedUntil.Count >= MaxTrackedIps) PruneBans(now);
            if (_blockedUntil.ContainsKey(ip) || _blockedUntil.Count < MaxTrackedIps)
                _blockedUntil[ip] = now + config.MalformedBanSeconds * Stopwatch.Frequency;
        }
    }

    private static bool IsTemporarilyBlocked(string ip, long now)
    {
        lock (_sync)
        {
            if (!_blockedUntil.TryGetValue(ip, out long until)) return false;
            if (now < until) return true;
            _blockedUntil.Remove(ip);
            return false;
        }
    }

    // 调用方持有 _sync；全局队列也有配置上限，轮换IP不能无限扩展内存。
    private static bool CheckGlobalRate(long now, GuardConfig config)
    {
        while (_globalConnectTimes.Count > 0 &&
            Stopwatch.GetElapsedTime(_globalConnectTimes.Peek(), now).TotalSeconds >= config.RateWindowSeconds)
            _globalConnectTimes.Dequeue();
        if (_globalConnectTimes.Count >= config.MaxGlobalConnectionsPerWindow) return false;
        _globalConnectTimes.Enqueue(now);
        return true;
    }

    private static void PruneBans(long now)
    {
        foreach (var pair in _blockedUntil.ToArray())
            if (pair.Value <= now) _blockedUntil.Remove(pair.Key);
    }

    private static void ClearPacketProtectionState()
    {
        _blockedUntil.Clear();
        _globalConnectTimes.Clear();
        _malformedTotal = 0;
        Interlocked.Exchange(ref _guardErrors, 0);
        _lastProtectionLog = Stopwatch.GetTimestamp();
    }
}
