using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace TsWebHost;

// The disk transaction has no dependency on Terraria. Validate the entire release before
// stopping any plugin; retain a recovery journal until activation and manifest commit succeed.
public sealed class PluginReleaseStore(string dllRoot, string dataRoot)
{
    public sealed record Blob(string FileName, byte[] Bytes, string Sha256);
    private sealed class Journal
    {
        public string Name { get; set; } = "";
        public List<string> OldFiles { get; set; } = new();
        public List<string> NewFiles { get; set; } = new();
        public string? OldManifest { get; set; }
    }

    public static string Hash(IEnumerable<(string Name, string Sha256)> files) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(string.Concat(files
            .Select(f => $"{f.Name}:{f.Sha256}\n").OrderBy(row => row, StringComparer.Ordinal))))).ToLowerInvariant();

    public static string FileHash(string file) => Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(file))).ToLowerInvariant();

    public static void ValidateName(string name)
    {
        if (!Regex.IsMatch(name, "^[a-zA-Z0-9][a-zA-Z0-9._-]*$")) throw new InvalidDataException("插件名无效");
    }

    public static string SafeFile(string name)
    {
        if (string.IsNullOrEmpty(name) || name != Path.GetFileName(name) || name.IndexOfAny(['\\', '/', ':', '\r', '\n']) >= 0
            || !name.EndsWith(".dll", StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("DLL 文件名无效");
        return name;
    }

    private string Manifest(string name) => Path.Combine(dataRoot, name, "manifest.json");
    private string Transaction(string name) => Path.Combine(dataRoot, ".transactions", name);

    private List<string> Owned(string name)
    {
        if (!File.Exists(Manifest(name))) return new();
        using var doc = JsonDocument.Parse(File.ReadAllText(Manifest(name)));
        return doc.RootElement.GetProperty("Dlls").EnumerateArray().Select(f => SafeFile(f.GetString()!)).ToList();
    }

    public static void Validate(string expectedHash, IReadOnlyList<Blob> files)
    {
        if (files.Count == 0 || files.Count > 256) throw new InvalidDataException("DLL 清单为空或过大");
        var unique = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var file in files)
        {
            SafeFile(file.FileName);
            if (!unique.Add(file.FileName)) throw new InvalidDataException("DLL 文件名重复");
            var actual = Convert.ToHexString(SHA256.HashData(file.Bytes)).ToLowerInvariant();
            if (!Regex.IsMatch(file.Sha256, "^[a-f0-9]{64}$") || actual != file.Sha256) throw new InvalidDataException("DLL SHA-256 校验失败");
        }
        if (Hash(files.Select(f => (f.FileName, f.Sha256))) != expectedHash) throw new InvalidDataException("插件整体哈希校验失败");
    }

    public void Apply(string name, string expectedHash, IReadOnlyList<Blob> files, string manifest,
        Action stop, Action activate, Action restore)
    {
        ValidateName(name);
        Validate(expectedHash, files);
        var unique = files.Select(file => file.FileName).ToHashSet(StringComparer.OrdinalIgnoreCase);
        Directory.CreateDirectory(dataRoot);
        Directory.CreateDirectory(dllRoot);
        foreach (var dir in Directory.GetDirectories(dataRoot))
        {
            var other = Path.GetFileName(dir);
            if (other.StartsWith('.') || string.Equals(other, name, OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal) || !File.Exists(Manifest(other))) continue;
            if (Owned(other).Any(unique.Contains)) throw new InvalidDataException($"DLL 与插件 {other} 冲突");
        }
        var oldFiles = Owned(name);
        foreach (var file in files)
            if (File.Exists(Path.Combine(dllRoot, file.FileName)) && !oldFiles.Contains(file.FileName, StringComparer.OrdinalIgnoreCase))
                throw new InvalidDataException($"拒绝覆盖不属于本插件的 DLL: {file.FileName}");
        var tx = Transaction(name);
        if (Directory.Exists(tx)) RecoverOne(tx);
        Directory.CreateDirectory(Path.Combine(tx, "old"));
        Directory.CreateDirectory(Path.Combine(tx, "new"));
        foreach (var file in oldFiles)
            if (File.Exists(Path.Combine(dllRoot, file))) File.Copy(Path.Combine(dllRoot, file), Path.Combine(tx, "old", file));
        foreach (var file in files) File.WriteAllBytes(Path.Combine(tx, "new", file.FileName), file.Bytes);
        var journal = new Journal { Name = name, OldFiles = oldFiles, NewFiles = files.Select(f => f.FileName).ToList(),
            OldManifest = File.Exists(Manifest(name)) ? File.ReadAllText(Manifest(name)) : null };
        WriteAtomic(Path.Combine(tx, "journal.json"), JsonSerializer.Serialize(journal));
        bool stopping = false;
        try
        {
            stopping = true;
            stop();
            foreach (var file in files) File.Copy(Path.Combine(tx, "new", file.FileName), Path.Combine(dllRoot, file.FileName), true);
            foreach (var removed in oldFiles.Except(journal.NewFiles, StringComparer.OrdinalIgnoreCase)) File.Delete(Path.Combine(dllRoot, removed));
            activate();
            Directory.CreateDirectory(Path.GetDirectoryName(Manifest(name))!);
            WriteAtomic(Manifest(name), manifest);
            // The commit marker distinguishes completed installs from interrupted transactions.
            WriteAtomic(Path.Combine(tx, "committed"), expectedHash);
        }
        catch (Exception failure)
        {
            Exception? stopFailure = null;
            if (stopping) { try { stop(); } catch (Exception error) { stopFailure = error; } }
            RecoverOne(tx);
            if (stopFailure != null) throw new AggregateException("更新失败且新版清理失败，旧文件已恢复", failure, stopFailure);
            if (stopping) {
                try { restore(); }
                catch (Exception restoreFailure) { throw new AggregateException("新版加载失败，旧版恢复也失败", failure, restoreFailure); }
            }
            throw;
        }
        // Cleanup failure cannot turn an already committed release into a failed install.
        try { Directory.Delete(tx, true); } catch { }
    }

    public void Recover()
    {
        var ownership = Path.Combine(dataRoot, ".ownership.json");
        if (File.Exists(ownership))
        {
            var previous = JsonSerializer.Deserialize<Dictionary<string, string?>>(File.ReadAllText(ownership))!;
            foreach (var (name, content) in previous)
            {
                ValidateName(name);
                if (content == null) { if (File.Exists(Manifest(name))) File.Delete(Manifest(name)); }
                else { Directory.CreateDirectory(Path.GetDirectoryName(Manifest(name))!); WriteAtomic(Manifest(name), content); }
            }
            File.Delete(ownership);
        }
        var root = Path.Combine(dataRoot, ".transactions");
        if (!Directory.Exists(root)) return;
        foreach (var directory in Directory.GetDirectories(root)) RecoverOne(directory);
    }

    // Ownership migration never changes DLL bytes or invokes plugin lifecycle methods.
    // A crash before the journal is removed restores the complete previous manifest set.
    public void RewriteManifests(IReadOnlyDictionary<string, string> manifests)
    {
        foreach (var name in manifests.Keys) ValidateName(name);
        var previous = manifests.Keys.ToDictionary(name => name,
            name => File.Exists(Manifest(name)) ? File.ReadAllText(Manifest(name)) : null);
        var journal = Path.Combine(dataRoot, ".ownership.json");
        WriteAtomic(journal, JsonSerializer.Serialize(previous));
        try
        {
            foreach (var (name, content) in manifests)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(Manifest(name))!);
                WriteAtomic(Manifest(name), content);
            }
            File.Delete(journal);
        }
        catch { Recover(); throw; }
    }

    private void RecoverOne(string tx)
    {
        var journalFile = Path.Combine(tx, "journal.json");
        if (File.Exists(journalFile) && !File.Exists(Path.Combine(tx, "committed")))
        {
            var journal = JsonSerializer.Deserialize<Journal>(File.ReadAllText(journalFile))!;
            ValidateName(journal.Name);
            foreach (var file in journal.NewFiles) File.Delete(Path.Combine(dllRoot, SafeFile(file)));
            foreach (var file in journal.OldFiles)
            {
                var backup = Path.Combine(tx, "old", SafeFile(file));
                if (File.Exists(backup)) File.Copy(backup, Path.Combine(dllRoot, file), true);
            }
            if (journal.OldManifest == null) { if (File.Exists(Manifest(journal.Name))) File.Delete(Manifest(journal.Name)); }
            else WriteAtomic(Manifest(journal.Name), journal.OldManifest);
        }
        Directory.Delete(tx, true);
    }

    private static void WriteAtomic(string file, string content)
    {
        File.WriteAllText(file + ".tmp", content);
        File.Move(file + ".tmp", file, true);
    }
}
