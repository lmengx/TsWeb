using System.Collections.Concurrent;
using System.Reflection;
using MonoMod.RuntimeDetour;
using Terraria;
using Terraria.DataStructures;
using Terraria.ID;
using Terraria.Localization;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.Hooks;

namespace TsWebGameplay;

internal sealed class DeathModeController : IDisposable
{
    private sealed class Session(TSPlayer player, byte original)
    {
        public TSPlayer Player = player;
        public byte Original = original;
        public byte Applied;
        public bool WorldInfoSent;
        public bool DeathPending;
        public bool NeedsSave;
        public int Retry;
    }
    private readonly ConcurrentDictionary<int, Session> sessions = new();
    private readonly TerrariaPlugin owner;
    private readonly Action<TSPlayer>? onHardcoreDeath;
    private readonly Hook deathHook;
    private readonly Hook? dropHook;
    private readonly Hook? sendHook;
    private readonly RespawnCompatibility? respawn;
    private volatile string mode = "inherit";
    private MediumcoreDropRules dropRules = new();
    private readonly HashSet<Player> mediumcoreDeaths = new();
    public int Pending => sessions.Values.Count(s => s.NeedsSave || (s.DeathPending && mode != NameOf(s.Applied)));
    private delegate void OrigKillMe(Player p, PlayerDeathReason reason, double damage, int direction, bool pvp);
    private delegate void OrigDropItems(Player p, bool gemsOnly);
    private delegate void OrigSendData(int type, int remote, int ignore, NetworkText? text, int number,
        float number2, float number3, float number4, int number5, int number6, int number7);

