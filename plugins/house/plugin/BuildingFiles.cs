using System.Security.Cryptography;
using Newtonsoft.Json;
using Rests;
using TShockAPI;
namespace TsWebHouse;

internal static class BuildingFiles
{
    internal const int MaxBytes = 32 * 1024 * 1024;
    private static readonly string Root = Path.Combine(TShock.SavePath, "TSWeb", "Buildings");
    private sealed class Session(string file, long total, string hash) { public string File = file; public long Total = total; public string Hash = hash; public int Index; public long Length; public long Updated = Environment.TickCount64; public string Path = System.IO.Path.Combine(Root, ".uploads", Guid.NewGuid().ToString("N") + ".part"); }
    private static readonly Dictionary<string, Session> sessions = new();
    internal static bool Supported(string name) => name.EndsWith(".tsb", StringComparison.OrdinalIgnoreCase) || name.EndsWith(".trb", StringComparison.OrdinalIgnoreCase);
    internal static string Name(string value) { if (string.IsNullOrWhiteSpace(value) || value.Length > 180 || value != Path.GetFileName(value) || value.IndexOfAny("\\/:*?\"<>|".ToCharArray()) >= 0 || value.Any(char.IsControl) || !Supported(value)) throw new ArgumentException("建筑文件名无效"); return value; }
    internal static object Read(HouseRequest args)
    {
        var file = Path.Combine(Root, Name(args.Get("file") ?? ""));
        if (!File.Exists(file)) return new RestObject("404") { { "error", "建筑文件不存在" } };
        using var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (stream.Length > MaxBytes) throw new ArgumentException("建筑文件超过 32 MiB");
        if (!int.TryParse(args.Get("offset"), out var offset) || offset < 0 || offset >= stream.Length) throw new ArgumentException("文件偏移无效");
        var hash = Convert.ToHexString(SHA256.HashData(stream)).ToLowerInvariant(); stream.Position = offset;
        var buffer = new byte[Math.Min(128 * 1024, (int)stream.Length - offset)]; stream.ReadExactly(buffer);
        return new { status = "200", offset, total = (int)stream.Length, sha256 = hash, data = Convert.ToBase64String(buffer) };
    }
    internal static object Upload(HouseRequest a)
    {
        Sweep(); string file = Name(a.Get("file") ?? ""), id = a.Get("uploadId") ?? "", hash = a.Get("sha256") ?? "";
        if (!Guid.TryParse(id, out _) || !int.TryParse(a.Get("index"), out var index) || index < 0 || !long.TryParse(a.Get("total"), out var total) || total < 1 || total > MaxBytes || hash.Length != 64 || !hash.All(Uri.IsHexDigit)) throw new ArgumentException("上传会话参数无效");
        var encoded = (a.Get("data") ?? "").Replace('-', '+').Replace('_', '/');
        var data = Convert.FromBase64String(encoded.PadRight((encoded.Length + 3) / 4 * 4, '=')); if (data.Length < 1 || data.Length > 64 * 1024) throw new ArgumentException("上传分片无效");
        Directory.CreateDirectory(Path.Combine(Root, ".uploads"));
        if (!sessions.TryGetValue(id, out var s))
        {
            if (index != 0 || sessions.Count >= 8) return new RestObject("409") { { "error", "上传会话无效或并发过多，请重新上传" } };
            s = new(file, total, hash); sessions[id] = s;
        }
        if (s.File != file || s.Total != total || s.Hash != hash || s.Index != index || s.Length + data.Length > total) return new RestObject("409") { { "error", "上传分片顺序或声明不匹配" } };
        using (var f = new FileStream(s.Path, index == 0 ? FileMode.CreateNew : FileMode.Append, FileAccess.Write, FileShare.None)) { f.Write(data); f.Flush(true); }
        s.Index++; s.Length += data.Length; s.Updated = Environment.TickCount64;
        if (a.Get("final") == "1")
        {
            try
            {
                if (s.Length != total) throw new ArgumentException("上传长度不匹配");
                using (var f = File.OpenRead(s.Path)) if (!Convert.ToHexString(SHA256.HashData(f)).Equals(hash, StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("上传 SHA-256 不匹配");
                var doc = JsonConvert.DeserializeObject<TsbDocument>(File.ReadAllText(s.Path)) ?? throw new ArgumentException("建筑文件为空");
                if (HouseImporter.ValidateDocument(doc, out var error) == null) throw new ArgumentException(error);
                if (File.Exists(Path.Combine(Root, file))) return new RestObject("409") { { "error", "同名本地存档已存在" } };
                File.Move(s.Path, Path.Combine(Root, file)); return new { status = "200", success = true, committed = true, file };
            }
            finally { sessions.Remove(id); if (File.Exists(s.Path)) File.Delete(s.Path); }
        }
        return new { status = "200", success = true, committed = false, received = s.Length };
    }
    internal static void Sweep() { foreach (var key in sessions.Where(p => Environment.TickCount64 - p.Value.Updated > 300000).Select(p => p.Key).ToArray()) { try { File.Delete(sessions[key].Path); } catch { } sessions.Remove(key); } }
    internal static void Dispose() { foreach (var s in sessions.Values) try { File.Delete(s.Path); } catch { } sessions.Clear(); }
}
