using System.Buffers.Binary;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using TrafficForward;

public static class Regression
{
    private static int passed;
    private static void Check(bool value, string message) { if (!value) throw new Exception("FAIL: " + message); Console.WriteLine("PASS " + message); passed++; }
    private static async Task<string> ReadAll(Stream stream)
    {
        using var memory = new MemoryStream(); using var timeout = new CancellationTokenSource(5000);
        await stream.CopyToAsync(memory, timeout.Token); return Encoding.UTF8.GetString(memory.ToArray());
    }
    private static async Task<string> Http(Fixture fixture, string request)
    {
        using var tcp = new TcpClient(); await tcp.ConnectAsync("127.0.0.1", fixture.Port);
        await tcp.GetStream().WriteAsync(Encoding.UTF8.GetBytes(request)); return await ReadAll(tcp.GetStream());
    }
    private static async Task<TcpClient> Auth(Fixture fixture, string key, string path = RouterEngine.TunnelPath)
    {
        var tcp = new TcpClient(); await tcp.ConnectAsync("127.0.0.1", fixture.Port);
        await tcp.GetStream().WriteAsync(Encoding.ASCII.GetBytes($"CONNECT {path} HTTP/1.1\r\nHost: local\r\n\r\n"));
        var first = Encoding.ASCII.GetString(await RouterEngine.ReadHeader(tcp.GetStream(), new CancellationTokenSource(5000).Token));
        if (!first.StartsWith("HTTP/1.1 407")) { tcp.Dispose(); throw new Exception("challenge missing: " + first.Split("\r\n")[0]); }
        var nonce = first.Split("\r\n").Single(l => l.StartsWith("X-TSWeb-Nonce:")).Split(':')[1].Trim();
        var proof = Convert.ToHexString(HMACSHA256.HashData(Convert.FromHexString(key), Encoding.ASCII.GetBytes($"TSWEB-FORWARD/1\n{path}\n{nonce}")));
        await tcp.GetStream().WriteAsync(Encoding.ASCII.GetBytes($"CONNECT {path} HTTP/1.1\r\nHost: local\r\nX-TSWeb-Proof: {proof}\r\n\r\n"));
        var result = Encoding.ASCII.GetString(await RouterEngine.ReadHeader(tcp.GetStream(), new CancellationTokenSource(5000).Token));
        if (!result.StartsWith("HTTP/1.1 200")) { tcp.Dispose(); throw new UnauthorizedAccessException(result.Split("\r\n")[0]); }
        return tcp;
    }
    private static async Task WriteFrame(Stream stream, byte type, byte[] data)
    {
        var header = new byte[5]; header[0] = type; BinaryPrimitives.WriteInt32BigEndian(header.AsSpan(1), data.Length);
        await stream.WriteAsync(header); await stream.WriteAsync(data); await stream.FlushAsync();
    }
    public static async Task Run()
    {
        var path = Path.Combine(Environment.CurrentDirectory, "tmp", "traffic-forward-tests", Guid.NewGuid().ToString("N"));
        using var fixture = new Fixture(path);
        var wire = JsonSerializer.SerializeToElement(RestWire.Normalize(fixture.Engine.Snapshot()));
        Check(wire.GetProperty("config").TryGetProperty("terminalEnabled", out _) && !wire.GetProperty("config").TryGetProperty("TerminalEnabled", out _), "TShock default serializer receives normalized camel-case nested response keys");
        var initial = fixture.Store.Revision;
        passed += ConsoleMenuChecks.Run();
        try { fixture.Store.Save(fixture.Store.Current.Config with { TerminalEnabled = true }, initial); throw new Exception("missing credential accepted"); } catch (ArgumentException) { }
        Check(!fixture.Store.Current.Config.TerminalEnabled && fixture.Store.Revision == initial, "terminal requires credential and failed write leaves config intact");
        var secret = fixture.Engine.Change(() => fixture.Store.Rotate(fixture.Store.Revision));
        var key = RouterStore.Hash(secret);
        Check(!File.ReadAllText(Path.Combine(path, "config.json")).Contains(secret), "plaintext credential never written to configuration");
        fixture.Store.Save(fixture.Store.Current.Config with { SshEnabled = true, TerminalEnabled = true }, fixture.Store.Revision);
        try { fixture.Store.Save(fixture.Store.Current.Config with { Enabled = false }, initial); throw new Exception("stale revision accepted"); } catch (InvalidOperationException) { }
        Check(fixture.Store.Current.Config.Enabled, "optimistic concurrency rejects stale configuration");
        using (var game = new TcpClient())
        {
            await game.ConnectAsync("127.0.0.1", fixture.Port); var packet = new byte[] { 7, 0, 1, 84, 101, 115, 116 };
            await game.GetStream().WriteAsync(packet); Check(await ReadAll(game.GetStream()) == "GAME-OK" && fixture.LastGamePacket!.SequenceEqual(packet), "game packet is passed intact without consuming peek bytes");
        }
        using (var silent = new TcpClient())
        {
            await silent.ConnectAsync("127.0.0.1", fixture.Port);
            Check((await Http(fixture, "GET / HTTP/1.1\r\nHost: local\r\n\r\n")).Contains("HTTP 已从游戏端口转发"), "silent peer does not block accept or HTTP routing");
        }
        using (var fragmented = new TcpClient())
        {
            await fragmented.ConnectAsync("127.0.0.1", fixture.Port); await fragmented.GetStream().WriteAsync(new byte[] { 71 }); await Task.Delay(20);
            await fragmented.GetStream().WriteAsync(Encoding.ASCII.GetBytes("ET / HTTP/1.1\r\nHost: local\r\n\r\n"));
            Check((await ReadAll(fragmented.GetStream())).StartsWith("HTTP/1.1 200"), "one-byte fragmented HTTP handshake classified correctly");
        }
        Check((await Http(fixture, "POST /echo HTTP/1.1\r\nHost: local\r\nContent-Length: 7\r\n\r\nPAYLOAD")).EndsWith("PAYLOAD"), "HTTP method, headers and POST body preserved");
        Check((await Http(fixture, "POST /control-write HTTP/1.1\r\nHost: local\r\n\r\n")).EndsWith("CONTROL-OK"), "single-port configuration response survives configuration change on its own HTTP relay");
        Check((await Http(fixture, "GET /sse HTTP/1.1\r\nHost: local\r\n\r\n")).Contains("data: two"), "SSE remains open for later events");
        using (var websocket = new TcpClient())
        {
            await websocket.ConnectAsync("127.0.0.1", fixture.Port);
            await websocket.GetStream().WriteAsync(Encoding.ASCII.GetBytes("GET /websocket HTTP/1.1\r\nHost: local\r\nUpgrade: websocket\r\n\r\n"));
            var header = await RouterEngine.ReadHeader(websocket.GetStream(), new CancellationTokenSource(5000).Token);
            var payload = new byte[] { 129, 4, 1, 0, 255, 33 }; await websocket.GetStream().WriteAsync(payload);
            var echoed = new byte[payload.Length]; await websocket.GetStream().ReadExactlyAsync(echoed);
            Check(Encoding.ASCII.GetString(header).Contains("101") && echoed.SequenceEqual(payload), "WebSocket upgrade and binary payload passed unchanged");
        }
        using (var ssh = await Auth(fixture, key))
        {
            var banner = new byte[26]; var count = await ssh.GetStream().ReadAsync(banner);
            Check(Encoding.ASCII.GetString(banner[..count]).StartsWith("SSH-2.0-LoopbackFixture"), "credential-authenticated SSH tunnel reaches local target");
            var payload = RandomNumberGenerator.GetBytes(8192); await ssh.GetStream().WriteAsync(payload);
            var echo = new byte[payload.Length]; await ssh.GetStream().ReadExactlyAsync(echo);
            Check(payload.SequenceEqual(echo), "SSH binary traffic round trips without modification");
            fixture.Engine.Change(() => { fixture.Store.Save(fixture.Store.Current.Config with { HttpPort = fixture.HttpPort, MaxSshSessions = 3 }, fixture.Store.Revision); return true; });
            await ssh.GetStream().WriteAsync(payload);
            await ssh.GetStream().ReadExactlyAsync(echo);
            Check(payload.SequenceEqual(echo), "HTTP target and concurrency changes preserve an unrelated live SSH session");
            fixture.Engine.Change(() => { fixture.Store.Save(fixture.Store.Current.Config with { TerminalEnabled = false }, fixture.Store.Revision); return true; });
            await ssh.GetStream().WriteAsync(payload);
            await ssh.GetStream().ReadExactlyAsync(echo);
            Check(payload.SequenceEqual(echo), "turning off process terminal preserves the live system SSH tunnel");
            fixture.Engine.Change(() => { fixture.Store.Save(fixture.Store.Current.Config with { TerminalEnabled = true }, fixture.Store.Revision); return true; });
        }
        using (var tcp = await Auth(fixture, key, RouterEngine.TerminalPath))
        using (var tls = new SslStream(tcp.GetStream(), false, (_, cert, _, _) => cert != null && Convert.ToHexString(SHA256.HashData(cert.GetRawCertData())).Equals(JsonSerializer.SerializeToElement(fixture.Engine.Snapshot()).GetProperty("terminalFingerprint").GetString(), StringComparison.OrdinalIgnoreCase)))
        {
            try { await tls.AuthenticateAsClientAsync(new SslClientAuthenticationOptions { TargetHost = "TSWeb Process Terminal", EnabledSslProtocols = SslProtocols.Tls12 | SslProtocols.Tls13 }); }
            catch { await Task.Delay(50); Console.WriteLine("TLS diagnostics: " + fixture.Engine.LastError); throw; }
            var (type, nonce) = await ProcessTerminal.ReadFrame(tls, new CancellationTokenSource(5000).Token);
            Check(type == 6, "process terminal establishes pinned TLS and requests inner authentication");
            await WriteFrame(tls, 7, HMACSHA256.HashData(Convert.FromHexString(key), Encoding.ASCII.GetBytes("TSWEB-TERMINAL-TLS/1\n" + Encoding.ASCII.GetString(nonce))));
            var command = OperatingSystem.IsWindows() ? "Write-Output PROCESS-OK; exit 7" : "printf PROCESS-OK; exit 7";
            await WriteFrame(tls, 0, JsonSerializer.SerializeToUtf8Bytes(new { command })); await WriteFrame(tls, 4, []);
            var output = new StringBuilder(); int? exit = null;
            using var timeout = new CancellationTokenSource(15000);
            while (exit == null)
            {
                var (kind, data) = await ProcessTerminal.ReadFrame(tls, timeout.Token);
                if (kind == 1) output.Append(Encoding.UTF8.GetString(data)); else if (kind == 3) exit = BinaryPrimitives.ReadInt32BigEndian(data);
            }
            Check(output.ToString().Contains("PROCESS-OK") && exit == 7, "process terminal executes without system SSH login and returns exit status");
        }
        var revision = fixture.Store.Revision;
        using (var ssh = await Auth(fixture, key))
        {
            var snapshot = JsonSerializer.SerializeToElement(fixture.Engine.Snapshot(), RouterStore.Json);
            var id = snapshot.GetProperty("sessions").EnumerateArray().First(s => s.GetProperty("protocol").GetString() == "SSH").GetProperty("id").GetString()!;
            Check(fixture.Engine.Disconnect(id), "administrator can disconnect an active forwarding session");
        }
        Check((await Http(fixture, "CONNECT external.example:22 HTTP/1.1\r\nHost: local\r\n\r\n")).StartsWith("HTTP/1.1 403"), "arbitrary CONNECT destinations refused");
        var upstreamBefore = fixture.SshConnections;
        try { using var bad = await Auth(fixture, new string('0', 64)); throw new Exception("bad credential accepted"); } catch (UnauthorizedAccessException) { }
        Check(fixture.SshConnections == upstreamBefore, "invalid credential rejected before opening SSH target");
        var rotated = fixture.Engine.Change(() => fixture.Store.Rotate(fixture.Store.Revision));
        try { using var bad = await Auth(fixture, key); throw new Exception("old credential accepted"); } catch (UnauthorizedAccessException) { }
        Check(rotated != secret && fixture.Store.Revision != revision, "credential rotation invalidates previous credential");
        for (var i = 0; i < 3; i++) { try { using var bad = await Auth(fixture, key); } catch (UnauthorizedAccessException) { } }
        Check((await Http(fixture, $"CONNECT {RouterEngine.TunnelPath} HTTP/1.1\r\nHost: local\r\n\r\n")).StartsWith("HTTP/1.1 429"), "five failed credentials trigger per-source rate limit");
        fixture.Engine.Change(() => { fixture.Store.Save(fixture.Store.Current.Config with { HttpEnabled = false }, fixture.Store.Revision); return true; });
        Check((await Http(fixture, "GET / HTTP/1.1\r\nHost: local\r\n\r\n")).StartsWith("HTTP/1.1 503"), "disabled HTTP is rejected rather than entering game slots");
        Console.WriteLine($"RESULT {passed} regression checks passed ({(OperatingSystem.IsWindows() ? "Windows" : "Linux")}).");
    }
}
