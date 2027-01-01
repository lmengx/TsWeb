using System.Diagnostics;
using System.Reflection;
using Terraria;
namespace TSWeb.Automation;

public sealed partial class AutomationPlugin
{
    J Upload(J input)
    {
        string path = Artifact(state, input.Str("sha")), part = path + ".part";
        long size = input.Num("size"), offset = input.Num("offset");
        var chunk = Convert.FromBase64String(input.Str("data"));
        Require(size is > 0 and <= 268435456 && chunk.Length > 0 && offset >= 0 && offset + chunk.Length <= size, "上传分块无效");
        if (File.Exists(path) && Sha(path) == input.Str("sha")) return Obj(new { complete = true });
        using (var f = new FileStream(Plain(part), offset == 0 ? FileMode.Create : FileMode.Open, FileAccess.Write, FileShare.None))
        {
            Require(f.Length == offset, "分块位置不匹配");
            f.Position = offset; f.Write(chunk);
        }
        bool complete = offset + chunk.Length == size;
        if (complete)
        {
            Require(Sha(part) == input.Str("sha"), "地图内容不匹配");
            World(part); File.Move(part, path, true);
        }
        return Obj(new { complete });
    }
    J Preview(J input, Library library)
    {
        var old = Facts();
        var kind = input.Str("kind");
        var actions = input["actions"]!.AsArray();
        Require(kind == "reset" ? actions.Count(a => a.Str("id") == "base.world") == 1 : actions.Count == 0, "预检动作与模板不匹配");
        J target;
        switch (kind)
        {
            case "reset":
                var path = Artifact(state, input.Str("sha"));
                Require(Sha(path) == input.Str("sha"), "上传文件摘要不匹配");
                int max = (int)typeof(Main).GetField("curRelease", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic)!.GetValue(null)!;
                target = ResetWorld.Preview(path, max); break;
            case "rollback":
                target = library.CheckRestore(input.Str("prior"), old);
                Require(target.Flag("ssc") == old.Flag("ssc"), "SSC 模式已改变"); break;
            case "backup": target = old.Copy(); break;
            default: throw new InvalidOperationException("未知任务模板");
        }
        var counts = Actions.Execute(root, old, actions, false, server!, Plugins());
        var storage = library.Inspect(prepare: true);
        library.CheckWorkingSpace(input, old, storage.Num("bytes"));
        return Obj(new { old, @new = target, counts, storage, bytes = storage.Num("bytes"), instance = nonce, serverId = server, protocol = 2 });
    }
    J Dispatch(J input)
    {
        string method = input.Str("method");
        var op = Operation(state);
        string phase = op.Str("phase", "idle");
        if (method == "info")
        {
            var facts = Facts();
            facts["nonce"] = nonce; facts["pid"] = Environment.ProcessId; facts["closed"] = Closed;
            return Obj(new { facts, version = Version.ToString(), backupApi = 1, cloudApi = 1, phase, active = op.Str("id") });
        }
        if (method == "ownership") return Obj(new { active = op.Str("id") });
        if (method == "status")
        {
            Require(Id(input.Str("id")) == op.Str("id"), "当前执行单不匹配");
            if (phase is "arming" or "stopping" or "starting" or "copying" or "copied" or "applying" or "restoring")
            {
                if (!Idle(op) && op.Str("phase") == phase && !WorkerActive() && stopStamp == null)
                {
                    op["error"] = "离线进程已中断，请核对存档并恢复旧服";
                    Phase(state, op, "fault");
                }
            }
            return Receipt(op);
        }
        if (method == "upload") { Require(Idle(op) && !Closed, "正在维护"); return Upload(input); }
        if (method == "cloud")
        {
            if (input.Str("action") == "close")
            {
                if (cloud?.Run == input.Str("run")) { cloud.Dispose(); cloud = null; }
                return new J();
            }
            Require(Idle(op) && !Closed, "游戏服正在维护");
            if (input.Str("action") == "start")
            {
                Require(cloud == null || cloud.Expired, "已有上传会话，请稍后重试");
                cloud = new CloudExport(new Library(root, server!, state, input.Str("folderHint")), server!,
                    input.Str("key"), input.Str("run"));
            }
            Require(cloud != null, "云备份会话已失效");
            return cloud!.Poll(input);
        }
        var library = new Library(root, server!, state, input.Str("folderHint"));
        if (method is "preview" or "storage")
        {
            Require(Idle(op) && !Closed, "请先处理当前维护任务");
            if (method == "preview")
            {
                var loaded = Plugins();
                var missing = input["actions"]!.AsArray().Select(a => a.Str("gamePlugin"))
                    .FirstOrDefault(name => name != "" && !loaded.Any(p => p!.ToString() == name));
                if (missing != null) return Obj(new { waitingFor = missing });
            }
            return method == "storage" ? library.Manage(input) : Preview(input, library);
        }
        var id = Id(input.Str("id"));
        if (method == "reserve" && op.Str("id") != id)
        {
            Require(Idle(op) && !Closed, "已有未完成任务");
            var plan = Preview(input, library);
            Require(input.Str("instance") == nonce && JsonNode.DeepEquals(plan["old"], input["old"]) &&
                JsonNode.DeepEquals(plan["new"], input["new"]) && input["storage"].Str("revision") == library.Revision, "游戏实例、世界或备份配置已变化，请重新预检");
            var next = Obj(new
            {
                id,
                instance = nonce,
                kind = input.Str("kind"),
                sha = input.Str("sha"),
                prior = input.Str("prior"),
                actions = input["actions"],
                old = plan["old"],
                @new = plan["new"],
                revision = library.Revision,
                single = input.Flag("single"),
                autoRestore = input.Flag("autoRestore")
            });
            Phase(state, next, "reserved");
            return Receipt(next);
        }
        Require(op.Str("id") == id, "执行单与当前任务不匹配");
        switch (method)
        {
            case "reserve": break;
            case "notice":
                Require(phase == "reserved", "通知已过期");
                notice = $"服务器将在 {input.Num("seconds")} 秒后进行存档维护"; break;
            case "abort":
                Require(phase is "reserved" or "cancelled", "任务已进入维护");
                Phase(state, op, "cancelled"); break;
            case "backup":
                if (phase == "reserved")
                {
                    Require(nonce == op.Str("instance") && JsonNode.DeepEquals(Facts(), op["old"]), "预约后游戏发生变化，请重新预检");
                    Require(library.Revision == op.Str("revision"), "备份设置已变化");
                    Preview(op, library);
                    Begin(op, method);
                }
                break;
            case "apply":
                if (phase == "backed")
                {
                    Require(op.Str("resumed") == nonce && JsonNode.DeepEquals(op["old"], Facts()), "维护期间游戏实例或世界已变化");
                    Begin(op, method);
                }
                break;
            case "restore":
                if (phase == "reserved" || phase == "fault" && op["backup"] == null)
                {
                    Require(JsonNode.DeepEquals(op["old"], Facts()), "游戏状态已变化");
                    if (!Closed) Write(MarkerPath, new { serverId = server, stamp = op.Str("stamp") });
                    Phase(state, op, "restored-closed");
                }
                else if (phase is "fault" or "backed" or "verified")
                {
                    Require(op["backup"] != null, "缺少恢复用副本");
                    library.CheckRestore(id, Facts());
                    Begin(op, method);
                }
                break;
            case "verify":
                Require(phase is "verified" or "open", "游戏尚未核验");
                Require(Facts().Num("worldId") == op["new"].Num("worldId"), "重启后世界不匹配"); break;
            case "open":
            case "reopen":
                bool recover = method == "reopen";
                string final = recover ? "restored" : "open";
                Require(phase == final || phase == (recover ? "restored-closed" : "verified"), "维护尚未核验");
                var expected = op[recover ? "old" : "new"];
                Require(expected.Num("worldId") == Facts().Num("worldId"), "游戏世界已改变");
                Open(op, final); break;
            case "prune": Require(phase == "open", "世界尚未开放"); return library.Prune(id);
            default: throw new InvalidOperationException("不支持的操作");
        }
        return Receipt(op);
    }
    static J Receipt(J op) => Obj(new { phase = op.Str("phase"), backup = op["backup"], error = op.Str("error") });
    bool WorkerActive()
    {
        try { using var f = new FileStream(Inside(state, "worker.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); return false; }
        catch (IOException) { return true; }
    }
    static void Extract(string name, string to)
    {
        using var stream = typeof(AutomationPlugin).Assembly.GetManifestResourceStream("Worker." + name) ?? throw new IOException("缺少执行器资源");
        using var buffer = new MemoryStream(); stream.CopyTo(buffer);
        var bytes = buffer.ToArray();
        if (File.Exists(Plain(to)) && File.ReadAllBytes(to).AsSpan().SequenceEqual(bytes)) return;
        Replace(to, bytes);
    }
    void Begin(J op, string method)
    {
        for (int n = 0; n < 25 && WorkerActive(); n++) Thread.Sleep(80);
        Require(!WorkerActive(), "正在等待上次离线任务退出");
        var runtime = Inside(state, "worker-" + Version);
        Directory.CreateDirectory(runtime);
        foreach (var name in new[] { "Automation.Worker.dll", "Automation.Worker.runtimeconfig.json" }) Extract(name, Path.Combine(runtime, name));
        string exe = Path.Combine(runtime, "Automation.Worker.exe");
        if (OperatingSystem.IsWindows()) Extract("Automation.Worker.exe", exe);
        Extract(Gate, Inside(root, "ServerPlugins/" + Gate));
        var cmd = Environment.GetCommandLineArgs().Skip(1).ToList();
        if (!cmd.Contains("-world", StringComparer.OrdinalIgnoreCase)) { cmd.Add("-world"); cmd.Add(Path.GetFullPath(Main.worldPathName)); }
        cmd.Insert(0, Environment.ProcessPath!);
        var start = new ProcessStartInfo(OperatingSystem.IsWindows() ? exe : "/usr/bin/dotnet")
        {
            WorkingDirectory = runtime,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            StandardInputEncoding = new UTF8Encoding(false)
        };
        if (!OperatingSystem.IsWindows()) start.ArgumentList.Add(Path.Combine(runtime, "Automation.Worker.dll"));
        string stamp = Key();
        var previous = op.Copy();
        op["stamp"] = stamp;
        op.Remove("error");
        Phase(state, op, "arming");
        try
        {
            using var child = Process.Start(start) ?? throw new InvalidOperationException("无法启动离线进程");
            child.StandardInput.WriteLine(JsonSerializer.Serialize(new { root, serverId = server, command = cmd, pid = Environment.ProcessId, stamp, method }));
            child.StandardInput.Close();
            var ready = Inside(state, stamp + ".ready");
            for (int n = 0; n < 120 && !File.Exists(ready) && !child.HasExited; n++) Thread.Sleep(50);
            Require(!child.HasExited && File.Exists(ready) && Read(ready).Num("pid") == child.Id, "离线进程启动失败，请检查 .NET 9 运行环境与目录权限");
            Write(MarkerPath, new { serverId = server, stamp });
            Phase(state, op, "stopping");
            stopStamp = stamp;
        }
        catch { Write(Journal(state), previous); throw; }
    }
}
