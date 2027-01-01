using System.Collections;
using System.Diagnostics;
using System.Reflection;
using ConnectionGuard;
using Terraria;
using Terraria.Net.Sockets;

static partial class Program
{
    private static int _originalCalls;
    private static Action<int>? _onOriginal;

    private static void RunPacketTests()
    {
#if REAL_HOOKS
        Run("实际MonoMod安装钩子拦截非法包与封禁重连", () => {
            Assert(Get("_packetHook") != null && Get("_rateHook") != null);
            PreparePacket(new byte[] { 0, 0 }); NetMessage.CheckBytes(0);
            Assert(Pending() == 1 && Netplay.Clients[0].PendingTerminationApproved);
            int accepted = Netplay.Accepted;
            var blocked = new FakeSocket("198.51.100.1"); Netplay.OnConnectionAccepted(blocked);
            Assert(blocked.Closes == 1 && Netplay.Accepted == accepted);
            var good = new FakeSocket("198.51.100.2"); Netplay.OnConnectionAccepted(good);
            Assert(good.Closes == 0 && Netplay.Accepted == accepted + 1);
            GuardCore.Dispose();
            Netplay.OnConnectionAccepted(new FakeSocket("198.51.100.1"));
            Assert(Netplay.Accepted == accepted + 2);
        });
#endif
        foreach (int length in new[] { 0, 1, 2 })
            Run($"非法长度{length}在原解析前拒绝且批准退出", () => {
                PreparePacket(new byte[] { (byte)length, 0, 99 });
                int logs = 0; TShockAPI.TShock.Log.OnMessage = _ => logs++;
                try { GuardPacket(); Assert(logs == 0); }
                finally { TShockAPI.TShock.Log.OnMessage = null; }
                Assert(Netplay.Clients[0].PendingTermination && Netplay.Clients[0].PendingTerminationApproved);
                Assert(NetMessage.buffer[0].totalData == 0 && !NetMessage.buffer[0].checkBytes);
                Assert(((FakeSocket)Netplay.Clients[0].Socket!).Closes == 0 && _originalCalls == 1);
            });
        Run("合法包正常交给原解析器", () => {
            PreparePacket(new byte[] { 3, 0, 1 }); GuardPacket();
            Assert(Pending() == 0 && _originalCalls == 1);
        });
        Run("坏包退出回调不持有缓冲锁", () => {
            PreparePacket(new byte[] { 0, 0 });
            _onOriginal = slot => Assert(!Monitor.IsEntered(NetMessage.buffer[slot]));
            GuardPacket(); Assert(Pending() == 1);
        });
        Run("单字节包头分片不误踢", () => {
            PreparePacket(new byte[] { 0 }); GuardPacket(); Assert(Pending() == 0);
        });
        Run("包体尚未收全不误踢", () => {
            PreparePacket(new byte[] { 20, 0, 1, 0, 0 }); GuardPacket(); Assert(Pending() == 0);
        });
        Run("最大合法长度未收全时继续等待", () => {
            PreparePacket(new byte[] { 255, 255, 1 }); GuardPacket(); Assert(Pending() == 0);
        });
        Run("完整最大长度帧的负载不按包头扫描", () => {
            var bytes = new byte[65535]; bytes[0] = 255; bytes[1] = 255; bytes[2] = 1;
            PreparePacket(bytes); GuardPacket(); Assert(Pending() == 0);
        });
        Run("粘包后续非法帧同样拦截", () => {
            PreparePacket(new byte[] { 3, 0, 1, 0, 0 }); GuardPacket(); Assert(Pending() == 1);
        });
        Run("多合法粘包与尾部单字节分片不误踢", () => {
            PreparePacket(new byte[] { 3, 0, 1, 4, 0, 2, 0, 0 }); GuardPacket(); Assert(Pending() == 0);
        });
        Run("缓冲计数越界按非法输入处理", () => {
            PreparePacket(new byte[] { 3, 0, 1 }); NetMessage.buffer[0].totalData = 131071;
            GuardPacket(); Assert(Pending() == 1);
        });
        Run("坏包来源临时封禁并在到期后恢复", () => {
            PreparePacket(new byte[] { 0, 0 }); GuardPacket(); var now = Stopwatch.GetTimestamp();
            Assert((bool)Invoke("IsTemporarilyBlocked", "198.51.100.1", now)!);
            Assert(!(bool)Invoke("IsTemporarilyBlocked", "198.51.100.1", now + 61 * Stopwatch.Frequency)!);
        });
        Run("关闭连接限流仍拒绝坏包封禁来源", () => {
            _config.RateLimitEnabled = false; PreparePacket(new byte[] { 0, 0 }); GuardPacket();
            var socket = new FakeSocket("198.51.100.1"); Accept(socket); Assert(socket.Closes == 1 && socket.Allowed == 0);
        });
        Run("回环来源坏包断开但不封禁回环地址", () => {
            PreparePacket(new byte[] { 0, 0 }, "127.0.0.1"); GuardPacket();
            Assert(Pending() == 1 && ((IDictionary)Get("_blockedUntil")!).Count == 0);
        });
        Run("白名单坏包仍断开且不封禁", () => {
            _config.IpWhiteList.Add("198.51.100.1"); PreparePacket(new byte[] { 0, 0 }); GuardPacket();
            Assert(Pending() == 1 && ((IDictionary)Get("_blockedUntil")!).Count == 0);
        });
        Run("未知远端地址也拦截坏包", () => {
            PreparePacket(new byte[] { 0, 0 }); Netplay.Clients[0].Socket = new FakeSocket(null);
            GuardPacket(); Assert(Pending() == 1);
        });
        Run("远端地址读取异常不阻止坏包退出", () => {
            PreparePacket(new byte[] { 0, 0 }); ((FakeSocket)Netplay.Clients[0].Socket!).ThrowAddress = true;
            GuardPacket(); Assert(Pending() == 1 && (long)Get("_guardErrors")! == 1);
        });
        Run("已退出连接不重复计数", () => {
            PreparePacket(new byte[] { 0, 0 }); GuardPacket(); GuardPacket();
            Assert((long)Get("_malformedTotal")! == 1);
        });
        Run("禁用总开关不修改缓冲和连接", () => {
            PreparePacket(new byte[] { 0, 0 }); _config.Enabled = false; _onOriginal = _ => { };
            GuardPacket(false); Assert(Pending() == 0 && NetMessage.buffer[0].totalData == 2 && _originalCalls == 1);
        });
        Run("禁用包头防护保留原处理", () => {
            PreparePacket(new byte[] { 0, 0 }); _config.MalformedPacketProtection = false;
            GuardPacket(false); Assert(Pending() == 0 && _originalCalls == 1);
        });
        Run("客户端缓冲256不应用服务器检查", () => {
            _onOriginal = _ => { }; GuardPacket(false, 256); Assert(_originalCalls == 1 && Pending() == 0);
        });
        Run("轮换IP受全局窗口限制", () => {
            _config.MaxGlobalConnectionsPerWindow = 2;
            Assert((bool)Invoke("CheckRate", "198.51.100.1", _now, _config)!);
            Assert((bool)Invoke("CheckRate", "198.51.100.2", _now, _config)!);
            Assert(!(bool)Invoke("CheckRate", "198.51.100.3", _now, _config)!);
            Advance(5); Assert((bool)Invoke("CheckRate", "198.51.100.3", _now, _config)!);
        });
        Run("单IP拒绝不挤占其他玩家的全局额度", () => {
            _config.MaxConnectionsPerWindow = 1; _config.MaxGlobalConnectionsPerWindow = 2;
            Assert((bool)Invoke("CheckRate", "198.51.100.1", _now, _config)!);
            for (int i = 0; i < 1000; i++) Assert(!(bool)Invoke("CheckRate", "198.51.100.1", _now, _config)!);
            Assert((bool)Invoke("CheckRate", "198.51.100.2", _now, _config)!);
        });
        Run("坏包封禁记录有容量上限", () => {
            for (int i = 0; i < 4200; i++) Invoke("RecordMalformed", $"source-{i}", _now, _config);
            Assert(((IDictionary)Get("_blockedUntil")!).Count == 4096);
            Advance(61); Invoke("FlushRateStats", _now, _config);
            Assert(((IDictionary)Get("_blockedUntil")!).Count == 0);
        });
        Run("防护日志合并且按间隔输出", () => {
            Set("_lastProtectionLog", _now); int logs = 0; TShockAPI.TShock.Log.OnMessage = _ => logs++;
            try
            {
                Invoke("RecordMalformed", "198.51.100.1", _now, _config);
                Invoke("FlushRateStats", _now, _config); Assert(logs == 0);
                Advance(5); Invoke("FlushRateStats", _now, _config); Assert(logs == 1);
                Invoke("FlushRateStats", _now, _config); Assert(logs == 1);
            }
            finally { TShockAPI.TShock.Log.OnMessage = null; }
        });
        Run("原解析期间锁住缓冲防止校验后插入坏帧", () => {
            PreparePacket(new byte[] { 3, 0, 1 });
            _onOriginal = slot => {
                Assert(Monitor.IsEntered(NetMessage.buffer[slot]));
                Assert(Task.Run(() => {
                    bool entered = Monitor.TryEnter(NetMessage.buffer[slot]);
                    if (entered) Monitor.Exit(NetMessage.buffer[slot]);
                    return !entered;
                }).GetAwaiter().GetResult());
            };
            GuardPacket(); Assert(Pending() == 0);
        });
        Run("已有显式关闭限流配置得到保留", () => {
            var path = Path.Combine(TShockAPI.TShock.SavePath, "ConnectionGuard", "connection-guard.json");
            string old = File.ReadAllText(path);
            try { File.WriteAllText(path, "{\"rateLimitEnabled\":false}"); GuardCore.LoadConfig();
                var config = (GuardConfig)Get("_config")!; Assert(!config.RateLimitEnabled && config.MalformedPacketProtection); }
            finally { File.WriteAllText(path, old); }
        });
        Run("卸载释放钩子并清空封禁与全局窗口", () => {
            PreparePacket(new byte[] { 0, 0 }); GuardPacket();
            Invoke("CheckRate", "198.51.100.2", _now, _config); GuardCore.Dispose();
            Assert(Get("_packetHook") == null && Get("_rateHook") == null);
            Assert(((IDictionary)Get("_blockedUntil")!).Count == 0 && ((System.Collections.ICollection)Get("_globalConnectTimes")!).Count == 0);
        });
        Run("等价IPv4映射地址共享封禁与限流身份", () => {
            PreparePacket(new byte[] { 0, 0 }, "::ffff:198.51.100.1"); GuardPacket();
            var socket = new FakeSocket("198.51.100.1"); Accept(socket); Assert(socket.Closes == 1);
        });
        Run("IPv6白名单不同书写形式仍匹配", () => {
            _config.IpWhiteList.Add("2001:0db8:0000:0000:0000:0000:0000:0001");
            Assert((bool)Invoke("IsWhiteListed", "2001:db8::1", _config)!);
            Assert((bool)Invoke("IsWhiteListed", "::ffff:127.0.0.1", _config)!);
        });
        Run("随机合法帧与任意截断均不误判", () => {
            var random = new Random(1701);
            for (int sample = 0; sample < 3000; sample++)
            {
                using var stream = new MemoryStream();
                for (int frame = random.Next(1, 12); frame > 0; frame--)
                {
                    int length = random.Next(3, 1024); var bytes = new byte[length]; random.NextBytes(bytes);
                    bytes[0] = (byte)length; bytes[1] = (byte)(length >> 8); stream.Write(bytes);
                }
                var payload = stream.ToArray();
                Assert(GuardCore.FindInvalidFrame(payload, payload.Length) == -1);
                Assert(GuardCore.FindInvalidFrame(payload, random.Next(payload.Length + 1)) == -1);
            }
        });
        Run("随机负载后的非法帧边界始终被识别", () => {
            var random = new Random(2048);
            for (int sample = 0; sample < 3000; sample++)
            {
                int length = random.Next(3, 2048); var bytes = new byte[length + 2]; random.NextBytes(bytes);
                bytes[0] = (byte)length; bytes[1] = (byte)(length >> 8);
                int bad = sample % 3; bytes[length] = (byte)bad; bytes[length + 1] = 0;
                Assert(GuardCore.FindInvalidFrame(bytes, bytes.Length) == bad);
            }
        });
    }

