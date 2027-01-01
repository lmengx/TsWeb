using System.Formats.Tar;
using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;

namespace TSWebInstaller;

public static class TShockUpdate
{
    public static readonly Version Target = new(6, 2, 1);
    private const string Release = "https://github.com/Pryaxis/TShock/releases/download/v6.2.1/";
    private const int MaxArchiveBytes = 64 * 1024 * 1024;
    private const int MaxExpandedBytes = 160 * 1024 * 1024;

    public static (string Name, string Digest) Asset(string platform) => (
        $"TShock-6.2.1-for-Terraria-1.4.5.8-{platform}-Release.zip",
        platform switch
        {
            "win-x64" => "5f57eda7f0bda8305b1fdc23b0ca5ffbce8b2cfaa63c3935fd94708c5a9ece40",
            "linux-x64" => "deb9189acbdbd2ee0f0a06fffe15358033859a4ba842b22f79a84bda68600105",
            "linux-arm64" => "bc97babbff40e4291757b000486a82f9bbc2a0bc1360ec2a4213a84b1b772b98",
            "linux-arm" => "3ff969b06d9e47f17fe909ed9d8c33d68277cf77c97cd26897ebfeb8c16018a3",
            _ => throw new PlatformNotSupportedException($"当前平台没有支持的 TShock 发行包：{platform}")
        });

