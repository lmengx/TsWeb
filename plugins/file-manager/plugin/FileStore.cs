using System.Security.Cryptography;
using System.Text;

namespace TsWeb.FileManagement;

/// <summary>游戏程序目录内的文件操作。上传先暂存，完整接收后才替换目标。</summary>
public sealed class FileStore : IDisposable
{
    public const int MaxText = 5 * 1024 * 1024;
    public const int MaxFile = 200 * 1024 * 1024;
    public const int ChunkSize = 256 * 1024;
    private const string UploadPrefix = ".tsweb-upload-";
    private readonly string root;
    private readonly Dictionary<string, Upload> uploads = new();
    private readonly object gate = new();
    private readonly Timer cleanup;
    private bool disposed;
    private sealed record Upload(string Target, string Temp, long Total, string? Version)
    {
        public long Offset;
        public DateTime Touched = DateTime.UtcNow;
    }

    public FileStore(string directory)
    {
        root = Path.TrimEndingDirectorySeparator(Path.GetFullPath(directory));
        cleanup = new Timer(_ => Expire(), null, TimeSpan.FromMinutes(1), TimeSpan.FromMinutes(1));
    }

    internal string Resolve(string? relative, bool allowRoot = false)
    {
        relative ??= "";
        if (relative.Length == 0 && allowRoot) return root;
        var parts = relative.Replace('\\', '/').Split('/');
        if (relative.Length == 0 || Path.IsPathRooted(relative) || relative.Contains(':')
            || parts.Any(p => p is "" or "." or ".." || p.StartsWith(UploadPrefix, StringComparison.OrdinalIgnoreCase)
                || p.EndsWith('.') || p.EndsWith(' ') || p.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0))
            throw new ArgumentException("无效的相对路径");
        var target = Path.GetFullPath(Path.Combine(root, Path.Combine(parts)));
        var comparison = OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
        var prefix = Path.EndsInDirectorySeparator(root) ? root : root + Path.DirectorySeparatorChar;
        if (!target.StartsWith(prefix, comparison))
            throw new ArgumentException("路径超出文件管理目录");
        var current = root;
        foreach (var part in parts)
        {
            current = Path.Combine(current, part);
            // 直接读取属性，以便识别 File.Exists 无法识别的悬空链接。
            try
            {
                if ((File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0)
                    throw new ArgumentException("不允许访问符号链接或目录联接");
            }
            catch (FileNotFoundException) { }
            catch (DirectoryNotFoundException) { }
        }
        return target;
    }

    private static string? VersionOf(string file)
    {
        var info = new FileInfo(file);
        return info.Exists ? $"{info.Length}:{info.LastWriteTimeUtc.Ticks}" : null;
    }
    private static string? EntryVersion(string file) => Directory.Exists(file)
        ? $"dir:{Directory.GetLastWriteTimeUtc(file).Ticks}" : VersionOf(file);
    private static void CheckVersion(string file, string? expected)
    {
        if (VersionOf(file) != expected) throw new InvalidOperationException("文件已变化，请刷新后重试");
    }

    public object List(string? path)
    {
        var directory = Resolve(path, true);
        return new { entries = new DirectoryInfo(directory).EnumerateFileSystemInfos()
            .Where(f => (f.Attributes & FileAttributes.ReparsePoint) == 0
                && !f.Name.StartsWith(UploadPrefix, StringComparison.OrdinalIgnoreCase))
            .OrderByDescending(f => f is DirectoryInfo).ThenBy(f => f.Name, StringComparer.OrdinalIgnoreCase)
            .Select(f => new { name = f.Name, path = Path.GetRelativePath(root, f.FullName).Replace('\\', '/'),
                directory = f is DirectoryInfo, size = f is FileInfo info ? info.Length : 0,
                modified = f.LastWriteTimeUtc, version = EntryVersion(f.FullName) }).ToArray() };
    }

    public object Tree(string? path, int depth = 2)
    {
        var budget = 1000;
        object Visit(string directory, int level)
        {
            if (--budget < 0) throw new InvalidOperationException("目录过多，请进入子目录查看");
            return new { name = Path.GetFileName(directory), path = directory == root ? "" : Path.GetRelativePath(root, directory).Replace('\\', '/'),
                children = level <= 0 ? Array.Empty<object>() : new DirectoryInfo(directory).EnumerateDirectories()
                    .Where(d => (d.Attributes & FileAttributes.ReparsePoint) == 0)
                    .OrderBy(d => d.Name).Select(d => Visit(d.FullName, level - 1)).ToArray() };
        }
        return Visit(Resolve(path, true), Math.Clamp(depth, 0, 4));
    }

    public object Read(string path)
    {
        var file = Resolve(path);
        var version = VersionOf(file) ?? throw new FileNotFoundException("文件不存在");
        using var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        if (stream.Length > MaxText) throw new ArgumentException("文本预览最大支持 5 MB");
        using var reader = new StreamReader(stream, new UTF8Encoding(false, true), true);
        var chars = new char[MaxText + 1];
        int count;
        try { count = reader.ReadBlock(chars, 0, chars.Length); }
        catch (DecoderFallbackException) { throw new ArgumentException("此文件不是 UTF-8 文本，请下载后使用本地程序打开"); }
        if (count > MaxText) throw new ArgumentException("文本预览最大支持 5 MB");
        CheckVersion(file, version);
        var content = new string(chars, 0, count);
        if (content.Contains('\0')) throw new ArgumentException("二进制文件请使用下载");
        return new { content, version };
    }

    public object Write(string path, string content, string version)
    {
        var bytes = Encoding.UTF8.GetBytes(content);
        if (bytes.Length > MaxText) throw new ArgumentException("文本保存最大支持 5 MB");
        var session = Begin(path, bytes.Length, true, version);
        try
        {
            for (var offset = 0; offset < bytes.Length; offset += ChunkSize)
                Append(session, offset, Convert.ToBase64String(bytes, offset, Math.Min(ChunkSize, bytes.Length - offset)));
            return Finish(session);
        }
        catch { Cancel(session); throw; }
    }

    public object Delete(string path, string version)
    {
        lock (gate)
        {
            var file = Resolve(path);
            if (Directory.Exists(file))
            {
                if (EntryVersion(file) != version) throw new InvalidOperationException("目录已变化，请刷新后重试");
                if (Directory.EnumerateFileSystemEntries(file).Any()) throw new ArgumentException("只能删除空目录，请先移走或删除其中的文件");
                Directory.Delete(file, false);
                return new { deleted = true };
            }
            if (!File.Exists(file)) throw new FileNotFoundException("文件不存在");
            CheckVersion(file, version);
            File.Delete(file);
            return new { deleted = true };
        }
    }

    public object Create(string path, bool directory)
    {
        lock (gate)
        {
            var target = Resolve(path);
            if (File.Exists(target) || Directory.Exists(target)) throw new InvalidOperationException("同名文件或目录已存在");
            if (!Directory.Exists(Path.GetDirectoryName(target))) throw new DirectoryNotFoundException("上级目录不存在");
            if (directory) Directory.CreateDirectory(target);
            else using (new FileStream(target, FileMode.CreateNew, FileAccess.Write, FileShare.None)) { }
            return new { created = true, version = EntryVersion(target) };
        }
    }

    public object Relocate(string path, string destination, string version, bool copy)
    {
        lock (gate)
        {
            var source = Resolve(path);
            var target = Resolve(destination);
            if (EntryVersion(source) != version) throw new InvalidOperationException("文件已变化，请刷新后重试");
            if (File.Exists(target) || Directory.Exists(target)) throw new InvalidOperationException("目标已存在，请使用其他名称");
            if (!Directory.Exists(Path.GetDirectoryName(target))) throw new DirectoryNotFoundException("目标目录不存在");
            if (Directory.Exists(source))
            {
                if (copy) throw new ArgumentException("目录请逐个选择文件复制");
                if (target.StartsWith(source + Path.DirectorySeparatorChar, OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal))
                    throw new ArgumentException("不能将目录移入自身");
                Directory.Move(source, target);
            }
            else if (copy)
            {
                var temp = Path.Combine(Path.GetDirectoryName(target)!, UploadPrefix + Guid.NewGuid().ToString("N") + ".tmp");
                try
                {
                    File.Copy(source, temp, false);
                    CheckVersion(source, version);
                    File.Move(temp, target, false);
                }
                finally { if (File.Exists(temp)) File.Delete(temp); }
            }
            else File.Move(source, target, false);
            return new { saved = true, version = EntryVersion(target) };
        }
    }

    public object Download(string path, long offset, int length, string? version)
    {
        var file = Resolve(path);
        var current = VersionOf(file) ?? throw new FileNotFoundException("文件不存在");
        if (version != null) CheckVersion(file, version);
        using var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        if (stream.Length > MaxFile) throw new ArgumentException("下载最大支持 200 MB");
        if (offset < 0 || offset > stream.Length || length < 1 || length > ChunkSize)
            throw new ArgumentException("无效的下载分块");
        var total = stream.Length;
        stream.Position = offset;
        var bytes = new byte[(int)Math.Min(length, total - offset)];
        stream.ReadExactly(bytes);
        CheckVersion(file, current);
        return new { data = Convert.ToBase64String(bytes), offset, total, version = current,
            sha256 = Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant() };
    }

    public string Begin(string path, long total, bool overwrite, string? version)
    {
        lock (gate)
        {
            ObjectDisposedException.ThrowIf(disposed, this);
            if (total < 0 || total > MaxFile) throw new ArgumentException("上传最大支持 200 MB");
            if (uploads.Count >= 32) throw new InvalidOperationException("上传任务过多，请稍后重试");
            var target = Resolve(path);
            var existing = VersionOf(target);
            if (existing != null && !overwrite) throw new InvalidOperationException("文件已存在，请确认覆盖");
            if (overwrite) CheckVersion(target, version);
            if (uploads.Values.Any(u => u.Target == target)) throw new InvalidOperationException("该文件正在上传");
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            Resolve(path);
            var id = Guid.NewGuid().ToString("N");
            var temp = Path.Combine(Path.GetDirectoryName(target)!, UploadPrefix + id + ".tmp");
            using (new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None)) { }
            uploads.Add(id, new(target, temp, total, existing));
            return id;
        }
    }

