using TShockAPI;
using TShockAPI.Hooks;
using TsWebGameplay;

internal static class RespawnChecks
{
    internal static int Run()
    {
        int checks = 0;
        void Check(bool ok, string label) { if (!ok) throw new Exception(label); checks++; }
        var player = new TSPlayer { Index = 0, Name = "测试 玩家", Dead = true, RespawnTimer = 30 };
        var caller = new TSPlayer { Index = 1, Name = "admin", Bypass = true };
        TShock.Players = new TSPlayer?[] { player, caller };
        bool owned = true, saved = true;
        int saveCalls = 0;
        var compat = new RespawnCompatibility(_ => owned, _ => { saveCalls++; return saved; });
        PrePlayerCommandEventArgs Send(TSPlayer who, string[]? parameters = null, bool silent = false,
            bool handled = false, Command? command = null)
        {
            var e = new PrePlayerCommandEventArgs { Command = command ?? Commands.Native(), Handled = handled,
                Arguments = new CommandArgs { Player = who, Parameters = parameters?.ToList() ?? new(), Silent = silent } };
            PlayerHooks.Command(e);
            return e;
        }
        var e = Send(player);
        Check(e.Handled && player.RespawnTimer == 0 && player.SentTimer == 0 && player.SpawnRequests == 1,
            "self respawn explicitly clears server and packet timers");
        Check(player.Dead, "normal client response must complete server death state");
        player.RespawnTimer = 30;
        e = Send(caller, new[] { "测试", "玩家" }, true);
        Check(e.Handled && player.SpawnRequests == 2 && player.RespawnTimer == 0, "console-style named respawn joins parameters");
        Check(player.Successes.Count == 1 && caller.Successes.Count == 1, "silent other respawn does not notify target");
        e = Send(caller, new[] { player.Name });
        Check(player.SpawnRequests == 3 && player.Successes.Count == 2, "ordinary other respawn notifies target");
        int requests = player.SpawnRequests;
        player.RespawnTimer = 30;
        caller.Bypass = false;
        Check(!Send(caller, new[] { player.Name }).Handled && player.RespawnTimer == 30, "other-player permission is required");
        caller.Bypass = true;
        var denied = Commands.Native(); denied.Allowed = false;
        Check(!Send(player, command: denied).Handled && player.RespawnTimer == 30, "base command permission is required");
        Check(Send(player, handled: true).Handled, "already handled command stays handled");
        Check(player.SpawnRequests == requests && player.RespawnTimer == 30, "denied and previously handled commands cannot mutate target");
        Check(!Send(player, command: new Command { CommandDelegate = _ => { } }).Handled, "same-named third-party commands are untouched");
        Check(!Send(caller, new[] { "missing" }).Handled, "unknown target remains native error");
        Check(!Send(caller, new[] { "" }).Handled, "ambiguous target remains native error");
        caller.RealPlayer = false;
        Check(!Send(caller).Handled, "console without target remains native error");
        caller.RealPlayer = true;
        player.Dead = false;
        Check(!Send(player).Handled, "living players remain native error"); player.Dead = true;
        owned = false;
        Check(!Send(player).Handled && player.RespawnTimer == 30, "hardcore and unmanaged players are untouched"); owned = true;
        saved = false;
        Check(Send(player).Handled && player.SpawnRequests == requests && player.RespawnTimer == 30 && player.Errors.Last().Contains("保存"),
            "failed death save blocks respawn with an explicit error");
        saved = true;
        int attempts = saveCalls;
        player.TPlayer.ghost = true;
        Check(Send(player).Handled && player.SpawnRequests == requests && player.RespawnTimer == 30 && saveCalls == attempts,
            "Boss ghost restriction is preserved without altering timer or persistence");
        player.TPlayer.ghost = false; player.ThrowSpawn = true;
        Check(Send(player).Handled && player.RespawnTimer == 30 && player.Errors.Last().Contains("发送失败"),
            "packet send failure restores countdown and reports error");
        player.ThrowSpawn = false;
        Check(Send(player).Handled && player.SpawnRequests == requests + 1, "retry after save/send recovery succeeds");
        compat.Dispose(); compat.Dispose();
        player.RespawnTimer = 30; requests = player.SpawnRequests;
        Check(!Send(player).Handled && player.SpawnRequests == requests && player.RespawnTimer == 30, "unload removes compatibility hook");
        return checks;
    }
}
