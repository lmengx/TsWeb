using System.Collections.Concurrent;
using System.Net.Http.Headers;
using System.Text;
using MonoMod.RuntimeDetour;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.DB;
using TShockAPI.Hooks;

namespace TsWebDimensions;

public sealed partial class DimensionsBridge
{
    private sealed class AccountPolicy
    {
        public bool Managed { get; set; }
        public bool AllowDirect { get; set; }
        public bool BackupUsers { get; set; }
        public string ServerId = "", HookBase = "", ArchiveGroupId = "", GuestGroup = "guest";
    }
    private sealed class Work(Func<object> run)
    {
        internal readonly Func<object> Run = run;
        internal readonly TaskCompletionSource<object> Done = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal int State;
    }
    private readonly ConcurrentQueue<Work> accountWork = new();
    private readonly Dictionary<string, Grant> grants = new();
    private readonly FrozenCharacters frozen = new();
    private readonly Dictionary<int, Grant> authenticated = new();
    private readonly HashSet<TSPlayer> pendingDirect = new();
    private readonly HashSet<TSPlayer> challengedDirect = new();
    private readonly HttpClient accountHttp = new(new HttpClientHandler { AllowAutoRedirect = false }) { Timeout = TimeSpan.FromSeconds(3) };
    private readonly CancellationTokenSource accountStop = new();
    private readonly List<Hook> characterHooks = new();
    private DimensionIdentities identities = null!;
#if !DIMENSIONS_CORE
    private IDisposable? accountProvider, directoryProvider;
    private IDisposable? sessionPolicy;
#endif
    [ThreadStatic] private static int nativeCharacters;
    private long nextSnapshot;
    private volatile bool snapshotRunning;
    private long centerSyncAttemptAt, centerSyncSucceededAt;
    private int centerSyncAccountCount;
    private string centerSyncStage = "idle", centerSyncError = "";
    private object CenterSyncStatus() => new { attemptedAt = centerSyncAttemptAt, succeededAt = centerSyncSucceededAt, accountCount = centerSyncAccountCount, stage = centerSyncStage, error = centerSyncError };
    private bool Managed => settings.Enabled && settings.Policy.Managed && !stopping;
#if !DIMENSIONS_CORE
    private void InitializeAccounts()
    {
        identities = new DimensionIdentities(() => Managed);
        accountProvider = TsWeb.Login.LoginProviders.Publish("dimensions", _ => Managed ? 1 : 0);
        sessionPolicy = TsWeb.Login.SessionPolicies.Publish("dimensions", (index, action) => {
            if (action != "read") throw new InvalidOperationException("维度登录须交由入口中心处理");
            var player = index >= 0 && index < TShock.Players.Length ? TShock.Players[index] : null;
            var sessionId = authenticated.GetValueOrDefault(index)?.SessionId ?? player?.GetData<string>("tsweb.dimensions.guest-session") ?? "";
            return new() { ["mode"] = Managed ? "managed" : "disabled", ["location"] = "target", ["stage"] = player?.IsLoggedIn == true ? "authenticated" : "guest", ["sessionId"] = sessionId };
        });
        directoryProvider = TsWeb.Identity.DimensionAccountDirectory.Publish(field => field switch {
            "managed" => Managed ? "1" : "0", "shared" => settings.Policy.ArchiveGroupId.Length > 0 ? "1" : "0", "users" => DimensionIdentities.Source, _ => ""
        });
        PlayerHooks.PlayerPreLogin += CenterPreLogin;
        GetDataHandlers.PlayerInfo.Register(AccountPlayerInfo, HandlerPriority.Highest, gethandled: true);
        ServerApi.Hooks.NetNameCollision.Register(this, AccountNameCollision, int.MaxValue);
        ServerApi.Hooks.GameUpdate.Register(this, AccountTick); Main.OnTickForThirdPartySoftwareOnly += AccountIdleTick;
        ServerApi.Hooks.ServerChat.Register(this, AccountChat, int.MinValue);
        void Route(string suffix, Func<RestRequestArgs, object> action)
        {
            var route = new SecureRestCommand("/data/dimensions/" + suffix, args => OnAccountThread(() => action(args)), "tsweb.dimensions.manage");
            TShock.RestApi.Register(route); routes.Add(route);
        }
        Route("accounts/export", _ => new RestObject("200") { { "accounts", identities.Export() } });
        Route("session/authorize", AuthorizeAccount);
        Route("session/flush", FlushAccount);
        Route("archive/export", ExportCharacter);
        Route("chat", ReceiveChat);
        try
        {
            var type = typeof(CharacterManager);
            characterHooks.Add(new Hook(type.GetMethod(nameof(CharacterManager.GetPlayerData), new[] { typeof(TSPlayer), typeof(int) })!,
                (Func<Func<CharacterManager, TSPlayer, int, PlayerData>, CharacterManager, TSPlayer, int, PlayerData>)ReadCharacter));
            characterHooks.Add(new Hook(type.GetMethod(nameof(CharacterManager.InsertPlayerData), new[] { typeof(TSPlayer), typeof(bool) })!,
                (Func<Func<CharacterManager, TSPlayer, bool, bool>, CharacterManager, TSPlayer, bool, bool>)SaveCharacter));
            characterHooks.Add(new Hook(type.GetMethod(nameof(CharacterManager.InsertSpecificPlayerData), new[] { typeof(TSPlayer), typeof(PlayerData) })!,
                (Func<Func<CharacterManager, TSPlayer, PlayerData, bool>, CharacterManager, TSPlayer, PlayerData, bool>)SaveSpecificCharacter));
            characterHooks.Add(new Hook(type.GetMethod(nameof(CharacterManager.RemovePlayer), new[] { typeof(int) })!,
                (Func<Func<CharacterManager, int, bool>, CharacterManager, int, bool>)((orig, manager, id) => {
                    TsWeb.Identity.DimensionAccountDirectory.RequireLocalCharacters(); return orig(manager, id);
                })));
        }
        catch { CloseAccounts(); throw; }
    }
#endif
    private object OnAccountThread(Func<object> action)
    {
        if (stopping || accountWork.Count >= 128) return new RestObject("503") { { "error", "维度正在卸载或繁忙" } };
        var work = new Work(action); accountWork.Enqueue(work);
        if (!work.Done.Task.Wait(TimeSpan.FromSeconds(4))) { Interlocked.CompareExchange(ref work.State, 2, 0); return new RestObject("503") { { "error", "游戏线程响应超时" } }; }
        return work.Done.Task.Result;
    }
    private void AccountDrain()
    {
        var count = 0;
        while (count++ < 128 && accountWork.TryDequeue(out var work))
        {
            if (Interlocked.CompareExchange(ref work.State, 1, 0) != 0) continue;
            try { work.Done.TrySetResult(work.Run()); }
            catch (Exception error) { work.Done.TrySetResult(new RestObject("409") { { "error", error.Message } }); }
        }
    }
    private void AccountIdleTick() => AccountTick(EventArgs.Empty);
#if DIMENSIONS_CORE
    // Populate the offline directory for House and account searches in small
    // slices. A concurrent login always uses its newer grant immediately.
    private readonly Queue<JObject> offlineDirectory = new();
    private long nextDirectoryWrite;
    private void ApplyOfflineDirectory()
    {
        if (!Managed || offlineDirectory.Count == 0 || Environment.TickCount64 < nextDirectoryWrite) return;
        var started = Environment.TickCount64;
        nextDirectoryWrite = started + 12;
        for (var i = 0; i < 4 && offlineDirectory.TryDequeue(out var row); i++) {
            if (identities.Find((string)row["id"]!) == null) {
                try { identities.Upsert(row, settings.Policy.BackupUsers, Local); }
                catch (Exception e) {
                    centerSyncError = e.GetType().Name;
                    TShock.Log.ConsoleError("[维度] 子服离线身份未通过核对，保留原映射 " + centerSyncError);
                }
            }
            if (Environment.TickCount64 - started >= 3) break;
        }
    }
#endif
    private void AccountTick(EventArgs args)
    {
        // Only the active core ticks. A staged or discarded hot-update must not
        // publish a provider before it owns the current server binding.
        if (!stopping) deviceProvider ??= TsWeb.Identity.DimensionDevices.Publish(ReadDevices);
        AccountDrain();
#if DIMENSIONS_CORE
        ApplyOfflineDirectory();
#endif
        foreach (var id in grants.Where(p => p.Value.ExpiresAt < DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()).Select(p => p.Key).ToArray()) grants.Remove(id);
        if (!Managed || snapshotRunning || Environment.TickCount64 < nextSnapshot) return;
        frozen.Expire(Environment.TickCount64);
        nextSnapshot = Environment.TickCount64 + 10000; snapshotRunning = true;
        var policy = settings.Policy; var key = settings.Key;
        _ = Task.Run(async () => {
            try
            {
                centerSyncAttemptAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); centerSyncStage = "snapshot";
                var live = OnAccountThread(() => new JArray(authenticated.Values.Where(g => g.Direct && g.Fence > 0).Select(g => new JObject { ["accountId"] = g.Id, ["sessionId"] = g.SessionId, ["fence"] = g.Fence })));
                if (live is not JArray liveSessions) return;
                var snapshot = await CenterCall(new JObject { ["action"] = "snapshot", ["sessions"] = liveSessions });
                if (stopping) return;
                centerSyncStage = "apply";
                var mappings = (List<JObject>)OnAccountThread(() => {
                    if (!Managed || settings.Key != key || !ReferenceEquals(settings.Policy, policy)) return new List<JObject>();
                    var mapped = new List<JObject>();
#if DIMENSIONS_CORE
                    // Reloading the core can discard a partially drained queue.
                    // Only missing accounts are queued on the next snapshot.
                    offlineDirectory.Clear();
#endif
                    foreach (JObject a in (JArray)snapshot["accounts"]!)
                    {
#if DIMENSIONS_CORE
                        // Keep online and previously known identities current. Authorize
                        // new proxy users on demand, even with a preassigned center ID.
                        if (((int?)a["localId"] != null || !policy.AllowDirect && !policy.BackupUsers) && identities.Find((string)a["id"]!) == null) {
                            if ((int?)a["localId"] != null) offlineDirectory.Enqueue(a);
                            continue;
                        }
                        var row = identities.Upsert(a, policy.BackupUsers, Local);
#else
                        var row = identities.Upsert(a, policy.BackupUsers);
#endif
                        if ((int?)a["localId"] != row.LocalId) mapped.Add(new JObject { ["action"] = "map", ["accountId"] = row.AccountId, ["localId"] = row.LocalId });
                    }
                    var direct = (JArray?)snapshot["directSessions"] ?? new JArray();
                    foreach (var g in authenticated.Values.ToArray()) {
                        if (g.LostDirectLease(liveSessions, direct)) {
                            g.Fence = 0;
                            // Never give a stale inventory a new revision without reloading it.
                            if (g.ArchiveGroupId.Length > 0) {
                                g.Player?.Kick("中心共享角色会话已失效，请重新连接以载入最新存档。", true, true);
                                continue;
                            }
                        }
                        if (identities.Find(g.Id) is { } current && current.Group != g.Group) {
                            if (!TShock.Groups.GroupExists(current.Group)) g.Player?.Kick("本服缺少中心指定的权限组，请联系管理员。", true, true);
                            else { g.Group = current.Group; if (g.Player != null) { g.Player.Group = TShock.Groups.GetGroupByName(g.Group); g.Player.Account.Group = g.Group; } }
                        }
                    }
                    if (policy.ArchiveGroupId.Length > 0) identities.UpdateCharacterStats((JArray?)snapshot["characters"] ?? new JArray());
                    return mapped;
                });
                centerSyncStage = "mapping";
                foreach (var m in mappings) await CenterCall(m);
                // Offline direct sessions rejoin exclusion as soon as the center returns.
                var offline = (Grant[])OnAccountThread(() => authenticated.Values.Where(g => g.Direct && g.Fence == 0 && g.ArchiveGroupId.Length == 0).ToArray());
                foreach (var g in offline)
                {
                    TSPlayer? player = null;
                    OnAccountThread(() => { player = TShock.Players.FirstOrDefault(p => p?.IsLoggedIn == true && authenticated.GetValueOrDefault(p.Index) == g); return true; });
                    if (player != null) {
                        try { var result = await ClaimDirect(player, g); OnAccountThread(() => { if (authenticated.GetValueOrDefault(player.Index) == g) { ApplyClaim(g, result); player.Group = TShock.Groups.GetGroupByName(g.Group); } return true; }); }
                        catch (InvalidOperationException) { OnAccountThread(() => { if (authenticated.GetValueOrDefault(player.Index) == g) player.Kick("中心已恢复，本地会话凭据不再有效，请重新登录。", true, true); return true; }); }
                    }
                }
                centerSyncAccountCount = ((JArray)snapshot["accounts"]!).Count;
                centerSyncSucceededAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); centerSyncStage = "ready"; centerSyncError = "";
            }
            catch (Exception error) { centerSyncError = error.GetType().Name; TShock.Log.ConsoleDebug("[维度中心] 身份核对暂不可用：" + error.GetType().Name); }
            finally { snapshotRunning = false; }
        });
    }
    private async Task<JObject> CenterCall(JObject body)
    {
        var policy = settings.Policy; var dimension = settings.Dimension; var key = settings.Key;
        if (!Managed || !Uri.TryCreate(policy.HookBase, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https")) throw new InvalidOperationException("中心地址尚未配置");
        using var request = new HttpRequestMessage(HttpMethod.Post, policy.HookBase.TrimEnd('/') + "/tsweb/dimensions/" + Uri.EscapeDataString(dimension));
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", key);
        request.Content = new StringContent(body.ToString(Formatting.None), Encoding.UTF8, "application/json");
        using var response = await accountHttp.SendAsync(request, accountStop.Token);
        var result = DimensionCenterReplies.Decode(response.StatusCode, await response.Content.ReadAsStringAsync(accountStop.Token));
        if (!Managed || settings.Dimension != dimension || settings.Key != key || !ReferenceEquals(policy, settings.Policy)) throw new InvalidOperationException("中心配置已变化");
        return result;
    }
    private object AuthorizeAccount(RestRequestArgs args)
    {
        if (!Managed) throw new InvalidOperationException("中心托管未启用");
        var json = JObject.Parse(Parameters(args, "grant")["grant"]);
#if DIMENSIONS_CORE
        var grant = DecodeGrant(json);
#else
        var grant = json.ToObject<Grant>() ?? throw new ArgumentException("授权无效");
#endif
        if (grant.SessionId.Length is < 1 or > 64 || grant.Uuid.Length is < 1 or > 128 || grant.Fence <= 0) throw new ArgumentException("授权会话无效");
        if (grant.Guest)
        {
            grant.Id = ""; grant.LocalId = 0; grant.Group = settings.Policy.GuestGroup;
            if (!TShock.Groups.GroupExists(grant.Group)) throw new ArgumentException("本服未定义访客权限组：" + grant.Group);
            grant.ExpiresAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30000; grants[grant.SessionId] = grant;
            return new RestObject("200") { { "localId", 0 } };
        }
        Grant.CheckArchive(grant.ArchiveRevision, grant.Data);
#if DIMENSIONS_CORE
        if (Local && (json["serverId"] == null || json["sscMode"] == null) ||
            json["serverId"] != null && (string?)json["serverId"] != settings.Policy.ServerId ||
            json["sscMode"] != null && (string?)json["sscMode"] != storageMode ||
            (storageMode != "client") != Main.ServerSideCharacter || grant.ArchiveGroupId != settings.Policy.ArchiveGroupId)
            throw new InvalidDataException("子服身份或 SSC 模式不符");
        var identity = identities.Upsert(json, settings.Policy.BackupUsers, Local);
#else
        var identity = identities.Upsert(json, settings.Policy.BackupUsers);
#endif
        if (!TShock.Groups.GroupExists(identity.Group)) throw new ArgumentException("本服未定义中心权限组：" + identity.Group);
        grant.LocalId = identity.LocalId; grant.ExpiresAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30000;
        if (grant.ArchiveGroupId != settings.Policy.ArchiveGroupId) throw new ArgumentException("存档组配置已变化");
        grants[grant.SessionId] = grant;
        return new RestObject("200") { { "localId", grant.LocalId } };
    }
    private object FlushAccount(RestRequestArgs args)
    {
        var form = Parameters(args, "sessionId", "kick", "fence?", "localId?", "departing?", "expectedLoadout?");
        var sessionId = form["sessionId"];
        long fence = 0;
        if (form["fence"].Length > 0 && (!long.TryParse(form["fence"], out fence) || fence <= 0))
            throw new ArgumentException("无效的会话代次");
#if DIMENSIONS_CORE
        var localId = 0;
        if (Local && (!int.TryParse(form["localId"], out localId) || localId < 1 || fence <= 0))
            throw new InvalidDataException("独立 SSC 缺少本地身份");
#endif
        var pair = authenticated.FirstOrDefault(p => p.Value.SessionId == sessionId);
        if (pair.Value == null) {
            // A late login packet must not consume a grant after handoff.
            if (grants.TryGetValue(sessionId, out var waiting) && waiting.Fence == fence) {
#if DIMENSIONS_CORE
                if (Local) {
                    if (waiting.LocalId != localId || waiting.Player != null) throw new BridgeBusy("local-ticket");
                    RecordLocal(waiting, null);
                }
#endif
                grants.Remove(sessionId);
            }
#if DIMENSIONS_CORE
            if (Local) return new RestObject("200") { { "local", LocalProof(localId, sessionId, fence) } };
#endif
            var retry = frozen.Find(sessionId, fence, Environment.TickCount64);
            return new RestObject("200") { { "data", retry?.Data! }, { "revision", retry?.Revision ?? 0 } };
        }
        var player = TShock.Players[pair.Key]; var grant = pair.Value;
        if (fence > 0 && fence != grant.Fence)
            throw new InvalidOperationException("旧请求不能交接当前会话");
#if DIMENSIONS_CORE
        // Disconnects close the backend socket. Do not race native OnLeave
        // with an active transfer or allow the next login into a closing slot.
        if (Local && form["departing"] == "true") {
            if (grant.LocalId != localId) throw new InvalidDataException("本地身份错配");
            return new RestObject("200") { { "waiting", true } };
        }
        // Leave can detach the TShock slot before the late leave hook has
        // frozen or acknowledged it. Only retry the same fenced read.
        if (!ReferenceEquals(player, grant.Player)) throw new BridgeBusy("leave-slot");
        if (grant.CharacterReady && player?.IsLoggedIn != true) throw new BridgeBusy("leave-login");
#else
        if (!ReferenceEquals(player, grant.Player)) throw new InvalidOperationException("角色连接已经变化");
#endif
        if (grant.ArchiveGroupId.Length > 0 && (fence <= 0 || !Main.ServerSideCharacter ||
            player?.IsLoggedIn != true || player.Account?.ID != grant.LocalId || !grant.CanCapture(player)))
            throw new InvalidOperationException("共享角色尚未完成恢复或身份已变化，不能交接。");
#if DIMENSIONS_CORE
        // The ordered proxy barrier has already passed. Reject a still stale
        // loadout before freezing the old writer, never force a client value.
        if (form["expectedLoadout"].Length > 0 &&
            (!int.TryParse(form["expectedLoadout"], out var expected) || expected is < 0 or > 2 ||
             player?.TPlayer.CurrentLoadoutIndex != expected))
            return new RestObject("409") { { "error", "原服尚未应用最新配装" }, { "code", "loadout-in-flight" } };
        if (Local) {
            if (localId != grant.LocalId || player == null) throw new InvalidDataException("本地身份错配");
            FinishLocal(grant, player, false);
        } else
#endif
        if (player?.IsLoggedIn == true && Main.ServerSideCharacter && grant.ArchiveGroupId.Length == 0 && !player.SaveServerCharacter())
            throw new InvalidOperationException("旧会话本地角色保存失败，暂时不能交接账号。");
        var data = player?.IsLoggedIn == true && Main.ServerSideCharacter && grant.ArchiveGroupId.Length > 0 && grant.CanCapture(player) ? Capture(player) : null;
        if (data != null) Grant.CheckInventory(data, NetItem.MaxInventory);
        if (data != null && fence > 0) frozen.Remember(grant, data, Environment.TickCount64);
        // Freeze this writer before returning a handoff snapshot. Old logout and
        // delayed native saves cannot overwrite the destination's revision.
#if DIMENSIONS_CORE
        if (player != null) player.SetData("tsweb.dimensions.frozen", true);
#endif
        authenticated.Remove(pair.Key);
        if (player != null) player.IsLoggedIn = false;
        if (player != null && grant.ArchiveGroupId.Length > 0) { player.IgnoreSSCPackets = true; player.IsDisabledForSSC = true; player.Disable("正在交接中心角色数据"); }
        if (form["kick"] == "true") player?.Kick("账号已在另一连接验证登录，本次会话已结束。", true, true);
#if DIMENSIONS_CORE
        if (Local) return new RestObject("200") { { "local", LocalProof(localId, sessionId, fence) } };
#endif
        return new RestObject("200") { { "data", data! }, { "revision", grant.ArchiveRevision } };
    }
    private object ExportCharacter(RestRequestArgs args)
    {
        var form = Parameters(args, "localId");
        if (!int.TryParse(form["localId"], out var id) || id < 1) throw new ArgumentException("本地 ID 无效");
        nativeCharacters++;
        try { var data = TShock.CharacterDB.GetPlayerData(TSPlayer.Server, id); return new RestObject("200") { { "data", data.exists ? Encode(data) : null! } }; }
        finally { nativeCharacters--; }
    }
    private object ReceiveChat(RestRequestArgs args)
    {
        var message = JObject.Parse(Parameters(args, "message")["message"]);
        var text = (string?)message["text"] ?? ""; if (text.Length is < 1 or > 1000) throw new ArgumentException("聊天内容无效");
        var red = (string?)message["color"] == "FF3333";
        TSPlayer.All.SendMessage(text, red ? Microsoft.Xna.Framework.Color.IndianRed : Microsoft.Xna.Framework.Color.White);
        return new RestObject("200");
    }
    private void CenterPreLogin(PlayerPreLoginEventArgs args)
    {
        if (!Managed) return; args.Handled = true;
        args.Player.SendErrorMessage("账号由维度中心验证，请使用入口登录。");
    }
    private void AccountData(GetDataEventArgs args)
    {
        if (!Managed || args.Handled || args.MsgID is not (PacketTypes.ContinueConnecting2 or PacketTypes.PasswordSend)) return;
        var player = TShock.Players[args.Msg.whoAmI]; if (player == null || player.IsLoggedIn) return;
        args.Handled = true;
        var stage = "ticket";
        try
        {
            if (connections.Contains(player.Index))
            {
                if (!sessions.TryGetValue(player.Index, out var session) || !grants.TryGetValue(session.Id, out var grant)
                    || grant.Fence != session.Fence || grant.ExpiresAt <= DateTimeOffset.UtcNow.ToUnixTimeMilliseconds())
                    throw new InvalidOperationException("缺少有效中心授权");
                grants.Remove(session.Id);
#if DIMENSIONS_CORE
                try {
#endif
                stage = "uuid";
                if (DimensionUuids.Account(grant.Uuid) != player.UUID) throw new InvalidOperationException("中心授权 UUID 与连接不一致");
                stage = "name";
                if (!grant.Name.Equals(player.Name, StringComparison.Ordinal)) throw new InvalidOperationException("中心授权名称与连接不一致");
                if (grant.Guest) CompleteGuest(player, grant); else CompleteAccount(player, grant, next => stage = next); return;
#if DIMENSIONS_CORE
                } finally {
                    if (Local && !grant.Guest && grant.Player == null) RecordLocal(grant, null);
                }
#endif
            }
            if (!settings.Policy.AllowDirect || !settings.Policy.BackupUsers) { player.Kick("此服务器不允许直连，请通过维度入口进入。", true, true); return; }
            if (pendingDirect.Contains(player)) return;
            stage = "direct-credential";
            var identity = identities.FindName(player.Name); var local = identities.LocalCredential(player.Name);
            if (identity == null || local == null || local.ID != identity.LocalId) {
                player.Kick("本服账号备份尚未就绪，请先通过维度入口登录或稍后重试。", true, true);
                return;
            }
            var valid = !string.IsNullOrEmpty(local.UUID) && local.UUID == player.UUID;
            if (args.MsgID == PacketTypes.PasswordSend)
            {
                if (!challengedDirect.Remove(player)) throw new InvalidOperationException("未发起密码验证");
                using var reader = new BinaryReader(new MemoryStream(args.Msg.readBuffer, args.Index, Math.Max(0, args.Length - 1)));
                var password = reader.ReadString(); valid = Encoding.UTF8.GetByteCount(password) <= 72 && VerifyLocalPassword(local, password);
                if (!valid) { player.Kick("密码错误，请重新连接后重试", true, true); return; }
            }
            if (!valid) { challengedDirect.Add(player); player.RequiresPassword = true; NetMessage.SendData((int)PacketTypes.PasswordRequired, player.Index); return; }
            var grantDirect = new Grant { Id = identity.AccountId, LocalId = identity.LocalId, Name = identity.Name, Group = identity.Group, SessionId = "direct:" + Guid.NewGuid().ToString("N"), Uuid = player.UUID, Direct = true, ArchiveGroupId = settings.Policy.ArchiveGroupId,
                AuthMode = args.MsgID == PacketTypes.PasswordSend ? "password" : "uuid", CredentialProof = args.MsgID == PacketTypes.PasswordSend ? local.Password : "" };
            pendingDirect.Add(player);
            _ = Task.Run(async () => {
                JObject? result = null; Exception? failed = null;
                try { result = await ClaimDirect(player, grantDirect); } catch (Exception e) { failed = e; }
                OnAccountThread(() => {
                    var wasPending = pendingDirect.Remove(player);
                    if (!wasPending || stopping || !ReferenceEquals(TShock.Players[player.Index], player) || !player.ConnectionAlive) {
                        if (result != null) _ = CenterCall(new JObject { ["action"] = "logout", ["accountId"] = grantDirect.Id, ["sessionId"] = grantDirect.SessionId }).ContinueWith(_ => { });
                        return false;
                    }
                    var directStage = "claim";
                    try {
                        if (result != null) ApplyClaim(grantDirect, result);
                        else if (grantDirect.ArchiveGroupId.Length > 0 || failed is not (HttpRequestException or TaskCanceledException)) { player.Kick("中心验证或存档暂不可用，请稍后连接。", true, true); return false; }
                        if (failed != null) TShock.Log.ConsoleDebug("[维度中心] 直连采用本地凭据，等待恢复后核对会话。");
                        CompleteAccount(player, grantDirect, next => directStage = next); return true;
                    }
                    catch (Exception error) {
                        TShock.Log.ConsoleError("[维度中心] 直连验证失败，阶段=" + directStage + "，异常=" + error.GetType().Name);
                        player.Kick("账号交接失败，请稍后重新连接。", true, true);
                        if (result != null) _ = CenterCall(new JObject { ["action"] = "logout", ["accountId"] = grantDirect.Id, ["sessionId"] = grantDirect.SessionId }).ContinueWith(_ => { });
                        return false;
                    }
                });
            });
        }
        catch (Exception error) { TShock.Log.ConsoleError("[维度中心] 入服验证失败，阶段=" + stage + "，异常=" + error.GetType().Name); player.Kick("中心账号验证失败（" + stage + "），请联系管理员。", true, true); }
    }
    private static bool VerifyLocalPassword(UserAccount account, string password)
    {
        if (string.IsNullOrEmpty(account.Password) || account.Password.StartsWith("!dimension:", StringComparison.Ordinal)) return false;
        // Verify without the native work-factor upgrade, which would write a
        // credential owned by the center through UserAccountManager.
        var reference = typeof(UserAccount).Assembly.GetReferencedAssemblies().FirstOrDefault(a => a.Name?.StartsWith("BCrypt", StringComparison.OrdinalIgnoreCase) == true);
        var type = reference == null ? null : System.Reflection.Assembly.Load(reference).GetType("BCrypt.Net.BCrypt");
        var verify = type?.GetMethods(System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Static).FirstOrDefault(m => m.Name == "Verify" && m.GetParameters().Length >= 2 && m.GetParameters()[0].ParameterType == typeof(string) && m.GetParameters()[1].ParameterType == typeof(string) && m.GetParameters().Skip(2).All(p => p.HasDefaultValue));
        if (verify == null) throw new InvalidOperationException("BCrypt verifier unavailable");
        var values = verify.GetParameters().Select(p => p.DefaultValue).ToArray(); values[0] = password; values[1] = account.Password;
        try { return (bool)verify.Invoke(null, values)!; } catch (System.Reflection.TargetInvocationException) { return false; }
    }
    private Task<JObject> ClaimDirect(TSPlayer player, Grant grant) => CenterCall(new JObject { ["action"] = "direct", ["accountId"] = grant.Id, ["sessionId"] = grant.SessionId, ["uuid"] = grant.Uuid, ["ip"] = player.IP, ["authMode"] = grant.AuthMode, ["credentialProof"] = grant.CredentialProof });
    private static void ApplyClaim(Grant grant, JObject result) => grant.ApplyClaim(result);
    private void CompleteAccount(TSPlayer player, Grant grant, Action<string>? stage = null)
    {
        stage?.Invoke("ssc-mode");
        if (grant.ArchiveGroupId.Length > 0 && !Main.ServerSideCharacter)
            throw new InvalidOperationException("共享角色需要子服开启 SSC");
        stage?.Invoke("group");
        var group = TShock.Groups.GetGroupByName(grant.Group); if (!TShock.Groups.AssertGroupValid(player, group, true)) return;
        if (DimensionAdmission.RejectBanned(player, grant.Name)) return;
        stage?.Invoke("mapping");
        var identity = identities.Find(grant.Id) ?? throw new InvalidOperationException("本地映射缺失");
        stage?.Invoke("handoff");
#if DIMENSIONS_CORE
        if (Local) {
            if (identity.LocalId != grant.LocalId || identity.Name != grant.Name ||
                authenticated.ContainsKey(player.Index) || authenticated.Values.Any(other => other.LocalId == grant.LocalId))
                throw new InvalidOperationException("本服旧会话尚未交档或身份已变化");
        } else
#endif
        ReleaseLocalName(player, grant);
        authenticated[player.Index] = grant;
        grant.Player = player;
        stage?.Invoke("character-snapshot");
        player.DataWhenJoined = new PlayerData(false); player.DataWhenJoined.CopyCharacter(player);
        player.Account = DimensionIdentities.ToAccount(identity); player.Group = group; player.tempGroup = null;
        stage?.Invoke("character-load");
        player.PlayerData = TShock.CharacterDB.GetPlayerData(player, identity.LocalId);
#if DIMENSIONS_CORE
        if (Local) VerifyLocalRead(grant, player.PlayerData);
#endif
        player.IsLoggedIn = true; player.RequiresPassword = false; player.LoginAttempts = 0; player.IsDisabledForSSC = false;
        if (player.State == (int)ConnectionState.AssigningPlayerSlot) player.State = (int)ConnectionState.AwaitingPlayerInfo;
        NetMessage.SendData((int)PacketTypes.WorldInfo, player.Index);
        stage?.Invoke("character-restore");
        if (Main.ServerSideCharacter) player.PlayerData.RestoreCharacter(player);
#if DIMENSIONS_CORE
        if (Local && player.PlayerData.exists) {
            var restored = Capture(player);
            var saved = Encode(player.PlayerData);
            if (!JToken.DeepEquals(restored["inventory"], saved["inventory"]) || (int?)restored["currentLoadoutIndex"] != player.PlayerData.currentLoadoutIndex)
                throw new InvalidDataException("独立 SSC 恢复与原档不一致");
        }
        if (grant.Data != null && grant.ArchiveGroupId.Length > 0) {
            var restored = Capture(player);
            if (!JToken.DeepEquals(restored["inventory"], grant.Data["inventory"]) ||
                (int?)restored["currentLoadoutIndex"] != (int?)grant.Data["currentLoadoutIndex"])
                throw new InvalidOperationException("共享角色装备恢复结果与授权不一致");
        }
#endif
        // TShock catches restore errors and kicks the player. Never make a
        // partial restore writable when ServerLeave subsequently fires.
        if (!player.ConnectionAlive || !ReferenceEquals(player, TShock.Players[player.Index]))
            throw new InvalidOperationException("角色恢复期间连接已结束");
        // TShock restores maxMana into both fields. Preserve the actual
        // saved mana across shared worlds, including an empty mana bar.
        if (
#if DIMENSIONS_CORE
            (Local && player.PlayerData.exists || grant.ArchiveGroupId.Length > 0 && grant.Data?["mana"]?.Type == JTokenType.Integer) &&
#else
            grant.ArchiveGroupId.Length > 0 && grant.Data?["mana"]?.Type == JTokenType.Integer &&
#endif
            player.PlayerData.mana is >= 0 and <= short.MaxValue && player.TPlayer.statMana != player.PlayerData.mana) {
            player.TPlayer.statMana = player.PlayerData.mana;
            NetMessage.SendData((int)PacketTypes.PlayerMana, player.Index, -1, null, player.Index);
        }
        grant.CharacterReady = true;
        player.LoginFailsBySsi = false;
        if (player.HasPermission(Permissions.ignorestackhackdetection)) player.IsDisabledForStackDetection = false;
        if (player.HasPermission(Permissions.usebanneditem)) player.IsDisabledForBannedWearable = false;
        stage?.Invoke("post-login");
        PlayerHooks.OnPlayerPostLogin(player); player.SendSuccessMessage("维度中心账号已登录：" + grant.Name);
    }
    private void CompleteGuest(TSPlayer player, Grant grant)
    {
        player.SetData("tsweb.dimensions.guest-session", grant.SessionId);
        var group = TShock.Groups.GetGroupByName(settings.Policy.GuestGroup); if (!TShock.Groups.AssertGroupValid(player, group, true)) return;
        player.Group = group; player.tempGroup = null; player.Account = null; player.IsLoggedIn = false; player.RequiresPassword = false;
        player.IgnoreSSCPackets = true; player.IsDisabledForSSC = false; player.LoginFailsBySsi = false;
        if (player.State == (int)ConnectionState.AssigningPlayerSlot) player.State = (int)ConnectionState.AwaitingPlayerInfo;
        NetMessage.SendData((int)PacketTypes.WorldInfo, player.Index);
        player.SendInfoMessage("当前为未验证主城访客，请按维度提示验证账号。");
    }
    private static JObject Encode(PlayerData data) => JObject.FromObject(data, JsonSerializer.Create(new JsonSerializerSettings { TypeNameHandling = TypeNameHandling.None }));
    private static JObject Capture(TSPlayer player) { var data = new PlayerData(false); data.CopyCharacter(player); data.exists = true; return Encode(data); }
    private PlayerData ReadCharacter(Func<CharacterManager, TSPlayer, int, PlayerData> original, CharacterManager manager, TSPlayer player, int id)
    {
        if (!Managed || nativeCharacters > 0 || settings.Policy.ArchiveGroupId.Length == 0 || identities.FindId(id) == null) return original(manager, player, id);
        JObject? saved;
        if (player != null && authenticated.TryGetValue(player.Index, out var grant) && grant.LocalId == id && grant.Fence > 0) saved = grant.Data;
        else {
            // Offline inventory/export queries may read the authoritative archive
            // without borrowing an online session's writer fence.
            var identity = identities.FindId(id)!;
            saved = Task.Run(() => CenterCall(new JObject { ["action"] = "archive-read", ["accountId"] = identity.AccountId })).GetAwaiter().GetResult()["data"] as JObject;
        }
        if (saved == null) return new PlayerData(true);
        Grant.CheckInventory(saved, NetItem.MaxInventory);
        // PlayerData has two public parameterized constructors. Json.NET cannot
        // choose between them. Populate an empty character, never starter gear.
        var data = new PlayerData(false);
        using var reader = saved.CreateReader();
        JsonSerializer.Create(new JsonSerializerSettings {
            TypeNameHandling = TypeNameHandling.None, ObjectCreationHandling = ObjectCreationHandling.Replace
        }).Populate(reader, data);
        // Coordinates belong to a world, while inventory/permanent progress is shared.
        data.spawnX = -1; data.spawnY = -1; return data;
    }
    private bool SaveCharacter(Func<CharacterManager, TSPlayer, bool, bool> original, CharacterManager manager, TSPlayer player, bool command)
    {
#if DIMENSIONS_CORE
        if (Local && (player.GetData<bool>("tsweb.dimensions.frozen") ||
            authenticated.TryGetValue(player.Index, out var owner) && (!owner.CanCapture(player) || player.Account?.ID != owner.LocalId))) return false;
#endif
        if (!Managed || nativeCharacters > 0 || settings.Policy.ArchiveGroupId.Length == 0) return original(manager, player, command);
        if (!player.IsLoggedIn || !Main.ServerSideCharacter || player.HasPermission(Permissions.bypassssc) && !command) return false;
        return SaveCenterCharacter(player, Capture(player));
    }
    private bool SaveSpecificCharacter(Func<CharacterManager, TSPlayer, PlayerData, bool> original, CharacterManager manager, TSPlayer player, PlayerData data)
    {
#if DIMENSIONS_CORE
        if (Local && (player.GetData<bool>("tsweb.dimensions.frozen") ||
            authenticated.TryGetValue(player.Index, out var owner) && (!owner.CanCapture(player) || player.Account?.ID != owner.LocalId))) return false;
#endif
        if (!Managed || nativeCharacters > 0 || settings.Policy.ArchiveGroupId.Length == 0) return original(manager, player, data);
        return SaveCenterCharacter(player, Encode(data));
    }
    private bool SaveCenterCharacter(TSPlayer player, JObject data)
    {
        if (!Main.ServerSideCharacter || !authenticated.TryGetValue(player.Index, out var grant) ||
            grant.ArchiveGroupId.Length == 0 || grant.ArchiveGroupId != settings.Policy.ArchiveGroupId ||
            !grant.CanCapture(player) || player.Account?.ID != grant.LocalId) return false;
        try
        {
            Grant.CheckInventory(data, NetItem.MaxInventory);
#if DIMENSIONS_CORE
            // TShock may autosave an entire world in one game tick. Do not
            // increment the CAS or block the tick on unchanged characters.
            if (JToken.DeepEquals(grant.Data, data)) return true;
#endif
            var result = Task.Run(() => CenterCall(new JObject { ["action"] = "archive", ["accountId"] = grant.Id, ["sessionId"] = grant.SessionId, ["fence"] = grant.Fence, ["revision"] = grant.ArchiveRevision, ["data"] = data })).GetAwaiter().GetResult();
            grant.ArchiveRevision = (long)result["revision"]!; grant.Data = data; return true;
        }
        catch { player.Kick("中心存档保存失败，连接已暂停以保护角色数据。", true, true); return false; }
    }
    private void AccountLeave(int who)
    {
        foreach (var p in pendingDirect.Where(p => p.Index == who).ToArray()) pendingDirect.Remove(p);
        foreach (var p in challengedDirect.Where(p => p.Index == who).ToArray()) challengedDirect.Remove(p);
        if (!authenticated.TryGetValue(who, out var grant)) return;
#if DIMENSIONS_CORE
        if (Local && !grant.CharacterReady && grant.Fence > 0) {
            try { RecordLocal(grant, null); }
            catch (Exception e) { TShock.Log.ConsoleError("[维度] 授权撤销未确认 " + e.GetType().Name); }
        }
        if (Local && grant.CharacterReady && grant.Player != null) {
            try { FinishLocal(grant, grant.Player, true); }
            catch (Exception e) { TShock.Log.ConsoleError("[维度] 本地交档未确认，账号将暂停重登 " + e.GetType().Name); }
            finally { grant.Player.SetData("tsweb.dimensions.frozen", true); }
        }
#endif
        var logout = new JObject { ["action"] = "logout", ["accountId"] = grant.Id, ["sessionId"] = grant.SessionId, ["fence"] = grant.Fence };
        if (grant.ArchiveGroupId.Length > 0 && Main.ServerSideCharacter && grant.CanCapture(grant.Player) && grant.Player?.Account?.ID == grant.LocalId) {
            // ServerLeave can beat the proxy's final flush. Let the proxy retry a
            // failed save against its original revision, never a newer revision.
            var data = Capture(grant.Player);
            try { Grant.CheckInventory(data, NetItem.MaxInventory); }
            catch (InvalidDataException) {
                authenticated.Remove(who);
                TShock.Log.ConsoleError("[维度中心] 角色背包或配装异常，已拒绝回写并保留上次存档。");
                return;
            }
            // TShock can save the character just before this late leave hook.
            // The grant contains the last acknowledged snapshot. A second
            // identical commit would advance the revision for no change.
            if (!JToken.DeepEquals(grant.Data, data) && !SaveCenterCharacter(grant.Player, data)) {
                frozen.Remember(grant, data, Environment.TickCount64);
                if (grant.Direct) {
                    logout["revision"] = grant.ArchiveRevision;
                    logout["data"] = data;
                }
            }
        }
        authenticated.Remove(who);
        if (grant.Direct) _ = SendDirectLogout(logout);
    }
    private async Task SendDirectLogout(JObject logout)
    {
        try { await CenterCall(logout); }
        catch (Exception) when (!stopping) {
            if (logout["data"] == null) return;
            try { await Task.Delay(1000, accountStop.Token); await CenterCall(logout); }
            catch { if (!stopping) TShock.Log.ConsoleError("[维度中心] 直连共享角色离线快照未确认，请检查中心连接和磁盘。"); }
        }
        catch (Exception) when (stopping) { }
    }
    private void AccountChat(ServerChatEventArgs args)
    {
        if (!Managed || args.Handled || string.IsNullOrWhiteSpace(args.Text) || args.Text.TrimStart().StartsWith('/') || args.Text.TrimStart().StartsWith('.')) return;
        if (!authenticated.TryGetValue(args.Who, out var grant) || !grant.Direct || grant.Fence == 0) return;
        var text = args.Text;
        _ = CenterCall(new JObject { ["action"] = "chat", ["accountId"] = grant.Id, ["sessionId"] = grant.SessionId, ["id"] = Guid.NewGuid().ToString("N"), ["text"] = text }).ContinueWith(_ => { });
    }
#if !DIMENSIONS_CORE
    private void CloseAccounts()
    {
        deviceProvider?.Dispose();
        GetDataHandlers.PlayerInfo.UnRegister(AccountPlayerInfo);
        accountStop.Cancel(); accountProvider?.Dispose(); accountProvider = null; directoryProvider?.Dispose(); directoryProvider = null; PlayerHooks.PlayerPreLogin -= CenterPreLogin;
        sessionPolicy?.Dispose(); sessionPolicy = null;
        ServerApi.Hooks.GameUpdate.Deregister(this, AccountTick); Main.OnTickForThirdPartySoftwareOnly -= AccountIdleTick;
        ServerApi.Hooks.ServerChat.Deregister(this, AccountChat);
        ServerApi.Hooks.NetNameCollision.Deregister(this, AccountNameCollision);
        foreach (var hook in characterHooks.AsEnumerable().Reverse()) hook.Dispose(); characterHooks.Clear(); identities?.Dispose();
        while (accountWork.TryDequeue(out var work)) { Interlocked.Exchange(ref work.State, 2); work.Done.TrySetResult(new RestObject("503") { { "error", "维度正在卸载" } }); }
        authenticated.Clear(); grants.Clear(); frozen.Clear(); pendingDirect.Clear(); challengedDirect.Clear(); accountHttp.Dispose();
    }
#endif
}
