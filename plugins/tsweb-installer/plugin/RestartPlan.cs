using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;

namespace TSWebInstaller;

public sealed record LaunchPlan(string Executable, string[] Arguments, string Directory, int Pid);

public sealed class RestartPlan
{
    private LaunchPlan? plan;
    private Process? windowsHelper;
    private bool committed;
    public static LaunchPlan Capture(string? worldPath)
    {
        var executable = Environment.ProcessPath ?? throw new IOException("无法确定 TShock 可执行文件");
        var args = Environment.GetCommandLineArgs().Skip(1).ToList();
        // Framework-dependent launch: argv[0] is the assembly, not the dotnet host.
        if (Path.GetFileNameWithoutExtension(executable).Equals("dotnet", StringComparison.OrdinalIgnoreCase)) args.Insert(0, Environment.GetCommandLineArgs()[0]);
        if (!args.Any(a => a.Equals("-world", StringComparison.OrdinalIgnoreCase)) && !string.IsNullOrWhiteSpace(worldPath)) { args.Add("-world"); args.Add(Path.GetFullPath(worldPath)); }
        if (!File.Exists(executable)) throw new FileNotFoundException("TShock 启动文件不存在", executable);
        if (!OperatingSystem.IsWindows() && !OperatingSystem.IsLinux()) throw new PlatformNotSupportedException("自动重启仅支持 Windows 和 Linux");
        return new(executable, args.ToArray(), Environment.CurrentDirectory, Environment.ProcessId);
    }
    public void Arm(LaunchPlan launch, Installation state) =>
        Arm(launch, state.Node, state.Root);

    public void Arm(LaunchPlan launch, string node, string directory, string? commitFile = null)
    {
        if (plan != null) throw new InvalidOperationException("重启已排队");
        plan = launch;
        try
        {
            if (OperatingSystem.IsWindows())
            {
                var file = Path.Combine(directory, "restart-plan.json");
                InstallerFiles.WritePrivate(file, JsonSerializer.Serialize(new
                {
                    launch.Executable, launch.Arguments, launch.Directory, launch.Pid, commitFile
                }, InstallerFiles.Json));
                // Retain the hosting panel's stdin/stdout for the new server.
                var start = new ProcessStartInfo(node) { UseShellExecute = false, CreateNoWindow = false, WindowStyle = ProcessWindowStyle.Hidden, WorkingDirectory = directory };
                start.ArgumentList.Add(Path.Combine(directory, "restart-windows.mjs")); start.ArgumentList.Add(file);
                windowsHelper = Process.Start(start) ?? throw new IOException("重启接管程序未启动");
                windowsHelper.WaitForExit(300);
            }
            else AppDomain.CurrentDomain.ProcessExit += OnExit;
            CheckReady();
        }
        catch { Cancel(); throw; }
    }
    // Never ask the game to stop if the helper failed during the countdown.
    public void CheckReady()
    {
        if (plan == null) throw new InvalidOperationException("未准备自动重启");
        if (OperatingSystem.IsWindows() && windowsHelper is not { HasExited: false })
            throw new IOException("重启接管程序提前退出");
        if (!File.Exists(plan.Executable) || (OperatingSystem.IsLinux() && Access(plan.Executable, 1) != 0))
            throw new IOException("托管环境无法执行重启程序");
    }
    public void Commit() => committed = true;
    public void Cancel()
    {
        committed = false; AppDomain.CurrentDomain.ProcessExit -= OnExit;
        try { if (windowsHelper is { HasExited: false }) windowsHelper.Kill(); }
        catch (InvalidOperationException) { } // The helper already exited.
        finally { windowsHelper?.Dispose(); windowsHelper = null; plan = null; }
    }
    private void OnExit(object? sender, EventArgs args)
    {
        if (!committed || plan == null) return;
        try { ReplaceLinux(plan); }
        catch (Exception e) { Console.Error.WriteLine("[TSWebInstaller] 自动重启失败，请从托管面板手动启动游戏服并检查版本。" + e.Message); }
    }
    public static void ReplaceLinux(LaunchPlan launch)
    {
        if (!OperatingSystem.IsLinux()) throw new PlatformNotSupportedException();
        // exec preserves PID, environment, cwd and panel stdin/stdout. No second game process.
        var pointers = new List<IntPtr>(); var argv = IntPtr.Zero;
        try
        {
            foreach (var arg in new[] { launch.Executable }.Concat(launch.Arguments)) pointers.Add(Marshal.StringToCoTaskMemUTF8(arg));
            argv = Marshal.AllocHGlobal((pointers.Count + 1) * IntPtr.Size);
            for (int i = 0; i < pointers.Count; i++) Marshal.WriteIntPtr(argv, i * IntPtr.Size, pointers[i]);
            Marshal.WriteIntPtr(argv, pointers.Count * IntPtr.Size, IntPtr.Zero);
            if (Exec(launch.Executable, argv) == -1) throw new IOException("execv errno=" + Marshal.GetLastPInvokeError());
        }
        finally { foreach (var p in pointers) Marshal.FreeCoTaskMem(p); if (argv != IntPtr.Zero) Marshal.FreeHGlobal(argv); }
    }
    [DllImport("libc", EntryPoint = "execv", SetLastError = true)] private static extern int Exec([MarshalAs(UnmanagedType.LPUTF8Str)] string path, IntPtr argv);
    [DllImport("libc", EntryPoint = "access")] private static extern int Access([MarshalAs(UnmanagedType.LPUTF8Str)] string path, int mode);
}
