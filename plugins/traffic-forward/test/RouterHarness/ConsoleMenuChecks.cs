using System.Net;
using System.Net.Sockets;
using System.Text.RegularExpressions;
using TrafficForward;

public static class ConsoleMenuChecks
{
    public static int Run()
    {
        var passed = 0;
        void Check(bool value, string message) { if (!value) throw new Exception("FAIL: " + message); Console.WriteLine("PASS " + message); passed++; }
        var directory = Path.Combine(Environment.CurrentDirectory, "tmp", "traffic-forward-menu-tests", Guid.NewGuid().ToString("N"));
        using var fixture = new Fixture(directory); using var output = new StringWriter(); var saves = 0;
        void Save(RouterSettings config) { fixture.Engine.Change(() => { fixture.Store.Save(config, fixture.Store.Revision); return true; }); saves++; }
        var menu = new RouterConsoleMenu(fixture.Store, fixture.Engine, Save, output);
        string Take() { var result = output.ToString(); output.GetStringBuilder().Clear(); return result; }
        Check(!menu.Handle("status") && menu.Handle("pr"), "menu only captures pr/portrouter outside its own context"); Take();
        menu.Handle("color ansi"); var root = Take();
        Check(root.Contains("\u001b[32m") && root.Contains("\u001b[1;36m") && root.Contains("[关闭]"), "menu emits green status, cyan headings and explicit textual state");
        Check(root.Contains("[1]") && root.Contains("开始设置") && !root.Contains("[12]") && !root.Contains("\"config\""), "home uses grouped choices and human-readable status instead of raw JSON");
        menu.Handle("color off"); var plain = Take();
        Check(!plain.Contains('\u001b') && plain.Contains("plain"), "plain mode removes ANSI control sequences");
        var restored = new RouterConsoleMenu(fixture.Store, fixture.Engine, Save, output); restored.Handle("pr");
        Check(!Take().Contains('\u001b'), "console appearance preference survives a new menu instance");
        menu.Handle("pr http"); Take(); menu.Handle("1"); var unchanged = Take();
        Check(saves == 0 && unchanged.Contains("无需修改") && !unchanged.Contains("----- 流量转发"), "already-enabled action gives feedback without saving or reprinting full menu");
        menu.Handle("3"); Take(); menu.Handle("garbage"); var invalid = Take(); menu.Handle("70000"); Take(); menu.Handle("0"); var zero = Take();
        Check(invalid.Contains("输入无效") && zero.Contains("无需修改") && fixture.Store.Current.Config.HttpPort == 0, "invalid input stays in field and zero remains a valid automatic HTTP port");
        menu.Handle("3"); menu.Handle("43210"); Take();
        Check(fixture.Store.Current.Config.HttpPort == 43210 && saves == 1, "validated numeric field applies its actual value");
        menu.Handle("3"); menu.Handle("back"); menu.Handle("0"); var back = Take();
        Check(back.Contains("已取消") && back.Contains("主菜单") && menu.Handle("help"), "back cancels only current field and zero returns a page instead of exiting every context"); Take();
        menu.Handle("pr http"); menu.Handle("3");
        Save(fixture.Store.Current.Config with { IdleTimeoutSeconds = 901 }); menu.Handle("12345"); var conflict = Take();
        Check(fixture.Store.Current.Config.HttpPort == 43210 && conflict.Contains("没有覆盖"), "stale pending edits do not overwrite a concurrent configuration change");
        menu.Handle("pr http"); menu.Handle("2"); menu.Handle("n");
        Check(fixture.Store.Current.Config.HttpEnabled && Take().Contains("已取消"), "single-port HTTP disable is confirmed and cancel preserves access");
        menu.Handle("pr setup"); menu.Handle("1"); var setup = Take();
        Check(setup.Contains("第一步") && setup.Contains("不是填写系统 SSH 密码") && !fixture.Store.Current.Config.TerminalEnabled, "first-run terminal setup distinguishes plugin credential from system SSH login");
        menu.Handle("y"); var generated = Take();
        var secret = Regex.Match(generated, @"(?m)^[a-f0-9]{64}\r?$").Value.Trim();
        Check(secret.Length == 64 && generated.Contains("保存好后按回车") && !generated.Contains("----- 流量转发 / 主菜单"), "new credential is isolated once and waits for acknowledgement without burying it under a menu");
        menu.Handle(""); var acknowledged = Take(); menu.Handle("n"); Take();
        Check(acknowledged.Contains("无需系统 SSH 密码") && !fixture.Store.Current.Config.TerminalEnabled, "credential acknowledgement does not silently enable command execution");
        menu.Handle("1"); menu.Handle("y"); var enabled = Take();
        Check(fixture.Store.Current.Config.TerminalEnabled && enabled.Contains("[已保存]") && enabled.Contains("下一步"), "explicit terminal enable reports outcome and next step");
        menu.Handle("3"); menu.Handle("3"); var missing = Take();
        Check(missing.Contains("缺少地址") && !missing.Contains("--host 127.0.0.1"), "connection guide never invents a public address");
        menu.Handle("1"); menu.Handle("bad.example;whoami"); var rejected = Take(); menu.Handle("game.example.com"); Take();
        menu.Handle("2"); menu.Handle("27777"); menu.Handle("3"); var connect = Take();
        Check(rejected.Contains("操作失败") && connect.Contains("--host game.example.com --port 27777") && connect.Contains("--fingerprint"), "connection settings reject shell syntax and produce public-port-aware terminal instructions");
        menu.Handle("0"); menu.Handle("4"); menu.Handle("1"); menu.Handle("n"); Take();
        Check(fixture.Store.Current.CredentialKey == RouterStore.Hash(secret), "canceling rotation preserves existing credential");
        menu.Handle("1"); menu.Handle("y"); Take(); menu.Handle("back"); var afterGenerated = Take();
        Check(afterGenerated.Contains("已经生效") && !afterGenerated.Contains("没有应用本次操作"), "leaving an already-generated credential does not falsely claim rollback");
        menu.Handle("pr setup"); menu.Handle("3"); Take();
        Check(fixture.Store.Current.Config.Enabled && fixture.Store.Current.Config.HttpEnabled && !fixture.Store.Current.Config.TerminalEnabled && !fixture.Store.Current.Config.SshEnabled, "HTTP-only setup cannot resume previously configured command-execution entries");
        Save(fixture.Store.Current.Config with { TerminalEnabled = true });
        var unused = new TcpListener(IPAddress.Loopback, 0); unused.Start(); var absentPort = ((IPEndPoint)unused.LocalEndpoint).Port; unused.Stop();
        Save(fixture.Store.Current.Config with { SshPort = absentPort }); menu.Handle("pr ssh"); menu.Handle("1"); var absent = Take();
        Check(!fixture.Store.Current.Config.SshEnabled && absent.Contains("未开启") && absent.Contains("进程终端"), "system SSH refuses misleading enable when no local SSH endpoint is listening");
        Save(fixture.Store.Current.Config with { SshEnabled = true }); menu.Handle("pr ssh"); menu.Handle("1"); var already = Take();
        Check(already.Contains("无需修改") && !already.Contains("[未开启]"), "already-enabled SSH is not falsely reported as disabled when the endpoint becomes unavailable");
        Save(fixture.Store.Current.Config with { SshEnabled = false });
        fixture.Engine.Listening = false; menu.Handle("pr status"); var restart = Take(); fixture.Engine.Listening = true;
        Check(restart.Contains("未接管") && restart.Contains("待重启") && !restart.Contains("terminalFingerprint"), "human status distinguishes saved switches from a listener that actually took over");
        menu.Handle("pr sessions"); menu.Handle("2"); var sessions = Take();
        Check(sessions.Contains("暂无活跃") && sessions.Contains("无需操作") && !sessions.Contains("\"sessions\""), "session page handles empty state without JSON or invalid-ID prompts");
        menu.Handle("exit"); Check(!menu.Handle("status") && menu.Handle("portrouter"), "exit restores TShock input and portrouter alias still works"); Take();
        menu.Handle("color ansi"); var demoHome = Take(); menu.Handle("pr terminal"); var demoTerminal = Take(); menu.Handle("pr http"); var demoHttp = Take();
        Directory.CreateDirectory(Path.Combine(Environment.CurrentDirectory, "tmp"));
        var preview = demoHome + "\n" + demoTerminal + "\n" + demoHttp;
        if (preview.Contains(secret) || Regex.IsMatch(preview, @"\b[a-f0-9]{64}\b")) throw new Exception("credential leaked into preview");
        File.WriteAllText(Path.Combine(Environment.CurrentDirectory, "tmp", "traffic-forward-menu-preview.ansi"), preview);
        menu.Handle("exit");
        return passed;
    }
}
