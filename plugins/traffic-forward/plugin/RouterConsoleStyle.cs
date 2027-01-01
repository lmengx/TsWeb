using System.Text.Json;
using System.Runtime.InteropServices;

namespace TrafficForward;

public sealed record RouterConsolePreferences(string Color = "auto", string PublicHost = "", int PublicPort = 0);

public sealed class RouterConsoleStyle(TextWriter output, string directory)
{
    private readonly string path = Path.Combine(directory, "console.json");
    private RouterConsolePreferences? preferences;
    private bool? nativeAnsi;
    public RouterConsolePreferences Preferences
    {
        get
        {
            if (preferences != null) return preferences;
            try { var value = File.Exists(path) ? JsonSerializer.Deserialize<RouterConsolePreferences>(File.ReadAllText(path), RouterStore.Json) ?? new() : new(); Validate(value); return preferences = value; }
            catch { return preferences = new(); }
        }
    }
    public bool UsesAnsi
    {
        get
        {
            if (Preferences.Color == "plain") return false;
            var supported = EnableNativeAnsi();
            return Preferences.Color == "ansi" || supported && Environment.GetEnvironmentVariable("NO_COLOR") == null && Environment.GetEnvironmentVariable("TERM") != "dumb";
        }
    }
    private bool EnableNativeAnsi()
    {
        if (!OperatingSystem.IsWindows() || Console.IsOutputRedirected || !ReferenceEquals(output, Console.Out)) return true;
        if (nativeAnsi is bool enabled) return enabled;
        try { var handle = GetStdHandle(-11); return (nativeAnsi = GetConsoleMode(handle, out var mode) && SetConsoleMode(handle, mode | 4)).Value; }
        catch { return (nativeAnsi = false).Value; }
    }
    [DllImport("kernel32.dll")] private static extern IntPtr GetStdHandle(int handle);
    [DllImport("kernel32.dll")] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool GetConsoleMode(IntPtr handle, out uint mode);
    [DllImport("kernel32.dll")] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool SetConsoleMode(IntPtr handle, uint mode);
    public void Save(RouterConsolePreferences value)
    {
        Validate(value); var temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            var options = new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write };
            if (!OperatingSystem.IsWindows()) options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
            using (var file = new FileStream(temp, options)) { file.Write(System.Text.Encoding.UTF8.GetBytes(JsonSerializer.Serialize(value, RouterStore.Json))); file.Flush(true); }
            File.Move(temp, path, true); preferences = value;
        }
        finally { if (File.Exists(temp)) File.Delete(temp); }
    }
    private static void Validate(RouterConsolePreferences value)
    {
        if (value.Color is not ("auto" or "ansi" or "plain") || value.PublicPort is < 0 or > 65535) throw new ArgumentException("控制台设置无效");
        if (value.PublicHost.Length > 253 || value.PublicHost.Any(c => !(char.IsAsciiLetterOrDigit(c) || c is '.' or '-' or ':' or '[' or ']'))) throw new ArgumentException("公网地址只填写域名或 IP，不带 http://、空格或端口");
        var host = value.PublicHost.Trim('[', ']');
        if (host.Length > 0 && !System.Net.IPAddress.TryParse(host, out _) && Uri.CheckHostName(host) != UriHostNameType.Dns) throw new ArgumentException("请输入有效的公网域名或 IP");
    }
    public string Paint(string text, string tone = "normal")
    {
        if (!UsesAnsi) return text;
        var code = tone switch { "title" => "1;36", "good" => "32", "warning" => "33", "error" => "31", "muted" => "90", "value" => "36", "secret" => "1;33", _ => "0" };
        return $"\u001b[{code}m{text}\u001b[0m";
    }
    public void Line(string text = "", string tone = "normal") => output.WriteLine(Paint(text, tone));
    public void Pair(string label, string value, string tone = "normal") => output.WriteLine($"  {label}  {Paint(value, tone)}");
    public void Option(string key, string label, string detail = "") => output.WriteLine($"  {Paint("[" + key + "]", "value")} {label}" + (detail.Length == 0 ? "" : $"  {Paint(detail, "muted")}"));
}
