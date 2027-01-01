using System.Text.Json;

namespace TrafficForward;

public sealed partial class RouterConsoleMenu
{
    private enum Page { Home, Setup, Http, Terminal, Ssh, Credential, Connection, Sessions, Advanced, Status }
    private readonly RouterStore store;
    private readonly RouterEngine engine;
    private readonly Action<RouterSettings> save;
    private readonly RouterConsoleStyle ui;
    private bool open, zeroIsValue, footerPrinted;
    private Page page, returnPage = Page.Home;
    private Func<string, bool>? pending;
    private string prompt = "";
    private string cancellation = "[已取消] 没有应用本次操作。";
    private Session[] displayedSessions = [];
    private int sessionPage;
    public RouterConsoleMenu(RouterStore store, RouterEngine engine, Action<RouterSettings> save, TextWriter output)
    { this.store = store; this.engine = engine; this.save = save; ui = new(output, store.DataDirectory); }
    private RouterSettings Config => store.Current.Config;
    private bool HasCredential => store.Current.CredentialKey.Length == 64;
    private int PublicPort => ui.Preferences.PublicPort == 0 ? engine.GamePort : ui.Preferences.PublicPort;
    private JsonElement Snapshot() => JsonSerializer.SerializeToElement(engine.Snapshot(), RouterStore.Json);
    private string CredentialLabel => HasCredential ? "已配置（原文不能再次读取）" : "未配置";
    public bool Handle(string command)
    {
        footerPrinted = false;
        var text = command.Trim(); var lower = text.ToLowerInvariant();
        var parts = lower.Split(' ', 2, StringSplitOptions.RemoveEmptyEntries);
        var prefixed = parts.Length > 0 && parts[0].TrimStart('/') is "pr" or "portrouter";
        if (!open && !prefixed) return false;
        try
        {
            if (prefixed)
            {
                open = true; ClearPrompt();
                if (parts.Length == 1) Show(Page.Home);
                else if (!Shortcut(parts[1])) { ui.Line("[输入无效] 可用：pr status / http / terminal / ssh / sessions / setup / help", "warning"); Footer(); }
                return true;
            }
            if (lower is "exit" or "quit" or "q") { Close(); return true; }
            if (lower.StartsWith("color ", StringComparison.Ordinal)) { Color(lower[6..]); return true; }
            if (lower is "help" or "h" or "?") { if (pending != null) ui.Line(prompt, "value"); else Show(page); return true; }
            if (lower is "back" or "b" || lower == "0" && !zeroIsValue)
            {
                if (pending != null) { var message = cancellation; ClearPrompt(); ui.Line(message, "muted"); Show(page); }
                else if (page == Page.Home) Close();
                else Show(page is Page.Credential or Page.Connection ? returnPage : Page.Home);
                return true;
            }
            if (pending != null)
            {
                var step = pending;
                if (step(text) && ReferenceEquals(pending, step)) { ClearPrompt(); Footer(); }
                return true;
            }
            if (lower is "menu" or "r" or "refresh" || text.Length == 0) { Show(page); return true; }
            Dispatch(lower);
        }
        catch (Exception ex)
        {
            ui.Line("[操作失败] " + ex.Message, "error");
            if (pending != null) ui.Line(prompt, "value"); else Footer();
        }
        return true;
    }
    private void ClearPrompt() { pending = null; prompt = ""; zeroIsValue = false; cancellation = "[已取消] 没有应用本次操作。"; }
    private bool Shortcut(string text)
    {
        switch (text)
        {
            case "status": Show(Page.Status); return true;
            case "http": Show(Page.Http); return true;
            case "terminal": Show(Page.Terminal); return true;
            case "ssh": Show(Page.Ssh); return true;
            case "sessions": Show(Page.Sessions); return true;
            case "setup": Show(Page.Setup); return true;
            case "help": Show(Page.Home); return true;
            case "exit": Close(); return true;
            default: if (text.StartsWith("color ")) { Color(text[6..]); return true; } return false;
        }
    }
    private void Color(string value)
    {
        var mode = value switch { "on" => "ansi", "off" => "plain", _ => value };
        if (mode is not ("auto" or "ansi" or "plain")) { ui.Line("用法：color ansi（强制彩色） / color off（纯文本） / color auto", "warning"); return; }
        ui.Save(ui.Preferences with { Color = mode }); ui.Line("[已保存] 颜色模式：" + mode, "good");
        if (pending != null) ui.Line(prompt, "value"); else Show(page);
    }
    private void Footer()
    {
        if (footerPrinted) return; footerPrinted = true;
        ui.Line(page == Page.Home ? "  输入编号选择；help 重显；exit / 0 退出。颜色异常可输入 color off。"
            : "  输入编号选择；0 / back 返回；help 重显；pr 首页；exit 退出菜单。", "muted");
    }
    private void Close() { open = false; ClearPrompt(); ui.Line("[已退出] 恢复 TShock 普通命令输入。下次输入 pr 重新进入。", "good"); }
    private void Ask(string message, Func<string, bool> callback, bool zero = false, string? canceled = null)
    { pending = callback; prompt = message; zeroIsValue = zero; cancellation = canceled ?? "[已取消] 没有应用本次操作。"; ui.Line(message, "value"); }
    private void Confirm(string description, Action confirmed)
    {
        ui.Line(description, "warning");
        Ask("输入 y 确认 / n 取消；back 返回：", value => {
            if (value.ToLowerInvariant() is "n" or "no" or "否" || value.Length == 0) { ui.Line("[已取消] 没有应用本次操作。", "muted"); return true; }
            if (value.ToLowerInvariant() is not ("y" or "yes" or "是")) { ui.Line("请输入 y 或 n。", "warning"); return false; }
            confirmed(); return true;
        });
    }
    private void Number(string label, int current, int min, int max, Func<int, RouterSettings> updated, string note = "")
    {
        var revision = store.Revision;
        Ask($"{label}：当前 {current}；范围 {min}–{max}。{note} 输入 back 取消：", value => {
            if (!int.TryParse(value, out var number) || number < min || number > max) { ui.Line($"[输入无效] 请输入 {min}–{max} 的整数，可继续重试。", "error"); return false; }
            RequireRevision(revision); Apply(updated(number), $"{label}设为 {number}"); return true;
        }, min == 0);
    }
    private void RequireRevision(string revision)
    { if (store.Revision != revision) { ClearPrompt(); throw new InvalidOperationException("配置已由其他入口修改。本次没有覆盖，请输入 help 读取最新状态后重试。"); } }
    private void Apply(RouterSettings next, string label, string warning = "", bool alwaysConfirm = false)
    {
        next.Validate();
        if (next.HttpPort == engine.GamePort || next.SshPort == engine.GamePort) throw new ArgumentException("目标端口不能与游戏端口相同");
        if (next == Config) { ui.Line("[无需修改] 当前已经是该设置：" + label + "。", "muted"); Footer(); return; }
        var before = Config; var revision = store.Revision;
        var affected = SessionRows().Count(s => (!next.Enabled && before.Enabled && s.Protocol != "HTTP") || (s.Protocol == "SSH" && (!next.SshEnabled || next.SshPort != before.SshPort)) || (s.Protocol == "TERMINAL" && !next.TerminalEnabled));
        void Commit()
        {
            RequireRevision(revision); save(next); ui.Line("[已保存] " + label + "。", "good");
            if (affected > 0) ui.Line($"  已断开 {affected} 条受影响的运维会话；其他入口不受影响。", "warning");
            if (!next.Enabled) ui.Line("  [暂停中] 游戏仍可接入；HTTP 现有连接自然结束，新连接拒绝。", "warning");
            else if (!engine.Listening) ui.Line("  [待重启] 配置已保存，监听器尚未接管，请重启一次 TShock。", "warning");
            if (page == Page.Http) Service("HTTP", next.HttpEnabled);
            if (page == Page.Terminal) { Service("进程终端", next.TerminalEnabled); if (next.TerminalEnabled) ui.Line("  下一步：本页输入 3，查看接入步骤与命令。", "value"); }
            if (page == Page.Ssh) { Service("系统 SSH", next.SshEnabled); if (next.SshEnabled) ui.Line("  下一步：本页输入 5，查看接入步骤与命令。", "value"); }
        }
        if (warning.Length > 0 || affected > 0 || alwaysConfirm) Confirm($"将{label}。" + warning + (affected > 0 ? $" 将断开 {affected} 条运维会话。" : ""), Commit);
        else { Commit(); Footer(); }
    }
    private void Enable(bool terminal)
    {
        if (Config.Enabled && (terminal ? Config.TerminalEnabled : Config.SshEnabled))
        {
            ui.Line("[无需修改] 该入口开关已经开启。", "muted");
            Service(terminal ? "进程终端" : "系统 SSH", true); Footer(); return;
        }
        if (!terminal)
        {
            ui.Line($"[检测中] 本机 SSH 127.0.0.1:{Config.SshPort}…", "value"); var result = ProbeResult(true);
            if (!result.GetProperty("reachable").GetBoolean()) { ui.Line("[未开启] 本机 SSH 端口不可连接。先启动 sshd 或修改端口。", "error"); ui.Line("  面板没有 SSH 服务或账号时，请返回选择“进程终端”。", "warning"); Footer(); return; }
            ui.Line("[端口可达] 后续仍需系统 SSH 账号 / 密钥，尚未验证登录。", "good");
        }
        void Continue()
        {
            var next = terminal ? Config with { Enabled = true, TerminalEnabled = true } : Config with { Enabled = true, SshEnabled = true };
            Apply(next, "开启" + (terminal ? "进程终端" : "系统 SSH"),
                (terminal ? "以 TShock 账号权限执行命令，无需系统 SSH 密码。" : "仍需在 SSH 客户端完成系统登录。") + (!Config.Enabled ? " 总开关将恢复，其他已配置开启的入口也会恢复。" : ""), true);
        }
        if (!HasCredential) { ui.Line("[第一步] 先生成插件接入凭据，不是填写系统 SSH 密码。", "warning"); Generate(Continue); }
        else Continue();
    }
    private void Generate(Action? next)
    {
        var revision = store.Revision;
        Confirm(HasCredential ? "轮换后旧凭据立即失效，SSH 与进程终端会话都会断开。" : "将生成两种运维入口共用的接入凭据，原文只显示这一次。", () => {
            RequireRevision(revision); var secret = engine.Change(() => store.Rotate(revision));
            ui.Line(); ui.Line("[凭据已生成] 请复制到运维电脑的凭据文件。", "good");
            ui.Line("  ----- 接入凭据（仅此次显示）-----", "title"); ui.Line(secret, "secret"); ui.Line("  --------------------------------", "title");
            Ask("保存好后按回车继续；back 返回。", value => {
                if (value.Length != 0 && value.ToLowerInvariant() is not ("ok" or "saved" or "已保存")) { ui.Line("请保存好凭据后按回车继续，或输入 back 返回。", "warning"); return false; }
                ui.Line("[已配置] 原文不再重复显示；遗失时可重新轮换。", "good"); if (next != null) next(); return true;
            }, canceled: "[已返回] 新凭据已经生效，不会回滚；原文不会再次显示。");
        });
    }
    private JsonElement ProbeResult(bool ssh) => JsonSerializer.SerializeToElement(engine.ProbeAsync().GetAwaiter().GetResult(), RouterStore.Json).GetProperty(ssh ? "ssh" : "http");
    private void Probe(bool ssh)
    {
        ui.Line("[检测中] 仅检查本机目标，不修改配置…", "value"); var result = ProbeResult(ssh); var ok = result.GetProperty("reachable").GetBoolean();
        ui.Pair(ssh ? "系统 SSH 目标" : "HTTP 目标", result.GetProperty("target").GetString() + (ok ? "  [端口可达]" : "  [不可达] " + result.GetProperty("error").GetString()), ok ? "good" : "error");
        if (ssh) ui.Line("  端口可达不等于系统 SSH 登录成功；进程终端不依赖此端口。", "muted"); Footer();
    }
    private Session[] SessionRows() => Snapshot().GetProperty("sessions").EnumerateArray().Select(s => new Session(s.GetProperty("id").GetString()!, s.GetProperty("protocol").GetString()!, s.GetProperty("peer").GetString()!, s.GetProperty("startedAt").GetDateTimeOffset(), s.GetProperty("bytesUp").GetInt64(), s.GetProperty("bytesDown").GetInt64())).OrderBy(s => s.Started).ToArray();
    private static string Bytes(long value) => value >= 1048576 ? $"{value / 1048576d:0.0} MiB" : value >= 1024 ? $"{value / 1024d:0.0} KiB" : $"{value} B";
    private sealed record Session(string Id, string Protocol, string Peer, DateTimeOffset Started, long Up, long Down);
}
