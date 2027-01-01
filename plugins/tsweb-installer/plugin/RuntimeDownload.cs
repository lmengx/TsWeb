using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;

namespace TSWebInstaller;

// All sizes and digests come from the build-time catalog embedded in the DLL.
internal static class RuntimeDownload
{
    private static readonly HttpClient Client = new(new HttpClientHandler { AllowAutoRedirect = false })
        { Timeout = Timeout.InfiniteTimeSpan };

    internal static async Task<bool> Matches(string path, long size, string sha, CancellationToken token)
    {
        if (!File.Exists(path)) return false;
        await using var input = File.OpenRead(path);
        return input.Length == size && Convert.ToHexString(await SHA256.HashDataAsync(input, token))
            .Equals(sha, StringComparison.OrdinalIgnoreCase);
    }

    // Store partial downloads separately from the user-supplied offline archive.
    internal static async Task<string> Get(string directory, string url, long size, string sha,
        Action<string> progress, CancellationToken token, HttpClient? client = null)
    {
        var uri = new Uri(url);
        if (uri.Scheme != Uri.UriSchemeHttps || size <= 0 || size > 256L * 1024 * 1024 ||
            sha.Length != 64 || !sha.All(Uri.IsHexDigit)) throw new InvalidDataException("运行包清单无效。");
        Directory.CreateDirectory(directory);
        if (new DirectoryInfo(directory).LinkTarget != null) throw new IOException("运行包缓存不能为链接。");
        var path = Path.Combine(directory, sha + ".part");
        if (new FileInfo(path).LinkTarget != null) throw new IOException("缓存文件不能为链接。");
        var current = new FileInfo(path);
        if (current.Exists && current.Length >= size)
        {
            if (await Matches(path, size, sha, token)) return path;
            File.Delete(path);
        }
        for (int attempt = 1; ; attempt++)
        {
            token.ThrowIfCancellationRequested();
            try
            {
                using var deadline = CancellationTokenSource.CreateLinkedTokenSource(token);
                deadline.CancelAfter(TimeSpan.FromMinutes(8));
                using var output = new FileStream(path, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None, 81920, true);
                using var request = new HttpRequestMessage(HttpMethod.Get, uri);
                long offset = output.Length;
                if (offset > 0) request.Headers.Range = new RangeHeaderValue(offset, null);
                using var headers = CancellationTokenSource.CreateLinkedTokenSource(deadline.Token);
                headers.CancelAfter(TimeSpan.FromSeconds(18));
                using var response = await (client ?? Client).SendAsync(request, HttpCompletionOption.ResponseHeadersRead, headers.Token);
                headers.CancelAfter(Timeout.InfiniteTimeSpan);
                if (response.StatusCode == HttpStatusCode.RequestedRangeNotSatisfiable) output.SetLength(0);
                response.EnsureSuccessStatusCode();
                if (response.StatusCode == HttpStatusCode.PartialContent)
                {
                    var range = response.Content.Headers.ContentRange;
                    if (range?.Unit != "bytes" || range.From != offset || range.Length != size)
                    {
                        output.SetLength(0);
                        throw new InvalidDataException("断点续传位置不匹配。");
                    }
                    output.Position = offset;
                }
                else if (response.StatusCode == HttpStatusCode.OK) output.SetLength(0);
                else throw new InvalidDataException("下载响应无效。");
                if (response.Content.Headers.ContentLength > size - output.Position)
                    throw new InvalidDataException("运行包长度不符。");
                await using var source = await response.Content.ReadAsStreamAsync(deadline.Token);
                int milestone = (int)(output.Position * 4 / size);
                var buffer = new byte[81920];
                using var idle = CancellationTokenSource.CreateLinkedTokenSource(deadline.Token);
                while (true)
                {
                    idle.CancelAfter(TimeSpan.FromSeconds(40));
                    var n = await source.ReadAsync(buffer.AsMemory(), idle.Token);
                    idle.CancelAfter(Timeout.InfiniteTimeSpan);
                    if (n == 0) break;
                    if (n > size - output.Position)
                    {
                        output.SetLength(0);
                        throw new InvalidDataException("运行包过大。");
                    }
                    await output.WriteAsync(buffer.AsMemory(0, n), deadline.Token);
                    int quarter = (int)(output.Position * 4 / size);
                    if (size > 16 * 1024 * 1024 && quarter > milestone && quarter < 4)
                        progress($"下载运行组件 {quarter * 25}%");
                    milestone = quarter;
                }
                if (output.Length != size) throw new IOException("运行包下载中断。");
                output.Position = 0;
                var digest = Convert.ToHexString(await SHA256.HashDataAsync(output, deadline.Token));
                if (!digest.Equals(sha, StringComparison.OrdinalIgnoreCase))
                {
                    output.SetLength(0);
                    throw new InvalidDataException("运行包 SHA-256 校验失败。");
                }
                return path;
            }
            catch (HttpRequestException ex) when (ex.StatusCode is HttpStatusCode.NotFound or HttpStatusCode.Forbidden
                or HttpStatusCode.Unauthorized or HttpStatusCode.Gone) { throw; }
            catch (Exception ex) when (attempt < 3 && !token.IsCancellationRequested &&
                ex is HttpRequestException or IOException or OperationCanceledException or InvalidDataException)
            {
                progress($"下载未完成，正在重试（{attempt}/2）…");
                await Task.Delay(500 * attempt, token);
            }
            catch (OperationCanceledException ex) when (!token.IsCancellationRequested)
            {
                throw new IOException("下载运行包超时。", ex);
            }
        }
    }
}
