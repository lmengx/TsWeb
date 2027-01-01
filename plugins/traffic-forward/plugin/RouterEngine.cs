using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Security.Authentication;
using System.Text;

namespace TrafficForward;

public sealed class RouterEngine : IDisposable
{
    public const string TunnelPath = "/_tsweb/ssh";
    public const string TerminalPath = "/_tsweb/terminal";
    private readonly ProcessTerminal terminal;
    private readonly RouterStore store;
    private readonly Func<int> restPort;
    private readonly CancellationTokenSource lifetime = new();
    private readonly SemaphoreSlim classifiers = new(256), handshakes = new(32);
    private readonly ConcurrentDictionary<string, RelaySession> sessions = new();
    private readonly Dictionary<string, (int Count, DateTimeOffset Until)> failures = new();
    private readonly ConcurrentQueue<object> events = new();
    private readonly object changes = new();
    private long httpTotal, sshTotal, rejected, gameTotal, bytesUp, bytesDown;
    private int listening;
    private bool disposed;
    public bool Listening { get => Volatile.Read(ref listening) == 1; set => Volatile.Write(ref listening, value ? 1 : 0); }
    public string? LastError { get; private set; }
    public int HttpPort => store.Current.Config.HttpPort == 0 ? restPort() : store.Current.Config.HttpPort;
    public int GamePort { get; set; }
    public RouterEngine(RouterStore store, Func<int> restPort) { this.store = store; this.restPort = restPort; terminal = new(store.DataDirectory); }
    public T Change<T>(Func<T> action)
    {
        lock (changes)
        {
            ObjectDisposedException.ThrowIf(disposed, this);
            var before = store.Current;
            var result = action();
            var after = store.Current;
            LastError = null;
            // The management REST response itself may be traveling through an
            // HTTP relay. Never sever it before the one-time credential reaches
            // its administrator. Existing HTTP streams drain normally.
            var closed = 0;
            foreach (var session in sessions.Values.Where(s => s.Protocol != "HTTP"))
            {
                var affected = before.CredentialKey != after.CredentialKey || !after.Config.Enabled
                    || session.Protocol == "SSH" && (!after.Config.SshEnabled || before.Config.SshPort != after.Config.SshPort)
                    || session.Protocol == "TERMINAL" && !after.Config.TerminalEnabled;
                if (affected) { session.Close(); closed++; }
            }
            Audit("config", $"配置或凭据已更新；已断开 {closed} 条受影响的运维会话，已有 HTTP 连接自然结束");
            return result;
        }
    }
    public object Snapshot() { lock (changes) return new {
        status = "200", config = store.Current.Config, revision = store.Revision,
        credentialConfigured = store.Current.CredentialKey.Length == 64,
        listenerActive = Listening, restartRequired = !Listening, gamePort = GamePort,
        httpTarget = $"127.0.0.1:{HttpPort}", sshTarget = $"127.0.0.1:{store.Current.Config.SshPort}",
        platform = OperatingSystem.IsWindows() ? "Windows" : OperatingSystem.IsLinux() ? "Linux" : "Other",
        terminalFingerprint = terminal.Fingerprint, processIdentity = Environment.UserName, processDirectory = Environment.CurrentDirectory,
        lastError = LastError,
        counters = new { http = Interlocked.Read(ref httpTotal), ssh = Interlocked.Read(ref sshTotal), rejected = Interlocked.Read(ref rejected), game = Interlocked.Read(ref gameTotal), bytesUp = Interlocked.Read(ref bytesUp), bytesDown = Interlocked.Read(ref bytesDown) },
        sessions = sessions.Values.Select(s => new { s.Id, s.Protocol, s.Peer, s.StartedAt, bytesUp = Interlocked.Read(ref s.BytesUp), bytesDown = Interlocked.Read(ref s.BytesDown) }).ToArray(),
        events = events.Reverse().Take(30).ToArray()
    }; }
    public async Task<object> ProbeAsync()
    {
        var http = await ProbePort(HttpPort); var ssh = await ProbePort(store.Current.Config.SshPort);
        return new { http, ssh, checkedAt = DateTimeOffset.UtcNow };
    }
    private static async Task<object> ProbePort(int port)
    {
        try { using var client = new TcpClient(); using var timeout = new CancellationTokenSource(1500); await client.ConnectAsync(IPAddress.Loopback, port, timeout.Token); return new { reachable = true, target = $"127.0.0.1:{port}", error = "" }; }
        catch (Exception ex) { return new { reachable = false, target = $"127.0.0.1:{port}", error = ex is OperationCanceledException ? "连接超时" : "目标端口未监听或拒绝连接" }; }
    }
    public bool Disconnect(string id)
    {
        if (!sessions.TryGetValue(id, out var session)) return false;
        session.Close(); Audit("disconnect", $"管理员断开 {session.Protocol} 会话 {id}"); return true;
    }
    public async Task RouteAsync(TcpClient client, Action<TcpClient> game)
    {
        if (disposed) { game(client); return; }
        if (!await classifiers.WaitAsync(0)) { client.Dispose(); return; }
        var classified = false;
        try
        {
            bool http;
            try { http = await IsHttp(client); }
            finally { classifiers.Release(); classified = true; }
            if (!http) { Interlocked.Increment(ref gameTotal); game(client); return; }
            await HandleHttp(client);
        }
        catch (Exception ex)
        {
            client.Dispose();
            if (ex is not (OperationCanceledException or IOException or SocketException or ObjectDisposedException)) { LastError = ex.Message; Audit("error", "连接处理失败：" + ex.Message); }
        }
        finally { if (!classified) classifiers.Release(); }
    }
    private async Task<bool> IsHttp(TcpClient client)
    {
        var bytes = new byte[2];
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token);
        timeout.CancelAfter(store.Current.Config.DetectTimeoutMs);
        try
        {
            while (true)
            {
                var count = await client.Client.ReceiveAsync(bytes, SocketFlags.Peek, timeout.Token);
                if (count == 0) throw new IOException("连接关闭");
                if (count >= 2) return Letter(bytes[0]) && Letter(bytes[1]);
                await Task.Delay(5, timeout.Token);
            }
        }
        catch (OperationCanceledException) when (!lifetime.IsCancellationRequested) { return false; }
    }
    private static bool Letter(byte b) => b is >= (byte)'A' and <= (byte)'Z' or >= (byte)'a' and <= (byte)'z';
    private async Task HandleHttp(TcpClient client)
    {
        using (client)
        {
            if (!await handshakes.WaitAsync(0)) { await Reply(client, 503, "握手并发已满"); return; }
            var held = true;
            try
            {
                using var timeout = CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token);
                timeout.CancelAfter(store.Current.Config.HandshakeTimeoutMs);
                var header = await ReadHeader(client.GetStream(), timeout.Token);
                var firstLine = Encoding.ASCII.GetString(header).Split("\r\n", 2)[0];
                var parts = firstLine.Split(' ');
                if (parts.Length != 3 || !parts[2].StartsWith("HTTP/1.", StringComparison.Ordinal)) { await Reply(client, 400, "无效 HTTP 请求"); return; }
                var config = store.Current.Config;
                if (!config.Enabled || disposed) { await Reply(client, 503, "流量转发已停用"); return; }
                if (parts[0] == "CONNECT")
                {
                    var isTerminal = parts[1] == TerminalPath;
                    if (parts[1] != TunnelPath && !isTerminal) { await Reply(client, 403, "禁止访问任意代理目标"); return; }
                    var peer = (client.Client.RemoteEndPoint as IPEndPoint)?.Address.ToString() ?? "unknown";
                    var state = store.Current;
                    if ((isTerminal ? !state.Config.TerminalEnabled : !state.Config.SshEnabled) || state.CredentialKey.Length != 64) { await Reply(client, 403, "该运维入口未开启"); return; }
                    if (Blocked(peer)) { await Reply(client, 429, "认证失败过多，请稍后重试"); return; }
                    var nonce = Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();
                    await client.GetStream().WriteAsync(Encoding.ASCII.GetBytes($"HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: TSWeb-HMAC\r\nX-TSWeb-Nonce: {nonce}\r\nContent-Length: 0\r\nConnection: keep-alive\r\n\r\n"), timeout.Token);
                    var auth = Encoding.ASCII.GetString(await ReadHeader(client.GetStream(), timeout.Token));
                    var lines = auth.Split("\r\n");
                    var proofs = lines.Where(l => l.StartsWith("X-TSWeb-Proof:", StringComparison.OrdinalIgnoreCase)).ToArray();
                    var provided = proofs.Length == 1 ? proofs[0].Split(':', 2)[1].Trim() : "";
                    var expected = Convert.ToHexString(HMACSHA256.HashData(Convert.FromHexString(state.CredentialKey), Encoding.ASCII.GetBytes($"TSWEB-FORWARD/1\n{parts[1]}\n{nonce}")));
                    var valid = lines[0] == $"CONNECT {parts[1]} HTTP/1.1" && provided.Length == 64 && provided.All(char.IsAsciiHexDigit)
                        && CryptographicOperations.FixedTimeEquals(Convert.FromHexString(provided), Convert.FromHexString(expected));
                    if (!valid) { Failed(peer); await Reply(client, 403, "凭据校验失败"); return; }
                    RelaySession? session;
                    lock (changes)
                    {
                        if (disposed || store.Current != state || !store.Current.Config.Enabled) session = null;
                        else if (sessions.Values.Count(s => s.Protocol is "SSH" or "TERMINAL") >= state.Config.MaxSshSessions) session = null;
                        else session = AddSession(client, isTerminal ? "TERMINAL" : "SSH");
                    }
                    if (session == null) { await Reply(client, 503, "配置已变化或运维会话已满"); return; }
                    handshakes.Release(); held = false;
                    if (isTerminal) await RunTerminal(session, state.CredentialKey);
                    else await Relay(session, state.Config.SshPort, null, true);
                    return;
                }
                if (!config.HttpEnabled) { await Reply(client, 503, "HTTP 转发已停用"); return; }
                RelaySession httpSession;
                lock (changes)
                {
                    if (disposed || !store.Current.Config.Enabled || !store.Current.Config.HttpEnabled) return;
                    if (sessions.Count >= 256) { client.Dispose(); return; }
                    httpSession = AddSession(client, "HTTP");
                }
                handshakes.Release(); held = false;
                await Relay(httpSession, HttpPort, header, false);
            }
            catch (InvalidDataException) { await Reply(client, 431, "请求头过长或无效"); }
            catch (OperationCanceledException) { }
            finally { if (held) handshakes.Release(); }
        }
    }
    private RelaySession AddSession(TcpClient client, string protocol)
    {
        var session = new RelaySession(client, protocol, lifetime.Token); sessions[session.Id] = session; return session;
    }
    private async Task RunTerminal(RelaySession session, string credentialKey)
    {
        using (session)
        {
            try
            {
                await session.Client.GetStream().WriteAsync(Encoding.ASCII.GetBytes("HTTP/1.1 200 Connection Established\r\n\r\n"), session.Stop.Token);
                Interlocked.Increment(ref sshTotal); Audit("terminal", $"进程终端接入已授权，来源 {session.Peer}");
                var run = terminal.RunAsync(session.Client.GetStream(), credentialKey, session.Stop.Token, (up, count) => {
                    Interlocked.Exchange(ref session.LastActivity, Environment.TickCount64);
                    if (up) { Interlocked.Add(ref session.BytesUp, count); Interlocked.Add(ref bytesUp, count); }
                    else { Interlocked.Add(ref session.BytesDown, count); Interlocked.Add(ref bytesDown, count); }
                });
                var idle = WatchIdle(session);
                try { await run; }
                finally { session.Close(); try { await idle; } catch (OperationCanceledException) { } }
            }
            catch (Exception ex) when (ex is IOException or AuthenticationException or OperationCanceledException or ObjectDisposedException or System.ComponentModel.Win32Exception)
            {
                if (ex is not OperationCanceledException && !lifetime.IsCancellationRequested) { LastError = "进程终端连接或子进程启动失败：" + ex.Message + (ex.InnerException == null ? "" : " / " + ex.InnerException.Message); Audit("error", LastError); }
            }
            finally { sessions.TryRemove(session.Id, out _); }
        }
    }
    private async Task Relay(RelaySession session, int port, byte[]? prefix, bool ssh)
    {
        using (session)
        using (var upstream = new TcpClient { NoDelay = true })
        {
            var connected = false;
            try
            {
                if (port == GamePort) throw new IOException("目标端口不能与游戏端口相同");
                using var connectTimeout = CancellationTokenSource.CreateLinkedTokenSource(session.Stop.Token);
                connectTimeout.CancelAfter(3000);
                await upstream.ConnectAsync(IPAddress.Loopback, port, connectTimeout.Token);
                connected = true;
                if (ssh)
                {
                    await session.Client.GetStream().WriteAsync(Encoding.ASCII.GetBytes("HTTP/1.1 200 Connection Established\r\n\r\n"), session.Stop.Token);
                    Interlocked.Increment(ref sshTotal); Audit("ssh", $"SSH 接入已授权，来源 {session.Peer}");
                }
                else Interlocked.Increment(ref httpTotal);
                if (prefix != null)
                {
                    await upstream.GetStream().WriteAsync(prefix, session.Stop.Token);
                    Interlocked.Add(ref session.BytesUp, prefix.Length); Interlocked.Add(ref bytesUp, prefix.Length);
                }
                var up = Pump(session.Client, upstream, session, true);
                var down = Pump(upstream, session.Client, session, false);
                var idle = WatchIdle(session);
                await Task.WhenAny(Task.WhenAll(up, down), idle);
                session.Close(); upstream.Dispose();
                try { await Task.WhenAll(up, down, idle); } catch (Exception) when (session.Stop.IsCancellationRequested) { }
            }
            catch (Exception ex) when (ex is IOException or SocketException or OperationCanceledException or ObjectDisposedException)
            {
                if (!session.Stop.IsCancellationRequested)
                {
                    LastError = $"{session.Protocol} 目标 127.0.0.1:{port} 连接或传输失败";
                    Audit("error", LastError);
                    if (!connected) await Reply(session.Client, 502, "本机目标端口不可用");
                }
            }
            finally { sessions.TryRemove(session.Id, out _); }
        }
    }
    private async Task Pump(TcpClient from, TcpClient to, RelaySession session, bool up)
    {
        try
        {
            var buffer = new byte[32768];
            while (true)
            {
                var count = await from.GetStream().ReadAsync(buffer, session.Stop.Token);
                if (count == 0) { try { to.Client.Shutdown(SocketShutdown.Send); } catch (SocketException) { } return; }
                await to.GetStream().WriteAsync(buffer.AsMemory(0, count), session.Stop.Token);
                Interlocked.Exchange(ref session.LastActivity, Environment.TickCount64);
                if (up) { Interlocked.Add(ref session.BytesUp, count); Interlocked.Add(ref bytesUp, count); }
                else { Interlocked.Add(ref session.BytesDown, count); Interlocked.Add(ref bytesDown, count); }
            }
        }
        catch { session.Close(); throw; }
    }
    private async Task WatchIdle(RelaySession session)
    {
        while (!session.Stop.IsCancellationRequested)
        {
            await Task.Delay(1000, session.Stop.Token);
            if (Environment.TickCount64 - Interlocked.Read(ref session.LastActivity) > store.Current.Config.IdleTimeoutSeconds * 1000L) { session.Close(); return; }
        }
    }
    private bool Blocked(string peer)
    {
        lock (failures)
        {
            foreach (var key in failures.Where(p => p.Value.Until < DateTimeOffset.UtcNow).Select(p => p.Key).ToArray()) failures.Remove(key);
            return failures.TryGetValue(peer, out var value) ? value.Count >= 5 : failures.Count >= 2048;
        }
    }
    private void Failed(string peer)
    {
        Interlocked.Increment(ref rejected);
        lock (failures) { if (failures.TryGetValue(peer, out var value)) failures[peer] = (value.Count + 1, value.Until); else if (failures.Count < 2048) failures[peer] = (1, DateTimeOffset.UtcNow.AddMinutes(1)); }
        Audit("denied", $"SSH 凭据校验失败，来源 {peer}");
    }
    private void Audit(string kind, string message)
    {
        events.Enqueue(new { kind, message, at = DateTimeOffset.UtcNow });
        while (events.Count > 100) events.TryDequeue(out _);
    }
    public static async Task<byte[]> ReadHeader(Stream stream, CancellationToken token)
    {
        using var buffer = new MemoryStream(); var one = new byte[1]; var end = 0;
        while (buffer.Length < 16384)
        {
            if (await stream.ReadAsync(one, token) == 0) throw new IOException("握手连接已关闭");
            buffer.WriteByte(one[0]);
            end = (end << 8) | one[0];
            if (end == 0x0D0A0D0A) return buffer.ToArray();
        }
        throw new InvalidDataException("HTTP header too large");
    }
    private static async Task Reply(TcpClient client, int status, string message)
    {
        try
        {
            var body = Encoding.UTF8.GetBytes(message);
            using var timeout = new CancellationTokenSource(1000);
            await client.GetStream().WriteAsync(Encoding.ASCII.GetBytes($"HTTP/1.1 {status} Error\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {body.Length}\r\nConnection: close\r\n\r\n"), timeout.Token);
            await client.GetStream().WriteAsync(body, timeout.Token);
        }
        catch (Exception) { }
    }
    public void Dispose()
    {
        lock (changes)
        {
            disposed = true; lifetime.Cancel();
            foreach (var session in sessions.Values) session.Close();
            terminal.Dispose();
            // A live game listener continues passing game connections until its normal stop.
            Listening = false;
        }
    }
    private sealed class RelaySession(TcpClient client, string protocol, CancellationToken token) : IDisposable
    {
        public string Id { get; } = Guid.NewGuid().ToString("N")[..12];
        public string Protocol { get; } = protocol;
        public string Peer { get; } = client.Client.RemoteEndPoint?.ToString() ?? "unknown";
        public DateTimeOffset StartedAt { get; } = DateTimeOffset.UtcNow;
        public TcpClient Client { get; } = client;
        public CancellationTokenSource Stop { get; } = CancellationTokenSource.CreateLinkedTokenSource(token);
        public long BytesUp, BytesDown, LastActivity = Environment.TickCount64;
        public void Close() { try { Stop.Cancel(); } catch (ObjectDisposedException) { } Client.Dispose(); }
        public void Dispose() { Close(); Stop.Dispose(); }
    }
}
