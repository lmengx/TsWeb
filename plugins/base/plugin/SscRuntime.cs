using System.Collections.Concurrent;
using Newtonsoft.Json.Linq;
using Rests;
using Terraria;
using TShockAPI;

namespace TsWebBase;

// REST requests rendezvous with the game thread once a world exists. Before world
// selection there are no player objects to mutate, so configuration can apply directly.
internal sealed class SscRuntime : IDisposable
{
    private readonly ConcurrentQueue<Action> queue = new();
    private readonly object gate = new();
    private readonly CancellationTokenSource lifetime = new();
    private bool disposed;
    private int gameThread;
    private readonly HashSet<TSPlayer> pendingPlayers = new();
    private const string SaveGuardKey = "tsweb.base.ssc.saveGuard";

    private static void ClearSaveGuard(TSPlayer player)
    {
        if (!player.ContainsData(SaveGuardKey)) return;
        player.IsDisabledPendingTrashRemoval = player.GetData<bool>(SaveGuardKey);
        player.RemoveData(SaveGuardKey);
    }

    internal object Read(RestRequestArgs args)
    {
        lock (gate) return Status(SscSettings.Read(args));
    }

    private object Status(object result)
    {
        pendingPlayers.RemoveWhere(player => !player.Active || (Main.ServerSideCharacter && !player.IsDisabledForSSC));
        if (result is JObject document && pendingPlayers.Count > 0)
        {
            document["applied"] = false;
            document["pendingPlayers"] = pendingPlayers.Count;
            document["syncError"] = "部分在线玩家的 SSC 角色未同步，请重试或让这些玩家重新登录";
        }
        return result;
    }

    internal object Save(RestRequestArgs args)
    {
        lock (gate)
        {
            if (disposed) return Error("基础插件正在卸载，请重试");
            if (Main.ActiveWorldFileData == null || Main.gameMenu || Environment.CurrentManagedThreadId == gameThread)
                return Status(SscSettings.Save(args, Prepare));
        }
        var completion = new TaskCompletionSource<object>(TaskCreationOptions.RunContinuationsAsynchronously);
        var claimed = 0;
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(4));
        using var expired = timeout.Token.Register(() => {
            if (Interlocked.CompareExchange(ref claimed, 1, 0) == 0)
                completion.TrySetResult(Error("游戏线程未响应，SSC 未修改，请稍后重试"));
        });
        using var cancelled = lifetime.Token.Register(() => {
            if (Interlocked.CompareExchange(ref claimed, 1, 0) == 0)
                completion.TrySetResult(Error("基础插件已卸载，SSC 未修改，请重试"));
        });
        queue.Enqueue(() => {
            if (Interlocked.CompareExchange(ref claimed, 1, 0) != 0) return;
            lock (gate)
                completion.TrySetResult(disposed ? Error("基础插件已卸载，请重试") : Status(SscSettings.Save(args, Prepare)));
        });
        return completion.Task.GetAwaiter().GetResult();
    }

    internal void Tick()
    {
        gameThread = Environment.CurrentManagedThreadId;
        // TShock's autosave/logout checks PendingTrashRemoval rather than DisabledForSSC.
        // Keep this guard on the player object so Base hot reload cannot lose it.
        lock (gate)
            foreach (var player in TShock.Players.Where(player => player != null && player.ContainsData(SaveGuardKey)))
            {
                if (!player.Active || !Main.ServerSideCharacter || !player.IsDisabledForSSC)
                { ClearSaveGuard(player); pendingPlayers.Remove(player); }
                else pendingPlayers.Add(player);
            }
        while (queue.TryDequeue(out var action)) action();
    }

    private static object Error(string message) => new RestObject("503") { { "error", message } };

    private Action Prepare(bool enabled)
    {
        pendingPlayers.RemoveWhere(player => !player.Active || (Main.ServerSideCharacter && !player.IsDisabledForSSC));
        var unchanged = Main.ServerSideCharacter == enabled;
        if (unchanged && pendingPlayers.Count == 0)
            return () => TShock.ServerSideCharacterConfig.Settings.Enabled = enabled;

        var players = TShock.Players.Where(player => player != null && player.Active && (!unchanged || pendingPlayers.Contains(player))).ToArray();
        // Never seed SSC with client inventories when enabling. Load the same server
        // character data that TShock's login handler uses, including new-account defaults.
        var characters = new Dictionary<TSPlayer, PlayerData>();
        if (enabled)
        {
            foreach (var player in players.Where(player => player.IsLoggedIn && !player.HasPermission(Permissions.bypassssc)))
                characters.Add(player, TShock.CharacterDB.GetPlayerData(player, player.Account.ID));
        }
        else if (!unchanged)
        {
            foreach (var player in players.Where(player => player.IsLoggedIn && !player.IsDisabledForSSC
                && !player.IsDisabledPendingTrashRemoval && (!player.Dead || player.TPlayer.difficulty != 2)))
                if (!player.SaveServerCharacter())
                    throw new SscSettings.SettingsError(500, "在线角色保存失败，SSC 未关闭，请检查游戏服日志");
        }
        return () => {
            TShock.ServerSideCharacterConfig.Settings.Enabled = enabled;
            Main.ServerSideCharacter = enabled;
            var failed = false;
            foreach (var player in players)
            {
                try
                {
                    // Set the client's SSC bit before transmitting its server inventory.
                    player.IsDisabledForSSC = enabled;
                    player.SendData(PacketTypes.WorldInfo);
                    if (enabled && characters.TryGetValue(player, out var data))
                    {
                        player.PlayerData = data;
                        if (!player.SendServerCharacter()) throw new InvalidOperationException("角色同步失败");
                    }
                    player.IsDisabledForSSC = enabled && !player.IsLoggedIn;
                    ClearSaveGuard(player);
                    pendingPlayers.Remove(player);
                    player.SendInfoMessage(enabled
                        ? "服务器已启用 SSC，已登录玩家载入服务器角色；未登录玩家请先登录。"
                        : "服务器已关闭 SSC，角色将由客户端保存。");
                }
                catch (Exception error)
                {
                    // An unsynchronized client must not play/save a client inventory as SSC.
                    player.IsDisabledForSSC = enabled;
                    if (enabled && player.IsLoggedIn)
                    {
                        if (!player.ContainsData(SaveGuardKey)) player.SetData(SaveGuardKey, player.IsDisabledPendingTrashRemoval);
                        player.IsDisabledPendingTrashRemoval = true;
                    }
                    pendingPlayers.Add(player);
                    failed = true;
                    TShock.Log.ConsoleError($"[Base] SSC 玩家同步失败 ({player.Index}): {error}");
                }
            }
            if (failed) throw new SscSettings.SettingsError(500, "SSC 已切换，但部分在线玩家同步失败，请重试或让这些玩家重新登录");
        };
    }

    public void Dispose()
    {
        lock (gate) { disposed = true; lifetime.Cancel(); }
        while (queue.TryDequeue(out _)) { }
    }
}
