using System.Reflection;
using System.Text.Json;
using TrafficForward;

namespace TSWebInstaller;

public static class Activation
{
    // Files are backed up before changing any live setting. A failed activation restores all files.
    public static Installation Apply(PreparedInstallation prepared, string configPath, string receiverPath, string routerPath, string statePath)
    {
        if (Directory.Exists(prepared.State.Root)) throw new IOException("目标安装目录已存在，未覆盖");
        if (!File.Exists(configPath)) throw new FileNotFoundException("找不到 TShock config.json", configPath);
        var nextConfig = InstallerFiles.PatchRest(File.ReadAllText(configPath), prepared.State.RestPort, prepared.State.RestToken);
        var router = new RouterStore(routerPath);
        var previous = router.Current;
        var nextRouter = prepared.State.HttpPort == 0
            ? previous with { Config = previous.Config with { Enabled = true, HttpEnabled = true, HttpPort = prepared.State.PanelPort } }
            : previous;
        nextRouter.Config.Validate();
        var bundled = Path.Combine(prepared.Stage, "resources", "TsWebHost.dll");
        var bundledVersion = AssemblyName.GetAssemblyName(bundled);
        if (bundledVersion.Name != "TsWebHost") throw new InvalidDataException("接收端 DLL 标识错误");
        bool replaceReceiver = !File.Exists(receiverPath);
        if (!replaceReceiver)
        {
            var current = AssemblyName.GetAssemblyName(receiverPath);
            if (current.Name != "TsWebHost") throw new InvalidDataException("现有 TsWebHost.dll 不是预期接收端，未覆盖");
            replaceReceiver = current.Version < bundledVersion.Version;
        }
        var backup = Path.Combine(Path.GetDirectoryName(statePath)!, "backups", DateTime.Now.ToString("yyyyMMdd-HHmmss") + "-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(backup);
        if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(backup, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        var files = new[] { configPath, receiverPath, routerPath, statePath };
        var originals = files.Select((file, i) => new { File = file, Copy = Path.Combine(backup, i + ".bak"), Existed = File.Exists(file) }).ToArray();
        foreach (var item in originals.Where(i => i.Existed))
        {
            File.Copy(item.File, item.Copy); if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(item.Copy, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        }
        InstallerFiles.WritePrivate(Path.Combine(backup, "manifest.json"), JsonSerializer.Serialize(originals, InstallerFiles.Json));
        bool moved = false;
        try
        {
            Directory.Move(prepared.Stage, prepared.State.Root); moved = true;
            InstallerFiles.WritePrivate(configPath, nextConfig);
            InstallerFiles.WritePrivate(routerPath, JsonSerializer.Serialize(nextRouter, RouterStore.Json));
            if (replaceReceiver)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(receiverPath)!);
                // Never replace a loaded DLL in place on Windows. Atomic rename either succeeds or rolls back.
                var temp = receiverPath + ".tsweb.tmp";
                try { File.Copy(Path.Combine(prepared.State.Root, "resources", "TsWebHost.dll"), temp, true); File.Move(temp, receiverPath, true); }
                finally { if (File.Exists(temp)) File.Delete(temp); }
            }
            var state = prepared.State with { ActivationBackup = backup };
            InstallerFiles.WritePrivate(statePath, JsonSerializer.Serialize(state, InstallerFiles.Json));
            return state;
        }
        catch (Exception original)
        {
            var failures = new List<string>();
            foreach (var item in originals)
            {
                try { if (item.Existed) File.Copy(item.Copy, item.File, true); else if (File.Exists(item.File)) File.Delete(item.File); }
                catch (Exception e) { failures.Add(item.File + ": " + e.Message); }
            }
            if (moved) { try { Directory.Move(prepared.State.Root, prepared.Stage); } catch (Exception e) { failures.Add(e.Message); } }
            if (failures.Count > 0) throw new IOException("激活失败，部分恢复需要人工处理。备份 " + backup + "; " + string.Join("; ", failures), original);
            throw;
        }
    }
}
