using TerrariaApi.Server;
using Terraria;
using TShockAPI;
using System.Buffers.Binary;

namespace TsWebGameplay;

internal sealed class PvpModeController : IDisposable
{
    private sealed record Original(TSPlayer Player, bool Hostile, int Team);
    private readonly Dictionary<int, Original> originals = new();
    private readonly TerrariaPlugin owner;
    private readonly Func<int, int?> assignedTeam;
    private readonly Func<int, bool> isSpectateAdmin;
    private readonly Func<bool> canSwitchTeams;
    private readonly Func<int, DateTime?> teamSwitchCooldown;
    private readonly Func<int, int, string, DateTime?> trySwitchTeam;
    private readonly Dictionary<int, (int Team, DateTime ExpiresAtUtc)> pendingTeamSwitches = new();
    private string mode = "inherit";
    public int Pending { get; private set; }
    public PvpModeController(TerrariaPlugin plugin, Func<int, int?> lookup, Func<int, bool> isAdmin,
        Func<bool>? canSwitch = null, Func<int, DateTime?>? cooldownUntil = null, Func<int, int, string, DateTime?>? switchTeam = null)
    {
        owner = plugin; assignedTeam = lookup; isSpectateAdmin = isAdmin;
        canSwitchTeams = canSwitch ?? (() => false);
        teamSwitchCooldown = cooldownUntil ?? (_ => null);
        trySwitchTeam = switchTeam ?? ((_, _, _) => throw new GameplayException(403, "管理员未开放玩家自行切换队伍"));
        GetDataHandlers.TogglePvp.Register(OnPvp, HandlerPriority.Highest);
        GetDataHandlers.PlayerTeam.Register(OnTeam, HandlerPriority.Highest);
        GetDataHandlers.PlayerDamage.Register(OnDamage, HandlerPriority.Highest);
        ServerApi.Hooks.NetGetData.Register(owner, OnGetData, int.MaxValue);
        ServerApi.Hooks.NetGreetPlayer.Register(owner, OnGreet);
        ServerApi.Hooks.ServerLeave.Register(owner, OnLeave);
    }
    public void Configure(string next)
    {
        if (next != mode) pendingTeamSwitches.Clear();
        mode = next; Tick();
    }
    private int? Target(TSPlayer p) => mode == "forced" ? 0 : mode == "randomTeams" && p.IsLoggedIn && p.Account != null ? assignedTeam(p.Account.ID) : null;
    private void Apply(TSPlayer p)
    {
        if (mode == "inherit")
        {
            if (originals.Remove(p.Index, out var o) && ReferenceEquals(o.Player, p))
            { p.SetPvP(o.Hostile, false); p.SetTeam(o.Team); }
            return;
        }
        if (!originals.TryGetValue(p.Index, out var original) || !ReferenceEquals(original.Player, p))
            originals[p.Index] = new(p, p.Hostile, p.Team);
        int? team = Target(p);
        bool hostile = team.HasValue;
        if (p.Hostile != hostile) p.SetPvP(hostile, false);
        if (p.Team != (team ?? 0)) p.SetTeam(team ?? 0);
        if (team == null)
        {
            Pending++;
            p.Disable("请先登录，等待分队完成", DisableFlags.None);
        }
    }
    public void Tick()
    {
        Pending = 0;
        foreach (var p in TShock.Players)
            if (p != null && p.RealPlayer && p.ConnectionAlive && p.ReceivedInfo) Apply(p);
        EnforceSpectateTeams();
    }
    private static TSPlayer? ConnectedPlayer(int index) =>
        index >= 0 && index < TShock.Players.Length && TShock.Players[index] is { RealPlayer: true, ConnectionAlive: true } player
            ? player : null;
    private bool CanSpectate(TSPlayer viewer, int targetIndex)
    {
        if (mode != "randomTeams") return true;
        if (viewer.Account is { ID: > 0 } account && isSpectateAdmin(account.ID)) return true;
        var target = ConnectedPlayer(targetIndex);
        int? viewerTeam = Target(viewer), targetTeam = target == null ? null : Target(target);
        return viewerTeam.HasValue && targetTeam.HasValue && viewerTeam == targetTeam;
    }
    private int? Teammate(TSPlayer viewer)
    {
        int? team = Target(viewer);
        if (!team.HasValue) return null;
        return TShock.Players.Where(p => p is { RealPlayer: true, ConnectionAlive: true } && p.Index != viewer.Index)
            .Cast<TSPlayer>().Where(p => Target(p) == team).OrderBy(p => p.Index).Select(p => (int?)p.Index).FirstOrDefault();
    }
    private void OnGetData(GetDataEventArgs e)
    {
        if (e.Handled || mode != "randomTeams" || (int)e.MsgID != 150 ||
            e.Msg.whoAmI < 0 || e.Msg.whoAmI >= TShock.Players.Length || TShock.Players[e.Msg.whoAmI] is not { } viewer) return;

        int length = e.Length - 1;
        if (length != 3 || e.Index < 0 || e.Index > e.Msg.readBuffer.Length - length)
        {
            e.Handled = true;
            StopSpectating(viewer);
            return;
        }

        var packet = e.Msg.readBuffer.AsSpan(e.Index, length);
        int packetViewer = packet[0];
        int target = BinaryPrimitives.ReadInt16LittleEndian(packet[1..]);
        if (packetViewer != viewer.Index || target < -1)
        {
            e.Handled = true;
            StopSpectating(viewer);
            return;
        }
        if (target >= 0 && !CanSpectate(viewer, target))
        {
            var teammate = Teammate(viewer);
            if (teammate.HasValue)
                BinaryPrimitives.WriteInt16LittleEndian(packet[1..], checked((short)teammate.Value));
            else
            {
                e.Handled = true;
                StopSpectating(viewer);
            }
        }
    }
    private void EnforceSpectateTeams()
    {
        if (mode != "randomTeams") return;
        foreach (var viewer in TShock.Players)
        {
            if (viewer is not { RealPlayer: true, ConnectionAlive: true } || viewer.TPlayer.spectating < 0) continue;
            if (!CanSpectate(viewer, viewer.TPlayer.spectating))
            {
                if (Teammate(viewer) is { } teammate) SwitchSpectating(viewer, teammate);
                else StopSpectating(viewer);
            }
        }
    }
    private static void SwitchSpectating(TSPlayer viewer, int target)
    {
        viewer.TPlayer.spectating = target;
        NetMessage.SendData(150, remoteClient: viewer.Index, number: viewer.Index, number2: target);
    }
    private static void StopSpectating(TSPlayer viewer)
    {
        viewer.TPlayer.spectating = -1;
        NetMessage.SendData(150, remoteClient: viewer.Index, number: viewer.Index, number2: -1);
    }
    private void OnPvp(object? sender, GetDataHandlers.TogglePvpEventArgs e)
    {
        if (mode == "inherit") return;
        e.Handled = true; e.Player.SetPvP(Target(e.Player).HasValue, false);
    }
    private void OnTeam(object? sender, GetDataHandlers.PlayerTeamEventArgs e)
    {
        if (mode == "inherit") return;
        e.Handled = true;
        int? current = Target(e.Player);
        if (mode != "randomTeams" || !current.HasValue || e.Player.Account is not { ID: > 0 } account || !e.Player.IsLoggedIn)
        { e.Player.SetTeam(current ?? 0); return; }
        if (!canSwitchTeams())
        { pendingTeamSwitches.Remove(account.ID); e.Player.SetTeam(current.Value); e.Player.SendErrorMessage("管理员未开放玩家自行切换队伍。"); return; }
        int requested = e.Team;
        if (requested is < 1 or > 5 || requested == current.Value)
        { pendingTeamSwitches.Remove(account.ID); e.Player.SetTeam(current.Value); return; }
        var now = DateTime.UtcNow;
        if (teamSwitchCooldown(account.ID) is { } until && until > now)
        {
            pendingTeamSwitches.Remove(account.ID); e.Player.SetTeam(current.Value);
            e.Player.SendErrorMessage("换队冷却中，剩余 " + Remaining(until - now) + " 后可以再次切换。"); return;
        }
        if (pendingTeamSwitches.TryGetValue(account.ID, out var pending) && pending.Team == requested && pending.ExpiresAtUtc >= now)
        {
            pendingTeamSwitches.Remove(account.ID);
            try
            {
                DateTime? cooldownUntil = trySwitchTeam(account.ID, requested, e.Player.Name);
                e.Player.SetTeam(cooldownUntil.HasValue ? current.Value : requested);
                if (cooldownUntil.HasValue) e.Player.SendErrorMessage("换队冷却中，剩余 " + Remaining(cooldownUntil.Value - now) + " 后可以再次切换。");
                else e.Player.SendSuccessMessage("已切换到" + TeamName(requested) + "。");
            }
            catch (GameplayException ex)
            { e.Player.SetTeam(current.Value); e.Player.SendErrorMessage(ex.Message); }
            catch (Exception ex)
            { e.Player.SetTeam(current.Value); TShock.Log.ConsoleError("[GameplaySettings] 玩家换队保存失败：" + ex); e.Player.SendErrorMessage("换队记录保存失败，队伍未更改，请稍后重试。"); }
            return;
        }
        pendingTeamSwitches[account.ID] = (requested, now.AddSeconds(10));
        e.Player.SetTeam(current.Value);
        e.Player.SendInfoMessage("再次选择" + TeamName(requested) + "以确认切换（10 秒内有效）。");
    }
    private static string TeamName(int team) => team switch { 1 => "红队", 2 => "绿队", 3 => "蓝队", 4 => "黄队", 5 => "粉队", _ => "无效队伍" };
    private static string Remaining(TimeSpan duration)
    {
        if (duration < TimeSpan.Zero) duration = TimeSpan.Zero;
        if (duration.TotalMinutes >= 1) return $"{(int)duration.TotalMinutes} 分钟 {duration.Seconds} 秒";
        return $"{Math.Max(1, duration.Seconds)} 秒";
    }
    private void OnDamage(object? sender, GetDataHandlers.PlayerDamageEventArgs e)
    {
        if (mode != "randomTeams" || !e.PVP) return;
        var target = e.ID < TShock.Players.Length ? TShock.Players[e.ID] : null;
        int source = e.PlayerDeathReason._sourcePlayerIndex;
        var attacker = source >= 0 && source < TShock.Players.Length ? TShock.Players[source] : null;
        if (attacker == null || !Target(attacker).HasValue || target == null || !Target(target).HasValue) e.Handled = true;
        // Native team filtering handles ordinary clients. Reject forged same-team damage too.
        else if (Target(attacker!) == Target(target!) && attacker!.Index != target!.Index) e.Handled = true;
    }
    private void OnGreet(GreetPlayerEventArgs e) { if (TShock.Players[e.Who] is { } p) Apply(p); }
    private void OnLeave(LeaveEventArgs e)
    {
        originals.Remove(e.Who);
        if (e.Who >= 0 && e.Who < TShock.Players.Length && TShock.Players[e.Who]?.Account is { ID: > 0 } account) pendingTeamSwitches.Remove(account.ID);
    }
    public void Dispose()
    {
        GetDataHandlers.TogglePvp.UnRegister(OnPvp); GetDataHandlers.PlayerTeam.UnRegister(OnTeam);
        GetDataHandlers.PlayerDamage.UnRegister(OnDamage);
        ServerApi.Hooks.NetGetData.Deregister(owner, OnGetData);
        ServerApi.Hooks.NetGreetPlayer.Deregister(owner, OnGreet); ServerApi.Hooks.ServerLeave.Deregister(owner, OnLeave);
        mode = "inherit"; Tick(); originals.Clear(); pendingTeamSwitches.Clear();
    }
}
