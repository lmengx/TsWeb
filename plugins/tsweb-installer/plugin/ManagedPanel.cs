using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;

namespace TSWebInstaller;

public sealed class ManagedPanel : IDisposable
{
    private readonly object gate = new();
    private readonly SemaphoreSlim stopGate = new(1, 1);
    private bool disposed;
    private Process? process;
    private StreamWriter? log;
    public bool Running { get { lock (gate) return process is { HasExited: false }; } }
    public int? Pid { get { lock (gate) return process is { HasExited: false } ? process.Id : null; } }
    public static bool PortAvailable(int port)
    {
        try { var listener = new TcpListener(IPAddress.Any, port); listener.Start(); listener.Stop(); return true; }
        catch (SocketException) { return false; }
    }
    public static int FreePort(int preferred, params int[] excluded)
    {
        for (int p = preferred; p < Math.Min(65536, preferred + 1000); p++) if (!excluded.Contains(p) && PortAvailable(p)) return p;
        throw new IOException("找不到可用的面板 / REST 端口");
    }
    public void Start(Installation state)
    {
        lock (gate)
        {
            ObjectDisposedException.ThrowIf(disposed, this);
            if (process is { HasExited: false }) return;
            if (!PortAvailable(state.PanelPort)) throw new IOException($"面板端口 {state.PanelPort} 已占用；未接管其他进程");
            Directory.CreateDirectory(Path.Combine(state.Root, "logs"));
            log?.Dispose();
            log = new StreamWriter(Path.Combine(state.Root, "logs", "panel-" + DateTime.Now.ToString("yyyyMMdd") + ".log"), append: true) { AutoFlush = true };
            var start = StartInfo(state.Node, state.Root, Path.Combine(state.Root, "run-panel.mjs"));
            process?.Dispose(); process = new Process { StartInfo = start };
            process.OutputDataReceived += (_, e) => Log(e.Data);
            process.ErrorDataReceived += (_, e) => Log(e.Data);
            try { Launch(process); }
            catch
            {
                process.Dispose(); process = null;
                log.Dispose(); log = null;
                throw;
            }
            process.BeginOutputReadLine(); process.BeginErrorReadLine();
        }
    }
    private static void Launch(Process child)
    {
        try { if (!child.Start()) throw new IOException("面板子进程启动失败。"); }
        catch (System.ComponentModel.Win32Exception e) when (OperatingSystem.IsWindows()
            ? e.NativeErrorCode is 5 or 740 or 1260 : e.NativeErrorCode is 1 or 13)
        {
            throw new IOException("托管环境拒绝执行程序。请确认游戏目录允许执行和启动子进程；若受限，可在另一台 Windows 电脑使用独立面板 EXE。", e);
        }
    }
    private void Log(string? line) { if (line != null) lock (gate) log?.WriteLine(DateTimeOffset.Now.ToString("O") + " " + line); }
    public async Task WaitHealthy(int port, CancellationToken cancellation)
    {
        using var client = new HttpClient { Timeout = TimeSpan.FromSeconds(2) };
        for (int i = 0; i < 60; i++)
        {
            cancellation.ThrowIfCancellationRequested();
            if (!Running) throw new IOException("面板进程提前退出，请查看面板 logs 目录");
            try
            {
                var text = await client.GetStringAsync($"http://127.0.0.1:{port}/api/auth/get-server-key", cancellation);
                if (text.Contains("publicKey", StringComparison.Ordinal)) return;
            }
            catch (Exception e) when (e is HttpRequestException or TaskCanceledException) { cancellation.ThrowIfCancellationRequested(); }
            await Task.Delay(500, cancellation);
        }
        throw new IOException("面板 30 秒内未就绪，请查看面板 logs 目录");
    }
    public async Task Stop()
    {
        await stopGate.WaitAsync().ConfigureAwait(false);
        try
        {
        Process? child; lock (gate) child = process;
        if (child == null) return;
        if (!child.HasExited)
        {
            try { await child.StandardInput.WriteLineAsync("__TSWEB_MANAGED_STOP__").ConfigureAwait(false); await child.StandardInput.FlushAsync().ConfigureAwait(false); }
            catch (IOException) { }
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
            try { await child.WaitForExitAsync(timeout.Token).ConfigureAwait(false); }
            catch (OperationCanceledException) { if (!child.HasExited) child.Kill(entireProcessTree: true); await child.WaitForExitAsync().ConfigureAwait(false); }
        }
        lock (gate) { if (ReferenceEquals(child, process)) { process.Dispose(); process = null; log?.Dispose(); log = null; } }
        }
        finally { stopGate.Release(); }
    }
    public static ProcessStartInfo StartInfo(string executable, string directory, params string[] args)
    {
        var info = new ProcessStartInfo(executable) { WorkingDirectory = directory, UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
        foreach (var arg in args) info.ArgumentList.Add(arg);
        // Limit the private runtime to this child and its descendants.
        info.Environment.Remove("NODE_OPTIONS");
        info.Environment.Remove("NODE_PATH");
        info.Environment["PATH"] = Path.GetDirectoryName(executable) + Path.PathSeparator + Environment.GetEnvironmentVariable("PATH");
        return info;
    }
    public static async Task<string> Run(string executable, string directory, IEnumerable<string> arguments, string input, TimeSpan timeout, CancellationToken cancellation, Action<string>? progress = null)
    {
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellation); linked.CancelAfter(timeout);
        using var child = new Process { StartInfo = StartInfo(executable, directory, arguments.ToArray()) };
        var tail = new Queue<string>(); var sync = new object();
        void Receive(object sender, DataReceivedEventArgs e) { if (e.Data is not { } line) return; lock (sync) { tail.Enqueue(line); while (tail.Count > 25) tail.Dequeue(); } progress?.Invoke(line); }
        child.OutputDataReceived += Receive; child.ErrorDataReceived += Receive;
        Launch(child); child.BeginOutputReadLine(); child.BeginErrorReadLine();
        try
        {
            await child.StandardInput.WriteAsync(input.AsMemory(), linked.Token); child.StandardInput.Close();
            await child.WaitForExitAsync(linked.Token);
            string result; lock (sync) result = string.Join('\n', tail);
            if (child.ExitCode != 0) throw new IOException($"子进程退出码 {child.ExitCode}: {result}");
            return result;
        }
        catch { if (!child.HasExited) { child.Kill(entireProcessTree: true); await child.WaitForExitAsync().ConfigureAwait(false); } throw; }
    }
    public void Dispose() { lock (gate) disposed = true; Stop().GetAwaiter().GetResult(); }
}