    private static void PreparePacket(byte[] bytes, string ip = "198.51.100.1")
    {
        Add(0, ip); bytes.CopyTo(NetMessage.buffer[0].readBuffer, 0);
        NetMessage.buffer[0].totalData = bytes.Length; NetMessage.buffer[0].checkBytes = true;
    }

    private static bool _verifyOriginal;
    private static void GuardPacket(bool verify = true, int slot = 0)
    {
        _verifyOriginal = verify;
        var origType = Core.GetNestedType("OrigCheckBytes", BindingFlags.NonPublic)!;
        var orig = Delegate.CreateDelegate(origType, typeof(Program).GetMethod(nameof(OriginalCheck), BindingFlags.NonPublic | BindingFlags.Static)!);
        Invoke("CheckBytesHook", orig, slot);
    }
    private static void OriginalCheck(int slot)
    {
        _originalCalls++; _onOriginal?.Invoke(slot);
        if (!_verifyOriginal) return;
        if (Netplay.Clients[slot].PendingTermination) { Netplay.Clients[slot].PendingTerminationApproved = true; return; }
        Assert(GuardCore.FindInvalidFrame(NetMessage.buffer[slot].readBuffer, NetMessage.buffer[slot].totalData) == -1);
    }
    private static void Accept(ISocket socket)
    {
        var origType = Core.GetNestedType("OrigOnConnectionAccepted", BindingFlags.NonPublic)!;
        var orig = Delegate.CreateDelegate(origType, typeof(Program).GetMethod(nameof(Allowed), BindingFlags.NonPublic | BindingFlags.Static)!);
        Invoke("OnConnectionAcceptedHook", orig, socket);
    }
}
