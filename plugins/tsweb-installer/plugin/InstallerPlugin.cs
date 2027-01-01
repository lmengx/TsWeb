using System.Collections.Concurrent;
using System.Text.Json;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;
using TrafficForward;

namespace TSWebInstaller;

[ApiVersion(2, 1)]
public sealed class InstallerPlugin : TerrariaPlugin
{
    public override string Name => "TSWebInstaller";
    public override string Author => "TSWeb";
    public override string Description => "后台专用 TSWeb 自动安装、运行环境维护、TShock 更新与流量转发";
    public override Version Version => new(1, 2, 0);
    private readonly CancellationTokenSource cancellation = new();
    private readonly ConcurrentQueue<Action> actions = new();
    private readonly ManagedPanel panel = new();
    private readonly RestartPlan restart = new();
    private readonly object workGate = new();
    private Task maintenance = Task.CompletedTask;
    private volatile Installation? installed;
    private RouterStore? router;
    private RouterEngine? engine;
    private RouterConsoleMenu? menu;
    private RouterConsoleStyle style = null!;
    private FileStream? owner;
    private string stateFile = "", routerFile = "", installRoot = "";
    private int busy, ticking;
    private volatile bool disposed, restartCommitted, manualRestartPending;
    private DateTime retryAfter = DateTime.UtcNow;
    private volatile string lastError = "无", currentStep = "";
    public InstallerPlugin(Main game) : base(game) { Order = 1100; }

