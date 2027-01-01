using System.Formats.Tar;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace TSWebInstaller;

public sealed record Installation(string Root, string Node, int PanelPort, int RestPort, string RestToken, string ServerId)
{
    // Zero also preserves the behavior of installation records from 1.0.0.
    public int HttpPort { get; init; }
    public string? RuntimeVersion { get; init; }
    public string? RuntimeDigest { get; init; }
    public string? ActivationBackup { get; init; }
}

public static class InstallerFiles
{
    public static readonly JsonSerializerOptions Json = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase, WriteIndented = true };
    public static void WritePrivate(string file, string value)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(file))!);
        var temp = file + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            var options = new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write };
            if (!OperatingSystem.IsWindows()) options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
            using (var stream = new FileStream(temp, options)) { stream.Write(Encoding.UTF8.GetBytes(value)); stream.Flush(true); }
            File.Move(temp, file, true);
        }
        finally { if (File.Exists(temp)) File.Delete(temp); }
    }
    public static string Password() => Convert.ToBase64String(RandomNumberGenerator.GetBytes(24)).Replace('+', '-').Replace('/', '_');
    public static Stream Resource(string name) => typeof(InstallerFiles).Assembly.GetManifestResourceStream("TSWebInstaller." + name) ?? throw new FileNotFoundException("DLL 内嵌文件缺失: " + name);
    public static void ExtractPayload(string directory, CancellationToken cancellation = default)
    {
        using var manifestStream = Resource("manifest.json");
        var manifest = JsonNode.Parse(manifestStream)!;
        using var payload = Resource("runtime.tgz");
        var expected = manifest["sha256"]!.GetValue<string>();
        var actual = Convert.ToHexString(SHA256.HashData(payload)).ToLowerInvariant();
        if (actual != expected) throw new InvalidDataException("内嵌 TSWeb 程序包校验失败");
        payload.Position = 0;
        ExtractTar(payload, directory, cancellation: cancellation);
        foreach (var name in new[] { "account-tool.mjs", "run-panel.mjs", "restart-windows.mjs" })
        {
            using var source = Resource(name); using var reader = new StreamReader(source);
            WritePrivate(Path.Combine(directory, name), reader.ReadToEnd());
        }
    }
    public static void ExtractTar(Stream payload, string directory, string? removePrefix = null, CancellationToken cancellation = default)
    {
        var root = Path.GetFullPath(directory) + Path.DirectorySeparatorChar;
        Directory.CreateDirectory(directory);
        using var gzip = new GZipStream(payload, CompressionMode.Decompress, leaveOpen: true);
        using var tar = new TarReader(gzip);
        long total = 0; int count = 0;
        while (tar.GetNextEntry() is { } entry)
        {
            cancellation.ThrowIfCancellationRequested();
            if (++count > 30000 || (total += entry.Length) > 256L * 1024 * 1024) throw new InvalidDataException("程序包过大");
            var name = entry.Name.Replace('\\', '/');
            if (removePrefix != null)
            {
                if (!name.StartsWith(removePrefix, StringComparison.Ordinal))
                    throw new InvalidDataException("运行组件目录无效。");
                name = name[removePrefix.Length..];
                if (name.Length == 0 && entry.EntryType == TarEntryType.Directory) continue;
            }
            if (Path.IsPathRooted(name) || name.Split('/').Any(p => p is ".." || p.Contains(':'))) throw new InvalidDataException("程序包路径无效");
            var target = Path.GetFullPath(Path.Combine(directory, name));
            if (!target.StartsWith(root, OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal)) throw new InvalidDataException("程序包越界");
            if (entry.EntryType == TarEntryType.Directory) Directory.CreateDirectory(target);
            else if (entry.EntryType is TarEntryType.RegularFile or TarEntryType.V7RegularFile)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                using var output = new FileStream(target, FileMode.CreateNew, FileAccess.Write);
                entry.DataStream?.CopyTo(output);
            }
            else throw new InvalidDataException("程序包包含不支持的链接或特殊文件");
        }
    }
    public static string PatchRest(string text, int port, string token)
    {
        var json = JsonNode.Parse(text.TrimStart('\uFEFF')) as JsonObject ?? throw new InvalidDataException("TShock 配置格式无效");
        var settings = json["Settings"] as JsonObject ?? json;
        settings["RestApiEnabled"] = true; settings["RestApiPort"] = port;
        var tokens = settings["ApplicationRestTokens"] as JsonObject ?? new JsonObject();
        tokens[token] = new JsonObject { ["Username"] = "TSWebInstaller", ["UserGroupName"] = "superadmin" };
        settings["ApplicationRestTokens"] = tokens;
        return json.ToJsonString(Json);
    }
}
