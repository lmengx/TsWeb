using System.Text.Json;

namespace TrafficForward;

public sealed partial class RouterConsoleMenu
{
    private void Show(Page target)
    {
        page = target; ClearPrompt(); ui.Line(); ui.Line("----- 流量转发 / " + Title(page) + " -----", "title");
        switch (page)
        {
            case Page.Home:
                Summary(); ui.Line();
                ui.Option("1", "开始设置", "首次使用 / 没有系统 SSH 账号，选这里");
                ui.Option("2", "HTTP 转发", $"127.0.0.1:{engine.HttpPort}");
                ui.Option("3", "进程终端", "TShock 权限，无需系统 SSH 账号");
                ui.Option("4", "系统 SSH", $"本机 sshd :{Config.SshPort}，保留系统登录验证");
                ui.Option("5", "会话与事件", "查看、按编号断开");
                ui.Option("6", "高级设置", "总开关 / 并发 / 超时 / 颜色");
                ui.Option("7", "详细状态");
                if (!HasCredential) ui.Line("  下一步：输入 1，按步骤创建凭据并开启所需入口。", "warning"); break;
            case Page.Setup:
                ui.Line("  先选择运维方式。插件接入凭据不等于系统 SSH 密码。", "muted");
                ui.Option("1", "进程终端（推荐面板服）", "不需要 sshd 或系统 SSH 账号");
                ui.Option("2", "系统 SSH", "已安装 sshd，并且有系统账号 / 密钥");
                ui.Option("3", "仅启用 HTTP 转发", "不开放命令执行入口"); break;
            case Page.Http:
                Service("HTTP", Config.HttpEnabled); ui.Pair("本机目标", $"127.0.0.1:{engine.HttpPort}" + (Config.HttpPort == 0 ? "（自动跟随 REST）" : "（手动指定）"), "value");
                ui.Option("1", "开启 HTTP"); ui.Option("2", "关闭 HTTP", "单端口面板可能失联");
                ui.Option("3", "修改目标端口", "输入 0 自动使用 REST"); ui.Option("4", "检测本机目标"); break;
            case Page.Terminal:
                Service("进程终端", Config.TerminalEnabled); ui.Pair("接入凭据", CredentialLabel, HasCredential ? "good" : "warning");
                ui.Line("  无需系统 SSH 账号；以 TShock 运行账号执行命令，不能提权。", "muted");
                ui.Option("1", "开启进程终端", "缺少凭据时进入分步设置"); ui.Option("2", "关闭进程终端");
                ui.Option("3", "接入步骤与命令"); ui.Option("4", "凭据管理"); break;
            case Page.Ssh:
                Service("系统 SSH", Config.SshEnabled); ui.Pair("本机目标", $"127.0.0.1:{Config.SshPort}", "value");
                ui.Pair("接入凭据", CredentialLabel, HasCredential ? "good" : "warning");
                ui.Line("  仍需要系统 SSH 账号 / 密钥。没有账号请用“进程终端”。", "warning");
                ui.Option("1", "开启系统 SSH", "先检查本机端口"); ui.Option("2", "关闭系统 SSH");
                ui.Option("3", "修改本机 SSH 端口"); ui.Option("4", "检测本机目标"); ui.Option("5", "接入步骤与命令"); ui.Option("6", "凭据管理"); break;
            case Page.Credential:
                ui.Pair("接入凭据", CredentialLabel, HasCredential ? "good" : "warning");
                ui.Line("  原文仅生成时显示，遗失时轮换；状态页不会重复显示。", "muted");
                ui.Option("1", HasCredential ? "轮换凭据" : "生成凭据", "两种运维模式共用"); break;
            case Page.Connection: Connection(); break;
            case Page.Sessions: Sessions(); break;
            case Page.Advanced:
                ui.Pair("总开关", Config.Enabled ? "[开启]" : "[暂停]", Config.Enabled ? "good" : "warning");
                ui.Option("1", "开启总开关"); ui.Option("2", "暂停全部转发", "游戏仍可接入");
                ui.Option("3", "运维并发上限", Config.MaxSshSessions + " 个，新连接生效");
                ui.Option("4", "空闲超时", Config.IdleTimeoutSeconds + " 秒");
                ui.Option("5", "协议识别超时", Config.DetectTimeoutMs + " ms");
                ui.Option("6", "认证握手超时", Config.HandshakeTimeoutMs + " ms");
                ui.Option("7", "颜色模式", ui.Preferences.Color + "；也可输入 color off"); break;
            case Page.Status: DetailedStatus(); break;
        }
        Footer();
    }
    private static string Title(Page value) => value switch { Page.Home => "主菜单", Page.Setup => "开始设置", Page.Http => "HTTP 转发", Page.Terminal => "进程终端", Page.Ssh => "系统 SSH", Page.Credential => "凭据管理", Page.Connection => "接入指南", Page.Sessions => "会话与事件", Page.Advanced => "高级设置", _ => "详细状态" };
    private void Summary()
    {
        ui.Pair("游戏端口", ":" + engine.GamePort, "value");
        ui.Pair("监听器", engine.Listening ? "[已接管]" : "[未接管] 请重启一次 TShock", engine.Listening ? "good" : "warning");
        ui.Pair("总开关", Config.Enabled ? "[开启]" : "[暂停] 开启了配置也不会转发", Config.Enabled ? "good" : "warning");
        Service("HTTP", Config.HttpEnabled); Service("进程终端", Config.TerminalEnabled); Service("系统 SSH", Config.SshEnabled);
    }
    private void Service(string label, bool configured)
    {
        var (text, tone) = !configured ? ("[关闭]", "muted") : !Config.Enabled ? ("[已配置，暂停中] 总开关关闭", "warning") : !engine.Listening ? ("[待重启] 监听器未接管", "warning") : label != "HTTP" && !HasCredential ? ("[未就绪] 缺少接入凭据", "warning") : ("[开启]", "good");
        ui.Pair(label, text, tone);
    }
    private void Dispatch(string text)
    {
        switch (page)
        {
            case Page.Home:
                if (int.TryParse(text, out var number) && number is >= 1 and <= 7) { Show(new[] { Page.Setup, Page.Http, Page.Terminal, Page.Ssh, Page.Sessions, Page.Advanced, Page.Status }[number - 1]); return; } break;
            case Page.Setup:
                if (text == "1") { Show(Page.Terminal); Enable(true); return; }
                if (text == "2") { Show(Page.Ssh); Enable(false); return; }
                if (text == "3") { Show(Page.Http); Apply(Config with { Enabled = true, HttpEnabled = true, SshEnabled = false, TerminalEnabled = false }, "仅开启 HTTP（关闭运维入口）"); return; } break;
            case Page.Http:
                if (text == "1") { Apply(Config with { HttpEnabled = true }, "开启 HTTP"); return; }
                if (text == "2") { Apply(Config with { HttpEnabled = false }, "关闭 HTTP", "单端口面板可能失联；可从 console 的 pr 菜单恢复。"); return; }
                if (text == "3") { Number("HTTP 目标端口", Config.HttpPort, 0, 65535, n => Config with { HttpPort = n }, "0 自动使用 REST。"); return; }
                if (text == "4") { Probe(false); return; } break;
            case Page.Terminal:
                if (text == "1") { Enable(true); return; }
                if (text == "2") { Apply(Config with { TerminalEnabled = false }, "关闭进程终端"); return; }
                if (text is "3" or "4") { returnPage = page; Show(text == "3" ? Page.Connection : Page.Credential); return; } break;
            case Page.Ssh:
                if (text == "1") { Enable(false); return; }
                if (text == "2") { Apply(Config with { SshEnabled = false }, "关闭系统 SSH"); return; }
                if (text == "3") { Number("本机 SSH 端口", Config.SshPort, 1, 65535, n => Config with { SshPort = n }); return; }
                if (text == "4") { Probe(true); return; }
                if (text is "5" or "6") { returnPage = page; Show(text == "5" ? Page.Connection : Page.Credential); return; } break;
            case Page.Credential: if (text == "1") { Generate(null); return; } break;
            case Page.Connection:
                if (text == "1") { Ask("输入公网域名 / IP，不带协议、空格或端口；back 取消：", value => { if (value.Length == 0) throw new ArgumentException("公网地址不能为空"); ui.Save(ui.Preferences with { PublicHost = value }); ui.Line("[已保存] 公网地址：" + value, "good"); return true; }); return; }
                if (text == "2") { Ask($"输入公网游戏端口（当前 {PublicPort}）；back 取消：", value => { if (!int.TryParse(value, out var port) || port is < 1 or > 65535) throw new ArgumentException("端口须为 1–65535"); ui.Save(ui.Preferences with { PublicPort = port }); ui.Line("[已保存] 公网游戏端口：" + port, "good"); return true; }); return; }
                if (text == "3") { Commands(); Footer(); return; } break;
            case Page.Sessions:
                if (text == "1") { Show(Page.Sessions); return; }
                if (text == "2") { Disconnect(); return; }
                if (text == "3") { Events(); Footer(); return; }
                if (text == "n") { sessionPage++; Show(Page.Sessions); return; }
                if (text == "p") { sessionPage = Math.Max(0, sessionPage - 1); Show(Page.Sessions); return; } break;
            case Page.Advanced:
                if (text == "1") { Apply(Config with { Enabled = true }, "开启总开关", "此前配置为开启的 HTTP / 运维入口将一起恢复。"); return; }
                if (text == "2") { Apply(Config with { Enabled = false }, "暂停全部转发", "新 HTTP 连接拒绝，运维会话断开；单端口面板可能失联。"); return; }
                if (text == "3") { Number("运维并发上限", Config.MaxSshSessions, 1, 64, n => Config with { MaxSshSessions = n }); return; }
                if (text == "4") { Number("空闲超时 / 秒", Config.IdleTimeoutSeconds, 30, 86400, n => Config with { IdleTimeoutSeconds = n }); return; }
                if (text == "5") { Number("协议识别超时 / ms", Config.DetectTimeoutMs, 100, 10000, n => Config with { DetectTimeoutMs = n }); return; }
                if (text == "6") { Number("认证握手超时 / ms", Config.HandshakeTimeoutMs, 1000, 30000, n => Config with { HandshakeTimeoutMs = n }); return; }
                if (text == "7") { Ask("输入 auto / ansi / plain；back 取消：", value => { if (value is not ("auto" or "ansi" or "plain")) throw new ArgumentException("请输入 auto / ansi / plain"); ui.Save(ui.Preferences with { Color = value }); ui.Line("[已保存] 颜色模式：" + value, "good"); return true; }); return; } break;
            case Page.Status: if (text == "1") { Show(Page.Status); return; } break;
        }
        ui.Line("[输入无效] 请选择本页编号；help 查看菜单，不会执行为 TShock 命令。", "warning"); Footer();
    }
    private void Connection()
    {
        ui.Line(returnPage == Page.Terminal ? "  进程终端：无需 sshd / 系统账号；使用插件凭据与 TLS 指纹。" : "  系统 SSH：先用插件凭据建立隧道，再用系统账号登录。", "muted");
        ui.Pair("公网地址", ui.Preferences.PublicHost.Length == 0 ? "[未填写] 请填写面板分配的公网域名 / IP" : ui.Preferences.PublicHost, ui.Preferences.PublicHost.Length == 0 ? "warning" : "value");
        ui.Pair("公网游戏端口", PublicPort + "（如果面板映射了其他端口，请修改）", "value");
        ui.Line("  运维电脑准备：Python 3.9+、包内 port-router-client.py、凭据文件。", "muted");
        ui.Option("1", "填写公网地址"); ui.Option("2", "修改公网游戏端口"); ui.Option("3", "显示可复制的连接命令");
    }
    private void Commands()
    {
        if (!HasCredential) { ui.Line("[尚不能接入] 请先返回“凭据管理”生成凭据。", "warning"); return; }
        if (ui.Preferences.PublicHost.Length == 0) { ui.Line("[缺少地址] 先输入 1 填写公网域名 / IP。不会把本机地址猜成公网地址。", "warning"); return; }
        var terminal = returnPage == Page.Terminal; var host = ui.Preferences.PublicHost.Trim('[', ']');
        ui.Line("  在运维电脑执行；router-credential.txt 中仅放保存的凭据。", "muted");
        if (terminal)
        {
            Service("进程终端", Config.TerminalEnabled);
            ui.Line($"python port-router-client.py --host {host} --port {PublicPort} --credential-file router-credential.txt --terminal --fingerprint {Snapshot().GetProperty("terminalFingerprint").GetString()}", "value");
            ui.Line("  Linux 客户端可用 python3；--exec \"命令\" 执行单条命令。", "muted");
        }
        else
        {
            Service("系统 SSH", Config.SshEnabled);
            ui.Line($"python port-router-client.py --host {host} --port {PublicPort} --credential-file router-credential.txt --listen 2222", "value");
            ui.Line($"ssh -p 2222 -o HostKeyAlias={host.Replace(':', '-')}-system-ssh 系统用户名@127.0.0.1", "value");
            ui.Line("  第一条保持运行，再开一个终端执行第二条，完成系统 SSH 登录。", "muted");
        }
    }
    private void Sessions()
    {
        var rows = SessionRows(); sessionPage = Math.Min(sessionPage, Math.Max(0, (rows.Length - 1) / 6)); displayedSessions = rows.Skip(sessionPage * 6).Take(6).ToArray();
        ui.Pair("当前会话", $"{rows.Length} 条；第 {sessionPage + 1} / {Math.Max(1, (rows.Length + 5) / 6)} 页", "value");
        if (rows.Length == 0) ui.Line("  暂无活跃转发会话。原生游戏连接不在此列表中。", "muted");
        for (var i = 0; i < displayedSessions.Length; i++)
        {
            var s = displayedSessions[i]; ui.Line($"  #{i + 1}  {s.Protocol}  {s.Peer}", "value");
            ui.Line($"      持续 {Math.Max(0, (int)(DateTimeOffset.UtcNow - s.Started).TotalSeconds)} 秒  上行 {Bytes(s.Up)} / 下行 {Bytes(s.Down)}  ID {s.Id}", "muted");
        }
        ui.Option("1", "刷新列表"); ui.Option("2", "按 # 会话编号断开"); ui.Option("3", "最近事件（最多 6 条）"); if (rows.Length > 6) ui.Line("  n 下一页 / p 上一页", "muted");
    }
    private void Disconnect()
    {
        if (displayedSessions.Length == 0) { ui.Line("[无需操作] 暂无会话，请输入 1 刷新。", "muted"); Footer(); return; }
        var choices = displayedSessions.ToArray();
        Ask($"输入本页会话的 # 编号 1–{choices.Length}，back 取消：", value => {
            if (!int.TryParse(value.TrimStart('#'), out var index) || index < 1 || index > choices.Length) { ui.Line("[编号无效] 请按刚显示的 # 会话列表选择。", "warning"); return false; }
            var session = choices[index - 1];
            Confirm($"断开 {session.Protocol} / {session.Peer} / {session.Id}？" + (session.Protocol == "TERMINAL" ? " 终端子进程也会结束。" : ""), () => ui.Line(engine.Disconnect(session.Id) ? "[已断开] 指定会话。" : "[已结束] 该会话已关闭，无需再操作。", "good")); return true;
        });
    }
    private void Events()
    {
        var events = Snapshot().GetProperty("events").EnumerateArray().Take(6).ToArray(); if (events.Length == 0) ui.Line("  暂无事件。", "muted");
        foreach (var entry in events)
        {
            var kind = entry.GetProperty("kind").GetString(); ui.Line($"  {entry.GetProperty("at").GetDateTimeOffset().ToLocalTime():HH:mm:ss}  {entry.GetProperty("message").GetString()}", kind is "error" or "denied" ? "error" : kind == "config" ? "muted" : "good");
        }
    }
    private void DetailedStatus()
    {
        Summary(); var data = Snapshot(); var counters = data.GetProperty("counters");
        ui.Pair("HTTP 目标", data.GetProperty("httpTarget").GetString()!, "value"); ui.Pair("SSH 目标", data.GetProperty("sshTarget").GetString()!, "value");
        ui.Pair("接入凭据", CredentialLabel, HasCredential ? "good" : "warning");
        ui.Pair("运行系统", data.GetProperty("platform").GetString()!); ui.Pair("终端执行账号", data.GetProperty("processIdentity").GetString()!); ui.Pair("工作目录", data.GetProperty("processDirectory").GetString()!);
        ui.Pair("HTTP / 运维累计", $"{counters.GetProperty("http").GetInt64()} / {counters.GetProperty("ssh").GetInt64()} 次");
        ui.Pair("流量上行 / 下行", $"{Bytes(counters.GetProperty("bytesUp").GetInt64())} / {Bytes(counters.GetProperty("bytesDown").GetInt64())}");
        ui.Pair("活跃运维 / 上限", $"{SessionRows().Count(s => s.Protocol != "HTTP")} / {Config.MaxSshSessions}");
        ui.Pair("终端 TLS 指纹", data.GetProperty("terminalFingerprint").GetString()!, "value");
        if (data.GetProperty("lastError").ValueKind == JsonValueKind.String) ui.Pair("最近错误", data.GetProperty("lastError").GetString()!, "error");
        ui.Option("1", "刷新状态");
    }
}
