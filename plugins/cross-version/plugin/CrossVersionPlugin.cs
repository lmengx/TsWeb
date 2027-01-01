using System.Collections.Concurrent;
using System.Reflection;
using System.Text;
using MonoMod.RuntimeDetour;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Rests;
using Terraria;
using Terraria.Localization;
using TerrariaApi.Server;
using TShockAPI;

namespace TsWebCrossVersion;

[ApiVersion(2, 1)]
public sealed class CrossVersionPlugin : TerrariaPlugin
{
    private readonly Main game;
    public CrossVersionPlugin(Main game) : base(game) { this.game = game; }
    public override string Name => "CrossVersion";
    public override string Author => "TSWeb";
    public override string Description => "按服务端配对的跨版本协议适配与连接准入";
    public override Version Version => new(0, 2, 0);
    private AdmissionStore store = null!;
    private Compat1456.Compat1456Plugin? legacy;
    private Compat146.Compat146Plugin? modern;
    private Hook? gate;
    private Reverse319Adapter? reverse;
    private int protocol;
    private string serverVersion = "";
    private volatile bool stopping = true;
    private bool adaptersReady, registered;
    private static CrossVersionPlugin? active;
    private readonly object?[] translatedSockets = new object?[255];
    private readonly HashSet<RestCommand> routes = new(ReferenceEqualityComparer.Instance);
    private readonly ConcurrentQueue<Work> pending = new();
    private sealed class Work(Func<object> execute)
    {
        internal readonly Func<object> Execute = execute;
        internal readonly TaskCompletionSource<object> Completion = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal int State;
    }
    private delegate void OrigGetData(MessageBuffer self, int start, int length, out int messageType);
    private delegate void GetDataDetour(OrigGetData orig, MessageBuffer self, int start, int length, out int messageType);
    public override void Initialize()
    {
        if (Interlocked.CompareExchange(ref active, this, null) != null) throw new InvalidOperationException("跨版本联机已有活动实例");
        try
        {
            if (ServerApi.Plugins.Any(p => p.Plugin != this && p.Plugin.Name is "Compat1456" or "Compat146" or "无视版本验证" or "NoVisualLimit" or "ForceVersion"))
                throw new InvalidOperationException("请先停用旧 Compat1456、Compat146 或无视版本验证插件，避免多层准入规则冲突");
            protocol = (int)(typeof(Main).GetField("curRelease", BindingFlags.Public | BindingFlags.Static)?.GetRawConstantValue() ?? throw new MissingFieldException("Main.curRelease"));
            // versionNumber may be const in the compile-time API assembly. Read the
            // loaded server's field so a different game build cannot inherit that value.
            string rawVersion = typeof(Main).GetField("versionNumber", BindingFlags.Public | BindingFlags.Static)?.GetValue(null) as string
                ?? throw new MissingFieldException("Main.versionNumber");
            serverVersion = rawVersion.Trim();
            if (serverVersion.Length > 1 && (serverVersion[0] is 'v' or 'V') && char.IsAsciiDigit(serverVersion[1])) serverVersion = serverVersion[1..];
            store = new(Path.Combine(TShock.SavePath, "TSWeb", "CrossVersion"));
            if (protocol == 326 && serverVersion == "1.4.5.8")
            {
                // Internal adapters install first; this admission gate is the outermost receive hook.
                legacy = new(game); legacy.Initialize();
                modern = new(game); modern.Initialize();
                adaptersReady = true;
            }
            if (protocol == 319 && serverVersion == "1.4.5.6")
            {
                reverse = new(); adaptersReady = true;
            }
            var method = typeof(MessageBuffer).GetMethod("GetData", [typeof(int), typeof(int), typeof(int).MakeByRefType()]) ?? throw new MissingMethodException("MessageBuffer.GetData");
            gate = new Hook(method, new GetDataDetour(OnGetData));
            registered = true;
            ServerApi.Hooks.GameUpdate.Register(this, OnUpdate);
            ServerApi.Hooks.ServerLeave.Register(this, OnLeave);
            Main.OnTickForThirdPartySoftwareOnly += Drain;
            stopping = false;
            Route("status", _ => Snapshot());
            Route("config/set", a => {
                var config = JObject.Parse(a.Parameters["config"] ?? "{}");
                if (config.Count != 2 || config["allowAnyVersion"]?.Type != JTokenType.Boolean || config["minimumProtocol"]?.Type != JTokenType.Integer ||
                    !int.TryParse(config["minimumProtocol"]!.ToString(), out int min)) throw new CrossVersionException(400, "准入配置格式无效");
                store.Save(Revision(a), new((bool)config["allowAnyVersion"]!, min)); return Snapshot();
            });
            Route("packages/install", a => {
                store.Install(Revision(a), a.Parameters["packageId"] ?? "", a.Parameters["payload"] ?? "", a.Parameters["sha256"] ?? ""); return Snapshot();
            });
            Route("packages/enable", a => { store.SetEnabled(Revision(a), a.Parameters["packageId"] ?? "", true, protocol, serverVersion, adaptersReady); return Snapshot(); });
            Route("packages/disable", a => { store.SetEnabled(Revision(a), a.Parameters["packageId"] ?? "", false, protocol, serverVersion, adaptersReady); return Snapshot(); });
            Route("packages/delete", a => { store.Delete(Revision(a), a.Parameters["packageId"] ?? ""); return Snapshot(); });
            TShock.Log.ConsoleInfo($"[CrossVersion] 服务端 {serverVersion} / {protocol}，兼容包按版本匹配；任意版本放行={store.State.Config.AllowAnyVersion}");
        }
        catch { Cleanup(); throw; }
    }
    private static long Revision(RestRequestArgs a) => long.TryParse(a.Parameters["expectedRevision"], out long result) && result >= 0
        ? result : throw new CrossVersionException(400, "配置版本无效");
    private object Snapshot() => new {
        status = "200", config = new { allowAnyVersion = store.State.Config.AllowAnyVersion, minimumProtocol = store.State.Config.MinimumProtocol }, revision = store.State.Revision,
        runtime = new { serverVersion, serverProtocol = protocol, adaptersReady }, packages = store.Packages(protocol, serverVersion, adaptersReady),
    };
    private void OnGetData(OrigGetData orig, MessageBuffer self, int start, int length, out int messageType)
    {
        messageType = 0;
        if (stopping || Main.netMode != 2) { orig(self, start, length, out messageType); return; }
        if ((uint)self.whoAmI >= 255 || start < 0 || length < 1 || self.readBuffer == null || start > self.readBuffer.Length - length) return;
        messageType = self.readBuffer[start];
        if (messageType != 1) { orig(self, start, length, out messageType); return; }
        var client = Netplay.Clients[self.whoAmI];
        if (client?.Socket == null || client.State != 0 || client.PendingTermination) return;
        translatedSockets[self.whoAmI] = null;
        int incoming = AdmissionStore.ReadHello(self.readBuffer.AsSpan(start, length));
        string decision = store.Decide(incoming, protocol, serverVersion, adaptersReady);
        if (decision is "invalid" or "below-minimum" or "unsupported")
        {
            string reason = decision == "below-minimum" ? $"客户端协议低于服务器最低要求 {store.State.Config.MinimumProtocol}。" :
                decision == "invalid" ? "客户端版本握手格式无效。" : "此客户端版本尚未适配，请使用原生版本或联系管理员下载并启用匹配的兼容包。";
            NetMessage.BootPlayer(self.whoAmI, NetworkText.FromLiteral(reason)); return;
        }
        string nativeVersion = $"Terraria{protocol}";
        byte[]? replacement = decision == "unadapted" ? [(byte)1, (byte)nativeVersion.Length, ..Encoding.ASCII.GetBytes(nativeVersion)] : null;
        int touched = Math.Max(length, replacement?.Length ?? 0);
        if (start > self.readBuffer.Length - touched) { NetMessage.BootPlayer(self.whoAmI, NetworkText.FromLiteral("版本握手缓冲区不足。")); return; }
        byte[] saved = self.readBuffer.AsSpan(start, touched).ToArray();
        try
        {
            // Unknown versions only get a version-string rewrite. The original engine, ban,
            // password, TShock login and Bouncer hooks continue to process the handshake.
            if (replacement != null) replacement.CopyTo(self.readBuffer, start);
            if (incoming != protocol) translatedSockets[self.whoAmI] = client.Socket;
            orig(self, start, replacement?.Length ?? length, out messageType);
        }
        finally { saved.CopyTo(self.readBuffer, start); }
    }
    private void OnLeave(LeaveEventArgs args) { if ((uint)args.Who < 255) { translatedSockets[args.Who] = null; reverse?.Leave(args.Who); } }
    private void Route(string suffix, Func<RestRequestArgs, object> execute)
    {
        var command = new SecureRestCommand("/data/cross-version/" + suffix, a => Dispatch(() => execute(a)), "tsweb.cross-version.manage");
        TShock.RestApi.Register(command); routes.Add(command);
    }
    private object Dispatch(Func<object> execute)
    {
        if (stopping || pending.Count >= 32) return Error(new CrossVersionException(503, "跨版本联机暂时不可用"));
        var work = new Work(execute); pending.Enqueue(work);
        if (stopping) work.Completion.TrySetResult(Error(new CrossVersionException(503, "插件正在卸载")));
        if (!work.Completion.Task.Wait(TimeSpan.FromSeconds(8)))
        {
            Interlocked.CompareExchange(ref work.State, 2, 0);
            return Error(new CrossVersionException(503, "请求超时，请刷新核对实际状态"));
        }
        return work.Completion.Task.Result;
    }
    private void OnUpdate(EventArgs _) => Drain();
    private void Drain()
    {
        while (pending.TryDequeue(out var work))
        {
            if (Interlocked.CompareExchange(ref work.State, 1, 0) != 0) continue;
            if (stopping) { work.Completion.TrySetResult(Error(new CrossVersionException(503, "插件正在卸载"))); continue; }
            try { work.Completion.TrySetResult(work.Execute()); } catch (Exception e) { work.Completion.TrySetResult(Error(e)); }
        }
    }
    private static object Error(Exception e) => new RestObject((e is CrossVersionException cv ? cv.Status : e is JsonException or ArgumentException ? 400 : 500).ToString()) { { "error", e.Message } };
    private void Cleanup()
    {
        if (!ReferenceEquals(active, this)) return;
        stopping = true; Drain();
        if (registered)
        {
            Main.OnTickForThirdPartySoftwareOnly -= Drain;
            ServerApi.Hooks.GameUpdate.Deregister(this, OnUpdate); ServerApi.Hooks.ServerLeave.Deregister(this, OnLeave); registered = false;
        }
        if (TShock.RestApi != null && typeof(Rest).GetField("commands", BindingFlags.Instance | BindingFlags.NonPublic)?.GetValue(TShock.RestApi) is List<RestCommand> commands)
            commands.RemoveAll(routes.Contains);
        routes.Clear();
        for (int i = 0; i < translatedSockets.Length; i++)
            if (translatedSockets[i] is { } socket && ReferenceEquals(socket, Netplay.Clients[i]?.Socket))
                NetMessage.BootPlayer(i, NetworkText.FromLiteral("跨版本联机正在重载，请重新连接服务器。"));
        gate?.Dispose(); gate = null;
        reverse?.Dispose(); reverse = null;
        modern?.Dispose(); modern = null; legacy?.Dispose(); legacy = null; adaptersReady = false;
        Interlocked.CompareExchange(ref active, null, this);
    }
    protected override void Dispose(bool disposing) { if (disposing) Cleanup(); base.Dispose(disposing); }
}
