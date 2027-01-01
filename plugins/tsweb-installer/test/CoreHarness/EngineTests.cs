using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text.Json;
using TSWebInstaller;

internal static class EngineTests
{
    private sealed class Handler(Func<HttpRequestMessage, HttpResponseMessage> callback) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellation)
            => Task.FromResult(callback(request));
    }

    public static async Task Download(string root, Action<bool,string> check)
    {
        var pkg = PrivateRuntime.Current();
        check(PrivateRuntime.Catalog.Packages.Select(p => p.Rid).Order().SequenceEqual(new[] { "linux-arm64", "linux-x64", "win-x64" }),
            "three supported targets");
        try { PrivateRuntime.Select("linux-musl-x64"); throw new Exception("musl must not use glibc build"); }
        catch (PlatformNotSupportedException) { check(true, "unsupported libc refused"); }

        var data = "verified test payload"u8.ToArray();
        var sha = Convert.ToHexString(SHA256.HashData(data));
        const string url = "https://example.invalid/test";
        var path = Path.Combine(root, sha + ".part");
        var attempts = 0;
        using var http = new HttpClient(new Handler(req => {
            attempts++;
            if (attempts == 1) return new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(data[..5]) };
            check(req.Headers.Range?.Ranges.Single().From == 5, "download resumes from exact offset");
            var response = new HttpResponseMessage(HttpStatusCode.PartialContent) { Content = new ByteArrayContent(data[5..]) };
            response.Content.Headers.ContentRange = new ContentRangeHeaderValue(5, data.Length - 1, data.Length);
            return response;
        }));
        var result = await RuntimeDownload.Get(root,url,data.Length,sha,_=>{},default,http);
        check(File.ReadAllBytes(result).SequenceEqual(data) && attempts == 2, "retry, resume and verify");
        await RuntimeDownload.Get(root,url,data.Length,sha,_=>{},default,http);
        check(attempts == 2, "validated cache skips network");
        File.WriteAllBytes(path,data[..3]);
        using var full = new HttpClient(new Handler(_ => new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(data) }));
        await RuntimeDownload.Get(root,url,data.Length,sha,_=>{},default,full);
        check(File.ReadAllBytes(path).SequenceEqual(data), "server ignoring range restarts safely");
        File.Delete(path);
        using var corrupt = new HttpClient(new Handler(_ => new HttpResponseMessage(HttpStatusCode.OK) {
            Content = new ByteArrayContent(new byte[data.Length]) }));
        try { await RuntimeDownload.Get(root,url,data.Length,sha,_=>{},default,corrupt); throw new Exception("bad hash accepted"); }
        catch (InvalidDataException) { check(new FileInfo(path).Length == 0, "SHA mismatch rejects corrupt download"); }
        using var denied = new ManagedPanel();
        try { denied.Start(new Installation(root, Path.Combine(root, "absent"), ManagedPanel.FreePort(29401), 29322, "", "")); }
        catch (System.ComponentModel.Win32Exception) {}
        check(!denied.Running && denied.Pid == null, "failed launch leaves manager reusable");
    }

    public static async Task Repair(Installation live, string stateFile, ManagedPanel runtime,
        CancellationToken token, Action<bool,string> check)
    {
        var root = live.Root;
        var credentials = File.ReadAllBytes(Path.Combine(root, "credentials.json"));
        var stateBytes = File.ReadAllBytes(stateFile);
        var plugin = Path.Combine(root,"plugins","web","preserved-test.txt");
        File.WriteAllText(plugin,"keep");
        var marker = Path.Combine(root,"data","preserved-test.txt");
        File.WriteAllText(marker,"keep");
        var temp = Path.Combine(root,"legacy-record");
        Directory.CreateDirectory(temp);
        var legacy = live with { Node = Path.Combine(root,"missing-system-node"), RuntimeDigest = null, RuntimeVersion = null };
        await runtime.Stop();
        File.Delete(live.Node);
        File.Delete(Path.Combine(root,"node_modules","sharp","package.json"));
        var restored = await RuntimeInstaller.Maintain(legacy,stateFile,runtime,false,Console.WriteLine,token);
        check(restored == live && runtime.Running && File.Exists(live.Node) && File.Exists(Path.Combine(root,"node_modules","sharp","package.json")),
            "legacy migration restores missing Node and native dependencies");
        check(await RuntimeInstaller.NodeForUpdate(restored, temp, Console.WriteLine,token) == live.Node,"update-tshock reuses private Node");
        // Simulate a state-file write failure after checking the new live panel.
        var sentinel = Path.Combine(root,"runtime","old.txt");
        File.WriteAllText(sentinel,"old");
        try
        {
            await RuntimeInstaller.Maintain(live with { RuntimeDigest = "old" }, temp, runtime, true,Console.WriteLine,token);
            throw new Exception("write to directory unexpectedly succeeded");
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            check(runtime.Running && File.Exists(sentinel) && stateBytes.SequenceEqual(File.ReadAllBytes(stateFile)),
                "failed runtime switch restores previous runtime and live panel");
        }
        check(File.ReadAllText(plugin) == "keep" && File.ReadAllText(marker) == "keep" &&
            File.ReadAllBytes(Path.Combine(root,"credentials.json")).SequenceEqual(credentials),
            "repair preserves plugins, data and credentials");
        check(JsonSerializer.Deserialize<Installation>(File.ReadAllText(stateFile), InstallerFiles.Json) == live,
            "activation record preserves ports and identity");
    }
}
