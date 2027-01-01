using Terraria;
using Terraria.DataStructures;
using TerrariaApi.Server;
using TShockAPI;
using TsWeb.GameInfo;

namespace TsWebGameplay;

/// <summary>Persistent account deaths, separate from native SSC character resets.</summary>
internal sealed class HardcoreAccountController : IDisposable
{
    private sealed record Applied(TSPlayer Player, int AccountId, string WorldId);
    private readonly GameplayStateStore store;
    private readonly Dictionary<(string WorldId, int AccountId), DateTime> pending = new();
    private readonly Dictionary<int, Applied> applied = new();
    private bool enabled;
    private bool configured;
    private int retry;
    public int Pending => pending.Count;
    public string? Error { get; private set; }

    public HardcoreAccountController(GameplayStateStore state)
    {
        store = state;
        GetDataHandlers.PlayerUpdate.Register(OnUpdate, HandlerPriority.Highest);
        GetDataHandlers.PlayerHP.Register(OnHp, HandlerPriority.Highest);
        GetDataHandlers.PlayerSpawn.Register(OnSpawn, HandlerPriority.Highest);
        GetDataHandlers.KillMe.Register(OnDeath, HandlerPriority.Highest);
        GetDataHandlers.PlayerDamage.Register(OnDamage, HandlerPriority.Highest);
        GetDataHandlers.PlayerSlot.Register(OnSlot, HandlerPriority.Highest);
    }
    private static bool Ready(TSPlayer p) => p.RealPlayer && p.ConnectionAlive && p.ReceivedInfo && p.Active &&
        p.FinishedHandshake && p.State >= 10 && p.IsLoggedIn && p.Account?.ID > 0;
    private bool Locked(TSPlayer? p)
    {
        if (p == null || !Ready(p)) return false;
        var world = WorldIdentity.ReadReadySnapshot();
        return world.Ready && world.WorldId != null &&
            ((enabled && store.IsHardcoreDead(world, p.Account.ID)) || pending.ContainsKey((world.WorldId, p.Account.ID)));
    }
    public void Configure(bool next)
    {
        bool activating = next && !enabled && configured;
        enabled = next; configured = true;
        if (activating)
        {
            var world = WorldIdentity.ReadReadySnapshot();
            foreach (var p in TShock.Players)
            {
                if (p == null || !Ready(p) || (p.Difficulty != 2 && p.TPlayer.difficulty != 2) ||
                    !(p.Dead || p.TPlayer.dead || p.TPlayer.ghost)) continue;
                // A ghost awaiting release from the previous world is not a new-round death.
                if (applied.TryGetValue(p.Index, out var a) && ReferenceEquals(a.Player, p) && a.WorldId != world.WorldId) continue;
                RecordDeath(p);
            }
        }
        Tick();
    }
    public void RecordDeath(TSPlayer p)
    {
        if (!enabled || !p.IsLoggedIn || p.Account?.ID is not > 0) return;
        var world = WorldIdentity.ReadReadySnapshot();
        if (!world.Ready || world.WorldId == null) { Error = "硬核死亡时世界尚未就绪"; return; }
        pending.TryAdd((world.WorldId, p.Account.ID), DateTime.UtcNow);
        Flush();
        if (Locked(p)) ApplyGhost(p);
    }
    private void Flush()
    {
        var world = WorldIdentity.ReadReadySnapshot();
        if (!world.Ready || world.WorldId == null) return;
        foreach (var entry in pending.Keys.ToArray())
        {
            // A replacement world ends the old round, even when the option was disabled.
            if (entry.WorldId != world.WorldId)
            {
                if (store.State.HardcoreWorldId == world.WorldId) pending.Remove(entry);
                continue;
            }
            try { store.RecordHardcoreDeath(world, entry.AccountId, pending[entry]); pending.Remove(entry); }
            catch (Exception ex) { Error = "硬核死亡记录保存失败，幽灵保护继续生效并重试：" + ex.Message; return; }
        }
        if (pending.Count == 0) Error = null;
    }
    private void ApplyGhost(TSPlayer p)
    {
        if (!Ready(p)) return;
        var world = WorldIdentity.ReadReadySnapshot();
        if (!world.Ready || world.WorldId == null) return;
        applied[p.Index] = new(p, p.Account.ID, world.WorldId);
        p.Difficulty = 2; p.TPlayer.difficulty = 2; p.TPlayer.creativeGodMode = false;
        p.TPlayer.ghost = true; p.TPlayer.dead = true; p.Dead = true; p.TPlayer.statLife = 0;
        p.RespawnTimer = 86400;
        NetMessage.SendData((int)PacketTypes.PlayerUpdate, number: p.Index);
        NetMessage.SendData((int)PacketTypes.PlayerHp, number: p.Index);
    }
    private void OnUpdate(object? sender, GetDataHandlers.PlayerUpdateEventArgs e)
    {
        if (e.Handled || !Locked(e.Player)) return;
        if (!e.MiscData1.IsGhosted) { e.Handled = true; ApplyGhost(e.Player); }
    }
    private void OnHp(object? sender, GetDataHandlers.PlayerHPEventArgs e)
    { if (!e.Handled && Locked(e.Player)) { e.Handled = true; ApplyGhost(e.Player); } }
    private void OnSpawn(object? sender, GetDataHandlers.SpawnEventArgs e)
    {
        // Let the initial spawn advance State=3 to State=10. Tick applies ghost afterwards.
        if (!e.Handled && Locked(e.Player)) { e.Handled = true; ApplyGhost(e.Player); }
    }
    private void OnDeath(object? sender, GetDataHandlers.KillMeEventArgs e)
    { if (!e.Handled && Locked(e.Player)) { e.Handled = true; ApplyGhost(e.Player); } }
    private void OnSlot(object? sender, GetDataHandlers.PlayerSlotEventArgs e)
    { if (!e.Handled && Locked(e.Player)) e.Handled = true; }
    private void OnDamage(object? sender, GetDataHandlers.PlayerDamageEventArgs e)
    {
        if (e.Handled) return;
        var victim = e.ID < TShock.Players.Length ? TShock.Players[e.ID] : null;
        int source = e.PlayerDeathReason._sourcePlayerIndex;
        var attacker = source >= 0 && source < TShock.Players.Length ? TShock.Players[source] : null;
        if (Locked(victim) || Locked(attacker) || Locked(e.Player)) e.Handled = true;
    }
    public void Tick()
    {
        bool retryNow = --retry <= 0;
        if (retryNow) { Flush(); retry = 60; }
        var world = WorldIdentity.ReadReadySnapshot();
        foreach (var entry in applied.ToArray())
        {
            var a = entry.Value;
            if (!a.Player.ConnectionAlive || !ReferenceEquals(TShock.Players[entry.Key], a.Player) || a.Player.Account?.ID != a.AccountId)
            { applied.Remove(entry.Key); continue; }
            if (retryNow && Ready(a.Player) && world.Ready && world.WorldId != a.WorldId && store.State.HardcoreWorldId == world.WorldId)
            {
                try
                {
                    // Only release ghosts owned by this controller after a committed world change.
                    var p = a.Player;
                    p.PlayerData = TShock.CharacterDB.GetPlayerData(p, a.AccountId); p.PlayerData.RestoreCharacter(p);
                    p.TPlayer.ghost = false; p.TPlayer.dead = false; p.Dead = false; p.RespawnTimer = 0;
                    p.TPlayer.Spawn(PlayerSpawnContext.ReviveFromDeath);
                    NetMessage.SendData((int)PacketTypes.PlayerSpawn, number: p.Index, number2: (int)PlayerSpawnContext.ReviveFromDeath);
                    NetMessage.SendData((int)PacketTypes.PlayerUpdate, number: p.Index);
                    NetMessage.SendData((int)PacketTypes.PlayerHp, number: p.Index);
                    applied.Remove(entry.Key);
                }
                catch (Exception ex) { Error = "世界已重置，恢复账号角色失败，将重试：" + ex.Message; }
            }
        }
        foreach (var p in TShock.Players)
        {
            if (!Locked(p)) continue;
            if (!applied.TryGetValue(p!.Index, out var a) || !ReferenceEquals(a.Player, p) || !p.TPlayer.ghost ||
                !p.TPlayer.dead || !p.Dead || p.Difficulty != 2 || p.TPlayer.difficulty != 2 || p.TPlayer.statLife != 0 || p.RespawnTimer < 43200)
                ApplyGhost(p);
        }
    }
    public void Dispose()
    {
        Flush();
        GetDataHandlers.PlayerUpdate.UnRegister(OnUpdate); GetDataHandlers.PlayerHP.UnRegister(OnHp);
        GetDataHandlers.PlayerSpawn.UnRegister(OnSpawn); GetDataHandlers.KillMe.UnRegister(OnDeath);
        GetDataHandlers.PlayerDamage.UnRegister(OnDamage); GetDataHandlers.PlayerSlot.UnRegister(OnSlot);
        // Native hardcore ghosts stay dead; durable account records survive reloading.
        applied.Clear();
    }
}
