using System.Security.Cryptography;
using System.Text.Json;

namespace TSWebInstaller;

public sealed record PreparedInstallation(Installation State, string Stage, string Password);

public static class RuntimeInstaller
{
    private static string CreateStage(string root)
    {
        var stage = root + ".install-" + Guid.NewGuid().ToString("N");
        if (OperatingSystem.IsWindows()) Directory.CreateDirectory(stage);
        else Directory.CreateDirectory(stage, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        return stage;
    }

    private static void Discard(string stage)
    {
        try { if (Directory.Exists(stage)) Directory.Delete(stage, true); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    private static Installation WithRuntime(Installation state, EnginePackage pkg) => state with
    {
        Node = PrivateRuntime.Node(state.Root), RuntimeVersion = PrivateRuntime.Catalog.Version, RuntimeDigest = pkg.Sha256
    };

    public static string Describe(Installation state)
    {
        if (state.RuntimeVersion == null) return "旧版系统 Node.js，输入 tsweb repair 可迁移至私有环境。";
        var label = $"私有 Node.js {state.RuntimeVersion}";
        return File.Exists(state.Node) && Directory.Exists(Path.Combine(state.Root, "node_modules"))
            ? label : label + " 缺少文件，请输入 tsweb repair。";
    }

    public static async Task<PreparedInstallation> Prepare(string destination, int panelPort, int restPort,
        Action<string> progress, CancellationToken cancellation, int httpPort = 0)
    {
        destination = Path.GetFullPath(destination);
        if (Directory.Exists(destination) || File.Exists(destination)) throw new IOException("安装目录已存在，未覆盖：" + destination);
        var pkg = PrivateRuntime.Current();
        progress($"检测到 {pkg.Rid}，校验内嵌面板…");
        var stage = CreateStage(destination);
        try
        {
            InstallerFiles.ExtractPayload(stage, cancellation);
            PrivateRuntime.CheckLock(stage);
            await PrivateRuntime.Prepare(stage, pkg, progress, cancellation);
            var password = InstallerFiles.Password();
            var state = WithRuntime(new Installation(destination, "", panelPort, restPort,
                Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant(), Guid.NewGuid().ToString())
                { HttpPort = httpPort }, pkg);
            var probeState = state with { Root = stage, Node = PrivateRuntime.Node(stage) };
            progress("初始化管理员和本机游戏服…");
            InstallerFiles.WritePrivate(Path.Combine(stage, "managed.json"),
                JsonSerializer.Serialize(new { panelPort, bindHost = httpPort == 0 ? "127.0.0.1" : "0.0.0.0" }, InstallerFiles.Json));
            await AccountTool(probeState, "seed", password, cancellation);
            progress("检查面板服务…");
            using (var probe = new ManagedPanel())
            {
                probe.Start(probeState);
                await probe.WaitHealthy(panelPort, cancellation);
                await probe.Stop();
            }
            cancellation.ThrowIfCancellationRequested();
            return new(state, stage, password);
        }
        catch
        {
            Discard(stage);
            throw;
        }
    }

    public static async Task<string> NodeForUpdate(Installation? state, string directory, Action<string> progress, CancellationToken cancellation)
    {
        var pkg = PrivateRuntime.Current();
        if (state != null && state.Node == PrivateRuntime.Node(state.Root) &&
            await PrivateRuntime.ValidNode(state.Node, pkg, cancellation)) return state.Node;
        await PrivateRuntime.Prepare(directory, pkg, progress, cancellation, nodeOnly: true);
        return PrivateRuntime.Node(directory);
    }

    public static async Task<Installation> Maintain(Installation state, string stateFile, ManagedPanel panel,
        bool update, Action<string> progress, CancellationToken cancellation)
    {
        var pkg = PrivateRuntime.Current();
        var root = state.Root;
        PrivateRuntime.CheckLock(root);
        var next = WithRuntime(state, pkg);
        progress(update ? "检查此版安装器配套的运行环境…" : "检查运行环境和依赖文件…");
        if (state == next && await PrivateRuntime.Intact(root, pkg, cancellation))
        {
            progress("已是配套版本，运行环境完整，无须重新下载。");
            if (!panel.Running) panel.Start(state);
            await panel.WaitHealthy(state.PanelPort, cancellation);
            return state;
        }
        if (Version.TryParse(state.RuntimeVersion, out var existing) && existing > Version.Parse(PrivateRuntime.Catalog.Version))
            throw new IOException("已安装的运行环境版本较新，请使用配套或更新版本的安装器。");
        // Only stage the two managed components. Never seed/replace accounts, plugins or game configuration.
        string stage = CreateStage(root);
        try
        {
            File.Copy(Path.Combine(root, "package.json"), Path.Combine(stage, "package.json"));
            await PrivateRuntime.Prepare(stage, pkg, progress, cancellation);
            cancellation.ThrowIfCancellationRequested();
            await Switch(state, next, stateFile, panel, stage, progress, cancellation);
            return next;
        }
        finally { Discard(stage); }
    }

    private static async Task Switch(Installation state, Installation next, string stateFile, ManagedPanel panel,
        string stage, Action<string> progress, CancellationToken token)
    {
        var backup = state.Root + ".runtime-backup-" + Guid.NewGuid().ToString("N");
        var moved = new Stack<(string From, string To)>();
        void Move(string source, string target)
        {
            token.ThrowIfCancellationRequested();
            Directory.Move(source, target);
            moved.Push((source, target));
        }
        foreach (var name in new[] { "runtime", "node_modules" })
        {
            var old = new DirectoryInfo(Path.Combine(state.Root, name));
            if (old.LinkTarget != null) throw new IOException("原运行组件为链接，已停止自动切换。");
        }
        var running = panel.Running;
        if (!running && !ManagedPanel.PortAvailable(state.PanelPort)) throw new IOException("面板端口被其他进程占用，未修改运行环境。");
        Directory.CreateDirectory(backup);
        progress("运行环境校验通过，正在切换并检查面板…");
        await panel.Stop();
        try
        {
            token.ThrowIfCancellationRequested();
            if (!ManagedPanel.PortAvailable(state.PanelPort)) throw new IOException("面板端口被其他进程占用。");
            foreach (var name in new[] { "runtime", "node_modules" })
            {
                var live = Path.Combine(state.Root, name);
                if (Directory.Exists(live)) Move(live, Path.Combine(backup, name));
                Move(Path.Combine(stage, name), live);
            }
            token.ThrowIfCancellationRequested();
            panel.Start(next);
            await panel.WaitHealthy(next.PanelPort, token);
            token.ThrowIfCancellationRequested();
            InstallerFiles.WritePrivate(stateFile, JsonSerializer.Serialize(next, InstallerFiles.Json));
        }
        catch (Exception original)
        {
            try
            {
                await panel.Stop();
                while (moved.TryPop(out var pair)) Directory.Move(pair.To, pair.From);
                if (running && !token.IsCancellationRequested)
                {
                    panel.Start(state);
                    await panel.WaitHealthy(state.PanelPort, token);
                }
            }
            catch (Exception rollback)
            {
                throw new IOException($"运行环境恢复未完成，原文件备份位于 {backup}。{rollback.Message}", original);
            }
            throw;
        }
        progress("已切换至配套版本，原运行环境备份在 " + backup);
    }

    public static Task<string> AccountTool(Installation state, string action, string password, CancellationToken cancellation) =>
        ManagedPanel.Run(state.Node, state.Root, [Path.Combine(state.Root, "account-tool.mjs")],
            JsonSerializer.Serialize(new { action, password, state.RestPort, state.RestToken, state.ServerId }, InstallerFiles.Json),
            TimeSpan.FromSeconds(30), cancellation);
}
