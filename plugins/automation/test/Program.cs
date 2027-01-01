using TSWeb.Automation;
string temp = Directory.CreateTempSubdirectory("tsweb-automation-tests-").FullName;
Environment.SetEnvironmentVariable("TSWEB_AUTOMATION_HOME", Path.Combine(temp, "state"));
int tests = 0;
void Assert(bool success, string name)
{
    if (!success) throw new Exception(name);
    tests++; Console.WriteLine("通过 " + name);
}
void Throws(Action action, string name)
{
    try { action(); } catch (InvalidOperationException) { Assert(true, name); return; }
    throw new Exception("未拒绝 " + name);
}
try
{
    // 329 has one additional flag immediately before the world generation manifest.
    string map = Path.Combine(temp, "329.wld"), staged = Path.Combine(temp, "staged.wld");
    int flagOffset = 0;
    void Fixture329(int version, int padding, byte flag, string? manifest = null)
    {
        using var w = new BinaryWriter(File.Create(map));
        w.Write(version); w.Write("relogic\x02"u8); w.Write(new byte[12]);
        w.Write((short)11); w.Write(167); w.Write(new byte[40]); w.Write((short)754); w.Write(new byte[95]);
        w.Write("fixture"); w.Write(new string('s', 140)); w.Write(new byte[293]);
        w.Write(2); w.Write("渔夫"); w.Write("second"); w.Write(new byte[16]);
        w.Write((short)293); w.Write(new byte[293 * 4]);
        w.Write((short)293); w.Write(new byte[293 * 2]);
        w.Write(new byte[25]); w.Write(2); w.Write(4); w.Write(5);
        w.Write(new byte[30]); w.Write(13); w.Write(new byte[13 * 4]);
        w.Write(new byte[57]); w.Write((byte)6); w.Write(new byte[24]);
        w.Write(true); w.Write(false); w.Write(true);
        flagOffset = (int)w.BaseStream.Position;
        w.Write(flag);
        w.Write(manifest ?? "{\"GenPassResults\":[],\"Version\":\"" + new string('a', padding) + "\"}");
        int tiles = (int)w.BaseStream.Position;
        w.Write(new byte[9]); w.Write((byte)1); w.Write("fixture"); w.Write(42);
        w.BaseStream.Position = 30;
        for (int i = 0; i < 10; i++) w.Write(tiles + i);
    }
    foreach (int pad in new[] { -1, 0, 9500, 18000 })
    {
        Fixture329(329, pad, 1, pad < 0 ? "" : null);
        var original = File.ReadAllBytes(map);
        string sha = Sha(map);
        var plan = ResetWorld.Preview(map, 326);
        Assert(plan.Num("version") == 329 && plan.Num("installVersion") == 326, "允许 326 开档使用 329 地图");
        Throws(() => ResetWorld.Stage(map, staged, "bad", plan), "拒绝摘要不符的 329 地图");
        ResetWorld.Stage(map, staged, sha, plan);
        var result = File.ReadAllBytes(staged);
        var expected = original.ToList();
        expected.RemoveAt(flagOffset);
        var bytes = expected.ToArray();
        BitConverter.GetBytes(326).CopyTo(bytes, 0);
        for (int i = 30; i < 70; i += 4) BitConverter.GetBytes(BitConverter.ToInt32(original, i) - 1).CopyTo(bytes, i);
        Assert(result.SequenceEqual(bytes) && Sha(map) == sha, "只改副本的版本、分段指针和新增种子标记");
        File.Delete(staged);
    }
    var nativePlan = ResetWorld.Preview(map, 329);
    ResetWorld.Stage(map, staged, Sha(map), nativePlan);
    Assert(Sha(map) == Sha(staged), "原生 329 服务端保持文件不变");
    File.Delete(staged);
    Throws(() => ResetWorld.Preview(map, 319), "不向 319 服务端放行 329 世界");
    Fixture329(330, 0, 0);
    Throws(() => ResetWorld.Preview(map, 326), "拒绝未知新版本");
    Fixture329(329, 0, 2);
    Throws(() => ResetWorld.Preview(map, 326), "拒绝异常的 329 世界标记");
    Fixture329(329, 0, 0, "");
    var malformed = File.ReadAllBytes(map);
    BitConverter.GetBytes(flagOffset + 1).CopyTo(malformed, 30);
    File.WriteAllBytes(map, malformed);
    Throws(() => ResetWorld.Preview(map, 326), "拒绝缺少生成信息长度的截断头");
    Fixture329(329, 0, 0, "bad\0\0");
    Throws(() => ResetWorld.Preview(map, 326), "不能将损坏的生成信息误认作空串");
    Fixture329(329, 0, 0, "{}");
    Throws(() => ResetWorld.Preview(map, 326), "拒绝缺少生成结果的非空清单");
    Fixture329(329, 0, 0, "");
    malformed = File.ReadAllBytes(map);
    BitConverter.GetBytes(int.MaxValue).CopyTo(malformed, 167 + 8 + 142 + 293);
    File.WriteAllBytes(map, malformed);
    Throws(() => ResetWorld.Preview(map, 326), "拒绝越界的可变数组长度");
    foreach (var source in args)
    {
        var originalHash = Sha(source);
        var plan = ResetWorld.Preview(source, 326);
        ResetWorld.Stage(source, staged, originalHash, plan);
        var installed = World(staged);
        Assert(plan.Num("version") == 329 && installed.Num("version") == 326 &&
            installed.Num("worldId") == plan.Num("worldId") && Sha(source) == originalHash &&
            new FileInfo(staged).Length + 1 == new FileInfo(source).Length, "实图副本转换 " + Path.GetFileName(source));
        File.Delete(staged);
    }
    string server = "fixture-a", state = State(server);
    string moved = Directory.CreateDirectory(Path.Combine(temp, "新位置")).FullName;
    Directory.CreateDirectory(Path.Combine(moved, "tshock"));
    const string db = "tshock/tshock.sqlite";
    File.WriteAllText(Path.Combine(moved, db), "live");
    File.WriteAllText(Path.Combine(moved, "existing.wld"), "current world");
    var current = Obj(new { world = "current.wld", db, save = "tshock", worldId = 42, worldName = "fixture", ssc = true, shared = false });
    string prior = Path.Combine(temp, "old-root");
    string legacy = Directory.CreateDirectory(Path.Combine(Home, Hash(prior))).FullName;
    Write(Path.Combine(legacy, "managed.json"), new { serverId = server });
    var key = Guid.NewGuid().ToString("D");
    string folder = Path.Combine(temp, "backup-v1");
    string instance = "server-" + Key();
    string src = Path.Combine(folder, instance);
    string copy = Path.Combine(src, "backup-" + key);
    string image = Path.Combine(copy, "image");
    Directory.CreateDirectory(Path.Combine(image, "tshock"));
    string archivedWorld = Path.Combine(image, "old.wld");
    using (var w = new BinaryWriter(File.Create(archivedWorld)))
    {
        w.Write(300); w.Write("relogic\x02"u8); w.Write(new byte[12]);
        w.Write((short)2); w.Write(34); w.Write(42); w.Write("fixture"); w.Write((byte)1); w.Write("fixture"); w.Write(42);
    }
    File.WriteAllText(Path.Combine(image, db), "old");
    var manifest = new J { ["old.wld"] = Sha(archivedWorld), [db] = Sha(Path.Combine(image, db)) };
    Write(Path.Combine(copy, "manifest.json"), manifest);
    var digest = Sha(Path.Combine(copy, "manifest.json"));
    var meta = Obj(new { serverId = server, old = new { world = Path.Combine(prior, "old.wld"), worldId = 42, worldName = "fixture", shared = false, ssc = true }, manifest = digest });
    Write(Path.Combine(copy, "metadata.json"), meta);
    var entries = new J { [key] = Obj(new { folder = src, time = 1797136086000000000L, manifest = digest, @protected = true }) };
    Write(Path.Combine(legacy, "backup-index.json"), new { folder, instance, keep = 2, items = entries });
    var lib = new Library(moved, server, state);
    var list = lib.Manage(Obj(new { action = "list" }));
    Assert(list.Str("folder") == folder && list["items"]![0].Flag("protected") && list.Num("keep") == 2, "旧版目录、保护标记、保留策略导入");
    Assert(lib.CheckRestore(key, current).Num("worldId") == 42, "按世界标识找到旧绝对路径对应的镜像");
    var (zip, receipt) = lib.Export(key, CancellationToken.None);
    using (zip)
    {
        zip.Position = 0;
        Assert(Convert.ToHexStringLower(SHA256.HashData(zip)) == receipt.Str("sha256"), "压缩包校验码");
        using var archive = new System.IO.Compression.ZipArchive(zip);
        Assert(archive.Entries.Count == 4 && archive.GetEntry("metadata.json") != null && archive.GetEntry("manifest.json") != null &&
            archive.GetEntry("image/old.wld") != null && archive.GetEntry("image/" + db) != null, "异地备份仅包含快照与清单");
    }
    Assert(!File.Exists(zip.Name), "自动回收暂存包");
    var (second, retry) = lib.Export(key, CancellationToken.None);
    using (second) Assert(retry.Str("sha256") == receipt.Str("sha256"), "重新打包的快照摘要稳定");
    using var sink = new PartSink();
    using var client = new HttpClient(sink);
    using (var upload = new CloudExport(lib, server, key, Guid.NewGuid().ToString("D"), client))
    {
        J status;
        do { Thread.Sleep(10); status = upload.Poll(Obj(new { run = upload.Run })); } while (status.Flag("pending"));
        Assert(status.Str("sha256") == receipt.Str("sha256"), "后台导出回执");
        Throws(() => upload.Poll(Obj(new { run = upload.Run, action = "part", number = 1, url = "https://example.org/path" })), "拒绝非 R2 地址");
        Throws(() => upload.Poll(Obj(new { run = upload.Run, action = "part", number = 2, url = "https://example.org/path" })), "拒绝越界分片");
        Throws(() => upload.Poll(Obj(new { run = "other" })), "禁止读取其他会话");
        string url = "https://" + new string('0', 32) + ".r2.cloudflarestorage.com/tlry-backups/backups/v1/" +
            Hash(server)[..32] + "/" + key + ".zip?partNumber=1&X-Amz-Signature=test";
        status = upload.Poll(Obj(new { run = upload.Run, action = "part", number = 1, url }));
        while (status.Flag("pending")) { Thread.Sleep(10); status = upload.Poll(Obj(new { run = upload.Run })); }
        Assert(status.Num("number") == 1 && status.Str("etag").Length == 32 && sink.Sha256 == receipt.Str("sha256"),
            "模拟直传 R2 并核对分片校验值和完整包摘要");
    }
    Throws(() => lib.Manage(Obj(new { action = "delete", key, confirm = key, revision = lib.Revision })), "保护阻止误删");
    Throws(() => lib.Manage(Obj(new { action = "save", folder = moved, keep = 0, revision = lib.Revision })), "不能写入游戏目录");
    Throws(() => lib.Manage(Obj(new { action = "save", folder, keep = 0, revision = "stale" })), "旧版本不能覆盖备份设置");
    meta["serverId"] = "another"; Write(Path.Combine(copy, "metadata.json"), meta);
    Throws(() => lib.CheckRestore(key, current), "拒绝其他服务器的备份");
    meta["serverId"] = server; Write(Path.Combine(copy, "metadata.json"), meta);
    File.WriteAllText(Path.Combine(image, db), "changed");
    Throws(() => lib.Export(key, CancellationToken.None), "禁止导出损坏的快照");
    Throws(() => lib.Restore(key, current), "文件摘要不符时拒绝切换目录");
    Assert(File.ReadAllText(Path.Combine(moved, db)) == "live", "校验失败保留当前游戏");
    File.WriteAllText(Path.Combine(image, db), "old");
    lib.Restore(key, current);
    Assert(!Directory.Exists(prior) && File.ReadAllText(Path.Combine(moved, db)) == "old" &&
        World(Path.Combine(moved, current.Str("world"))).Num("worldId") == 42, "旧镜像只恢复到新位置");
    var fresh = Obj(new { id = Guid.NewGuid().ToString("D"), old = current, kind = "reset" });
    var worldFile = Path.Combine(moved, current.Str("world"));
    var good = File.ReadAllBytes(worldFile);
    File.WriteAllBytes(worldFile, new byte[64]);
    Throws(() => lib.Snapshot(fresh), "已损坏的当前世界不能作为换档前的有效快照");
    File.WriteAllBytes(worldFile, good);
    var mismatch = fresh.Copy();
    mismatch["old"]!["worldId"] = 123;
    Throws(() => lib.Snapshot(mismatch), "快照中的世界必须与预检目标一致");
    Throws(() => Sql.CheckDatabase(Path.Combine(moved, db)), "无法读取的 SQLite 不可作为有效备份");
    const long MiB = 1024 * 1024;
    Throws(() => Library.RequireWorkingSpace(1200 * MiB, 800 * MiB, 800 * MiB), "同盘分别足够但合计不够时阻止恢复");
    Library.RequireWorkingSpace(1200 * MiB, 800 * MiB, 0);
    Library.RequireWorkingSpace(1700 * MiB, 800 * MiB, 800 * MiB);
    Assert(true, "异盘与同盘充足空间允许恢复");
    fresh["backup"] = lib.Snapshot(fresh);
    lib.VerifyBeforeApply(fresh);
    var altered = fresh.Copy();
    altered["backup"]!["manifest"] = "different";
    Throws(() => lib.VerifyBeforeApply(altered), "拒绝与第一次停服回执不同的快照");
    string savedWorld = Path.Combine(lib.Location(fresh.Str("id")), "image", current.Str("world"));
    File.WriteAllText(savedWorld, "changed after backup");
    Throws(() => lib.VerifyBeforeApply(fresh), "联合开档第二次停服后检查全部快照文件");
    Assert(File.ReadAllBytes(worldFile).SequenceEqual(good), "损坏的快照不改变当前世界");
    var other = new Library(moved, "fixture-b", State("fixture-b"));
    Assert(other.Manage(Obj(new { action = "list" }))["items"]!.AsArray().Count == 0, "不同服务器独立索引");
    Throws(() => Actions.Execute(moved, current, new JsonArray(Obj(new { id = "house.clear", kind = "rows", file = "other.sqlite" })), false, server), "拒绝业务表声明错配");
    var savePath = Inside(moved, "tshock");
    Assert(LocalCheckpoints.Inspect(savePath, server).Count == 0, "未安装维度时无需创建目录");
    var checkpoints = Directory.CreateDirectory(Inside(savePath, "tsweb/dimensions/local-checkpoints")).FullName;
    var local = Inside(checkpoints, "2441.json");
    var unused = local + ".unused";
    Write(local, new { localId = 2441, serverId = server, digest = Hash("archive") });
    Write(unused, new { localId = 2441, serverId = server, unused = true });
    var hash = Sha(local);
    var ssc = new JsonArray(Obj(new { id = "base.characters", kind = "rows", table = "tsCharacter", file = "$database" }));
    Throws(() => LocalCheckpoints.Inspect(savePath, "fixture-b"), "不同服务器不能清除本服回执");
    Write(local + ".pending", new { pending = true });
    Throws(() => Actions.Execute(moved, current, ssc, false, server), "预检阻止清理未交档角色");
    Throws(() => Actions.Execute(moved, current, ssc, true, server), "离线时再次阻止未交档角色清理");
    Actions.Execute(moved, current, new JsonArray(Obj(new { id = "base.world", kind = "world" })), true, server);
    Assert(File.Exists(local + ".pending") && Sha(local) == hash && File.Exists(unused), "只换世界保留本地记录和待交档文件");
    File.Delete(local + ".pending");
    var shared = current.Copy();
    shared["shared"] = true;
    Throws(() => Actions.Execute(moved, shared, ssc, true, server), "共享存档不能执行本地清档");
    var receipts = LocalCheckpoints.Inspect(savePath, server);
    Assert(receipts.Count == 2, "识别本服交档及未使用回执");
    Throws(() => LocalCheckpoints.Reset(Inside(moved, db), receipts), "无效数据库拒绝清档");
    Assert(Sha(local) == hash && File.Exists(unused) && Directory.GetFiles(checkpoints).Length == 2,
        "数据库错误时原位还原所有维度回执");
    Write(local, new { localId = 2442, serverId = server, digest = Hash("archive") });
    Throws(() => LocalCheckpoints.Inspect(savePath, server), "回执账号与文件名不符时拒绝清档");
    Throws(() => Inside(moved, "../escape"), "拒绝目录外路径");
    Throws(() => World(Path.Combine(moved, db)), "损坏地图拒绝预检");
    Throws(() => new Library(moved, "fixture-c", State("fixture-c"), Path.Combine(temp, "offline")), "失联备份库不能静默重建");
    Console.WriteLine($"{tests} 项本地存储测试全部通过");
}
finally { Directory.Delete(temp, true); }

sealed class PartSink : HttpMessageHandler
{
    public string Sha256 = "";
    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
    {
        var body = await request.Content!.ReadAsByteArrayAsync(token);
        var md5 = MD5.HashData(body);
        Require(request.Method == HttpMethod.Put && request.Content.Headers.ContentMD5!.SequenceEqual(md5), "分片摘要有误");
        Sha256 = Convert.ToHexStringLower(SHA256.HashData(body));
        var response = new HttpResponseMessage(System.Net.HttpStatusCode.OK);
        response.Headers.ETag = new System.Net.Http.Headers.EntityTagHeaderValue("\"" + Convert.ToHexStringLower(md5) + "\"");
        return response;
    }
}
