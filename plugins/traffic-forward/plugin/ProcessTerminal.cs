using System.Buffers.Binary;
using System.Diagnostics;
using System.Net.Security;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;

namespace TrafficForward;

// Deliberately a TLS process terminal, not an emulated SSH daemon. No OS login,
// sudo, service installation, extra public port, or permission elevation.
public sealed class ProcessTerminal : IDisposable
{
    private readonly X509Certificate2 certificate;
    public string Fingerprint => Convert.ToHexString(SHA256.HashData(certificate.RawData)).ToLowerInvariant();
    public ProcessTerminal(string directory)
    {
        var path = Path.Combine(directory, "terminal.pfx");
        if (!File.Exists(path))
        {
            using var key = RSA.Create(3072);
            var request = new CertificateRequest("CN=TSWeb Process Terminal", key, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
            request.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.DigitalSignature | X509KeyUsageFlags.KeyEncipherment, true));
            using var generated = request.CreateSelfSigned(DateTimeOffset.UtcNow.AddMinutes(-5), DateTimeOffset.UtcNow.AddYears(10));
            var options = new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write };
            if (!OperatingSystem.IsWindows()) options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
            using var file = new FileStream(path, options); file.Write(generated.Export(X509ContentType.Pfx)); file.Flush(true);
        }
        if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        // Windows Schannel cannot serve TLS with ephemeral imported private keys.
        // UserKeySet needs only the current account; disposal removes the import.
        certificate = X509CertificateLoader.LoadPkcs12FromFile(path, null, OperatingSystem.IsWindows() ? X509KeyStorageFlags.UserKeySet : X509KeyStorageFlags.EphemeralKeySet);
        if (!certificate.HasPrivateKey) throw new InvalidDataException("进程终端 TLS 证书缺少私钥");
    }
    public async Task RunAsync(Stream transport, string credentialKey, CancellationToken token, Action<bool, int> activity)
    {
        using var tls = new SslStream(transport, true);
        using (var handshake = CancellationTokenSource.CreateLinkedTokenSource(token))
        {
            handshake.CancelAfter(10000);
            await tls.AuthenticateAsServerAsync(new SslServerAuthenticationOptions { ServerCertificate = certificate, EnabledSslProtocols = SslProtocols.Tls12 | SslProtocols.Tls13, ClientCertificateRequired = false }, handshake.Token);
        }
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(token);
        using var writes = new SemaphoreSlim(1);
        using var initTimeout = CancellationTokenSource.CreateLinkedTokenSource(token); initTimeout.CancelAfter(10000);
        // Authenticate again INSIDE TLS. The outer HTTP proof alone must not let
        // an active network attacker relay a challenge and steal an authorized socket.
        var nonce = Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();
        await WriteFrame(tls, writes, 6, Encoding.ASCII.GetBytes(nonce), initTimeout.Token);
        var (proofKind, proof) = await ReadFrame(tls, initTimeout.Token);
        var expected = HMACSHA256.HashData(Convert.FromHexString(credentialKey), Encoding.ASCII.GetBytes("TSWEB-TERMINAL-TLS/1\n" + nonce));
        if (proofKind != 7 || !CryptographicOperations.FixedTimeEquals(proof, expected)) throw new AuthenticationException("TLS 内凭据校验失败");
        var (kind, init) = await ReadFrame(tls, initTimeout.Token);
        if (kind != 0) throw new InvalidDataException("缺少终端初始化帧");
        var request = JsonSerializer.Deserialize<TerminalRequest>(init, RouterStore.Json) ?? throw new InvalidDataException("终端请求无效");
        if (request.Command?.Length > 8192) throw new InvalidDataException("命令过长");
        var info = new ProcessStartInfo { FileName = OperatingSystem.IsWindows() ? "powershell.exe" : "/bin/sh", UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true, WorkingDirectory = Environment.CurrentDirectory };
        info.Environment.Remove("TSWEB_FORWARD_SECRET");
        if (OperatingSystem.IsWindows())
        {
            foreach (var arg in new[] { "-NoLogo", "-NoProfile", "-NonInteractive", "-OutputFormat", "Text" }) info.ArgumentList.Add(arg);
            if (request.Command != null)
            {
                info.ArgumentList.Add("-EncodedCommand");
                info.ArgumentList.Add(Convert.ToBase64String(Encoding.Unicode.GetBytes("$ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $OutputEncoding = [Console]::OutputEncoding; " + request.Command)));
            }
            else { info.ArgumentList.Add("-Command"); info.ArgumentList.Add("-"); }
        }
        else if (request.Command != null) { info.ArgumentList.Add("-c"); info.ArgumentList.Add(request.Command); }
        using var process = new Process { StartInfo = info };
        process.Start();
        try
        {
            if (OperatingSystem.IsWindows() && request.Command == null)
            {
                var setup = Encoding.UTF8.GetBytes("$ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $OutputEncoding = [Console]::OutputEncoding\r\n");
                await process.StandardInput.BaseStream.WriteAsync(setup, token); await process.StandardInput.BaseStream.FlushAsync(token);
            }
            async Task Output(Stream source, byte type)
            {
                var buffer = new byte[16384];
                while (true)
                {
                    var count = await source.ReadAsync(buffer, linked.Token); if (count == 0) return;
                    activity(false, count); await WriteFrame(tls, writes, type, buffer.AsMemory(0, count), linked.Token);
                }
            }
            async Task Input()
            {
                try
                {
                    while (true)
                    {
                        var (type, data) = await ReadFrame(tls, linked.Token); activity(true, data.Length);
                        if (type == 4) { process.StandardInput.Close(); return; }
                        if (type != 1) throw new InvalidDataException("无效终端输入帧");
                        await process.StandardInput.BaseStream.WriteAsync(data, linked.Token); await process.StandardInput.BaseStream.FlushAsync(linked.Token);
                    }
                }
                catch (Exception) when (linked.IsCancellationRequested) { }
                catch { linked.Cancel(); try { process.Kill(true); } catch (InvalidOperationException) { } }
            }
            var input = Input(); var stdout = Output(process.StandardOutput.BaseStream, 1); var stderr = Output(process.StandardError.BaseStream, 2);
            await process.WaitForExitAsync(linked.Token);
            await Task.WhenAll(stdout, stderr);
            var code = new byte[4]; BinaryPrimitives.WriteInt32BigEndian(code, process.ExitCode);
            await WriteFrame(tls, writes, 3, code, linked.Token);
            linked.Cancel();
            try { await input; } catch (Exception) when (linked.IsCancellationRequested) { }
        }
        finally
        {
            linked.Cancel();
            try { if (!process.HasExited) process.Kill(true); } catch (InvalidOperationException) { }
        }
    }
    public static async Task<(byte Type, byte[] Data)> ReadFrame(Stream stream, CancellationToken token)
    {
        var header = new byte[5]; await stream.ReadExactlyAsync(header, token);
        var length = BinaryPrimitives.ReadInt32BigEndian(header.AsSpan(1));
        if (length is < 0 or > 32768) throw new InvalidDataException("终端帧超出大小限制");
        var data = new byte[length]; await stream.ReadExactlyAsync(data, token); return (header[0], data);
    }
    private static async Task WriteFrame(Stream stream, SemaphoreSlim writes, byte kind, ReadOnlyMemory<byte> data, CancellationToken token)
    {
        await writes.WaitAsync(token);
        try
        {
            var header = new byte[5]; header[0] = kind; BinaryPrimitives.WriteInt32BigEndian(header.AsSpan(1), data.Length);
            await stream.WriteAsync(header, token); await stream.WriteAsync(data, token); await stream.FlushAsync(token);
        }
        finally { writes.Release(); }
    }
    public void Dispose() => certificate.Dispose();
    private sealed record TerminalRequest(string? Command);
}
