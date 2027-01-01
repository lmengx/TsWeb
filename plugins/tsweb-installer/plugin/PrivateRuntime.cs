using System.Formats.Tar;
using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;

namespace TSWebInstaller;

internal sealed record NativeComponent(string Name, string Url, long Size, string Sha256);
internal sealed record EnginePackage(string Rid, string File, long Size, string Sha256,
    string NodeUrl, long NodeSize, string NodeSha256, string NodePath, string NodeBinarySha256, NativeComponent[] Native);
internal sealed record EngineCatalog(string Version, string LockSha256, string CommonSha256, EnginePackage[] Packages);

internal static class PrivateRuntime
{
    internal const string Release = "https://cdn.plugin.tlry.me/releases/runtime/";
    internal static readonly EngineCatalog Catalog = ReadCatalog();
    private static EngineCatalog ReadCatalog()
    {
        using var resource = InstallerFiles.Resource("engines.json");
        return JsonSerializer.Deserialize<EngineCatalog>(resource, InstallerFiles.Json)
            ?? throw new InvalidDataException("运行环境清单为空。");
    }

    internal static string Node(string root) => Path.Combine(root, "runtime", OperatingSystem.IsWindows() ? "node.exe" : "node");
    internal static EnginePackage Select(string rid) => Catalog.Packages.SingleOrDefault(p => p.Rid == rid)
        ?? throw new PlatformNotSupportedException($"不支持 {rid}。请选择 Windows x64 或 Linux glibc x64 / ARM64，或在其他电脑上使用独立面板 EXE。");
    internal static EnginePackage Current()
    {
        string platform = OperatingSystem.IsWindows() ? "win" : OperatingSystem.IsLinux() ?
            (RuntimeInformation.RuntimeIdentifier.Contains("musl") || File.Exists("/etc/alpine-release") ? "linux-musl" : "linux")
            : "unsupported";
        return Select(platform + "-" + RuntimeInformation.ProcessArchitecture.ToString().ToLowerInvariant());
    }