    public static async Task<PreparedTShockUpdate> Prepare(LaunchPlan game, Action<string> progress, CancellationToken cancellation, Installation? installed = null)
    {
        var platform = (OperatingSystem.IsWindows() ? "win-" : OperatingSystem.IsLinux() ? "linux-" : "")
            + RuntimeInformation.ProcessArchitecture.ToString().ToLowerInvariant();
        var asset = Asset(platform);
        var executable = OperatingSystem.IsWindows() ? "TShock.Server.exe" : "TShock.Server";
        var root = Path.GetDirectoryName(game.Executable)!;
        if (!Path.GetFileName(game.Executable).Equals(executable, StringComparison.OrdinalIgnoreCase)
            || !File.Exists(Path.Combine(root, "bin", "OTAPI.dll"))
            || !File.Exists(Path.Combine(root, "ServerPlugins", "TShockAPI.dll")))
            throw new IOException("自动更新需要通过官方发行包的 TShock.Server 启动，并可写入发行包目录。");

        var directory = Path.Combine(root, ".tsweb-tshock-update-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(directory);
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(directory, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        try
        {
            // Updating TShock is also available before installing the panel.
            var node = await RuntimeInstaller.NodeForUpdate(installed, directory, progress, cancellation);
            var archive = Path.Combine(directory, asset.Name);
            progress($"下载官方发行包 {asset.Name}，游戏服继续运行……");
            using var client = new HttpClient { Timeout = Timeout.InfiniteTimeSpan };
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
            deadline.CancelAfter(TimeSpan.FromMinutes(5));
            using (var response = await client.GetAsync(Release + asset.Name, HttpCompletionOption.ResponseHeadersRead, deadline.Token))
            {
                response.EnsureSuccessStatusCode();
                await using var input = await response.Content.ReadAsStreamAsync(deadline.Token);
                await using var output = new FileStream(archive, FileMode.CreateNew, FileAccess.Write, FileShare.None);
                var buffer = new byte[64 * 1024];
                int total = 0, read;
                while ((read = await input.ReadAsync(buffer, deadline.Token)) > 0)
                {
                    if ((total += read) > MaxArchiveBytes) throw new InvalidDataException("TShock 发行包过大。");
                    await output.WriteAsync(buffer.AsMemory(0, read), deadline.Token);
                }
            }

            var payload = Path.Combine(directory, "payload");
            progress("校验 SHA-256 并解包……");
            using (var input = File.OpenRead(archive))
            {
                if (!Convert.ToHexString(await SHA256.HashDataAsync(input, cancellation)).Equals(asset.Digest, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("TShock 发行包 SHA-256 校验失败。");
                input.Position = 0;
                Extract(input, payload, platform);
            }
            File.Delete(archive);
            cancellation.ThrowIfCancellationRequested();
            var script = WriteScript(directory, "update-tshock.mjs");
            if (OperatingSystem.IsWindows()) WriteScript(directory, "restart-windows.mjs");
            var planFile = Path.Combine(directory, "update-plan.json");
            InstallerFiles.WritePrivate(planFile, JsonSerializer.Serialize(new { game, root, platform }, InstallerFiles.Json));
            await ManagedPanel.Run(node, game.Directory, [script, planFile, "--check"], "", TimeSpan.FromSeconds(30), cancellation);
            return new(directory, node, new LaunchPlan(node, [script, planFile], game.Directory, game.Pid));
        }
        catch
        {
            Directory.Delete(directory, recursive: true);
            throw;
        }
    }

    private static string WriteScript(string directory, string name)
    {
        using var stream = new StreamReader(InstallerFiles.Resource(name));
        var path = Path.Combine(directory, name);
        InstallerFiles.WritePrivate(path, stream.ReadToEnd());
        return path;
    }

    public static void Extract(Stream input, string payload, string platform)
    {
        using var zip = new ZipArchive(input, ZipArchiveMode.Read, leaveOpen: true);
        long total = 0;
        int count = 0;
        void Save(string name, long length, Stream content)
        {
            if (++count > 2000 || length < 0 || (total += length) > MaxExpandedBytes)
                throw new InvalidDataException("TShock 发行包解压大小超出上限。");
            var parts = name.Split('/');
            var file = parts[^1];
            if (!parts.All(part => part.Length > 0 && part is not ("." or "..") &&
                part.All(character => char.IsAsciiLetterOrDigit(character) || character is '.' or '_' or '-')))
                throw new InvalidDataException($"TShock 发行包路径无效：{name}");
            bool allowed = parts.Length == 1 && file is "GeoIP.dat" or "TShock.Server" or "TShock.Server.exe" or "TShock.Installer" or "TShock.Installer.exe"
                || parts.Length == 2 && (parts[0] == "bin" || parts[0] == "ServerPlugins" && file.StartsWith("TShockAPI.", StringComparison.Ordinal))
                || parts.Length == 3 && parts[0] == "i18n" && file == "TShockAPI.mo";
            if (!allowed) throw new InvalidDataException($"发行包包含预期范围外的文件：{name}");
            var path = Path.Combine(payload, Path.Combine(parts));
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            using var output = new FileStream(path, FileMode.CreateNew);
            content.CopyTo(output);
            if (output.Length != length) throw new InvalidDataException($"发行包文件长度不符：{name}");
        }

        if (platform.StartsWith("linux-", StringComparison.Ordinal))
        {
            var wrapper = zip.Entries.Single();
            if (wrapper.FullName != $"TShock-Beta-{platform}-Release.tar" || wrapper.Length > MaxExpandedBytes)
                throw new InvalidDataException("Linux 发行包缺少预期的 TAR 文件。");
            using var stream = wrapper.Open();
            using var tar = new TarReader(stream);
            while (tar.GetNextEntry() is { } entry)
            {
                if (entry.EntryType == TarEntryType.Directory) continue;
                if (entry.EntryType is not (TarEntryType.RegularFile or TarEntryType.V7RegularFile) || entry.DataStream == null)
                    throw new InvalidDataException("TShock TAR 包含链接或特殊文件。");
                Save(entry.Name, entry.Length, entry.DataStream);
            }
        }
        else
        {
            foreach (var entry in zip.Entries.Where(entry => entry.Name.Length > 0))
            {
                if (((entry.ExternalAttributes >> 16) & 0xf000) == 0xa000)
                    throw new InvalidDataException("TShock ZIP 包含符号链接。");
                using var stream = entry.Open();
                Save(entry.FullName, entry.Length, stream);
            }
        }

        var executable = platform.StartsWith("win-", StringComparison.Ordinal) ? "TShock.Server.exe" : "TShock.Server";
        foreach (var required in new[] { executable, "ServerPlugins/TShockAPI.dll", "bin/OTAPI.dll", "bin/TerrariaServer.dll" })
            if (!File.Exists(Path.Combine(payload, required))) throw new InvalidDataException($"发行包缺少 {required}。");
    }
}

public sealed record PreparedTShockUpdate(string Directory, string Node, LaunchPlan Relaunch)
{
    public string CommitFile => Path.Combine(Directory, "committed");
    public void Commit() => InstallerFiles.WritePrivate(CommitFile, "");
}
