using System.Data.Common;
using System.Diagnostics;
using System.Reflection;
using Rests;
using Terraria;
using Terraria.Localization;
using TerrariaApi.Server;
using TShockAPI;

namespace TSWeb.Automation;

[ApiVersion(2, 1)]
public sealed partial class AutomationPlugin : TerrariaPlugin
{
    public override string Name => "Automation";
    public override string Author => "TSWeb";
    public override Version Version => new(2, 1, 7);
    CloudExport? cloud;
    public override string Description => "按本服当前目录执行开档和备份";
    const string Route = "/data/automation/v2";
    readonly string root = Full(AppContext.BaseDirectory);
    readonly object sync = new();
    readonly string nonce;
    string? server;
    string state = "";
    FileStream? lease;
    volatile bool disposed;
    string MarkerPath => Path.Combine(root, Marker);
    bool Closed => File.Exists(MarkerPath);
    volatile string? stopStamp;
    volatile string? notice;
    long next, verificationSince;
    string? verifying;
    public AutomationPlugin(Main game) : base(game)
    {
        // TShock initializes its REST service at order 0 during a cold start.
        Order = 2;
        const string slot = "TsWeb.Automation.Session";
        nonce = AppDomain.CurrentDomain.GetData(slot) as string ?? Key();
        AppDomain.CurrentDomain.SetData(slot, nonce);
    }
    public override void Initialize()
    {
        ServerApi.Hooks.NetGetData.Register(this, Handshake, int.MaxValue);
        ServerApi.Hooks.ServerJoin.Register(this, Join, int.MaxValue);
        ServerApi.Hooks.GameUpdate.Register(this, Update);
        Main.OnTickForThirdPartySoftwareOnly += Tick;
        TShock.RestApi.Register(new SecureRestCommand(Route, Handle, "tshock.rest.manage"));
        TShock.Log.ConsoleInfo($"[Automation] {Version} 已就绪，直接使用本服管理连接");
    }
    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            disposed = true;
            Main.OnTickForThirdPartySoftwareOnly -= Tick;
            ServerApi.Hooks.GameUpdate.Deregister(this, Update);
            ServerApi.Hooks.ServerJoin.Deregister(this, Join);
            ServerApi.Hooks.NetGetData.Deregister(this, Handshake);
            var field = typeof(Rests.Rest).GetField("commands", BindingFlags.NonPublic | BindingFlags.Instance);
            if (field?.GetValue(TShock.RestApi) is List<RestCommand> list) list.RemoveAll(c => c.UriTemplate == Route);
            lock (sync) { cloud?.Dispose(); lease?.Dispose(); }
        }
        base.Dispose(disposing);
    }
    void Handshake(GetDataEventArgs args)
    {
        if (args.MsgID != PacketTypes.ConnectRequest || !Closed) return;
        args.Handled = true;
        NetMessage.BootPlayer(args.Msg.whoAmI, NetworkText.FromLiteral("服务器维护中"));
    }
    void Join(JoinEventArgs args)
    {
        if (!Closed) return;
        args.Handled = true;
        NetMessage.BootPlayer(args.Who, NetworkText.FromLiteral("服务器维护中"));
    }
    void Select(string id)
    {
        Require(!disposed, "插件正在重载");
        if (server != null) { Require(id == server, "本进程已登记到其他服务器"); return; }
        if (Closed) Require(Read(MarkerPath).Str("serverId") == id, "本服存在其他维护任务");
        Require(!Overlap(root, Home) && !Path.EndsInDirectorySeparator(root), "运行状态必须位于游戏目录外");
        state = State(id);
        try { lease = new FileStream(Inside(state, "game.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); }
        catch (IOException) { throw new InvalidOperationException("同一服务器 ID 有其他游戏实例在线"); }
        server = id;
    }
    static bool Ready => !Main.gameMenu && Main.ActiveWorldFileData != null && Main.tile != null && !string.IsNullOrWhiteSpace(Main.worldPathName) && Main.worldID != 0;
    J Facts()
    {
        Require(Ready, "等待游戏世界加载");
        Require(Path.GetFileName(Environment.ProcessPath!).ToLowerInvariant() is "tshock.server.exe" or "tshock.server" &&
            Full(Environment.CurrentDirectory).Equals(root, Case), "请从服务端目录启动独立 TShock");
        var db = TShock.DB as DbConnection;
        Require(db != null && db.GetType().Name.Contains("Sqlite", StringComparison.OrdinalIgnoreCase), "仅支持本服 SQLite 存档");
        var save = Relative(root, TShock.SavePath);
        var logs = typeof(TShock).GetField("LogPath", BindingFlags.NonPublic | BindingFlags.Static)?.GetValue(null) as string ?? Path.Combine(save, "logs");
        return Obj(new
        {
            world = Relative(root, Main.worldPathName),
            worldId = Main.worldID,
            worldName = Main.worldName,
            save,
            db = Relative(root, db!.DataSource),
            logs = Relative(root, logs),
            backups = Relative(root, Path.Combine(save, "backups")),
            ssc = Main.ServerSideCharacter,
            shared = TsWeb.Identity.DimensionAccountDirectory.SharedCharacters,
            sqlLogs = TShock.Config.Settings.UseSqlLogs
        });
    }
    static JsonArray Plugins() => new(ServerApi.Plugins.Select(c => (JsonNode?)JsonValue.Create(c.Plugin.Name)).ToArray());
    void Update(EventArgs args) => Tick();
    void Tick()
    {
        if (disposed || Environment.TickCount64 < next) return;
        next = Environment.TickCount64 + 250;
        if (notice != null) { var text = notice; notice = null; TSPlayer.All.SendWarningMessage(text); }
        if (stopStamp is string stamp)
        {
            stopStamp = null;
            try
            {
                var id = Main.worldID;
                Require(Closed && Read(MarkerPath).Str("stamp") == stamp && File.Exists(Inside(state, stamp + ".ready")), "离线进程未就绪");
                TShock.Utils.StopServer(true, "服务器存档维护");
                Write(Inside(state, stamp + ".saved"), new { stamp, worldId = id });
            }
            catch (Exception e) { TShock.Log.ConsoleError("[Automation] 保存退出失败 " + e.Message); }
            return;
        }
        if (!Ready || !Closed || !Monitor.TryEnter(sync)) return;
        try
        {
            Select(Read(MarkerPath).Str("serverId"));
            var op = Operation(state);
            if (Idle(op) && op.Str("stamp") == Read(MarkerPath).Str("stamp"))
            {
                File.Delete(MarkerPath);
                return;
            }
            try { CompleteStartup(op); }
            catch (InvalidOperationException e) when (op.Str("phase") == "starting" && op.Str("launch") == Environment.GetEnvironmentVariable("TSWEB_AUTOMATION_LAUNCH"))
            {
                // Business plugins may finish loading after the world. Only a proven
                // mismatch in our own still-gated child may trigger a local rollback.
                if (verifying != op.Str("stamp"))
                {
                    verifying = op.Str("stamp");
                    verificationSince = Environment.TickCount64;
                }
                if (Environment.TickCount64 - verificationSince < 60000) return;
                op["error"] = e.Message;
                if (op.Flag("autoRestore") && op.Str("goal") == "verified" && op["backup"] != null && WorkerActive())
                {
                    Write(Inside(state, verifying + ".failed"), new { stamp = verifying, reason = e.Message });
                    TShock.Utils.StopServer(false, "启动核验失败，恢复原存档");
                }
                else Phase(state, op, "fault");
            }
        }
        catch (Exception e)
        {
            next = Environment.TickCount64 + 5000;
            TShock.Log.ConsoleError("[Automation] 等待维护核验 " + e.Message);
        }
        finally { Monitor.Exit(sync); }
    }
    void CompleteStartup(J op)
    {
        if (op.Str("phase") != "starting" || op.Str("launch") != Environment.GetEnvironmentVariable("TSWEB_AUTOMATION_LAUNCH")) return;
        var goal = op.Str("goal");
        if (goal != "fault")
        {
            var facts = Facts();
            var expected = op[goal == "verified" ? "new" : "old"]!;
            Require(expected.Num("worldId") == facts.Num("worldId") && expected.Str("worldName") == facts.Str("worldName"), "等待目标世界");
            foreach (var key in new[] { "save", "world", "db", "shared", "ssc" })
                Require(JsonNode.DeepEquals(op["old"]![key], facts[key]), "存档环境已变化 " + key);
            foreach (var a in op["actions"]!.AsArray())
                if (a.Str("gamePlugin") != "") Require(Plugins().Any(p => p!.ToString() == a.Str("gamePlugin")), "等待业务插件加载");
        }
        if (goal == "verified" && op.Str("kind") == "reset")
        {
            if (op["actions"]!.AsArray().Any(a => a.Str("id") == "base.characters"))
            {
                var old = op["old"]!;
                Require(LocalCheckpoints.Inspect(Inside(root, old.Str("save")), server!).Count == 0 &&
                    Sql.Rows(Inside(root, old.Str("db")), " FROM tsCharacter", false) == 0,
                    "本地 SSC 角色或维度校验记录未清空");
            }
            var file = Artifact(state, op.Str("sha"));
            try { File.Delete(file); } catch (IOException) { }
        }
        op["resumed"] = nonce;
        if (op.Flag("single") && goal == "verified") Open(op, "open");
        else if (op.Flag("single") && goal == "restored-closed") Open(op, "restored");
        else Phase(state, op, goal);
    }
    void Open(J op, string result)
    {
        if (Closed) Require(Read(MarkerPath).Str("stamp") == op.Str("stamp"), "门禁与执行单不匹配");
        Phase(state, op, result);
        File.Delete(MarkerPath);
    }
    object Handle(RestRequestArgs args)
    {
        try
        {
            if (args.Request.Method == "GET") return new { nonce, pid = Environment.ProcessId, protocol = 2 };
            Require(args.Request.Method == "POST", "只接受 POST");
            var stream = args.Request.Body;
            if (stream.CanSeek) stream.Position = 0;
            using var reader = new StreamReader(stream, Encoding.UTF8, false, 1024, true);
            var buf = new char[62000]; int n = reader.ReadBlock(buf, 0, buf.Length);
            Require(n < buf.Length, "请求过长");
            var input = JsonNode.Parse(new string(buf, 0, n))!.AsObject();
            lock (sync)
            {
                Select(input.Str("serverId"));
                var result = Dispatch(input);
                return new { protocol = 2, serverId = server, method = input.Str("method"), operation = input.Str("id"), payload = result.ToJsonString() };
            }
        }
        catch (Exception e) { return new { protocol = 2, problem = e.Message }; }
    }
}