    internal static void CheckLock(string root)
    {
        using var input = File.OpenRead(Path.Combine(root, "package-lock.json"));
        if (!Convert.ToHexString(SHA256.HashData(input)).Equals(Catalog.LockSha256, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("面板依赖版本与此安装器不匹配。请使用与面板配套的安装器，原有数据已保留。");
    }

    internal static async Task<bool> ValidNode(string file, EnginePackage pkg, CancellationToken token)
    {
        if (!File.Exists(file)) return false;
        await using var input = File.OpenRead(file);
        return Convert.ToHexString(await SHA256.HashDataAsync(input, token))
            .Equals(pkg.NodeBinarySha256, StringComparison.OrdinalIgnoreCase);
    }

    internal static async Task Prepare(string stage, EnginePackage pkg, Action<string> progress,
        CancellationToken token, bool nodeOnly = false)
    {
        var directory = Path.GetFullPath("tsweb-runtime");
        var offline = Path.Combine(directory, pkg.File);
        var cache = Path.Combine(directory, ".cache");
        string? archive = null;
        if (File.Exists(offline))
        {
            progress("校验本地离线运行包 " + pkg.File);
            archive = offline;
        }
        else
        {
            try
            {
                progress($"准备 {pkg.Rid} 私有运行环境。离线包可放入 tsweb-runtime/{pkg.File}");
                if (!nodeOnly)
                {
                    try
                    {
                        archive = await RuntimeDownload.Get(cache, Release + pkg.File, pkg.Size, pkg.Sha256, progress, token);
                    }
                    catch (Exception e) when (e is HttpRequestException or IOException or InvalidDataException)
                    {
                        progress("完整运行包不可用，切换到官方组件源。");
                    }
                }
                if (archive == null) await FromComponents(stage, cache, pkg, progress, token, nodeOnly);
            }
            catch (Exception e) when (e is HttpRequestException or IOException or InvalidDataException)
            {
                throw new IOException($"准备运行环境失败（{e.Message}）。可在官网「启动排查 → 离线安装」下载 {pkg.Rid} 运行包，原样上传至 {offline} 后重试。", e);
            }
        }
        token.ThrowIfCancellationRequested();
        if (archive != null)
        {
            progress("解压已校验的运行包…");
            using var input = File.OpenRead(archive);
            if (input.Length != pkg.Size || !Convert.ToHexString(await SHA256.HashDataAsync(input, token))
                .Equals(pkg.Sha256, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException(archive == offline
                    ? "离线运行包校验失败，请重新上传或移除 " + offline + " 后重试。"
                    : "缓存运行包校验失败，请重试。");
            input.Position = 0;
            InstallerFiles.ExtractTar(input, stage, cancellation: token);
        }
        var node = Node(stage);
        if (!await ValidNode(node, pkg, token)) throw new InvalidDataException("Node 主程序校验失败。");
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(node, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        await Verify(stage, pkg, nodeOnly, token);
        if (!nodeOnly) await WriteInventory(stage, token);
        progress($"运行环境就绪 · Node.js {Catalog.Version} · {pkg.Rid}");
    }

    private static async Task FromComponents(string stage, string cache, EnginePackage pkg,
        Action<string> progress, CancellationToken token, bool nodeOnly)
    {
        // Fallback is fully pinned too. No package manager, dependency resolution or install hooks.
        if (!nodeOnly)
        {
            using var common = InstallerFiles.Resource("common.tgz");
            if (!Convert.ToHexString(await SHA256.HashDataAsync(common, token)).Equals(Catalog.CommonSha256, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("内嵌运行组件校验失败。");
            common.Position = 0;
            InstallerFiles.ExtractTar(common, stage, cancellation: token);
        }
        Directory.CreateDirectory(Path.Combine(stage, "runtime"));
        var file = await RuntimeDownload.Get(cache, pkg.NodeUrl, pkg.NodeSize, pkg.NodeSha256, progress, token);
        if (string.IsNullOrEmpty(pkg.NodePath)) File.Copy(file, Node(stage));
        else
        {
            using var input = File.OpenRead(file);
            using var gzip = new GZipStream(input, CompressionMode.Decompress);
            using var tar = new TarReader(gzip);
            while (tar.GetNextEntry() is { } entry)
            {
                token.ThrowIfCancellationRequested();
                if (entry.Name != pkg.NodePath) continue;
                if (entry.EntryType is not (TarEntryType.RegularFile or TarEntryType.V7RegularFile) ||
                    entry.Length > 200L * 1024 * 1024 || entry.DataStream == null)
                    throw new InvalidDataException("Node 归档内容无效。");
                await using var output = new FileStream(Node(stage), FileMode.CreateNew, FileAccess.Write);
                await entry.DataStream.CopyToAsync(output, token);
                break;
            }
        }
        if (nodeOnly) return;
        foreach (var component in pkg.Native)
        {
            var native = await RuntimeDownload.Get(cache, component.Url, component.Size, component.Sha256, progress, token);
            using var input = File.OpenRead(native);
            if (!Convert.ToHexString(await SHA256.HashDataAsync(input, token))
                .Equals(component.Sha256, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("本机组件校验失败。");
            input.Position = 0;
            InstallerFiles.ExtractTar(input, Path.Combine(stage, "node_modules", component.Name), "package/", token);
        }
    }

    internal static async Task Verify(string root, EnginePackage pkg, bool nodeOnly, CancellationToken token)
    {
        const string deps = "for(const m of Object.keys(require('./package.json').dependencies))require.resolve(m);" +
            "require('sharp')({create:{width:1,height:1,channels:3,background:'black'}}).png().toBuffer().catch(()=>process.exit(2));";
        try
        {
            var probe = "console.log(process.versions.node+' '+(process.platform==='win32'?'win':process.platform)+'-'+process.arch);";
            var result = await ManagedPanel.Run(Node(root), root, ["-e", probe + (nodeOnly ? "" : deps)],
                "", TimeSpan.FromSeconds(30), token);
            if (result.Trim() != Catalog.Version + " " + pkg.Rid)
                throw new InvalidDataException("Node 版本或系统架构不匹配。");
        }
        catch (System.ComponentModel.Win32Exception e)
        {
            throw new IOException("私有运行环境无法执行，请检查托管平台是否允许子进程，以及系统架构和 Linux glibc 是否兼容。", e);
        }
    }

    // Compare the installed tree on explicit maintenance, never on each game tick.
    private static async Task WriteInventory(string root, CancellationToken token)
    {
        var inventory = new Dictionary<string, string>();
        foreach (var file in Directory.EnumerateFiles(Path.Combine(root, "node_modules"), "*", SearchOption.AllDirectories))
        {
            await using var input = File.OpenRead(file);
            inventory[Path.GetRelativePath(root, file)] = Convert.ToHexString(await SHA256.HashDataAsync(input, token));
        }
        InstallerFiles.WritePrivate(Path.Combine(root, "runtime", "files.json"), JsonSerializer.Serialize(inventory));
    }

    internal static async Task<bool> Intact(string root, EnginePackage pkg, CancellationToken token)
    {
        try
        {
            var node = Node(root);
            if (new FileInfo(node).LinkTarget != null || !await ValidNode(node, pkg, token)) return false;
            if (!OperatingSystem.IsWindows() && !File.GetUnixFileMode(node).HasFlag(UnixFileMode.UserExecute))
                File.SetUnixFileMode(node, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
            var json = File.ReadAllText(Path.Combine(root, "runtime", "files.json"));
            var files = JsonSerializer.Deserialize<Dictionary<string, string>>(json);
            if (files == null || files.Count == 0) return false;
            var modules = Path.Combine(root, "node_modules") + Path.DirectorySeparatorChar;
            foreach (var (name, digest) in files)
            {
                var file = Path.GetFullPath(Path.Combine(root, name));
                if (!file.StartsWith(modules, StringComparison.Ordinal) || !File.Exists(file)) return false;
                await using var input = File.OpenRead(file);
                if (Convert.ToHexString(await SHA256.HashDataAsync(input, token)) != digest) return false;
            }
            await Verify(root, pkg, false, token);
            return true;
        }
        catch (Exception e) when (e is IOException or ArgumentException or JsonException or InvalidDataException or System.ComponentModel.Win32Exception) { return false; }
    }
}
