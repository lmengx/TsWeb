using System.IO.Compression;
namespace TSWeb.Automation;

internal sealed partial class Library
{
    // Hold the handle across all parts. Closing it (including process exit)
    // removes the staging ZIP. Never export the live game tree or the index.
    internal (FileStream zip, J info) Export(string key, CancellationToken token)
    {
        string source = Location(key);
        var meta = Metadata(source, Items[key].Str("manifest"));
        Require(meta.Str("id", key) == key, "备份编号不匹配");
        var manifest = Read(Inside(source, "manifest.json"));
        long created = meta.Num("created", Items[key].Num("created"));
        var stamp = DateTimeOffset.FromUnixTimeMilliseconds(created);
        string temp = Inside(Path.GetDirectoryName(source)!, ".upload-" + Key() + ".zip");
        var zip = new FileStream(temp, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None,
            131072, FileOptions.DeleteOnClose | FileOptions.SequentialScan);
        try
        {
            using (var archive = new ZipArchive(zip, ZipArchiveMode.Create, true, Encoding.UTF8))
            {
                // Re-exporting an immutable snapshot must yield the same digest
                // even when the previous completion acknowledgement was lost.
                Stream Entry(string name)
                {
                    var entry = archive.CreateEntry(name, CompressionLevel.Fastest);
                    entry.LastWriteTime = stamp.Year is >= 1980 and <= 2107
                        ? stamp : new DateTimeOffset(2000, 1, 1, 0, 0, 0, TimeSpan.Zero);
                    return entry.Open();
                }
                var buffer = new byte[131072];
                void Add(string file, string name, string expected)
                {
                    token.ThrowIfCancellationRequested();
                    Require(!name.Contains('\\') && !name.Contains(':') && !name.Split('/').Any(s => s is "" or "." or ".."), "备份文件名无效");
                    using var input = File.OpenRead(Plain(file));
                    using var output = Entry(name);
                    using var digest = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
                    int n;
                    while ((n = input.Read(buffer)) > 0)
                    {
                        token.ThrowIfCancellationRequested();
                        digest.AppendData(buffer, 0, n);
                        output.Write(buffer, 0, n);
                    }
                    Require(Convert.ToHexStringLower(digest.GetHashAndReset()) == expected, "备份文件校验失败");
                }
                string image = Inside(source, "image");
                int count = 0;
                foreach (var file in Tree(image).OrderBy(f => Relative(image, f), StringComparer.Ordinal))
                {
                    string relative = Relative(image, file);
                    Add(file, "image/" + relative, manifest.Str(relative));
                    count++;
                }
                Require(count > 0 && count == manifest.Count, "备份缺少文件");
                Add(Inside(source, "manifest.json"), "manifest.json", meta.Str("manifest"));
                using var metadata = Entry("metadata.json");
                JsonSerializer.Serialize(metadata, meta);
            }
            token.ThrowIfCancellationRequested();
            zip.Position = 0;
            var sha256 = Convert.ToHexStringLower(SHA256.HashData(zip));
            return (zip, Obj(new {
                bytes = zip.Length, sha256, files = manifest.Count, world = meta["old"].Str("worldName"),
                kind = meta.Str("kind", "backup"), created
            }));
        }
        catch { zip.Dispose(); throw; }
    }
}

internal sealed class CloudExport : IDisposable
{
    const int PartSize = 16 * 1024 * 1024;
    static readonly HttpClient Http = new(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false })
        { Timeout = TimeSpan.FromMinutes(8) };
    readonly HttpClient client;
    readonly CancellationTokenSource cancel = new();
    readonly Timer expiry;
    readonly Task<(FileStream zip, J info)> archive;
    readonly string suffix;
    Task<string>? sending;
    int number;
    bool disposed;
    public readonly string Run;
    public bool Expired => cancel.IsCancellationRequested;

    public CloudExport(Library library, string server, string key, string run, HttpClient? client = null)
    {
        this.client = client ?? Http;
        Run = Id(run);
        suffix = "/backups/v1/" + Hash(server)[..32] + "/" + Id(key) + ".zip";
        archive = Task.Run(() => library.Export(key, cancel.Token));
        expiry = new Timer(_ => Dispose(), null, 120000, Timeout.Infinite);
    }
    public void Dispose()
    {
        lock (this)
        {
            if (disposed) return;
            disposed = true;
            expiry.Dispose();
            cancel.Cancel();
            _ = Cleanup();
        }
    }
    async Task Cleanup()
    {
        try
        {
            var (zip, _) = await archive;
            try { if (sending != null) await sending; }
            finally { zip.Dispose(); }
        }
        catch { /* Any error was reported through polling or we timed out. */ }
    }
    public J Poll(J input)
    {
        lock (this)
        {
            Require(!disposed && input.Str("run") == Run, "云备份会话已失效");
            expiry.Change(120000, Timeout.Infinite);
            if (!archive.IsCompleted) return Obj(new { pending = true });
            Require(archive.IsCompletedSuccessfully, "打包失败，请检查快照完整性与磁盘空间");
            var (zip, info) = archive.Result;
            if (input.Str("action") == "part")
            {
                Require(sending == null || sending.IsCompleted, "分片上传中");
                long n = input.Num("number");
                Require(n >= 1 && n <= 10000 && (n - 1) * PartSize < zip.Length, "分片编号无效");
                var url = new Uri(input.Str("url"), UriKind.Absolute);
                Require(url.Scheme == "https" && url.IsDefaultPort && url.UserInfo == "" && url.Fragment == "" &&
                    Regex.IsMatch(url.Host, @"\A[a-f0-9]{32}\.r2\.cloudflarestorage\.com\z") &&
                    url.AbsolutePath.EndsWith(suffix, StringComparison.Ordinal) &&
                    Regex.IsMatch(url.AbsolutePath[..^suffix.Length], @"\A/[a-z0-9-]{3,63}\z") &&
                    url.Query.Contains("X-Amz-Signature="), "R2 上传地址不匹配");
                number = (int)n;
                sending = Task.Run(() => Send(zip, number, url));
            }
            if (sending == null) return info.Copy();
            if (!sending.IsCompleted) return Obj(new { pending = true });
            // Never put a signed URL or the HttpClient exception on the wire.
            return sending.IsCompletedSuccessfully ? Obj(new { number, etag = sending.Result }) : Obj(new { number, failed = true });
        }
    }
    async Task<string> Send(FileStream zip, int n, Uri url)
    {
        zip.Position = (long)(n - 1) * PartSize;
        var bytes = new byte[Math.Min(PartSize, zip.Length - zip.Position)];
        await zip.ReadExactlyAsync(bytes, cancel.Token);
        using var content = new ByteArrayContent(bytes);
        content.Headers.ContentMD5 = MD5.HashData(bytes);
        using var response = await client.PutAsync(url, content, cancel.Token);
        response.EnsureSuccessStatusCode();
        var tag = response.Headers.ETag!.Tag.Trim('"');
        Require(tag.Equals(Convert.ToHexString(content.Headers.ContentMD5), StringComparison.OrdinalIgnoreCase), "分片校验失败");
        return tag;
    }
}
