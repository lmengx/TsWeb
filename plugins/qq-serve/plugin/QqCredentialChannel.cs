using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace TsWebQqBind;

public interface IQqCredentialChannel : IDisposable
{
    string? BackendConnection();
    Task<bool> Publish(JObject data);
}

// QQ owns its SSE connection. Host only installs/unloads QqBind.dll.
public sealed class QqCredentialChannel : IQqCredentialChannel
{
    private readonly object _gate = new();
    private readonly CancellationTokenSource _stop = new();
    private readonly SemaphoreSlim _write = new(1, 1);
    private TcpListener? _listener;
    private TcpClient? _client;
    private string? _connection;
    private string _key = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));

    // Called only by QqBind's authenticated REST endpoint; secrets never enter Host.
    public JObject Configure(string serverId, string secret, string hookBase)
    {
        if (string.IsNullOrWhiteSpace(serverId) || string.IsNullOrWhiteSpace(secret) ||
            !Uri.TryCreate(hookBase, UriKind.Absolute, out var uri) ||
            (uri.Scheme != "http" && uri.Scheme != "https") || uri.UserInfo != "" || uri.Query != "" || uri.Fragment != "")
            throw new ArgumentException("Invalid QQ backend connection");
        var connection = new JObject { ["serverId"] = serverId, ["secret"] = secret, ["hookBase"] = hookBase.TrimEnd('/') }.ToString(Formatting.None);
        lock (_gate)
        {
            _stop.Token.ThrowIfCancellationRequested();
            if (_listener == null)
            {
                var rawPort = Environment.GetEnvironmentVariable("TSWEB_QQ_PORT");
                var port = string.IsNullOrEmpty(rawPort) ? 0 : int.Parse(rawPort);
                var listener = new TcpListener(IPAddress.Any, port);
                listener.Start();
                _listener = listener;
                _ = AcceptLoop(listener);
            }
            if (_connection != connection)
            {
                _client?.Dispose(); _client = null;
                _key = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
                _connection = connection;
            }
            return new JObject { ["protocol"] = 2, ["port"] = ((IPEndPoint)_listener.LocalEndpoint).Port, ["key"] = _key };
        }
    }

    public string? BackendConnection() { lock (_gate) return _client != null ? _connection : null; }

    private async Task AcceptLoop(TcpListener listener)
    {
        try
        {
            while (!_stop.IsCancellationRequested)
            {
                var client = await listener.AcceptTcpClientAsync(_stop.Token);
                _ = Serve(client);
            }
        }
        catch (OperationCanceledException) { }
        catch (ObjectDisposedException) { }
        catch (SocketException) when (_stop.IsCancellationRequested) { }
    }

    private static async Task<string> Line(Stream stream, CancellationToken token)
    {
        var bytes = new List<byte>(); var buffer = new byte[1];
        while (await stream.ReadAsync(buffer, token) != 0)
        {
            if (buffer[0] == 10) return Encoding.ASCII.GetString(bytes.ToArray()).TrimEnd('\r');
            if (bytes.Count >= 8192) throw new InvalidDataException("QQ SSE header too long");
            bytes.Add(buffer[0]);
        }
        throw new EndOfStreamException();
    }

    private async Task Serve(TcpClient client)
    {
        using (client)
        {
            try
            {
                client.NoDelay = true;
                var stream = client.GetStream();
                using var handshake = CancellationTokenSource.CreateLinkedTokenSource(_stop.Token);
                handshake.CancelAfter(TimeSpan.FromSeconds(5));
                var request = await Line(stream, handshake.Token);
                string authorization = "";
                for (var i = 0; ; i++)
                {
                    if (i > 64) throw new InvalidDataException("Too many QQ SSE headers");
                    var header = await Line(stream, handshake.Token);
                    if (header.Length == 0) break;
                    if (header.StartsWith("Authorization:", StringComparison.OrdinalIgnoreCase)) authorization = header[14..].Trim();
                }
                // Serialize replacement with event writes so an old socket cannot emit after reconnect.
                await _write.WaitAsync(handshake.Token);
                try
                {
                    string key;
                    lock (_gate)
                    {
                        key = _key;
                        var expected = Encoding.UTF8.GetBytes("Bearer " + _key);
                        if (!request.StartsWith("GET /qq-bind/events HTTP/1.", StringComparison.Ordinal) ||
                            !CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(authorization), expected))
                            throw new UnauthorizedAccessException();
                    }
                    await stream.WriteAsync(Encoding.UTF8.GetBytes("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\nConnection: keep-alive\r\n\r\nevent: connected\ndata: {}\n\n"), handshake.Token);
                    lock (_gate)
                    {
                        _stop.Token.ThrowIfCancellationRequested();
                        if (_key != key) throw new InvalidOperationException("QQ connection changed during handshake");
                        _client?.Dispose(); _client = client;
                    }
                }
                finally { _write.Release(); }
                using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(_stop.Token);
                var heartbeat = Heartbeat(client, lifetime.Token);
                try
                {
                    var buffer = new byte[1];
                    while (await stream.ReadAsync(buffer, lifetime.Token) != 0) { }
                }
                finally { lifetime.Cancel(); await heartbeat; }
            }
            catch { /* Disconnected/unauthorized: never queue or replay events. */ }
            finally { lock (_gate) if (ReferenceEquals(_client, client)) _client = null; }
        }
    }

    private async Task Heartbeat(TcpClient client, CancellationToken token)
    {
        try
        {
            while (true)
            {
                await Task.Delay(TimeSpan.FromSeconds(5), token);
                if (!await Send(client, "event: ping\ndata: {}\n\n", token)) break;
            }
        }
        catch (OperationCanceledException) { }
    }

    private async Task<bool> Send(TcpClient client, string frame, CancellationToken token)
    {
        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
            timeout.CancelAfter(TimeSpan.FromSeconds(3));
            await _write.WaitAsync(timeout.Token);
            try
            {
                lock (_gate) if (!ReferenceEquals(_client, client)) return false;
                await client.GetStream().WriteAsync(Encoding.UTF8.GetBytes(frame), timeout.Token);
                return true;
            }
            finally { _write.Release(); }
        }
        catch
        {
            lock (_gate) if (ReferenceEquals(_client, client)) _client = null;
            client.Dispose(); return false;
        }
    }

    public Task<bool> Publish(JObject data)
    {
        TcpClient? client; lock (_gate) client = _client;
        return client == null ? Task.FromResult(false) : Send(client, "event: qq-credentials.uuid\ndata: " + data.ToString(Formatting.None) + "\n\n", _stop.Token);
    }

    public void Dispose()
    {
        _stop.Cancel();
        lock (_gate) { _client?.Dispose(); _client = null; _listener?.Stop(); }
    }
}