    public object Append(string id, long offset, string data)
    {
        if (data.Length > (ChunkSize + 2) / 3 * 4) throw new ArgumentException("上传分块过大");
        var bytes = Convert.FromBase64String(data);
        lock (gate)
        {
            var upload = uploads.TryGetValue(id, out var value) ? value : throw new ArgumentException("上传会话不存在或已过期");
            if (offset != upload.Offset || bytes.Length > ChunkSize || offset + bytes.Length > upload.Total)
                throw new InvalidOperationException("上传顺序或大小不匹配");
            Resolve(Path.GetRelativePath(root, upload.Target));
            using var stream = new FileStream(upload.Temp, FileMode.Open, FileAccess.Write, FileShare.None);
            if (stream.Length != offset) throw new InvalidOperationException("暂存文件大小已变化");
            stream.Position = offset;
            stream.Write(bytes);
            upload.Offset += bytes.Length;
            upload.Touched = DateTime.UtcNow;
            return new { offset = upload.Offset };
        }
    }

    public object Finish(string id)
    {
        lock (gate)
        {
            var upload = uploads.TryGetValue(id, out var value) ? value : throw new ArgumentException("上传会话不存在或已过期");
            if (upload.Offset != upload.Total) throw new InvalidOperationException("上传尚未完成");
            Resolve(Path.GetRelativePath(root, upload.Target));
            CheckVersion(upload.Target, upload.Version);
            File.Move(upload.Temp, upload.Target, true);
            uploads.Remove(id);
            return new { saved = true, version = VersionOf(upload.Target) };
        }
    }

    public void Cancel(string id)
    {
        lock (gate)
            if (uploads.Remove(id, out var upload)) File.Delete(upload.Temp);
    }
    private void Expire()
    {
        lock (gate)
            foreach (var entry in uploads.Where(e => DateTime.UtcNow - e.Value.Touched > TimeSpan.FromMinutes(10)).ToArray())
                try { Cancel(entry.Key); } catch (IOException) { /* 下次清理继续处理。 */ }
    }
    public void Dispose()
    {
        cleanup.Dispose();
        lock (gate)
        {
            disposed = true;
            foreach (var id in uploads.Keys.ToArray()) Cancel(id);
        }
    }
}
