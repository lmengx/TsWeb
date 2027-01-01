using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Rests;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.DB;
using TShockAPI.Hooks;
namespace TsWebDimensions;

public sealed partial class DimensionsBridge : ICore
{
    // Do not register collectible types in the process-wide Json.NET caches.
    private string configuration = "";
    private static Grant DecodeGrant(JObject json) => new() {
        Id=(string?)json["id"]??"",Name=(string?)json["name"]??"",Group=(string?)json["group"]??"",
        SessionId=(string?)json["sessionId"]??"",Uuid=(string?)json["uuid"]??"",
        ArchiveGroupId=(string?)json["archiveGroupId"]??"",LocalId=(int?)json["localId"]??0,
        Fence=(long?)json["fence"]??0, ArchiveRevision=(long?)json["archiveRevision"]??0,
        ExpiresAt=(long?)json["expiresAt"]??0,Data=json["data"] switch {
            null or {Type:JTokenType.Null}=>null,JObject o=>o,_=>throw new InvalidDataException()
        },Direct=(bool?)json["direct"]??false,Guest=(bool?)json["guest"]??false
    };
    private static Login ExportLogin(Grant grant) => new(new JObject {
        ["id"]=grant.Id,["name"]=grant.Name,["group"]=grant.Group,
        ["sessionId"]=grant.SessionId,["uuid"]=grant.Uuid,["archiveGroupId"]=grant.ArchiveGroupId,
        ["localId"]=grant.LocalId,["fence"]=grant.Fence,["archiveRevision"]=grant.ArchiveRevision,
        ["expiresAt"]=grant.ExpiresAt,["data"]=grant.Data?.DeepClone(),["direct"]=grant.Direct,["guest"]=grant.Guest
    }, grant.Player,
        grant.CharacterReady, grant.AuthMode, grant.CredentialProof);
    private static Grant ImportLogin(Login info)
    {
        var grant = DecodeGrant(info.Grant);
        grant.Player = info.Player;
        grant.CharacterReady = info.Ready;
        grant.AuthMode = info.Mode;
        grant.CredentialProof = info.Proof;
        return grant;
    }
    BridgeImage ICore.Capture()
    {
        if (snapshotRunning) throw new BridgeBusy("snapshot");
        if (!accountWork.IsEmpty) throw new BridgeBusy("account-queue");
        if (pendingDirect.Count != 0) throw new BridgeBusy("direct-login");
        if (stopping) throw new BridgeBusy("stopping");
        lock (gate) return new(configuration, protocol.Snapshot(), new(sessions),
            connections.ToArray(), protocol329Connections.ToArray(),
            grants.ToDictionary(p => p.Key, p => ExportLogin(p.Value)),
            authenticated.ToDictionary(p => p.Key, p => ExportLogin(p.Value)),
            challengedDirect.ToArray(), nextSnapshot);
    }
    void ICore.Bind(DimensionIdentities directory, BridgeImage? image)
    {
        identities = directory;
        configuration=image?.Settings??File.ReadAllText(FileName);
        var raw=JObject.Parse(configuration);
        (settings, storageMode) = DecodeBinding(raw);
        if (Local) OpenLocal();
        frozen.Open(Path.Combine(Path.GetDirectoryName(FileName)!, "unconfirmed"), settings.Dimension, settings.Policy.ArchiveGroupId);
        if (image == null) return;
        protocol.Restore(image.Nonces);
        connections.UnionWith(image.Connections);
        protocol329Connections.UnionWith(image.Modern);
        foreach (var pair in image.Sessions) sessions.Add(pair.Key, pair.Value);
        foreach (var pair in image.Tickets) grants.Add(pair.Key, ImportLogin(pair.Value));
        foreach (var (slot, info) in image.Players)
        {
            var g = ImportLogin(info);
            if (!ReferenceEquals(TShock.Players[slot], g.Player) || !g.CanCapture(g.Player) || g.Player?.Account?.ID != g.LocalId)
                throw new BridgeBusy("player-handoff");
            if (g.Data != null && g.ArchiveGroupId.Length > 0) Grant.CheckInventory(g.Data, NetItem.MaxInventory);
            authenticated.Add(slot, g);
        }
        challengedDirect.UnionWith(image.Challenges);
        nextSnapshot = image.NextSnapshot;
    }
    bool ICore.Managed => Managed;
    int ICore.Unconfirmed => frozen.Count + localPending.Count;
    bool ICore.Shared => Managed && settings.Policy.ArchiveGroupId.Length > 0;
    string ICore.Session(int slot) => authenticated.GetValueOrDefault(slot)?.SessionId ?? "";
    object ICore.Request(string path, RestRequestArgs args) => path switch
    {
        "configure" => Reconcile(args),
        "status" => Population(args),
        // The loader requires tsweb.dimensions.manage for all REST operations.
        // TShock's admission settings remain editable while the route is off.
        "settings" => Admission(args),
        _ when !settings.Enabled => new RestObject("409") { { "error", "该维度绑定已撤销" } },
        "session/authorize" => AuthorizeAccount(args),
        "session/flush" => FlushAccount(args),
        "session/ack" => Acknowledge(args),
        "accounts/export" => new RestObject("200") { { "accounts", identities.Export() } },
        "archive/export" => ExportCharacter(args),
        "chat" => ReceiveChat(args),
        _ => throw new ArgumentException("未知请求")
    };
    void ICore.Tick(EventArgs args) => AccountTick(args);
    void ICore.Join(JoinEventArgs args) => OnEntityJoin(args);
    void ICore.Leave(LeaveEventArgs args) => OnLeave(args);
    void ICore.Data(GetDataEventArgs args)
    {
        // After flush the old connection may still have queued world/item
        // operations. The marker belongs to this player object, not its slot.
        var who = args.Msg.whoAmI;
        // Same TCP stream as the inventory packets. A REST request can
        // overtake this stream even when it was sent later.
        if ((int)args.MsgID == 67 && args.Length == 19 && args.Index >= 0 &&
            args.Index <= args.Msg.readBuffer.Length - 18 &&
            System.Buffers.Binary.BinaryPrimitives.ReadInt16LittleEndian(args.Msg.readBuffer.AsSpan(args.Index,2)) == -17005)
        {
            args.Handled = true;
            if (!sessions.ContainsKey(who) || TShock.Players[who] is not { } source) return;
            var reply = new byte[21];
            reply[0]=21;
            reply[2]=67;
            Array.Copy(args.Msg.readBuffer,args.Index,reply,3,18);
            source.Client.Socket.AsyncSend(reply,0,reply.Length,_=>{});
            return;
        }
        if (who >= 0 && who < TShock.Players.Length &&
            TShock.Players[who]?.GetData<bool>("tsweb.dimensions.frozen") == true)
        {
            args.Handled = true;
            return;
        }
        OnData(args);
    }
    void ICore.Collision(NameCollisionEventArgs args) => AccountNameCollision(args);
    void ICore.Chat(ServerChatEventArgs args) => AccountChat(args);
    void ICore.PreLogin(PlayerPreLoginEventArgs args) => CenterPreLogin(args);
    void ICore.Info(object? sender, GetDataHandlers.PlayerInfoEventArgs args) => AccountPlayerInfo(sender, args);
    byte[]? ICore.Translate(byte[] data, int remote) => WithProtocolHints(data, remote);
    PlayerData ICore.Read(Func<CharacterManager, TSPlayer, int, PlayerData> orig, CharacterManager m, TSPlayer p, int id) => ReadCharacter(orig, m, p, id);
    bool ICore.Save(Func<CharacterManager, TSPlayer, bool, bool> orig, CharacterManager m, TSPlayer p, bool command) => SaveCharacter(orig, m, p, command);
    bool ICore.SaveSpecific(Func<CharacterManager, TSPlayer, PlayerData, bool> orig, CharacterManager m, TSPlayer p, PlayerData d) => SaveSpecificCharacter(orig, m, p, d);
    public void Dispose()
    {
        stopping = true;
        deviceProvider?.Dispose();
        accountStop.Cancel();
        accountHttp.Dispose();
        accountStop.Dispose();
    }
}
