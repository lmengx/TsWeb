using System.Reflection;
using System.Text;
using System.Web;
using Newtonsoft.Json;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;

namespace TsWebDimensions;

#if DIMENSIONS_CORE
public sealed partial class DimensionsBridge : IDisposable
{
    public Version Version => typeof(DimensionsBridge).Assembly.GetName().Version!;
#else
[ApiVersion(2, 1)]
public sealed partial class DimensionsBridge(Main game) : TerrariaPlugin(game)
{
    public override string Name => "DimensionsBridge";
    public override string Author => "lmengx";
    public override string Description => "维度中心账号、共享角色与可信子服对接";
    public override Version Version => new(1, 2, 27);
#endif
    private readonly object gate = new();
    private readonly HashSet<RestCommand> routes = new(ReferenceEqualityComparer.Instance);
    private readonly HashSet<int> connections = new();
    private readonly Dictionary<int, (string Id, long Fence)> sessions = new();
    private readonly BridgeProtocol protocol = new();
#if !DIMENSIONS_CORE
    private bool registered;
#endif
    private bool stopping;
    private Settings settings = new();
    private string FileName => Path.Combine(TShock.SavePath, "tsweb", "dimensions", "bridge.json");
    private sealed class Settings { public string Key = ""; public string Dimension = ""; public bool Enabled; public AccountPolicy Policy = new(); }
#if !DIMENSIONS_CORE
    public override void Initialize()
    {
        try
        {
            if (File.Exists(FileName)) settings = JsonConvert.DeserializeObject<Settings>(File.ReadAllText(FileName)) ?? throw new InvalidDataException("维度配置为空");
            if (settings.Enabled && (!ValidKey(settings.Key) || string.IsNullOrEmpty(settings.Dimension))) throw new InvalidDataException("维度配置损坏");
            stopping = false; registered = true;
            ServerApi.Hooks.NetGetData.Register(this, OnData, int.MaxValue);
            ServerApi.Hooks.ServerJoin.Register(this, OnEntityJoin, int.MaxValue);
            ServerApi.Hooks.ServerLeave.Register(this, OnLeave, int.MinValue);
            InitializeAccounts();
            InitializeProtocolHints();
            var route = new SecureRestCommand("/data/dimensions/configure", args => OnAccountThread(() => Configure(args)), "tsweb.dimensions.manage");
            TShock.RestApi.Register(route); routes.Add(route);
            foreach (var management in new[] {
                new SecureRestCommand("/data/dimensions/status", Population, "tsweb.dimensions.manage"),
                new SecureRestCommand("/data/dimensions/settings", Admission, "tsweb.dimensions.manage")
            }) { TShock.RestApi.Register(management); routes.Add(management); }
        }
        catch { Cleanup(); throw; }
    }
#endif
    private static bool ValidKey(string key) => key.Length == 64 && key.All(c => c is >= 'a' and <= 'f' or >= '0' and <= '9');
    private static Dictionary<string, string> Parameters(RestRequestArgs args, params string[] keys)
    {
        var request = args.Request;
        if (request == null || request.Method != "POST" || !string.Equals(request.ContentType?.Value, "application/x-www-form-urlencoded", StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("请使用表单保存配置");
        var limit = keys.Contains("grant") ? 524288 : 16384;
        var body = request.Body; if (body == null || (body.CanSeek && body.Length > limit)) throw new ArgumentException("配置过大");
        var position = body.CanSeek ? body.Position : 0;
        try
        {
            if (body.CanSeek) body.Position = 0;
            using var reader = new StreamReader(body, Encoding.UTF8, true, 1024, leaveOpen: true);
            var buffer = new char[limit + 1]; var count = reader.ReadBlock(buffer, 0, buffer.Length);
            if (count > limit) throw new ArgumentException("配置过大");
            var form = HttpUtility.ParseQueryString(new string(buffer, 0, count));
            return (keys.Length == 0 ? new[] { "dimension", "key", "enabled", "policy?" } : keys).ToDictionary(key => key.TrimEnd('?'), key => {
                var values = form.GetValues(key.TrimEnd('?')); if (values == null && key.EndsWith('?')) return "";
                if (values?.Length != 1) throw new ArgumentException("配置参数缺失或重复");
                return values[0] ?? "";
            });
        }
        finally { if (body.CanSeek) body.Position = position; }
    }
    private object Configure(RestRequestArgs args)
    {
        try
        {
            var values = Parameters(args); var key = values["key"]; var dimension = values["dimension"];
            if (!ValidKey(key) || dimension.Length is < 1 or > 64 || !dimension.All(c => char.IsAsciiLetterOrDigit(c) || c is '_' or '-') || !bool.TryParse(values["enabled"], out var enabled)) throw new ArgumentException("对接参数无效");
            lock (gate)
            {
                if (stopping) return new RestObject("503") { { "error", "插件正在卸载" } };
                var policy = string.IsNullOrEmpty(values["policy"]) ? new AccountPolicy() : JsonConvert.DeserializeObject<AccountPolicy>(values["policy"]) ?? throw new ArgumentException("账号配置无效");
                if (policy.Managed && (!Uri.TryCreate(policy.HookBase, UriKind.Absolute, out var center) || center.Scheme is not ("http" or "https") || policy.AllowDirect && !policy.BackupUsers)) throw new ArgumentException("中心地址或直连配置无效");
                var next = new Settings { Key = key, Dimension = dimension, Enabled = enabled, Policy = policy };
                // Revocation of an old mapping must never revoke a newer mapping on this server.
                var matches = settings.Dimension == dimension && BridgeProtocol.Equal(settings.Key, key);
                if (enabled || matches)
                {
                    var wasManaged = settings.Enabled && settings.Policy.Managed;
                    var willManage = enabled && policy.Managed;
                    var ownershipChanged = wasManaged != willManage || (wasManaged || willManage) && settings.Policy.ArchiveGroupId != policy.ArchiveGroupId;
                    if (ownershipChanged && TShock.Players.Any(p => p?.Active == true)) return new RestObject("409") { { "error", "切换中心账号或存档组前，请先让本服玩家退出。" } };
                    if (JsonConvert.SerializeObject(settings) != JsonConvert.SerializeObject(next))
                    {
                        Directory.CreateDirectory(Path.GetDirectoryName(FileName)!);
                        var temporary = FileName + "." + Guid.NewGuid().ToString("N") + ".tmp";
                        try { File.WriteAllText(temporary, JsonConvert.SerializeObject(next)); File.Move(temporary, FileName, true); settings = next; }
                        finally { if (File.Exists(temporary)) File.Delete(temporary); }
                    }
                }
                return new RestObject("200") { { "protocol", 1 }, { "identityProtocol", 1 }, { "nameMatching", "ordinal" }, { "version", Version.ToString(3) }, { "keyId", BridgeProtocol.Hash(settings.Key) }, { "dimension", settings.Dimension }, { "enabled", settings.Enabled }, { "centerSync", CenterSyncStatus() } };
            }
        }
        catch (ArgumentException) { return new RestObject("400") { { "error", "维度对接参数无效" } }; }
        catch { return new RestObject("500") { { "error", "维度对接配置保存失败" } }; }
    }
    private void OnEntityJoin(JoinEventArgs args) { if (settings.Enabled && !stopping) DimensionProjectiles.ClearOwner(args.Who); }
    private void OnLeave(LeaveEventArgs args) { if (settings.Enabled && !stopping) DimensionProjectiles.ClearOwner(args.Who); AccountLeave(args.Who); lock (gate) { connections.Remove(args.Who); protocol329Connections.Remove(args.Who); sessions.Remove(args.Who); } }
    private void OnData(GetDataEventArgs args)
    {
        AccountData(args);
        if ((int)args.MsgID != 67 || args.Length < 3 || args.Index < 0 || args.Index > args.Msg.readBuffer.Length - 2) return;
        if (System.Buffers.Binary.BinaryPrimitives.ReadInt16LittleEndian(args.Msg.readBuffer.AsSpan(args.Index, 2)) != BridgeProtocol.Hello) return;
        args.Handled = true;
        var who = args.Msg.whoAmI;
        var player = who >= 0 && who < TShock.Players.Length ? TShock.Players[who] : null;
        if (player == null) return;
        try
        {
            var value = BridgeProtocol.ReadHello(args.Msg.readBuffer, args.Index, args.Length);
            lock (gate)
            {
                if (stopping || !settings.Enabled || connections.Contains(who) || player.ReceivedInfo || player.IsLoggedIn) throw new ArgumentException();
                var verified = protocol.Accept(value, settings.Key, settings.Dimension, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
#if DIMENSIONS_CORE
                // A signed endpoint check has no game identity. Reply only,
                // without adding a connection, consuming a login or setting an IP.
                if (verified.Session.StartsWith("probe-", StringComparison.Ordinal) &&
                    verified.AccountId.Length == 0 && verified.Fence == 0) {
                    var receipt = BridgeProtocol.Packet(BridgeProtocol.Ack, verified.Reply);
                    // A probe never advances through the join state. End this exact
                    // socket after its reply so it cannot delay a subsequent ownership change.
                    var probeSocket = player.Client.Socket;
                    probeSocket.AsyncSend(receipt, 0, receipt.Length, _ => {
                        try { probeSocket.Close(); } catch (Exception) { /* already disconnected */ }
                    });
                    return;
                }
#endif
                if (Managed && (!grants.TryGetValue(verified.Session, out var grant) || grant.Id != verified.AccountId || grant.Fence != verified.Fence)) throw new ArgumentException("中心授权与连接不一致");
                DimensionAdmission.ApplyAddress(player, verified.Ip);
                if (DimensionAdmission.RejectBanned(player, ipOnly: true)) return;
                connections.Add(who);
                if (verified.Protocol329) protocol329Connections.Add(who);
                sessions[who] = (verified.Session, verified.Fence);
                var packet = BridgeProtocol.Packet(BridgeProtocol.Ack, verified.Reply);
                player.Client.Socket.AsyncSend(packet, 0, packet.Length, _ => { });
            }
        }
        catch { player.Kick("维度中转连接验证失败，请联系管理员", true, true); }
    }
#if !DIMENSIONS_CORE
    private void Cleanup()
    {
        CloseProtocolHints();
        CloseAccounts();
        lock (gate) { stopping = true; connections.Clear(); sessions.Clear(); }
        if (registered) { ServerApi.Hooks.NetGetData.Deregister(this, OnData); ServerApi.Hooks.ServerJoin.Deregister(this, OnEntityJoin); ServerApi.Hooks.ServerLeave.Deregister(this, OnLeave); registered = false; }
        var field = typeof(Rest).GetField("commands", BindingFlags.Instance | BindingFlags.NonPublic);
        if (field?.GetValue(TShock.RestApi) is List<RestCommand> commands) commands.RemoveAll(routes.Contains);
        routes.Clear();
    }
    protected override void Dispose(bool disposing) { if (disposing) Cleanup(); base.Dispose(disposing); }
#endif
}