    internal DeathModeController(TerrariaPlugin plugin, Action<TSPlayer>? hardcoreDeath = null)
    {
        owner = plugin;
        onHardcoreDeath = hardcoreDeath;
        deathHook = new Hook(typeof(Player).GetMethod(nameof(Player.KillMe),
            [typeof(PlayerDeathReason), typeof(double), typeof(int), typeof(bool)])!, OnKillMe);
        try
        {
            dropHook = new Hook(typeof(Player).GetMethod(nameof(Player.DropItems), [typeof(bool)])!, OnDropItems);
            sendHook = new Hook(typeof(NetMessage).GetMethod(nameof(NetMessage.SendData), BindingFlags.Public | BindingFlags.Static)!, OnSend);
            ServerApi.Hooks.NetGetData.Register(owner, OnGetData, int.MaxValue);
            ServerApi.Hooks.ServerLeave.Register(owner, OnLeave, int.MaxValue);
            GetDataHandlers.KillMe.Register(OnDeathPacket, HandlerPriority.Highest);
            GetDataHandlers.PlayerSlot.Register(OnSlot, HandlerPriority.Highest);
            PlayerHooks.PlayerPostLogin += OnLogin;
            respawn = new RespawnCompatibility(OwnsMediumcore, PrepareRespawn);
        }
        catch { Dispose(); throw; }
    }
    private static string NameOf(byte difficulty) => difficulty == 2 ? "hardcore" : "mediumcore";
    private bool OwnsMediumcore(TSPlayer p) =>
        sessions.TryGetValue(p.Index, out var s) && ReferenceEquals(s.Player, p) && s.DeathPending
            ? s.Applied == 1 : Target == 1;
    private bool PrepareRespawn(TSPlayer p)
    {
        if (!sessions.TryGetValue(p.Index, out var s) || !ReferenceEquals(s.Player, p)) return true;
        SaveDeath(s);
        return !s.NeedsSave;
    }
    private byte? Target => mode == "inherit" ? null : mode == "hardcore" ? (byte)2 : (byte)1;
    private Session Get(TSPlayer p, byte? original = null)
    {
        while (true)
        {
            var session = sessions.GetOrAdd(p.Index, _ => new(p, original ?? p.TPlayer.difficulty)
                { Applied = Target ?? p.TPlayer.difficulty, WorldInfoSent = p.ReceivedInfo && p.State >= (int)ConnectionState.ReceivingWorldData });
            if (ReferenceEquals(session.Player, p)) return session;
            var next = new Session(p, original ?? p.TPlayer.difficulty) { Applied = Target ?? p.TPlayer.difficulty };
            if (sessions.TryUpdate(p.Index, next, session)) return next;
        }
    }
    internal void Configure(string next, MediumcoreDropRules? rules = null) { dropRules = rules ?? new(); mode = next; Tick(); }
    private void OnDropItems(OrigDropItems orig, Player p, bool gemsOnly)
    {
        if (gemsOnly || !mediumcoreDeaths.Contains(p)) { orig(p, gemsOnly); return; }
        MediumcoreRetention.Drop(p, dropRules, () => orig(p, gemsOnly));
    }
    private bool Apply(TSPlayer p, byte? original = null)
    {
        sessions.TryGetValue(p.Index, out var s);
        if (s != null && !ReferenceEquals(s.Player, p)) s = null;
        if (p.TPlayer.dead || p.Dead || p.TPlayer.ghost || s?.NeedsSave == true)
        {
            // Never reinterpret an already running death or revive a hardcore ghost on a settings change.
            if (s != null) { p.Difficulty = s.Applied; p.TPlayer.difficulty = s.Applied; }
            return false;
        }
        if (Target is not { } target)
        {
            if (s != null && !s.NeedsSave)
            {
                p.Difficulty = s.Original; p.TPlayer.difficulty = s.Original;
                sessions.TryRemove(p.Index, out _); if (s.WorldInfoSent) Sync(p);
            }
            return false;
        }
        s ??= Get(p, original);
        bool changed = p.Difficulty != target || p.TPlayer.difficulty != target;
        s.Applied = target; p.Difficulty = target; p.TPlayer.difficulty = target; p.TPlayer.creativeGodMode = false;
        return changed;
    }
    private static void Sync(TSPlayer p)
    {
        NetMessage.SendData((int)PacketTypes.PlayerInfo, remoteClient: p.Index, number: p.Index);
        NetMessage.SendData((int)PacketTypes.PlayerInfo, ignoreClient: p.Index, number: p.Index);
    }
    private void OnGetData(GetDataEventArgs e)
    {
        if (e.Handled || e.Msg.whoAmI < 0 || e.Msg.whoAmI >= TShock.Players.Length || TShock.Players[e.Msg.whoAmI] is not { } p) return;
        sessions.TryGetValue(p.Index, out var session);
        byte? desired = session != null && ReferenceEquals(session.Player, p) && session.DeathPending ? session.Applied : Target;
        if (desired == null) return;
        if (e.MsgID == PacketTypes.PlayerInfo)
        {
            if (!PlayerInfoPacket.TryNormalize(e.Msg.readBuffer, e.Index, e.Length - 1, out var original, desired.Value))
            { e.Handled = true; p.Kick("角色信息不完整，无法应用玩法规则", true, true); return; }
            Get(p, original); Apply(p, original);
        }
        else if (e.MsgID is PacketTypes.PlayerDeathV2 or PacketTypes.PlayerSpawn)
        {
            if (e.MsgID == PacketTypes.PlayerSpawn && session?.NeedsSave == true)
            { e.Handled = true; p.Disable("正在保存死亡后的角色，请稍候", DisableFlags.None); return; }
            Apply(p); if (session?.WorldInfoSent == true) Sync(p);
        }
    }
    private void OnSend(OrigSendData orig, int type, int remote, int ignore, NetworkText? text, int number,
        float number2, float number3, float number4, int number5, int number6, int number7)
    {
        if (type == (int)PacketTypes.PlayerInfo && number >= 0 && number < TShock.Players.Length && TShock.Players[number] is { } p) Apply(p);
        orig(type, remote, ignore, text, number, number2, number3, number4, number5, number6, number7);
        if (type != (int)PacketTypes.WorldInfo || Target == null) return;
        foreach (var player in TShock.Players)
        {
            if (player == null || !player.RealPlayer || !player.ReceivedInfo || !player.ConnectionAlive ||
                player.Index == ignore || (remote != -1 && player.Index != remote)) continue;
            var s = Get(player); s.WorldInfoSent = true; Apply(player); Sync(player);
        }
    }
    private void OnDeathPacket(object? sender, GetDataHandlers.KillMeEventArgs e)
    { if (!e.Handled) Apply(e.Player); }
    private void OnKillMe(OrigKillMe orig, Player p, PlayerDeathReason reason, double damage, int direction, bool pvp)
    {
        var target = p.whoAmI >= 0 && p.whoAmI < TShock.Players.Length ? TShock.Players[p.whoAmI] : null;
        if (target == null || !ReferenceEquals(target.TPlayer, p) || p.dead || Target == null)
        { orig(p, reason, damage, direction, pvp); return; }
        Apply(target);
        var s = Get(target);
        bool mediumcore = s.Applied == 1 && mediumcoreDeaths.Add(p);
        try { orig(p, reason, damage, direction, pvp); }
        finally { if (mediumcore) mediumcoreDeaths.Remove(p); }
        if (!p.dead) return;
        s.DeathPending = true;
        // Hardcore's SSC reset belongs to TShock. Never insert its pre-reset snapshot again.
        s.NeedsSave = s.Applied == 1;
        if (s.Applied == 2) onHardcoreDeath?.Invoke(target);
        s.Retry = 0;
        target.ItemInHand = p.inventory[58].Clone();
        if (s.NeedsSave) SaveDeath(s);
        SyncInventory(target);
    }
    private static void SyncInventory(TSPlayer p)
    {
        foreach (int slot in DeathInventorySlots.Enumerate(PlayerItemSlotID.Bank1_0, PlayerItemSlotID.TrashItem,
            PlayerItemSlotID.Loadout1_Armor_0, PlayerItemSlotID.Count))
            NetMessage.SendData((int)PacketTypes.PlayerSlot, number: p.Index, number2: slot);
    }
    private static void SaveDeath(Session s)
    {
        if (!s.NeedsSave || !s.Player.IsLoggedIn) return;
        try
        {
            var p = s.Player; p.PlayerData.CopyCharacter(p);
            if (p.HasPermission(Permissions.bypassssc) || TShock.CharacterDB.InsertPlayerData(p)) s.NeedsSave = false;
            else TShock.Log.ConsoleError($"[GameplaySettings] {p.Name} 的中核死亡存档保存失败，将重试");
        }
        catch (Exception ex) { TShock.Log.ConsoleError("[GameplaySettings] 死亡存档保存失败：" + ex.Message); }
    }
    private void OnSlot(object? sender, GetDataHandlers.PlayerSlotEventArgs e)
    {
        if (sessions.TryGetValue(e.Player.Index, out var s) && ReferenceEquals(s.Player, e.Player) &&
            (s.NeedsSave || (s.DeathPending && (e.Player.Dead || e.Player.TPlayer.dead || e.Player.TPlayer.ghost)))) e.Handled = true;
    }
    private void OnLogin(PlayerPostLoginEventArgs e) { if (Apply(e.Player) && Get(e.Player).WorldInfoSent) Sync(e.Player); }
    private void OnLeave(LeaveEventArgs e)
    { if (sessions.TryRemove(e.Who, out var s)) SaveDeath(s); }
    internal void Tick()
    {
        foreach (var p in TShock.Players)
        {
            if (p == null || !p.RealPlayer || !p.ConnectionAlive || !p.ReceivedInfo) continue;
            if (Apply(p) && Get(p).WorldInfoSent) Sync(p);
        }
        foreach (var s in sessions.Values)
        {
            if (!ReferenceEquals(TShock.Players[s.Player.Index], s.Player)) continue;
            if (s.NeedsSave && --s.Retry <= 0) { SaveDeath(s); s.Retry = 60; }
            if (s.NeedsSave)
            {
                s.Player.Disable("正在保存死亡后的角色，请稍候", DisableFlags.None);
                if (s.Player.Dead || s.Player.TPlayer.dead) s.Player.RespawnTimer = Math.Max(2, s.Player.RespawnTimer);
            }
            if (s.DeathPending && !s.NeedsSave && !s.Player.Dead && !s.Player.TPlayer.dead && !s.Player.TPlayer.ghost)
            { s.DeathPending = false; SyncInventory(s.Player); }
        }
    }
    public void Dispose()
    {
        respawn?.Dispose();
        ServerApi.Hooks.NetGetData.Deregister(owner, OnGetData);
        ServerApi.Hooks.ServerLeave.Deregister(owner, OnLeave);
        GetDataHandlers.KillMe.UnRegister(OnDeathPacket); GetDataHandlers.PlayerSlot.UnRegister(OnSlot);
        PlayerHooks.PlayerPostLogin -= OnLogin;
        mode = "inherit";
        sendHook?.Dispose(); dropHook?.Dispose(); deathHook.Dispose();
        foreach (var s in sessions.Values)
        {
            SaveDeath(s);
            if (!ReferenceEquals(TShock.Players[s.Player.Index], s.Player) || !s.Player.ConnectionAlive ||
                s.Player.Dead || s.Player.TPlayer.dead || s.Player.TPlayer.ghost) continue;
            s.Player.Difficulty = s.Original; s.Player.TPlayer.difficulty = s.Original;
            if (s.WorldInfoSent) Sync(s.Player);
        }
        sessions.Clear();
    }
}
