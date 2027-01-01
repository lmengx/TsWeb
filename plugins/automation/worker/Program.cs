using System.Diagnostics;
using System.Runtime.InteropServices;
using TSWeb.Automation;

// One invocation owns exactly one offline transition. Nothing listens on a port.
// The launch command exists only in this process, never in the backup or journal.
Console.InputEncoding = new UTF8Encoding(false);
Console.OutputEncoding = new UTF8Encoding(false);
var input = JsonNode.Parse(Console.ReadLine()!)!.AsObject();
var root = Plain(input.Str("root"));
var server = input.Str("serverId");
var state = State(server);
var marker = Inside(root, Marker);
var op = Operation(state);
var id = Id(op.Str("id"));
var kind = op.Str("kind");
string action = input.Str("method");
var old = op["old"]!.AsObject();
var argsList = input["command"]!.AsArray().Select(v => v!.ToString()).ToArray();
var stamp = input.Str("stamp");
Require(stamp.Length == 32 && op.Str("stamp") == stamp && op.Str("phase") == "arming", "执行单已变化");
Require(argsList.Length > 0 && Path.GetDirectoryName(argsList[0])!.Equals(root, Case) &&
    Path.GetFileName(argsList[0]).ToLowerInvariant() is "tshock.server.exe" or "tshock.server", "启动程序无效");
