using Rests;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.Hooks;

namespace TsWebBase;

internal sealed class PlayerEntries : IDisposable
{
    private readonly Dictionary<int, Session> sessions = [];
    private EntryHistoryStore? store;
    private TerrariaPlugin? plugin;
    private string loadError = "";
    private sealed record Session(TSPlayer Player, string Id, string Name, string Account, string Ip, string Uuid);
    public void Start(TerrariaPlugin owner)
    {
        try { store = new(Path.Combine(TShock.SavePath, "tsweb", "base", "entry-history.json")); }
        catch (Exception error) { loadError = "无法载入进入记录：" + error.Message; TShock.Log.ConsoleError("[Base] " + loadError); return; }
        plugin = owner;
        ServerApi.Hooks.ServerJoin.Register(owner, Join, int.MinValue);
        ServerApi.Hooks.NetGreetPlayer.Register(owner, Greet, int.MinValue);
        ServerApi.Hooks.ServerLeave.Register(owner, Leave, int.MaxValue);
        PlayerHooks.PlayerPostLogin += Login;
    }
    private static string Limit(string? value, int max = 128) => (value ?? "")[..Math.Min((value ?? "").Length, max)];
    private void Capture(int who, string outcome)
    {
        if (who < 0 || who >= TShock.Players.Length) return;
        var player = TShock.Players[who];
        if (player == null) return;
        if (!sessions.TryGetValue(who, out var session) || !ReferenceEquals(session.Player, player)) session = new(player, Guid.NewGuid().ToString("N"), "", "", "", "");
        session = session with { Name = Limit(player.Name), Ip = Limit(player.IP, 64), Uuid = Limit(player.UUID), Account = player.IsLoggedIn ? Limit(player.Account?.Name) : session.Account };
        sessions[who] = session;
        Add(session, outcome);
    }
    private void Add(Session session, string outcome) => store?.Add(new(Guid.NewGuid().ToString("N"), session.Id, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), outcome, session.Name, session.Account, session.Ip, session.Uuid));
    private void Join(JoinEventArgs args) { sessions.Remove(args.Who); Capture(args.Who, "connected"); }
    private void Greet(GreetPlayerEventArgs args) => Capture(args.Who, "entered");
    private void Login(PlayerPostLoginEventArgs args)
    {
        if (args.Player.IsLoggedIn && args.Player.Account != null) Capture(args.Player.Index, "authenticated");
    }
    private void Leave(LeaveEventArgs args)
    {
        // Read the still-current player before TShock releases the slot; fall back to the cached session.
        if (!sessions.TryGetValue(args.Who, out var session)) return;
        var current = args.Who >= 0 && args.Who < TShock.Players.Length ? TShock.Players[args.Who] : null;
        if (current != null && ReferenceEquals(current, session.Player)) Capture(args.Who, "left");
        else Add(session, "left");
        sessions.Remove(args.Who);
    }
    public object Read(RestRequestArgs args)
    {
        if (store == null) return new RestObject("503") { { "error", loadError.Length > 0 ? loadError : "进入记录尚未启用" } };
        try
        {
            static int Page(string? text, int fallback, int max) => text == null ? fallback : int.TryParse(text, out var number) && number > 0 && number <= max ? number : throw new ArgumentException("分页参数无效");
            if (args.Parameters["scope"] == "all")
            {
                var bans = TShock.Bans.Bans.Select(pair => new EntryBan(pair.Key,
                    pair.Value.Identifier.StartsWith("ip:", StringComparison.OrdinalIgnoreCase) ? "ip:" + EntryHistoryStore.NormalizeIp(pair.Value.Identifier[3..]) : pair.Value.Identifier,
                    new DateTimeOffset(DateTime.SpecifyKind(pair.Value.BanDateTime, DateTimeKind.Utc)).ToUnixTimeMilliseconds(),
                    new DateTimeOffset(DateTime.SpecifyKind(pair.Value.ExpirationDateTime, DateTimeKind.Utc)).ToUnixTimeMilliseconds())).ToArray();
                return store.QueryBanned(bans, Page(args.Parameters["page"], 1, 100000), Page(args.Parameters["pageSize"], 10, 100));
            }
            var sinceText = args.Parameters["since"];
            long? since = sinceText == null ? null : long.TryParse(sinceText, out var ms) && ms >= 0 ? ms : throw new ArgumentException("时间参数无效");
            var untilText = args.Parameters["until"];
            long? until = untilText == null ? null : long.TryParse(untilText, out var end) && end >= 0 ? end : throw new ArgumentException("结束时间无效");
            return store.Query(args.Parameters["identifier"] ?? "", since, Page(args.Parameters["page"], 1, 100000), Page(args.Parameters["pageSize"], 10, 100), until);
        }
        catch (ArgumentException error) { return new RestObject("400") { { "error", error.Message } }; }
        catch (Exception error) { return new RestObject("500") { { "error", "读取进入记录失败：" + error.Message } }; }
    }
    public void Dispose()
    {
        if (plugin != null)
        {
            ServerApi.Hooks.ServerJoin.Deregister(plugin, Join);
            ServerApi.Hooks.NetGreetPlayer.Deregister(plugin, Greet);
            ServerApi.Hooks.ServerLeave.Deregister(plugin, Leave);
            PlayerHooks.PlayerPostLogin -= Login;
            plugin = null;
        }
        sessions.Clear();
        store?.Dispose();
    }
}
