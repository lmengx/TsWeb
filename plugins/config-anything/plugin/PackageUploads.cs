using System.Security.Cryptography;
using System.Text;

namespace TsWeb.ConfigAnything;

// Temporary, bounded staging only. Nothing reaches the loader before Take verifies it.
public sealed class PackageUploads : IDisposable
{
    public const int ChunkBytes = 12 * 1024;
    public const int MaxBytes = 72 * 1024 * 1024;
    private readonly object gate = new();
    private readonly Dictionary<string, Upload> uploads = new(StringComparer.Ordinal);
    private readonly Func<DateTime> now;
    private readonly Timer timer;
    private bool disposed;
    private sealed class Upload(int length, string hash, DateTime touched) : IDisposable
    {
        public readonly int Length = length;
        public readonly string Hash = hash;
        public readonly MemoryStream Bytes = new();
        public DateTime Touched = touched;
        public void Dispose() => Bytes.Dispose();
    }

    public PackageUploads(Func<DateTime>? now = null)
    {
        this.now = now ?? (() => DateTime.UtcNow);
        timer = new Timer(_ => { lock (gate) Expire(); }, null, TimeSpan.FromMinutes(1), TimeSpan.FromMinutes(1));
    }
    public string Begin(int length, string hash)
    {
        lock (gate)
        {
            CheckActive(); Expire();
            if (length is < 1 or > MaxBytes || hash.Length != 64 || hash.Any(c => !char.IsAsciiHexDigit(c)))
                throw new ArgumentException("上传大小或 SHA-256 无效");
            if (uploads.Count >= 2) throw new InvalidOperationException("已有过多插件上传任务，请稍后重试");
            var id = Guid.NewGuid().ToString("N");
            uploads.Add(id, new Upload(length, hash, now()));
            return id;
        }
    }
    public long Append(string id, int offset, string data)
    {
        lock (gate)
        {
            var upload = Get(id);
            if (data.Length is < 1 or > ChunkBytes * 4 / 3) throw new ArgumentException("上传分块过大或为空");
            byte[] bytes;
            try { bytes = Convert.FromBase64String(data.Replace('-', '+').Replace('_', '/').PadRight((data.Length + 3) / 4 * 4, '=')); }
            catch (FormatException) { throw new ArgumentException("上传分块编码无效"); }
            if (bytes.Length is < 1 or > ChunkBytes || offset != upload.Bytes.Length || (long)offset + bytes.Length > upload.Length)
                throw new ArgumentException("上传分块偏移或大小无效");
            upload.Bytes.Write(bytes);
            upload.Touched = now();
            return upload.Bytes.Length;
        }
    }
    public string Take(string id)
    {
        lock (gate)
        {
            var upload = Get(id);
            uploads.Remove(id);
            using (upload)
            {
                if (upload.Bytes.Length != upload.Length) throw new ArgumentException("插件上传不完整");
                var bytes = upload.Bytes.GetBuffer().AsSpan(0, upload.Length);
                if (!Convert.ToHexString(SHA256.HashData(bytes)).Equals(upload.Hash, StringComparison.OrdinalIgnoreCase))
                    throw new ArgumentException("上传 SHA-256 校验失败");
                return new UTF8Encoding(false, true).GetString(bytes);
            }
        }
    }
    public void Abort(string id)
    {
        lock (gate)
        {
            CheckActive();
            if (uploads.Remove(id, out var upload)) upload.Dispose();
        }
    }
    private Upload Get(string id)
    {
        CheckActive(); Expire();
        if (!uploads.TryGetValue(id, out var upload)) throw new FileNotFoundException("上传任务不存在或已过期，请重新安装");
        return upload;
    }
    private void CheckActive() { if (disposed) throw new ObjectDisposedException(nameof(PackageUploads)); }
    private void Expire()
    {
        foreach (var id in uploads.Where(p => now() - p.Value.Touched >= TimeSpan.FromMinutes(5)).Select(p => p.Key).ToArray())
        { uploads[id].Dispose(); uploads.Remove(id); }
    }
    public void Dispose()
    {
        lock (gate)
        {
            disposed = true; timer.Dispose();
            foreach (var upload in uploads.Values) upload.Dispose();
            uploads.Clear();
        }
    }
}
