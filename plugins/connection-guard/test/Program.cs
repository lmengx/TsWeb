using System.Collections;
using System.Diagnostics;
using System.Net;
using System.Reflection;
using ConnectionGuard;
using Terraria;
using Terraria.Net;
using Terraria.Net.Sockets;
using TerrariaApi.Server;

static partial class Program
{
    private static readonly Type Core = typeof(GuardCore);
    private const BindingFlags PrivateStatic = BindingFlags.NonPublic | BindingFlags.Static;
    private static int _passed;
    private static long _now;
    private static GuardConfig _config = new();
    private static readonly ConnectionGuardPlugin Plugin = new(new Terraria.Main());
    static void Main()
    {
        Run("同IP四个只清理一个，保留地址与Socket", () => {
            for (int i = 0; i < 4; i++) Add(i, "198.51.100.1");
            Scan();
            Assert(Pending() == 1);
            Assert(Netplay.Clients.Take(4).All(c => ((FakeSocket)c.Socket!).Closes == 0 && c.Socket.GetRemoteAddress() != null));
        });
        Run("全局二十一个只清理一个", () => {
            for (int i = 0; i < 21; i++) Add(i, $"198.51.100.{i + 1}");
            Scan(); Assert(Pending() == 1);
        });
        Run("在线玩家不参与挂起清理", () => {
            for (int i = 0; i < 50; i++) Add(i, "198.51.100.1", 10);
            Scan(); Advance(20); Scan(); Assert(Pending() == 0);
        });
        Run("同槽位新Socket不继承旧超时", () => {
            Add(0, "198.51.100.1"); Scan(); Advance(11);
            Netplay.Clients[0].Socket = new FakeSocket("198.51.100.1");
            Scan(); Assert(Pending() == 0);
            Advance(10); Scan(); Assert(Pending() == 1);
        });
        Run("同槽位新RemoteClient不继承旧超时", () => {
            Add(0, "198.51.100.1"); Scan(); Advance(11);
            Add(0, "198.51.100.1"); Scan(); Assert(Pending() == 0);
        });
        Run("握手推进后取消旧超时", () => {
            Add(0, "198.51.100.1"); Scan(); Advance(11);
            Netplay.Clients[0].State = 1; Scan(); Assert(Pending() == 0);
        });
        Run("执行前重新复核Socket身份和状态", () => {
            Add(0, "198.51.100.1");
            var c = Netplay.Clients[0];
            var type = Core.GetNestedType("Candidate", BindingFlags.NonPublic)!;
            var candidate = Activator.CreateInstance(type, 0, c, c.Socket!, "198.51.100.1", _now)!;
            c.Socket = new FakeSocket("198.51.100.2");
            Assert(!(bool)Invoke("RequestTermination", candidate)!);
            c.State = 10;
            candidate = Activator.CreateInstance(type, 0, c, c.Socket!, "198.51.100.2", _now)!;
            Assert(!(bool)Invoke("RequestTermination", candidate)!);
        });
        Run("白名单与IPv6回环不误伤", () => {
            _config.IpWhiteList.Add("198.51.100.1");
            for (int i = 0; i < 10; i++) Add(i, "198.51.100.1");
            Add(11, "::1"); Scan(); Advance(20); Scan(); Assert(Pending() == 0);
        });
        Run("已请求断开不重复处理", () => {
            Add(0, "198.51.100.1"); Scan(); Advance(11); Scan();
            Assert(Pending() == 1); Scan(); Assert(Pending() == 1);
        });
        Run("全局上限小于可用槽位", () => {
            Terraria.Main.maxNetPlayers = 4; _config.MaxHangingPerIp = 10;
            for (int i = 0; i < 4; i++) Add(i, $"198.51.100.{i + 1}");
            Scan(); Assert(Pending() == 1);
        });
        Run("旧配置恢复开关为true也不启动接收循环", () => {
            _config.RestoreListening = true; Netplay.IsListening = false;
            Scan(); Scan(); Assert(((FakeSocket)Netplay.TcpListener!).Starts == 0);
        });
        Run("主线程调度按间隔执行且禁用后不清理", () => {
            Add(0, "198.51.100.1"); Set("_lastScan", Stopwatch.GetTimestamp());
            ServerApi.Hooks.GameUpdate.Fire(); Assert(((IDictionary)Get("_suspects")!).Count == 0);
            Set("_lastScan", Stopwatch.GetTimestamp() - 2 * Stopwatch.Frequency);
            ServerApi.Hooks.GameUpdate.Fire(); Assert(((IDictionary)Get("_suspects")!).Count == 1);
            _config.Enabled = false;
            Set("_lastScan", Stopwatch.GetTimestamp() - 20 * Stopwatch.Frequency);
            ServerApi.Hooks.GameUpdate.Fire(); Assert(Pending() == 0);
            Assert(((IDictionary)Get("_suspects")!).Count == 0);
        });
        Run("并发扫描跳过，卸载移除回调", () => {
            Add(0, "198.51.100.1");
            var entered = new ManualResetEventSlim(); var release = new ManualResetEventSlim();
            ((FakeSocket)Netplay.Clients[0].Socket!).OnConnected = () => { entered.Set(); Assert(release.Wait(5000)); };
            Set("_lastScan", Stopwatch.GetTimestamp() - 2 * Stopwatch.Frequency);
            var first = Task.Run(ServerApi.Hooks.GameUpdate.Fire);
            Assert(entered.Wait(5000));
            var second = Task.Run(ServerApi.Hooks.GameUpdate.Fire);
            bool skipped = second.Wait(2000);
            release.Set(); Assert(first.Wait(5000)); Assert(skipped);
            GuardCore.Dispose(); Assert(ServerApi.Hooks.GameUpdate.Count == 0);
            Assert(((IDictionary)Get("_suspects")!).Count == 0);
        });
        Run("限流窗口过期与IP缓存上限", () => {
            _config.MaxConnectionsPerWindow = 2;
            Assert((bool)Invoke("CheckRate", "198.51.100.1", _now, _config)!);
            Assert((bool)Invoke("CheckRate", "198.51.100.1", _now, _config)!);
            Assert(!(bool)Invoke("CheckRate", "198.51.100.1", _now, _config)!);
            Advance(5); Assert((bool)Invoke("CheckRate", "198.51.100.1", _now, _config)!);
            for (int i = 0; i < 5000; i++) Invoke("CheckRate", $"test-{i}", _now, _config);
            Assert(((IDictionary)Get("_connectTimes")!).Count <= 4096);
            Advance(6); Invoke("FlushRateStats", _now, _config);
            Assert(((IDictionary)Get("_connectTimes")!).Count == 0);
        });
        Run("总开关同时关闭进槽前限流", () => {
            _config.RateLimitEnabled = true; _config.Enabled = false;
            var origType = Core.GetNestedType("OrigOnConnectionAccepted", BindingFlags.NonPublic)!;
            var orig = Delegate.CreateDelegate(origType, typeof(Program).GetMethod(nameof(Allowed), BindingFlags.NonPublic | BindingFlags.Static)!);
            var socket = new FakeSocket("198.51.100.1");
            for (int i = 0; i < 20; i++) Invoke("OnConnectionAcceptedHook", orig, socket);
            Assert(socket.Closes == 0 && socket.Allowed == 20);
        });
        Run("启用限流时只在入槽前拒绝，白名单仍放行", () => {
            _config.RateLimitEnabled = true; _config.MaxConnectionsPerWindow = 2;
            var origType = Core.GetNestedType("OrigOnConnectionAccepted", BindingFlags.NonPublic)!;
            var orig = Delegate.CreateDelegate(origType, typeof(Program).GetMethod(nameof(Allowed), BindingFlags.NonPublic | BindingFlags.Static)!);
            var sockets = Enumerable.Range(0, 3).Select(_ => new FakeSocket("198.51.100.1")).ToArray();
            foreach (var socket in sockets) Invoke("OnConnectionAcceptedHook", orig, socket);
            Assert(sockets[0].Allowed == 1 && sockets[1].Allowed == 1 && sockets[2].Closes == 1 && sockets[2].Allowed == 0);
            _config.IpWhiteList.Add("198.51.100.1");
            var trusted = new FakeSocket("198.51.100.1"); Invoke("OnConnectionAcceptedHook", orig, trusted);
            Assert(trusted.Allowed == 1 && trusted.Closes == 0);
        });
        Run("同线程递归扫描跳过", () => {
            Add(0, "198.51.100.1");
            int calls = 0;
            ((FakeSocket)Netplay.Clients[0].Socket!).OnConnected = () => {
                calls++;
                Set("_lastScan", Stopwatch.GetTimestamp() - 2 * Stopwatch.Frequency);
                ServerApi.Hooks.GameUpdate.Fire();
            };
            Set("_lastScan", Stopwatch.GetTimestamp() - 2 * Stopwatch.Frequency);
            ServerApi.Hooks.GameUpdate.Fire(); Assert(calls == 1);
        });
        Run("未知地址不被合并成共同IP", () => {
            for (int i = 0; i < 25; i++) Netplay.Clients[i] = new() { Socket = new FakeSocket(null) };
            Scan(); Advance(20); Scan(); Assert(Pending() == 0);
        });
        Run("单个Socket地址异常不阻断其他连接清理", () => {
            Add(0, "198.51.100.1"); Add(1, "198.51.100.2");
            ((FakeSocket)Netplay.Clients[0].Socket!).ThrowAddress = true;
            Scan(); Advance(20); Scan();
            Assert(!Netplay.Clients[0].PendingTermination && Netplay.Clients[1].PendingTermination);
        });
        Run("连接风暴下清理日志有数量上限", () => {
            _config.LogKicks = true; _config.MaxHangingPerIp = 100; _config.MaxHangingGlobal = 100;
            for (int i = 0; i < 30; i++) Add(i, "198.51.100.1");
            Scan(); Advance(20);
            int logs = 0; TShockAPI.TShock.Log.OnMessage = _ => logs++;
            try { Scan(); Assert(Pending() == 30 && logs == 9); }
            finally { TShockAPI.TShock.Log.OnMessage = null; }
        });
        RunPacketTests();
        Run("重复实例卸载不会移除活动核心", () => {
            GuardCore.Dispose();
            var owner = new ConnectionGuardPlugin(new Terraria.Main()); owner.Initialize();
            var duplicate = new ConnectionGuardPlugin(new Terraria.Main());
            bool rejected=false;
            try { duplicate.Initialize(); } catch (InvalidOperationException) { rejected=true; }
            typeof(ConnectionGuardPlugin).GetMethod("Dispose", BindingFlags.NonPublic | BindingFlags.Instance)!.Invoke(duplicate, new object[]{true});
            Assert(rejected && ServerApi.Hooks.GameUpdate.Count==1);
            typeof(ConnectionGuardPlugin).GetMethod("Dispose", BindingFlags.NonPublic | BindingFlags.Instance)!.Invoke(owner, new object[]{true});
            Assert(ServerApi.Hooks.GameUpdate.Count==0);
        });
        GuardCore.Dispose();
        Console.WriteLine($"PASS: {_passed} regression scenarios (actual plugin sources, stubbed host; no server started)");
    }
    private static void Run(string name, Action action)
    {
        GuardCore.Dispose(); GuardCore.Initialize(Plugin);
        _config = new() { LogKicks = false, WarnOnListenStop = false }; Set("_config", _config);
        Netplay.Clients = Enumerable.Range(0, 256).Select(_ => new RemoteClient()).ToArray();
        NetMessage.buffer = Enumerable.Range(0, 257).Select(_ => new MessageBuffer()).ToArray();
        _originalCalls = 0; _onOriginal = null;
        Netplay.TcpListener = new FakeSocket(null); Netplay.IsListening = true; Netplay.Disconnect = false;
        Terraria.Main.netMode = 2; Terraria.Main.maxNetPlayers = 256; _now = Stopwatch.GetTimestamp();
        action(); _passed++; Console.WriteLine($"PASS {name}");
    }
    private static void Allowed(ISocket socket) => ((FakeSocket)socket).Allowed++;
    private static void Add(int slot, string ip, int state = 0) => Netplay.Clients[slot] = new() { State = state, Socket = new FakeSocket(ip) };
    private static int Pending() => Netplay.Clients.Count(c => c.PendingTermination);
    private static void Advance(int seconds) => _now += seconds * Stopwatch.Frequency;
    private static void Scan() => Invoke("DoScan", _now, _config);
    private static object? Invoke(string method, params object[] args) => Core.GetMethod(method, PrivateStatic)!.Invoke(null, args);
    private static object? Get(string field) => Core.GetField(field, PrivateStatic)!.GetValue(null);
    private static void Set(string field, object value) => Core.GetField(field, PrivateStatic)!.SetValue(null, value);
    private static void Assert(bool result) { if (!result) throw new Exception("Regression assertion failed"); }
}
sealed class FakeSocket(string? ip) : ISocket
{
    public int Closes;
    public int Starts;
    public int Allowed;
    public bool ThrowAddress;
    public Action? OnConnected;
    public bool IsConnected() { OnConnected?.Invoke(); return Closes == 0; }
    public RemoteAddress? GetRemoteAddress() => ThrowAddress ? throw new InvalidOperationException("disposed test socket") : ip == null || Closes > 0 ? null : new TcpAddress(IPAddress.Parse(ip), 7777);
    public void Close() => Closes++;
    public bool StartListening(SocketConnectionAccepted callback) { Starts++; return true; }
}