using var owner = Process.GetProcessById((int)input.Num("pid"));
_ = owner.Handle;
using var lease = new FileStream(Inside(state, "worker.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
var library = new Library(root, server, state);
var pidFile = Inside(root, old.Str("save") + "/tshock.pid");
var ready = Inside(state, stamp + ".ready");
var saved = Inside(state, stamp + ".saved");

void CheckOwner()
{
    Require(Read(marker).Str("stamp") == stamp && Operation(state).Str("stamp") == stamp, "游戏实例已变化");
    if (File.Exists(pidFile))
    {
        Require(int.TryParse(File.ReadAllText(pidFile), out int pid) && pid > 0, "无法核对 TShock 进程");
        try
        {
            using var other = Process.GetProcessById(pid);
            Require(other.HasExited, "检测到其他启动器已拉起游戏，已停止文件操作");
        }
        catch (ArgumentException) { }
    }
}
void Apply()
{
    Phase(state, op, "applying");
    if (kind == "rollback")
    {
        library.Restore(op.Str("prior"), old);
    }
    else
    {
        Require(kind == "reset", "未知任务类型");
        var actions = op["actions"]!.AsArray();
        // The last player may have left a pending save during shutdown.
        // Recheck before replacing the world, even for a joint second stop.
        if (actions.Any(a => a.Str("id") == "base.characters"))
            LocalCheckpoints.Inspect(Inside(root, old.Str("save")), server);
        var source = Artifact(state, op.Str("sha"));
        var world = Inside(root, old.Str("world"));
        var tmp = world + "." + stamp + ".new";
        try
        {
            ResetWorld.Stage(source, tmp, op.Str("sha"), op["new"]!);
            File.Move(tmp, world, true);
        }
        finally { File.Delete(tmp); }
        foreach (var suffix in new[] { ".bak", ".bak2" }) File.Delete(Inside(root, world + suffix));
        op["counts"] = Actions.Execute(root, old, actions, true, server);
    }
}

bool Launch(string goal)
{
    CheckOwner();
    op["goal"] = goal;
    op["launch"] = Key();
    Phase(state, op, "starting");
    // CREATE_NO_WINDOW still attaches the worker to a windowless console.
    // The command pipe has been consumed. Detach so TShock gets its own
    // interactive console instead of inheriting that invisible one.
    bool interactive = OperatingSystem.IsWindows() && Environment.UserInteractive &&
        Environment.GetEnvironmentVariable("TSWEB_AUTOMATION_HEADLESS") != "1";
    if (interactive) FreeConsole();
    var start = new ProcessStartInfo(argsList[0])
    {
        WorkingDirectory = root,
        UseShellExecute = false,
        CreateNoWindow = !interactive
    };
    foreach (var arg in argsList.Skip(1)) start.ArgumentList.Add(arg);
    foreach (var key in new[] { "TSWEB_AUTOMATION_CONTROL", "TSWEB_AUTOMATION_ATTACHED", "TSWEB_AUTOMATION_INSTANCE" }) start.Environment.Remove(key);
    start.Environment["TSWEB_AUTOMATION_LAUNCH"] = op.Str("launch");
    using var game = Process.Start(start) ?? throw new IOException("无法启动游戏");
    // The game signs off locally. A panel restart cannot interrupt this step.
    for (int n = 0; n < 900; n++)
    {
        if (game.WaitForExit(250)) return false;
        var result = Operation(state);
        if (result.Str("stamp") != stamp || result.Str("phase") != "starting") return true;
    }
    // Never kill a live game on a timeout. Leave the gate and receipt for recovery.
    return true;
}

[DllImport("kernel32.dll")]
static extern bool FreeConsole();

bool stopped = false, mutating = false;
try
{
    Write(ready, new { stamp, pid = Environment.ProcessId });
    if (!owner.WaitForExit(90000)) throw new TimeoutException("保存退出超时，未修改存档");
    Require(File.Exists(saved) && Read(saved).Str("stamp") == stamp, "缺少本次保存退出回执");
    if (action != "restore") Require(Read(saved).Num("worldId") == old.Num("worldId"), "保存时世界已变化");
    CheckOwner();
    stopped = true;
    op = Operation(state);
    if (action == "backup")
    {
        Phase(state, op, "copying");
        Sql.CheckDatabase(Inside(root, old.Str("db")));
        library.CheckWorkingSpace(op, old, Size(root));
        op["backup"] = library.Snapshot(op);
        Phase(state, op, "copied");
    }
    CheckOwner();
    bool apply = action == "apply" || action == "backup" && kind != "backup" && op.Flag("single");
    if (action == "restore")
    {
        mutating = true;
        Phase(state, op, "restoring");
        library.Restore(id, old);
    }
    else if (apply)
    {
        if (action == "apply") library.VerifyBeforeApply(op);
        mutating = true;
        Apply();
    }
    var goal = action == "restore" ? "restored-closed" : apply || kind == "backup" ? "verified" : "backed";
    if (!Launch(goal))
    {
        string failed = Inside(state, stamp + ".failed");
        string reason = File.Exists(failed) ? Read(failed).Str("reason") : "新进程在就绪前退出";
        File.Delete(failed);
        throw new InvalidOperationException(reason);
    }
}
catch (Exception e)
{
    op["error"] = e.Message;
    // Recover only when no live process could be writing the files.
    try
    {
        if (!stopped) Phase(state, op, "fault");
        else
        {
            CheckOwner();
            if (action == "apply" && !mutating)
            {
                // The second shutdown detected a lost or damaged snapshot.
                // No world or DB change has begun. Verify the untouched game
                // behind its gate instead of restoring from that bad copy.
                if (!Launch("restored-closed")) Phase(state, op, "fault");
            }
            else if (mutating && action != "restore" && op.Flag("autoRestore") && op["backup"] != null)
            {
                Phase(state, op, "restoring");
                library.Restore(id, old);
                if (!Launch("restored-closed")) Phase(state, op, "fault");
            }
            else if (!mutating || File.Exists(Inside(root, old.Str("world"))))
            {
                if (!Launch("fault")) Phase(state, op, "fault");
            }
            else Phase(state, op, "fault");
        }
    }
    catch (Exception second)
    {
        op["error"] = e.Message + "；" + second.Message;
        if (Operation(state).Str("stamp") == stamp) Phase(state, op, "fault");
    }
}
finally
{
    File.Delete(saved); File.Delete(ready);
}
