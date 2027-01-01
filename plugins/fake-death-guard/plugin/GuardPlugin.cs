using System.Reflection;
using System.Runtime.CompilerServices;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.Hooks;
using static TShockAPI.GetDataHandlers;

namespace TsWeb.FakeDeath;

[ApiVersion(2,1)]
public sealed partial class GuardPlugin(Main game) : TerrariaPlugin(game)
{
    public override string Name => "FakeDeathGuard";
    public override string Author => "TSWeb";
    public override Version Version => new(1,0,1);
    public override string Description => "假死防护";
    sealed record Session(TSPlayer Player, int Account, int World, Episode State);
    sealed class Cooldown { public long Until; public bool Attempted; }
    readonly ConditionalWeakTable<TSPlayer,Cooldown> cooldowns = new();
    readonly Dictionary<int,Session> watching = new();
    readonly object gate = new();
    volatile bool active;
    int frames;

    public override void Initialize()
    {
        if (active) return;
        try
        {
            LoadSettings();
            RegisterRoutes();
            KillMe.Register(OnDeath, HandlerPriority.Lowest);
            PlayerSpawn.Register(OnSpawn, HandlerPriority.Lowest);
            // Observe handled movement after Bouncer, without ever changing the handler result.
            PlayerUpdate.Register(OnMove, HandlerPriority.Lowest, true);
            PlayerHooks.PrePlayerCommand += Command;
            ServerApi.Hooks.GameUpdate.Register(this, Update);
            ServerApi.Hooks.ServerLeave.Register(this, Leave);
            active = true;
        }
        catch { Cleanup(); throw; }
    }

    static bool Ready(TSPlayer p) => !Main.gameMenu && p.RealPlayer && p.ConnectionAlive &&
        p.Active && p.FinishedHandshake && p.State >= 10 && p.IsLoggedIn && p.Account?.ID > 0 &&
        ReferenceEquals(TShock.Players[p.Index],p);
    static bool Same(Session s, TSPlayer p) => ReferenceEquals(s.Player,p) && s.World == Main.worldID &&
        Ready(p) && p.Account.ID == s.Account;
    static string? Blocked(TSPlayer p) =>
        p.Difficulty == 2 || p.TPlayer.difficulty == 2 ? "硬核角色保护中" :
        p.TPlayer.ghost ? "幽灵保护中" :
        p.IsBeingDisabled() ? "玩家处于禁用状态" :
        p.RespawnTimer != 0 ? "服务器复活等待尚未结束" : null;
    static bool Split(TSPlayer p) => p.Dead && !p.TPlayer.dead && p.TPlayer.statLife > 0;
    static bool Divergent(TSPlayer p) => Split(p) && Blocked(p) == null;
    static bool Healthy(TSPlayer p) => !p.Dead && !p.TPlayer.dead && !p.TPlayer.ghost &&
        p.TPlayer.statLife > 0 && p.RespawnTimer == 0 && p.TPlayer.respawnTimer == 0;

    void OnDeath(object? sender, KillMeEventArgs e)
    {
        var p = e.Player;
        lock (gate)
        {
            if (!active || settings.Mode == "off" || e.Handled || e.PlayerId != p.Index || !Ready(p)) return;
            watching.Remove(p.Index);
            cooldowns.GetOrCreateValue(p).Attempted = false;
            watching[p.Index] = new(p,p.Account.ID,Main.worldID,new(Environment.TickCount64));
        }
    }

    Session Track(TSPlayer p,long now)
    {
        if (watching.TryGetValue(p.Index,out var current) && Same(current,p)) return current;
        return watching[p.Index] = new(p,p.Account.ID,Main.worldID,new(now,false));
    }

    void OnSpawn(object? sender, SpawnEventArgs e)
    {
        var p = e.Player;
        lock (gate)
        {
            if (!active || settings.Mode == "off" || e.Handled || e.PlayerId != p.Index || !Ready(p)) return;
            var now = Environment.TickCount64;
            if (e.SpawnContext == PlayerSpawnContext.RecallFromItem && e.RespawnTimer > 0)
            {
                // The callback precedes TShock applying Dead. Validate the final state in Update.
                Track(p,now).State.Recall(now,e.RespawnTimer);
                return;
            }
            if (!watching.TryGetValue(p.Index,out var s) || !Same(s,p)) return;
            if (e.SpawnContext == PlayerSpawnContext.ReviveFromDeath && e.RespawnTimer == 0 && s.State.Requested)
                s.State.Acknowledge(now);
            else if (!s.State.Requested) watching.Remove(p.Index);
        }
    }

    void OnMove(object? sender, PlayerUpdateEventArgs e)
    {
        var p = e.Player;
        lock (gate)
        {
            if (!active || settings.Mode == "off" || e.PlayerId != p.Index) return;
            var now = Environment.TickCount64;
            // Keep evidence from before the first periodic scan, even after hot loading.
            if (e.Handled && Ready(p) && Split(p))
                Track(p,now).State.ObserveSplit(p.TPlayer.respawnTimer);
            if (!watching.TryGetValue(p.Index,out var s) || !s.State.Suspect || !Same(s,p)) return;
            var pos = e.Position;
            if (!float.IsFinite(pos.X) || !float.IsFinite(pos.Y) || pos.X < 0 || pos.Y < 0 ||
                pos.X >= (Main.maxTilesX-1)*16 || pos.Y >= (Main.maxTilesY-1)*16 ||
                e.SelectedItem >= p.TPlayer.inventory.Length || e.MiscData1.IsGhosted ||
                !float.IsFinite(e.Velocity.X) || !float.IsFinite(e.Velocity.Y) ||
                Math.Abs(e.Velocity.X)>50000 || Math.Abs(e.Velocity.Y)>50000) return;
            bool same = p.LastNetPosition.Equals(pos);
            s.State.Movement(pos.X,pos.Y,e.Handled && !same,Divergent(p),!e.Handled && same,now);
        }
    }