    public override void Initialize()
    {
        var directory = Path.GetFullPath(Path.Combine(TShock.SavePath, "TSWebInstaller"));
        Directory.CreateDirectory(directory);
        if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(directory, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        // An OS lock, not a persisted PID, prevents two managers from owning one panel.
        owner = new FileStream(Path.Combine(directory, ".owner.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
        style = new(Console.Out, directory);
        stateFile = Path.Combine(directory, "installation.json");
        routerFile = Path.GetFullPath(Path.Combine(TShock.SavePath, "TrafficForward", "config.json"));
        installRoot = Path.GetFullPath("tsweb-managed");
        try
        {
            if (File.Exists(stateFile)) installed = JsonSerializer.Deserialize<Installation>(File.ReadAllText(stateFile), InstallerFiles.Json) ?? throw new InvalidDataException("安装记录为空");
            if (!ServerApi.Plugins.Any(p => !ReferenceEquals(p.Plugin, this) && p.Plugin.Name is "PortRouter" or "TsWebTrafficForward"))
            {
                var existed = File.Exists(routerFile);
                router = new RouterStore(routerFile);
                // A fresh, uninstalled DLL must not route the game's HTTP traffic to REST.
                if (!existed && installed == null) router.Save(router.Current.Config with { HttpEnabled = false }, router.Revision);
                engine = new(router, () => TShock.Config.Settings.RestApiPort) { GamePort = Netplay.ListenPort };
                menu = new(router, engine, SaveRouter, Console.Out);
                OTAPI.Hooks.Netplay.CreateTcpListener += CreateListener;
            }
            // Deliberately NO ChatCommands registration and NO REST command registration.
            // Only the server's stdin/console dispatch can enter these privileged operations.
            ServerApi.Hooks.ServerCommand.Register(this, ConsoleCommand, int.MaxValue);
            ServerApi.Hooks.GameUpdate.Register(this, Update);
            Main.OnTickForThirdPartySoftwareOnly += Tick;
            style.Line(installed == null
                ? "[TSWebInstaller] 已加载。后台输入 tsweb install 自动安装，无需预装 Node.js 和 npm。"
                : "[TSWebInstaller] 已加载。后台输入 tsweb status 查看状态，tsweb repair 检查并修复运行环境。", "good");
        }
        catch { Dispose(); throw; }
    }
    private void CreateListener(object? sender, OTAPI.Hooks.Netplay.CreateTcpListenerEventArgs args) => args.Result = new RouterSocket(engine!);
    private void SaveRouter(RouterSettings config)
    {
        config.Validate();
        if ((config.HttpPort == 0 ? TShock.Config.Settings.RestApiPort : config.HttpPort) == Netplay.ListenPort || config.SshPort == Netplay.ListenPort) throw new ArgumentException("目标不能指向游戏端口");
        engine!.Change(() => { router!.Save(config, router.Revision); return true; });
    }
    private void ConsoleCommand(CommandEventArgs args)
    {
        if (disposed || args.Handled) return;
        var text = args.Command.Trim().TrimStart('/');
        var space = text.IndexOf(' ');
        var name = space < 0 ? text : text[..space];
        if (!name.Equals("tsweb", StringComparison.OrdinalIgnoreCase) && !name.Equals("tw", StringComparison.OrdinalIgnoreCase))
        {
            if (menu?.Handle(args.Command) == true) args.Handled = true;
            return;
        }
        args.Handled = true;
        var rest = space < 0 ? "" : text[(space + 1)..].Trim();
        space = rest.IndexOf(' ');
        var command = (space < 0 ? rest : rest[..space]).ToLowerInvariant();
        var value = space < 0 ? "" : rest[(space + 1)..].Trim();
        switch (command)
        {
            case "": case "help": Help(); break;
            case "status": Status(); break;
            case "install":
                if (installed != null) { style.Line("已安装，不会重复下载或覆盖账号。检查或修复运行环境请输入 tsweb repair。", "warning"); Status(); break; }
                // Capture on the game thread, before any live setting is changed.
                try
                {
                    var options = InstallOptions.Parse(value);
                    var ports = options.Resolve(Netplay.ListenPort, TShock.Config.Settings.RestApiEnabled, TShock.Config.Settings.RestApiPort);
                    var launch = options.ManualRestart ? null : CaptureRestart();
                    RunWork(() => Install(ports.PanelPort, ports.RestPort, launch, ports.HttpPort));
                }
                catch (Exception e) { Error(e); }
                break;
            case "repair":
            case "update-runtime":
                if (value.Length != 0) { style.Line($"用法：tsweb {command}", "warning"); break; }
                if (installed is not { } state) { style.Line("尚未安装，请先输入 tsweb install。", "warning"); break; }
                RunWork(() => Maintain(state, command == "update-runtime"), isMaintenance: true);
                break;
            case "password":
                if (installed == null) { style.Line("尚未安装，请先输入 tsweb install。", "warning"); break; }
                var password = value.Length == 0 ? InstallerFiles.Password() : value;
                if (password.Length is < 6 or > 128 || password.Any(c => c is '\r' or '\n' or '\0')) { style.Line("密码须为 6–128 个字符。留空可自动生成。", "warning"); break; }
                RunWork(() => ChangePassword(password)); break;
            case "restart":
                if (value.Length != 0) { style.Line("用法：tsweb restart", "warning"); break; }
                if (installed == null) { style.Line("尚未安装。", "warning"); break; }
                var plan = CaptureRestart();
                RunWork(async () => { if (!panel.Running) panel.Start(installed); await panel.WaitHealthy(installed.PanelPort, cancellation.Token); await RestartGame(plan); });
                break;
            case "update-tshock":
                if (value.Length != 0) { style.Line("用法：tsweb update-tshock", "warning"); break; }
                if (TShock.VersionNum >= TShockUpdate.Target)
                {
                    style.Line($"当前 TShock {TShock.VersionNum} 已达到或高于 {TShockUpdate.Target}，无需更新。", "good");
                    break;
                }
                try
                {
                    var launch = RestartPlan.Capture(Main.worldPathName);
                    RunWork(() => UpdateTShock(launch));
                }
                catch (Exception e) { Error(e); }
                break;
            default: style.Line("未知子命令。后台输入 tsweb help 查看用法。", "warning"); break;
        }
    }
    private void Help()
    {
        style.Line(); style.Line("----- TSWeb / 后台管理 -----", "title");
        style.Option("tsweb install", "自动安装", "自动准备私有运行环境，完成后保存世界并重启游戏服");
        style.Option("tsweb install -manual", "安装后手动重启", "适合托管服务商限制自动重启的面板服，可与 -httpport 同用");
        style.Option("tsweb install -httpport 1234", "指定独立 HTTP 端口", "省略参数则复用游戏端口；独立端口须在托管面板开放");
        style.Option("tsweb status", "查看状态", "运行环境、面板进程、端口和最近错误");
        style.Option("tsweb repair", "检查并修复运行环境", "保留账户、插件和服务器配置");
        style.Option("tsweb update-runtime", "更新私有运行环境", "按本版安装器的发行清单更新，游戏服保持运行");
        style.Option("tsweb password", "生成新的 admin 密码", "旧登录会话失效；只重启面板");
        style.Option("tsweb password 新密码", "指定 admin 密码", "6–128 字符，后台历史可能记录输入");
        style.Option("tsweb restart", "保存世界并重启", "安装后需要重试生效时使用");
        style.Option("tsweb update-tshock", "更新 TShock", "升级到 6.2.1（Terraria 1.4.5.8），保存世界并重启");
        style.Option("pr", "流量转发菜单", "HTTP / SSH / 进程终端配置");
        style.Line("  以上命令仅限服务器后台输入，游戏内和 REST rawcmd 不可调用。", "muted");
    }
    private void Status()
    {
        style.Line(); style.Line("----- TSWeb / 状态 -----", "title");
        style.Pair("安装", installed == null ? "未安装" : "已安装", installed == null ? "warning" : "good");
        style.Pair("任务", Volatile.Read(ref busy) == 0 ? "空闲" : currentStep.Length > 0 ? currentStep : "执行中");
        style.Pair("TShock", $"{TShock.VersionNum} / 更新目标 {TShockUpdate.Target}");
        style.Pair("面板", panel.Running ? "运行中，PID " + panel.Pid : "未运行", panel.Running ? "good" : "warning");
        style.Pair("HTTP 入口", installed is { HttpPort: > 0 } dedicated ? $"独立端口 :{dedicated.HttpPort}" : engine == null ? "复用已有 PortRouter" : engine.Listening ? "已接管游戏端口" : "等待重新启动监听器");
        if (installed is { } state)
        {
            style.Pair("运行环境", RuntimeInstaller.Describe(state));
            if (manualRestartPending) style.Pair("待生效", "保存世界，然后从托管面板正常重启一次游戏服。", "warning");
            style.Pair("访问", PanelAddress(state));
            style.Pair("Web 监听 / REST", $"{(state.HttpPort == 0 ? "127.0.0.1" : "0.0.0.0")}:{state.PanelPort} / 127.0.0.1:{state.RestPort}");
            style.Pair("安装目录", state.Root); style.Pair("凭据文件", Path.Combine(state.Root, "credentials.json"));
        }
        style.Pair("最近错误", lastError, lastError == "无" ? "muted" : "error");
    }
    private void RunWork(Func<Task> action, bool isMaintenance = false)
    {
        lock (workGate)
        {
            if (disposed) return;
            if (restartCommitted || TShock.ShuttingDown) { style.Line("游戏服正在关闭，请等待重启。", "warning"); return; }
            if (Interlocked.CompareExchange(ref busy, 1, 0) != 0) { style.Line("已有任务执行中，请等待并用 tsweb status 查看。", "warning"); return; }
            var work = Task.Run(Execute);
            if (isMaintenance) maintenance = work;
        }

        async Task Execute()
        {
            using var heartbeat = new Timer(_ => { if (!disposed) style.Line("[TSWebInstaller] 任务仍在执行，请稍候……", "muted"); }, null, 30000, 30000);
            try { cancellation.Token.ThrowIfCancellationRequested(); await action(); lastError = "无"; }
            catch (OperationCanceledException) when (cancellation.IsCancellationRequested) { }
            catch (UnauthorizedAccessException e)
            {
                if (!disposed) Error(new IOException("文件访问被拒绝，请检查游戏目录的读写权限和托管平台的执行限制。" + e.Message, e));
            }
            catch (Exception e) { if (!disposed) Error(e); }
            finally { currentStep = ""; retryAfter = DateTime.UtcNow.AddSeconds(30); Interlocked.Exchange(ref busy, 0); }
        }
    }
    private void Progress(string message)
    {
        if (disposed) return;
        currentStep = message;
        style.Line("[TSWebInstaller] " + message, "value");
    }
    private async Task Maintain(Installation state, bool update)
    {
        installed = await RuntimeInstaller.Maintain(state, stateFile, panel, update, Progress, cancellation.Token);
        style.Line("[TSWebInstaller] 运行环境维护完成。" + RuntimeInstaller.Describe(installed), "good");
    }
    private async Task Install(int panelPort, int restPort, LaunchPlan? launch, int httpPort)
    {
        var prepared = await RuntimeInstaller.Prepare(installRoot, panelPort, restPort, Progress, cancellation.Token, httpPort);
        await OnMain(() =>
        {
            var state = Activation.Apply(prepared, Path.GetFullPath(Path.Combine(TShock.SavePath, "config.json")), Path.GetFullPath(Path.Combine("ServerPlugins", "TsWebHost.dll")), routerFile, stateFile);
            installed = state;
            manualRestartPending = true;
            TShock.Config.Settings.RestApiEnabled = true;
            TShock.Config.Settings.RestApiPort = state.RestPort;
            TShock.Config.Settings.ApplicationRestTokens[state.RestToken] = new Rests.SecureRest.TokenData { Username = "TSWebInstaller", UserGroupName = "superadmin" };
        });
        panel.Start(installed!); await panel.WaitHealthy(panelPort, cancellation.Token);
        ShowCredentials(prepared.Password);
        await RestartGame(launch);
    }
    private static string PanelAddress(Installation state) => $"http://服务器地址:{(state.HttpPort == 0 ? Netplay.ListenPort : state.HttpPort)}/";
    private void ShowCredentials(string password)
    {
        style.Line(); style.Line("----- TSWeb / 管理员登录凭据 -----", "title");
        style.Pair("管理地址", PanelAddress(installed!), "value");
        style.Line("  如服务商做了端口映射，请使用对应的外部端口。", "muted");
        style.Pair("用户名", "admin", "secret"); style.Pair("密码", password, "secret");
        style.Pair("保存位置", Path.Combine(installed!.Root, "credentials.json"));
        style.Line("  请妥善保存；不要把含密码的后台截图公开。", "muted");
    }
    private async Task ChangePassword(string password)
    {
        var state = installed!;
        await panel.Stop();
        // Never modify an account database while a foreign panel process still owns this port.
        if (!ManagedPanel.PortAvailable(state.PanelPort)) throw new IOException("面板端口被其他进程占用，未修改密码");
        try { await RuntimeInstaller.AccountTool(state, "password", password, cancellation.Token); }
        finally { if (!cancellation.IsCancellationRequested) panel.Start(state); }
        // Report the new credential even if the subsequent health check fails.
        ShowCredentials(password);
        await panel.WaitHealthy(state.PanelPort, cancellation.Token);
        style.Line("admin 密码已更新，旧登录会话已失效；游戏服继续运行。", "good");
    }
    private LaunchPlan? CaptureRestart()
    {
        try { return RestartPlan.Capture(Main.worldPathName); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or NotSupportedException or ArgumentException)
        {
            style.Line($"无法获取游戏服启动参数，将使用手动重启。{e.Message}", "warning");
            return null;
        }
    }
    private async Task RestartGame(LaunchPlan? plan)
    {
        cancellation.Token.ThrowIfCancellationRequested();
        if (plan == null)
        {
            manualRestartPending = true;
            style.Line("面板已就绪。请保存世界，然后从托管面板正常重启一次游戏服，使配置生效。", "warning");
            return;
        }
        try { restart.Arm(plan, installed!); }
        catch (Exception e)
        {
            manualRestartPending = true;
            throw new IOException("面板已就绪，但无法自动重启。请保存世界并从托管面板正常重启游戏服。" + e.Message, e);
        }
        await FinishRestart("配置已完成。5 秒后保存世界并自动重启；请等待游戏服和面板重新上线。",
            "TSWeb 安装器：保存世界并重启以加载配置");
    }
    private async Task UpdateTShock(LaunchPlan plan)
    {
        var prepared = await TShockUpdate.Prepare(plan, Progress, cancellation.Token, installed);
        restart.Arm(prepared.Relaunch, prepared.Node, prepared.Directory, prepared.CommitFile);
        await FinishRestart("发行包已校验。5 秒后保存世界并重启，应用 TShock 6.2.1 更新。",
            "TSWeb 安装器：保存世界并更新 TShock", prepared.Commit);
    }
    private async Task FinishRestart(string notice, string reason, Action? commitUpdate = null)
    {
        style.Line(notice, "warning");
        try
        {
            await Task.Delay(5000, cancellation.Token);
            await OnMain(() =>
            {
                try { restart.CheckReady(); }
                catch (Exception e)
                {
                    if (commitUpdate != null) throw new IOException("无法接管重启，TShock 更新已取消，游戏服继续运行。" + e.Message, e);
                    manualRestartPending = true;
                    throw new IOException("无法接管重启。请保存世界并从托管面板正常重启一次游戏服。" + e.Message, e);
                }
                TShock.Utils.StopServer(true, reason);
                commitUpdate?.Invoke();
                restart.Commit(); restartCommitted = true;
            });
        }
        catch { restart.Cancel(); throw; }
    }
    private Task OnMain(Action action)
    {
        var completion = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var registration = cancellation.Token.Register(() => completion.TrySetCanceled(cancellation.Token));
        actions.Enqueue(() =>
        {
            try { if (!cancellation.IsCancellationRequested) { action(); completion.TrySetResult(); } }
            catch (Exception e) { completion.TrySetException(e); }
            finally { registration.Dispose(); }
        });
        return completion.Task;
    }
    private void Tick() => Update(EventArgs.Empty);
    private void Update(EventArgs args)
    {
        if (disposed || Interlocked.Exchange(ref ticking, 1) != 0) return;
        try
        {
            while (actions.TryDequeue(out var action)) action();
            if (!TShock.ShuttingDown && installed != null && !panel.Running && Volatile.Read(ref busy) == 0 && DateTime.UtcNow >= retryAfter)
            {
                RunWork(async () =>
                {
                    try
                    {
                        panel.Start(installed);
                        await panel.WaitHealthy(installed.PanelPort, cancellation.Token);
                        style.Line("[TSWebInstaller] 面板已自动启动。", "good");
                    }
                    catch (Exception e) when (e is not OperationCanceledException)
                    {
                        throw new IOException(e.Message + " 如运行环境缺失或损坏，可输入 tsweb repair 修复。", e);
                    }
                });
            }
        }
        finally { Volatile.Write(ref ticking, 0); }
    }
    private void Error(Exception e) { lastError = e.Message; style.Line("[TSWebInstaller] " + e.Message, "error"); }
    private bool BeginDispose()
    {
        lock (workGate)
        {
            if (disposed) return false;
            disposed = true;
            return true;
        }
    }
    private void ReleaseOwner()
    {
        if (owner is not { } lease) return;
        owner = null;
        if (maintenance.IsCompleted) { lease.Dispose(); return; }
        // Only maintenance can still be rolling back runtime files. Never wait for
        // jobs that dispatch to OnMain. A slow cancellation must retain the lock
        // until rollback finishes, without holding the game thread indefinitely.
        var release = maintenance.ContinueWith(_ => lease.Dispose(), CancellationToken.None,
            TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
        release.Wait(TimeSpan.FromSeconds(2));
    }
    protected override void Dispose(bool disposing)
    {
        if (disposing && BeginDispose())
        {
            cancellation.Cancel();
            Main.OnTickForThirdPartySoftwareOnly -= Tick;
            ServerApi.Hooks.GameUpdate.Deregister(this, Update);
            ServerApi.Hooks.ServerCommand.Deregister(this, ConsoleCommand);
            OTAPI.Hooks.Netplay.CreateTcpListener -= CreateListener;
            engine?.Dispose();
            if (!restartCommitted) restart.Cancel();
            try { panel.Dispose(); }
            finally { ReleaseOwner(); }
        }
        base.Dispose(disposing);
    }
}
