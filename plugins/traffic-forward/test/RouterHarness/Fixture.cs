using System.Net;
using System.Net.Sockets;
using System.Text;
using TrafficForward;

public sealed class Fixture : IDisposable
{
    private readonly TcpListener router, http, ssh;
    private readonly CancellationTokenSource stop = new();
    public RouterStore Store { get; }
    public RouterEngine Engine { get; }
    public int Port => ((IPEndPoint)router.LocalEndpoint).Port;
    public int HttpPort => ((IPEndPoint)http.LocalEndpoint).Port;
    public int SshPort => ((IPEndPoint)ssh.LocalEndpoint).Port;
    public byte[]? LastGamePacket;
    public int SshConnections;
    public Fixture(string directory, bool preview = false)
    {
        Store = new(Path.Combine(directory, "config.json"));
        http = new(IPAddress.Loopback, preview ? 17878 : 0); http.Start();
        ssh = new(IPAddress.Loopback, preview ? 12222 : 0); ssh.Start();
        router = new(IPAddress.Loopback, preview ? 17777 : 0); router.Start();
        Engine = new(Store, () => HttpPort) { Listening = true, GamePort = Port };
        if (!preview) Store.Save(Store.Current.Config with { SshPort = SshPort, DetectTimeoutMs = 100 }, Store.Revision);
        _ = Accept(http, ServeHttp); _ = Accept(ssh, ServeSsh);
        _ = Accept(router, tcp => Engine.RouteAsync(tcp, client => { _ = Game(client); }));
    }
    private async Task Accept(TcpListener listener, Func<TcpClient, Task> handler)
    {
        try
        {
            while (!stop.IsCancellationRequested)
            {
                var tcp = await listener.AcceptTcpClientAsync(stop.Token);
                _ = Task.Run(async () => { try { await handler(tcp); } catch (Exception) { tcp.Dispose(); } });
            }
        }
        catch (Exception ex) when (ex is OperationCanceledException or ObjectDisposedException or SocketException) { }
    }
    private async Task Game(TcpClient client)
    {
        using (client)
        {
            var buffer = new byte[1024]; var count = await client.GetStream().ReadAsync(buffer, stop.Token);
            LastGamePacket = buffer[..count]; await client.GetStream().WriteAsync(Encoding.ASCII.GetBytes("GAME-OK"), stop.Token);
        }
    }
    private async Task ServeHttp(TcpClient client)
    {
        using (client)
        {
            var stream = client.GetStream(); var header = Encoding.ASCII.GetString(await RouterEngine.ReadHeader(stream, stop.Token));
            if (header.Contains(" /control-write "))
            {
                Engine.Change(() => { Store.Save(Store.Current.Config with { MaxSshSessions = 5 }, Store.Revision); return true; });
                await stream.WriteAsync(Encoding.ASCII.GetBytes("HTTP/1.1 200 OK\r\nContent-Length: 10\r\nConnection: close\r\n\r\nCONTROL-OK"), stop.Token); return;
            }
            if (header.Contains("GET /websocket "))
            {
                await stream.WriteAsync(Encoding.ASCII.GetBytes("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n"), stop.Token);
                var bytes = new byte[128]; var n = await stream.ReadAsync(bytes, stop.Token); await stream.WriteAsync(bytes.AsMemory(0, n), stop.Token); return;
            }
            if (header.Contains("GET /sse "))
            {
                await stream.WriteAsync(Encoding.ASCII.GetBytes("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: one\n\n"), stop.Token);
                await Task.Delay(40, stop.Token); await stream.WriteAsync(Encoding.ASCII.GetBytes("data: two\n\n"), stop.Token); return;
            }
            var lengthLine = header.Split("\r\n").FirstOrDefault(l => l.StartsWith("Content-Length:", StringComparison.OrdinalIgnoreCase));
            var length = lengthLine == null ? 0 : int.Parse(lengthLine.Split(':')[1].Trim());
            if (length > 32768) return;
            var body = new byte[length]; await stream.ReadExactlyAsync(body, stop.Token);
            var content = header.Contains(" /echo ") ? Encoding.UTF8.GetBytes(header + Encoding.UTF8.GetString(body)) : Encoding.UTF8.GetBytes("<!doctype html><html lang=zh-CN><meta charset=utf-8><title>HTTP 转发验证</title><style>body{font:16px/1.8 system-ui;background:#f5f8f7;color:#233b32;padding:70px;max-width:800px;margin:auto}h1{color:#147c68}code{background:white;padding:15px;display:block;border:1px solid #d8e5de;border-radius:8px}</style><h1>HTTP 已从游戏端口转发</h1><p>这是真实的 TCP 字节转发结果。请求从本地游戏协议测试入口进入，再转发到本机 HTTP 测试服务。</p><code>127.0.0.1:17777 → 协议分流 → 127.0.0.1:17878</code><p>此处是协议验证环境，不是真实 Terraria 游戏服。</p></html>");
            await stream.WriteAsync(Encoding.ASCII.GetBytes($"HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {content.Length}\r\nConnection: close\r\n\r\n"), stop.Token); await stream.WriteAsync(content, stop.Token);
        }
    }
    private async Task ServeSsh(TcpClient client)
    {
        Interlocked.Increment(ref SshConnections);
        using (client)
        {
            var stream = client.GetStream(); await stream.WriteAsync(Encoding.ASCII.GetBytes("SSH-2.0-LoopbackFixture\r\n"), stop.Token);
            var bytes = new byte[32768];
            while (true) { var n = await stream.ReadAsync(bytes, stop.Token); if (n == 0) return; await stream.WriteAsync(bytes.AsMemory(0, n), stop.Token); }
        }
    }
    public void Dispose() { Engine.Dispose(); stop.Cancel(); router.Stop(); http.Stop(); ssh.Stop(); stop.Dispose(); }
}