    void Command(PrePlayerCommandEventArgs e)
    {
        if (e.Handled || e.Command.CommandDelegate.Method.DeclaringType != typeof(Commands) ||
            e.Command.CommandDelegate.Method.Name != "Respawn" || !e.Command.CanRun(e.Arguments.Player)) return;
        var a = e.Arguments;
        var target = a.Player;
        if (a.Parameters.Count > 0)
        {
            if (!a.Player.HasPermission(Permissions.respawnother)) return;
            var matches = TSPlayer.FindByNameOrID(string.Join(" ",a.Parameters));
            if (matches.Count != 1) return;
            target = matches[0];
        }
        lock (gate)
        {
            watching.Remove(target.Index);
            if (target.RealPlayer && target.Dead)
            {
                var cd = cooldowns.GetOrCreateValue(target);
                cd.Until = Math.Max(cd.Until,Environment.TickCount64+8000);
            }
        }
    }

    void Leave(LeaveEventArgs e) { lock (gate) watching.Remove(e.Who); }

    void Update(EventArgs args)
    {
        if (++frames % 6 != 0) return;
        lock (gate)
        {
            if (!active || settings.Mode == "off") return;
            if (Main.gameMenu) { watching.Clear(); return; }
            var now = Environment.TickCount64;
            foreach (var p in TShock.Players)
            {
                if (p == null) continue;
                if (!p.Dead)
                {
                    if (cooldowns.TryGetValue(p,out var cd) && cd.Attempted && Ready(p) && Healthy(p))
                        cd.Attempted = false;
                    continue;
                }
                if (!Ready(p) || !Split(p)) continue;
                Track(p,now).State.ObserveSplit(p.TPlayer.respawnTimer);
            }
            if (watching.Count == 0) return;
            foreach (var s in watching.Values.ToArray())
            {
                try { Review(s, now); }
                catch (Exception ex)
                {
                    watching.Remove(s.Player.Index);
                    Record(s,"停止本次处理 · "+ex.GetType().Name);
                }
            }
        }
    }

    void Review(Session s,long now)
    {
        var p = s.Player;
        if (!Same(s,p)) { watching.Remove(p.Index); return; }
        var state = s.State;
        var step = state.Poll(now,Divergent(p),Healthy(p));
        if (step == Decision.Wait)
        {
            if (!state.Requested && state.Suspect && Split(p))
            {
                var block = Blocked(p);
                if (block != null) Notice(s,block);
                else if (state.LastNotice == null) Notice(s,"状态分歧，等待持续拦截证据");
            }
            return;
        }
        if (step == Decision.Check)
        {
            var cd = cooldowns.GetOrCreateValue(p);
            var reason = settings.Reason(s.Account) ?? (cd.Attempted ? "本轮已请求，不再重复" :
                cd.Until > now ? "连接冷却中" : Protection.Check(p));
            if (reason == null && active && Same(s,p) && Divergent(p))
            {
                state.Request(now);
                cd.Attempted = true;
                cd.Until = now+30000;
                p.Spawn(PlayerSpawnContext.ReviveFromDeath,0);
                Record(s,"已请求复活");
                return;
            }
            Notice(s,reason ?? "状态变化，已取消");
            state.RecheckAt = now+1000;
            return;
        }
        if (step == Decision.Discard && state.LastNotice != null && Healthy(p))
            Record(s,"状态已自行恢复");
        else if (step != Decision.Discard) Record(s,step switch {
            Decision.Recovered => "已确认移动恢复",
            Decision.AckOnly => "复活已确认，未观察到移动",
            _ => "应答超时，请人工核查"
        });
        watching.Remove(p.Index);
    }

    void Notice(Session s, string reason)
    {
        if (s.State.LastNotice == reason) return;
        s.State.LastNotice = reason;
        Record(s,reason);
    }

    void Cleanup()
    {
        lock (gate) { active=false; watching.Clear(); }
        KillMe.UnRegister(OnDeath);
        PlayerSpawn.UnRegister(OnSpawn);
        PlayerUpdate.UnRegister(OnMove);
        PlayerHooks.PrePlayerCommand -= Command;
        ServerApi.Hooks.GameUpdate.Deregister(this, Update);
        ServerApi.Hooks.ServerLeave.Deregister(this, Leave);
        if (typeof(Rest).GetField("commands",BindingFlags.Instance|BindingFlags.NonPublic)
            ?.GetValue(TShock.RestApi) is List<RestCommand> commands) commands.RemoveAll(routes.Contains);
        routes.Clear();
    }
    protected override void Dispose(bool disposing) { if (disposing) Cleanup(); base.Dispose(disposing); }
}
