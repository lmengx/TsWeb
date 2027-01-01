global using System.Text;
global using System.Text.Json;
global using System.Text.Json.Nodes;
global using System.Security.Cryptography;
global using System.Text.RegularExpressions;
global using static TSWeb.Automation.Files;
global using J = System.Text.Json.Nodes.JsonObject;
namespace TSWeb.Automation;

internal static class Files
{
    internal const string Marker = ".tsweb-maintenance";
    internal const string Gate = "TSWebMaintenance.dll";
    internal const long Margin = 16 * 1024 * 1024;
    internal static readonly StringComparison Case = OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
    internal static void Require(bool ok, string message) { if (!ok) throw new InvalidOperationException(message); }
    internal static string Key() => Guid.NewGuid().ToString("N");
    internal static string Str(this JsonNode? node, string field, string fallback = "") => node?[field]?.ToString() ?? fallback;
    internal static bool Flag(this JsonNode? node, string field) => (bool?)node?[field] == true;
    internal static long Num(this JsonNode? node, string field, long fallback = 0) => long.TryParse(node.Str(field), out var n) ? n : fallback;
    internal static J Obj(object data) => JsonSerializer.SerializeToNode(data)!.AsObject();
    internal static J Copy(this JsonNode node) => node.DeepClone().AsObject();
    internal static J Read(string path)
    {
        using var f = File.Open(Plain(path), FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        return JsonNode.Parse(f)!.AsObject();
    }
    internal static void Write(string path, object data) => Replace(path, JsonSerializer.SerializeToUtf8Bytes(data));
    internal static void Replace(string path, byte[] bytes)
    {
        Plain(path);
        var tmp = path + "." + Key() + ".tmp";
        try
        {
            using (var stream = new FileStream(tmp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                stream.Write(bytes);
                stream.Flush(true);
            }
            File.Move(tmp, path, true);
        }
        finally { File.Delete(tmp); }
    }
    internal static string Id(string id)
    {
        Require(Guid.TryParseExact(id, "D", out _), "执行单编号无效");
        return id.ToLowerInvariant();
    }
    internal static string Sha(string path)
    {
        using var f = File.OpenRead(Plain(path));
        return Convert.ToHexStringLower(SHA256.HashData(f));
    }
    internal static string Hash(string value) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(value)));
    internal static string Full(string path) => Path.TrimEndingDirectorySeparator(Path.GetFullPath(path));
    internal static string Plain(string path)
    {
        var p = Full(path);
        for (string? part = p; part != null; part = Path.GetDirectoryName(part))
        {
            try { Require(!File.GetAttributes(part).HasFlag(FileAttributes.ReparsePoint), "路径不能包含链接或目录联接"); }
            catch (FileNotFoundException) { }
            catch (DirectoryNotFoundException) { }
        }
        return p;
    }
    internal static bool Under(string root, string file) => Path.EndsInDirectorySeparator(root) ?
        file.StartsWith(root, Case) : file.StartsWith(root + Path.DirectorySeparatorChar, Case);
    internal static bool Overlap(string a, string b) => a.Equals(b, Case) || Under(a, b) || Under(b, a);
    internal static string Inside(string root, string name)
    {
        Require(!string.IsNullOrWhiteSpace(name), "路径为空");
        var path = Plain(Path.Combine(root, name));
        Require(Under(root, path) && !path[Path.GetPathRoot(path)!.Length..].Contains(':'), "文件不在当前游戏目录内");
        return path;
    }
    internal static string Relative(string root, string name) => Path.GetRelativePath(root, Inside(root, name)).Replace('\\', '/');
    internal static string Home => Plain(Environment.GetEnvironmentVariable("TSWEB_AUTOMATION_HOME") ??
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "TSWeb", "automation"));
    internal static string State(string server)
    {
        Require(Regex.IsMatch(server, @"\A[a-zA-Z0-9_.-]{1,128}\z"), "服务器标识无效");
        var dir = Plain(Path.Combine(Home, "v2", Hash(server)));
        if (OperatingSystem.IsWindows()) Directory.CreateDirectory(dir);
        else Directory.CreateDirectory(dir, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        return dir;
    }
    internal static string Artifact(string state, string hash)
    {
        Require(Regex.IsMatch(hash, @"\A[a-f0-9]{64}\z"), "地图摘要无效");
        return Inside(state, hash + ".wld");
    }
    internal static J World(string path)
    {
        using var r = new BinaryReader(File.OpenRead(Plain(path)), new UTF8Encoding(false, true));
        var f = r.BaseStream;
        Require(f.Length >= 34 && f.Length <= 268435456, "世界文件长度无效");
        var version = r.ReadInt32();
        Require(version > 0 && r.ReadBytes(8).SequenceEqual("relogic\x02"u8.ToArray()), "请选择有效的 Terraria 世界");
        f.Position = 24;
        int n = r.ReadInt16();
        Require(n is > 1 and <= 64, "世界分段无效");
        int min = 26 + 4 * n, first = 0;
        for (int i = 0; i < n; i++)
        {
            int off = r.ReadInt32(); Require(off >= min && off < f.Length, "世界文件截断");
            if (i == 0) first = off;
            min = off;
        }
        string Name()
        {
            int len = r.Read7BitEncodedInt(); Require(len is > 0 and <= 2048, "世界名无效");
            return new UTF8Encoding(false, true).GetString(r.ReadBytes(len));
        }
        f.Position = first;
        var worldName = Name();
        f.Position = min;
        Require(r.ReadByte() == 1 && Name() == worldName, "世界尾部校验失败");
        int worldId = r.ReadInt32();
        Require(f.Position == f.Length && worldId != 0, "无效的世界标识或文件长度");
        return Obj(new { worldId, worldName, version });
    }
    internal static IEnumerable<string> Tree(string root)
    {
        foreach (var file in Directory.EnumerateFileSystemEntries(Plain(root)))
        {
            var attr = File.GetAttributes(file);
            Require((attr & (FileAttributes.ReparsePoint | FileAttributes.Device)) == 0, "存档中有链接或特殊文件");
            if (attr.HasFlag(FileAttributes.Directory))
            {
                foreach (var name in Tree(file)) yield return name;
            }
            else yield return file;
        }
    }
    internal static long Size(string root) => Tree(root).Sum(f => new FileInfo(f).Length);
    internal static DriveInfo Disk(string path) => DriveInfo.GetDrives().Where(d => d.IsReady && Under(d.Name, path)).MaxBy(d => d.Name.Length)
        ?? throw new IOException("磁盘不可用");
    internal static void Replicate(string source, string target)
    {
        Directory.CreateDirectory(target);
        foreach (var path in Directory.EnumerateFileSystemEntries(Plain(source)))
        {
            var dest = Path.Combine(target, Path.GetFileName(path));
            if (Directory.Exists(Plain(path))) Replicate(path, dest);
            else File.Copy(path, dest);
        }
    }
    internal static bool Idle(J op) => op.Str("phase", "idle") is "idle" or "open" or "restored" or "cancelled";
    internal static string Journal(string state) => Path.Combine(state, "operation.json");
    internal static J Operation(string state) => File.Exists(Journal(state)) ? Read(Journal(state)) : new J();
    internal static void Phase(string state, J op, string phase)
    {
        op["phase"] = phase;
        Write(Journal(state), op);
    }
}
