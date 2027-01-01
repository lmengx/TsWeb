using System.Globalization;

namespace TSWebInstaller;

public sealed record InstallOptions(int HttpPort = 0)
{
    public bool ManualRestart { get; init; }

    public static InstallOptions Parse(string value)
    {
        var parts = value.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
        int port = 0;
        bool manual = false;
        for (int i = 0; i < parts.Length; i++)
        {
            if (!manual && parts[i].Equals("-manual", StringComparison.OrdinalIgnoreCase))
                manual = true;
            else if (port == 0 && parts[i].Equals("-httpport", StringComparison.OrdinalIgnoreCase)
                && i + 1 < parts.Length && int.TryParse(parts[++i], NumberStyles.None, CultureInfo.InvariantCulture, out var parsed)
                && parsed is >= 1 and <= 65535)
                port = parsed;
            else
                throw new ArgumentException("用法：tsweb install [-httpport 1234] [-manual]。端口范围 1–65535，省略时复用游戏端口。-manual 表示安装后手动重启游戏服。");
        }
        return new(port) { ManualRestart = manual };
    }

    public (int PanelPort, int RestPort, int HttpPort) Resolve(int gamePort, bool restEnabled, int currentRest)
    {
        // Specifying the game port explicitly retains the shared-listener route.
        var httpPort = HttpPort == gamePort ? 0 : HttpPort;
        var panelPort = httpPort == 0 ? ManagedPanel.FreePort(7878, gamePort) : httpPort;
        if (httpPort != 0 && !ManagedPanel.PortAvailable(panelPort))
            throw new IOException($"HTTP 端口 {panelPort} 已占用，未开始安装；请换一个可用端口。");
        var restPort = restEnabled && currentRest is > 0 and <= 65535 && currentRest != gamePort && currentRest != panelPort
            ? currentRest : ManagedPanel.FreePort(7879, gamePort, panelPort);
        return (panelPort, restPort, httpPort);
    }
}
