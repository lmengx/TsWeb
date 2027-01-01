using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;
using Newtonsoft.Json;
using Rests;
using Terraria;
using Terraria.Localization;

namespace TsWebBase;

// Runs in the selected game server, including before its first world/tick.
internal sealed class WorldStartup : IDisposable
{
    private readonly object gate = new();
    private readonly string session = Guid.NewGuid().ToString("N");
    private string stage = "idle", message = "", operation = "";
    private bool disposed;
    private volatile bool ready;
    private readonly Lazy<string[]> unsupported = new(() =>
    {
        using var stream = typeof(WorldStartup).Assembly.GetManifestResourceStream("TsWebBase.WorldSeeds")!;
        using var reader = new StreamReader(stream, Encoding.UTF8);
        var codes = Newtonsoft.Json.Linq.JArray.Parse(reader.ReadToEnd()).Select(row => row["seed"]!.ToString());
        return codes.Where(code => !WorldGen.SecretSeed.CheckInputForSecretSeed(code, out _)).ToArray();
    });
    private static string Full(string p) => Path.GetFullPath(p);
    private static string ProgramWorlds => Path.Combine(AppContext.BaseDirectory, "world");
    // The native `n` menu calls WorldFile.CreateMetadata -> GetWorldPathFromName.
    // Resolve when requested: TShock/config hooks may change the path after Base construction.
    private static string DefaultWorlds => Path.GetDirectoryName(Full(Main.GetWorldPathFromName("__tsweb_directory_probe__", false)))!;
    private string[] Directories() => new[] { DefaultWorlds, Full(ProgramWorlds) }.Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
    internal void Tick() { if (!string.IsNullOrWhiteSpace(Main.worldPathName) && Main.tile != null) ready = true; }
    private static object DirectoryInfo(string dir, int index)
    {
        string? error = null;
        object[] worlds = [];
        try { if (Directory.Exists(dir)) worlds = Directory.GetFiles(dir, "*.wld").OrderBy(p => p, StringComparer.OrdinalIgnoreCase).Select(p => (object)new { name = Path.GetFileNameWithoutExtension(p), path = p, bytes = new FileInfo(p).Length, modified = File.GetLastWriteTimeUtc(p) }).ToArray(); }
        catch (Exception e) { error = e.Message; }
        return new { path = dir, label = index == 0 ? "泰拉瑞亚默认目录（n 新建）" : "TShock 程序目录 / world", worlds, error };
    }
    public object Read(RestRequestArgs _)
    {
        lock (gate)
        {
            var directories = Directories();
            return new { status = "200", session, ready, stage = ready ? "ready" : stage, message, operation, progress = Main.statusText, world = ready ? Main.worldName : "", seed = ready ? Main.ActiveWorldFileData.GetFullSeedText() : "", port = Netplay.ListenPort, maxPlayers = TShockAPI.TShock.Config.Settings.MaxSlots, passwordSet = !string.IsNullOrEmpty(TShockAPI.TShock.Config.Settings.ServerPassword), supported = OperatingSystem.IsWindows(), unsupportedSeeds = unsupported.Value, defaultDirectory = directories[0], directories = directories.Select(DirectoryInfo).ToArray() };
        }
    }
    private sealed class StartRequest
    {
        public string session = "", requestId = "", directory = "", worldPath = "", name = "", seed = "", password = "";
        public bool create;
        public int size = 2, difficulty, evil = 1, port = 7777, maxPlayers = 16;
    }
    public object Start(RestRequestArgs args)
    {
        try
        {
            if (!string.Equals(args.Request.Method, "POST", StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("世界启动只接受 POST 请求");
            string? payload = args.Request.Form?["payload"];
            if (payload == null)
            {
                var body = args.Request.Body;
                if (body.CanSeek) body.Position = 0;
                using var reader = new StreamReader(body, Encoding.UTF8, true, 1024, true);
                var buffer = new char[32769];
                int length = reader.ReadBlock(buffer, 0, buffer.Length);
                if (length > 32768) throw new ArgumentException("启动请求过大");
                foreach (var field in new string(buffer, 0, length).Split('&'))
                {
                    var pair = field.Split('=', 2);
                    if (pair.Length == 2 && System.Net.WebUtility.UrlDecode(pair[0]) == "payload")
                        payload = System.Net.WebUtility.UrlDecode(pair[1]);
                }
            }
            var r = JsonConvert.DeserializeObject<StartRequest>(payload ?? "") ?? throw new ArgumentException("缺少启动参数");
            lock (gate)
            {
                if (r.session != session || disposed) throw new InvalidOperationException("游戏服连接已变化，请刷新世界列表");
                if (r.requestId.Length is < 16 or > 100) throw new ArgumentException("无效的请求标识");
                if (operation == r.requestId) return new { status = "200", success = true, operation, stage };
                if (ready || stage != "idle") throw new InvalidOperationException("已有世界启动操作，请查看当前进度");
                if (r.port is < 1 or > 65535 || r.maxPlayers is < 1 or > 255) throw new ArgumentException("端口或人数范围无效");
                if (r.size is < 1 or > 3 || r.difficulty is < 0 or > 3 || r.evil is < 1 or > 2) throw new ArgumentException("世界参数无效");
                foreach (var text in new[] { r.name, r.seed, r.password }) if (text.Any(char.IsControl)) throw new ArgumentException("参数不能包含换行或控制字符");
                if (r.password.Length > 64 || r.seed.Length > 4096) throw new ArgumentException("密码或种子过长");
                var normalizedSeed = r.create ? NormalizeSeed(r) : "";
                var dir = Directories().FirstOrDefault(d => string.Equals(d, Full(r.directory), StringComparison.OrdinalIgnoreCase)) ?? throw new ArgumentException("请选择游戏服提供的存储目录");
                if (r.create && (string.IsNullOrWhiteSpace(r.name) || r.name.Length > 26 || r.name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)) throw new ArgumentException("世界名称须为 1–26 个有效文件名字符");
                var target = r.create ? Path.Combine(dir, WorldFileName(r.name) + ".wld") : Full(r.worldPath);
                if (!string.Equals(Path.GetDirectoryName(target), dir, StringComparison.OrdinalIgnoreCase) || !target.EndsWith(".wld", StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("世界文件不在所选目录中");
                if (r.create ? File.Exists(target) : !File.Exists(target)) throw new ArgumentException(r.create ? "同名世界已存在，请换个名称" : "世界文件已不存在，请刷新列表");
                // Check before consuming any input. A busy port must not strand the menu.
                using (var socket = new System.Net.Sockets.Socket(System.Net.Sockets.AddressFamily.InterNetwork, System.Net.Sockets.SocketType.Stream, System.Net.Sockets.ProtocolType.Tcp))
                { socket.ExclusiveAddressUse = true; socket.Bind(new System.Net.IPEndPoint(System.Net.IPAddress.Any, r.port)); }
                Native.AssertWorldMenu();
                Directory.CreateDirectory(dir);
                Main.WorldPath = dir;
                Main.LoadWorlds();
                var index = r.create ? -1 : Main.WorldList.FindIndex(w => string.Equals(Full(w.Path), target, StringComparison.OrdinalIgnoreCase) && w.IsValid);
                if (!r.create && index < 0) throw new ArgumentException("世界文件损坏或不受当前游戏版本支持");
                operation = r.requestId; stage = r.create ? "generating" : "loading"; message = "";
                try
                {
                    if (r.create)
                    {
                        Native.Send(new[] { Language.GetTextValue("CLI.NewWorld_Command"), r.size.ToString(), (r.difficulty + 1).ToString(), (r.evil + 1).ToString(), r.name, normalizedSeed });
                        _ = Task.Run(() => FinishNewWorld(r, target));
                    }
                    else SendConnection(r, index);
                }
                catch { operation = ""; stage = "idle"; throw; }
                return new { status = "200", success = true, operation, stage };
            }
        }
        catch (Exception e) { return new { status = e is ArgumentException ? "400" : "409", error = e is System.Net.Sockets.SocketException ? "游戏端口被占用，请选择其他端口" : e.Message }; }
    }
    // The native menu names the file through Main.GetWorldPathFromName (see mfwh_GetWorldPathFromName),
    // which replaces invalid file name characters with '-', spaces and dots with '_'. Predicting the same
    // name keeps the existence check and the generation poll on the path the game actually writes;
    // otherwise a name such as "我的 世界" is stored as "我的_世界.wld" and never shows up as generated.
    internal static string WorldFileName(string name)
    {
        var invalid = Path.GetInvalidFileNameChars();
        var characters = name.Select(c => Array.IndexOf(invalid, c) >= 0 ? '-' : c == ' ' ? '_' : c).ToArray();
        return new string(characters).Replace('.', '_').Replace('*', '_');
    }
    private static string NormalizeSeed(StartRequest r)
    {
        // Always use the game's copied-seed parser, bypassing the interactive flags menu.
        var seed = r.seed.Trim();
        if (!System.Text.RegularExpressions.Regex.IsMatch(seed, @"^[123]\.[1234]\.[12]\.\d+\."))
        {
            var option = Terraria.WorldBuilding.WorldGenerationOptions.GetOptionFromSeedText(seed);
            var index = option == null ? -1 : Terraria.IO.WorldFileData.seedOptionsInOrder.IndexOf(option);
            if (index >= 0) seed = $"{r.size}.{r.difficulty + 1}.{r.evil}.{(index == 7 ? 255 : 1 << index)}.{Random.Shared.Next(1, int.MaxValue)}";
            else if (WorldGen.SecretSeed.CheckInputForSecretSeed(seed, out _)) seed += "|" + Random.Shared.Next(1, int.MaxValue);
        }
        if (!System.Text.RegularExpressions.Regex.IsMatch(seed, @"^[123]\.[1234]\.[12]\.\d+\."))
            seed = $"{r.size}.{r.difficulty + 1}.{r.evil}.0.{(seed.Length == 0 ? Random.Shared.Next(1, int.MaxValue).ToString() : seed)}";
        var parts = seed.Split('.', 5);
        if (!int.TryParse(parts[3], out var mask) || mask < 0 || mask > 511) throw new ArgumentException("特殊世界标志须为 0–511");
        var codes = parts[4].Split('|');
        if (string.IsNullOrWhiteSpace(codes[^1]) || codes[^1].Length > Terraria.IO.WorldFileData.MAX_USER_SEED_TEXT_LENGTH) throw new ArgumentException("基础种子为空或过长");
        foreach (var code in codes.Take(codes.Length - 1))
            if (!WorldGen.SecretSeed.CheckInputForSecretSeed(code, out _)) throw new ArgumentException($"当前游戏版本不支持种子效果：{code}");
        return seed;
    }
    private static string[] ConnectionLines(StartRequest r, int index) => [(index + 1).ToString(), r.maxPlayers.ToString(), r.port.ToString(), Language.GetTextValue("CLI.ShortNo"), r.password];
    private static void SendConnection(StartRequest r, int index)
    {
        var settings = TShockAPI.TShock.Config.Settings;
        var previousSlots = settings.MaxSlots;
        var previousPassword = settings.ServerPassword;
        settings.MaxSlots = r.maxPlayers;
        settings.ServerPassword = r.password;
        try { Native.Send(ConnectionLines(r, index)); }
        catch { settings.MaxSlots = previousSlots; settings.ServerPassword = previousPassword; throw; }
    }
    private async Task FinishNewWorld(StartRequest r, string target)
    {
        try
        {
            var deadline = DateTime.UtcNow.AddMinutes(15);
            while (DateTime.UtcNow < deadline)
            {
                await Task.Delay(500);
                lock (gate)
                {
                    if (disposed) return;
                    if (!File.Exists(target) || !Native.AtWorldMenu(true)) continue;
                    Main.LoadWorlds();
                    var index = Main.WorldList.FindIndex(w => string.Equals(Full(w.Path), target, StringComparison.OrdinalIgnoreCase) && w.IsValid);
                    if (index < 0) continue;
                    SendConnection(r, index);
                    stage = "loading"; return;
                }
            }
            throw new TimeoutException("世界生成超时，请检查控制台；不会自动重试或重启");
        }
        catch (Exception e) { lock (gate) { stage = "failed"; message = e.Message; } }
    }
    public void Dispose() { lock (gate) disposed = true; }

    private static class Native
    {
        [StructLayout(LayoutKind.Sequential)] private struct Coord { public short x, y; }
        [StructLayout(LayoutKind.Sequential)] private struct Rect { public short left, top, right, bottom; }
        [StructLayout(LayoutKind.Sequential)] private struct Screen { public Coord size, cursor; public short attributes; public Rect window; public Coord maximum; }
        [StructLayout(LayoutKind.Explicit, CharSet = CharSet.Unicode, Size = 20)] private struct Input
        { [FieldOffset(0)] public short type; [FieldOffset(4)] public int down; [FieldOffset(8)] public short repeat; [FieldOffset(10)] public short key; [FieldOffset(12)] public short scan; [FieldOffset(14)] public char character; }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
        [DllImport("kernel32.dll")] private static extern bool GetConsoleScreenBufferInfo(SafeFileHandle output, out Screen screen);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern bool ReadConsoleOutputCharacterW(SafeFileHandle output, [Out] char[] text, uint count, Coord start, out uint read);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern bool WriteConsoleInputW(SafeFileHandle input, Input[] buffer, uint count, out uint written);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern short VkKeyScanW(char c);
        [DllImport("user32.dll")] private static extern uint MapVirtualKeyW(uint key, uint map);
        public static bool AtWorldMenu(bool generated = false)
        {
            if (!OperatingSystem.IsWindows() || (!generated && !string.IsNullOrEmpty(Main.worldPathName))) return false;
            using var output = CreateFileW("CONOUT$", 0x80000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
            if (output.IsInvalid || !GetConsoleScreenBufferInfo(output, out var screen)) return false;
            // Read through the cursor, excluding stale text below it after Console.Clear.
            var length = screen.size.x * screen.cursor.y + screen.cursor.x;
            var start = new Coord { y = (short)Math.Max(0, screen.cursor.y - 200) };
            var text = new char[Math.Max(0, length - screen.size.x * start.y)];
            if (text.Length == 0 || !ReadConsoleOutputCharacterW(output, text, (uint)text.Length, start, out var count)) return false;
            var content = new string(text, 0, (int)count);
            var prompt = content.LastIndexOf(Language.GetTextValue("CLI.ChooseWorld").TrimEnd(), StringComparison.Ordinal);
            if (prompt < 0 || Main.menuMode == 10) return false;
            // Hot injection logs can follow an already-blocked world prompt.
            // Reject later interactive prompts instead of requiring a blank suffix.
            foreach (var key in new[] { "CLI.ChooseSize", "CLI.ChooseDifficulty", "CLI.ChooseEvil", "CLI.EnterWorldName", "CLI.EnterSeed", "CLI.SetInitialMaxPlayers", "CLI.SetInitialPort", "CLI.EnterServerPassword" })
                if (content.LastIndexOf(Language.GetTextValue(key).TrimEnd(), StringComparison.Ordinal) > prompt) return false;
            return true;
        }
        public static void AssertWorldMenu() { if (!AtWorldMenu()) throw new InvalidOperationException("游戏服当前不在世界选择菜单，请确认控制台状态；未发送任何输入"); }
        public static void Send(string[] lines)
        {
            using var handle = CreateFileW("CONIN$", 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
            if (handle.IsInvalid) throw new InvalidOperationException("无法访问游戏服控制台输入");
            string text = string.Join("\r", lines) + "\r";
            var events = new Input[text.Length * 2];
            for (int i = 0; i < text.Length; i++)
            {
                short key = (short)(text[i] == '\r' ? 13 : VkKeyScanW(text[i]) & 255);
                events[i * 2] = new Input { type = 1, down = 1, repeat = 1, key = key, scan = (short)MapVirtualKeyW((uint)key, 0), character = text[i] };
                events[i * 2 + 1] = events[i * 2]; events[i * 2 + 1].down = 0;
            }
            if (!WriteConsoleInputW(handle, events, (uint)events.Length, out var written) || written != events.Length) throw new InvalidOperationException("控制台输入失败，请检查实际状态");
        }
    }
}
