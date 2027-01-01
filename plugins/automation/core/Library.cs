namespace TSWeb.Automation;

internal sealed partial class Library
{
    readonly string root, state, server, index, prefix, standard;
    readonly J data;
    J Items => data["items"]!.AsObject();
    string Folder => data.Str("folder");
    public string Revision => data.Str("revision");
    static long Now => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

    public Library(string root, string server, string state, string hint = "")
    {
        this.root = root; this.state = state; this.server = server;
        prefix = "server-" + Hash(server)[..32];
        index = Path.Combine(state, "backup-index.json");
        standard = Path.Combine(Path.GetDirectoryName(root)!, "TSWebBackups");
        if (File.Exists(index))
        {
            data = Read(index);
            Require(data.Str("serverId") == server, "备份索引归属不符");
            return;
        }
        data = Obj(new { serverId = server, folder = standard, keep = 0, items = new J(), revision = Key() });
        ImportLegacy();
        if (hint != "")
        {
            data["folder"] = hint;
            data["initialized"] = true;
        }
        LoadMirror(Folder);
        if (hint != "" && !File.Exists(Path.Combine(Destination(hint, false), "index.json")))
            throw new InvalidOperationException("原备份库不可用，请检查磁盘、目录和运行账号权限");
        Save(false);
    }

    // v1 indexes were per installation. Import only authenticated-by-identity
    // local records with a matching server, UUID, manifest and source directory.
    void ImportLegacy()
    {
        foreach (var dir in Directory.EnumerateDirectories(Home).OrderByDescending(Directory.GetLastWriteTimeUtc))
        {
            if (!Regex.IsMatch(Path.GetFileName(dir), "^[0-9a-f]{64}$") || !File.Exists(Path.Combine(dir, "managed.json"))) continue;
            if (Read(Path.Combine(dir, "managed.json")).Str("serverId") != server) continue;
            Require(Idle(Operation(dir)), "旧版任务尚未结束，请先在原版完成恢复");
            var from = Path.Combine(dir, "backup-index.json");
            foreach (var folder in Directory.EnumerateDirectories(dir, "backup-*"))
            {
                var key = Path.GetFileName(folder)[7..];
                if (!Guid.TryParseExact(key, "D", out _) || !File.Exists(Path.Combine(folder, "metadata.json"))) continue;
                var meta = Metadata(Plain(folder));
                Items[key] = Obj(new { folder = dir, manifest = meta.Str("manifest"), created = new DateTimeOffset(Directory.GetLastWriteTimeUtc(folder)).ToUnixTimeMilliseconds() });
            }
            if (!File.Exists(from)) continue;
            var old = Read(from);
            if (!data.Flag("legacy"))
            {
                data["folder"] = old.Str("folder");
                data["keep"] = old.Num("keep");
                data["legacy"] = true;
            }
            foreach (var pair in old["items"]!.AsObject())
            {
                var entry = pair.Value!.Copy();
                string folder = entry.Str("folder"), key = Id(pair.Key);
                Require(folder == dir || (Path.GetFileName(folder) == old.Str("instance") && Regex.IsMatch(old.Str("instance"), @"^server-[a-f0-9]{32}$")), "旧索引目录不匹配");
                entry["created"] = entry.Num("time") / 1000000;
                if (Items[key] != null) Require(Items[key].Str("manifest") == entry.Str("manifest"), "旧备份编号冲突");
                Items[key] = entry;
            }
        }
    }
    void LoadMirror(string folder)
    {
        string dir = Destination(folder, false);
        string mirror = Path.Combine(dir, "index.json");
        if (!File.Exists(mirror)) return;
        var catalog = Read(mirror);
        Require(catalog.Str("serverId") == server, "备份库归属不匹配");
        if (!data.Flag("legacy") && Items.Count == 0) data["keep"] = catalog.Num("keep");
        foreach (var pair in catalog["items"]!.AsObject())
        {
            var key = Id(pair.Key);
            if (Items.ContainsKey(key)) continue;
            var item = pair.Value!.Copy();
            item["folder"] = dir;
            Items[key] = item;
        }
        data["initialized"] = true;
    }
    void Save(bool mirror = true)
    {
        data["revision"] = Key();
        Write(index, data);
        if (!mirror) return;
        var dir = Destination(Folder, false);
        if (!Directory.Exists(dir)) return;
        var local = new J();
        foreach (var pair in Items.Where(i => i.Value.Str("folder").Equals(dir, Case))) local[pair.Key] = pair.Value!.DeepClone();
        Write(Path.Combine(dir, "index.json"), new { serverId = server, keep = data.Num("keep"), items = local });
    }
    string Validate(string path, bool browse = false)
    {
        Require(Path.IsPathFullyQualified(path) && !path.StartsWith(@"\\") && !path.Split('/', '\\').Contains(".."), "请选择本机绝对路径");
        var p = Plain(path);
        Require(Disk(p).DriveType == DriveType.Fixed && !p[Path.GetPathRoot(p)!.Length..].Contains(':'), "请选择固定磁盘");
        Require(!File.Exists(p) && !Under(root, p) && !root.Equals(p, Case) && !Under(Home, p) && !Home.Equals(p, Case), "备份目录必须在游戏及运行目录外");
        if (!browse) Require(Path.GetDirectoryName(p) != null && !Overlap(root, p) && !Overlap(Home, p), "请选择独立的备份目录");
        for (string? d = p; d != null; d = Path.GetDirectoryName(d))
        {
            Require(!File.Exists(Path.Combine(d, ".tsweb-instance")) && !File.Exists(Path.Combine(d, "TShock.Server.exe")) &&
                    !File.Exists(Path.Combine(d, "TShock.Server")), "不能使用游戏或备份实例内部目录");
        }
        return p;
    }
    string Destination(string folder, bool create)
    {
        var parent = Validate(folder);
        var dir = Inside(parent, prefix);
        string marker = Path.Combine(dir, ".tsweb-instance");
        if (!Directory.Exists(dir) && create)
        {
            Require(!(data.Flag("initialized") && parent.Equals(Folder, Case)), "原备份目录不可用，请检查磁盘");
            Directory.CreateDirectory(dir);
            Write(marker, new { serverId = server });
        }
        if (Directory.Exists(dir)) Require(File.Exists(marker) && Read(marker).Str("serverId") == server, "目标目录已被占用");
        return dir;
    }
    public J Inspect(string? value = null, bool prepare = false)
    {
        var folder = string.IsNullOrWhiteSpace(value) ? Folder : Validate(value);
        var dir = Destination(folder, prepare);
        if (folder.Equals(Folder, Case) && data.Flag("initialized")) Require(Directory.Exists(dir), "原备份目录不可用，请检查磁盘");
        var disk = Disk(dir);
        long bytes = Size(root), free = disk.AvailableFreeSpace;
        if (prepare)
        {
            Require(free > bytes + Margin, "备份空间不足，请更换目录");
            using var test = new FileStream(Path.Combine(dir, Key()), FileMode.CreateNew, FileAccess.Write, FileShare.None, 1, FileOptions.DeleteOnClose);
            if (!data.Flag("initialized")) { data["initialized"] = true; Save(); }
        }
        var nearby = folder;
        while (!Directory.Exists(nearby)) nearby = Path.GetDirectoryName(nearby)!;
        return Obj(new
        {
            folder,
            path = dir,
            @default = standard,
            nearby,
            keep = data.Num("keep"),
            revision = Revision,
            bytes,
            free,
            total = disk.TotalSize,
            enough = free > bytes + Margin,
            count = Items.Count,
            outside = Items.Count(i => !i.Value.Str("folder").Equals(dir, Case))
        });
    }
    static string NameOf(string key) => "backup-" + Id(key);
    public string Location(string key)
    {
        var row = Items[Id(key)];
        Require(row != null, "找不到备份记录");
        var parent = Plain(row.Str("folder"));
        Require(!Overlap(root, parent), "备份目录与游戏目录重叠");
        var path = Inside(parent, NameOf(key));
        Metadata(path, row.Str("manifest"));
        return path;
    }
    J Metadata(string path, string? digest = null)
    {
        var meta = Read(Path.Combine(path, "metadata.json"));
        Require(meta.Str("serverId") == server && (digest == null || meta.Str("manifest") == digest) &&
            meta.Str("manifest") == Sha(Path.Combine(path, "manifest.json")) && Directory.Exists(Plain(Path.Combine(path, "image"))), "备份归属或清单校验失败");
        return meta;
    }
    static void VerifyImage(string image, J manifest)
    {
        int count = 0;
        foreach (var file in Tree(image))
        {
            string name = Relative(image, file);
            Require(manifest.Str(name) == Sha(file), "备份文件校验失败 " + name);
            count++;
        }
        Require(count > 0 && count == manifest.Count, "备份缺少文件");
    }
    J Verify(string path)
    {
        var meta = Metadata(path);
        Require(Directory.GetFileSystemEntries(path).Length == 3, "备份含未知文件，已停止操作");
        VerifyImage(Path.Combine(path, "image"), Read(Path.Combine(path, "manifest.json")));
        return meta;
    }
    static void ValidateSavedWorld(string image, JsonNode expected)
    {
        string world = expected.Str("world"), db = expected.Str("db");
        Require(!Path.IsPathRooted(world) && !Path.IsPathRooted(db), "存档路径不在本服目录");
        var observed = World(Inside(image, world));
        Require(observed.Num("worldId") == expected.Num("worldId") && observed.Str("worldName") == expected.Str("worldName"),
            "快照中的世界与停服前不一致");
        Require(File.Exists(Inside(image, db)), "快照缺少当前数据库");
    }
    // Joint resets have two separate shutdowns. The first receipt alone is
    // insufficient if the disk or any file changed between those shutdowns.
    public void VerifyBeforeApply(J op)
    {
        string key = Id(op.Str("id"));
        try
        {
            var path = Location(key);
            var meta = Verify(path);
            Require(meta.Str("id") == key && meta.Str("manifest") == op["backup"].Str("manifest") &&
                JsonNode.DeepEquals(meta["old"], op["old"]), "开档前备份与执行回执不一致");
            ValidateSavedWorld(Inside(path, "image"), op["old"]!);
        }
        catch
        {
            if (Items[key] is J item)
            {
                item["verified"] = null;
                item["failed"] = true;
                Save();
            }
            throw;
        }
    }
    public J Snapshot(J op)
    {
        string key = Id(op.Str("id")), dest = Destination(Folder, true);
        var path = Path.Combine(dest, NameOf(key));
        if (!Directory.Exists(path))
        {
            var tmp = Path.Combine(dest, ".copy-" + Key());
            var image = Path.Combine(tmp, "image");
            try
            {
                Require(Disk(dest).AvailableFreeSpace > Size(root) + Margin, "备份空间不足");
                Replicate(root, image);
                File.Delete(Path.Combine(image, Marker));
                ValidateSavedWorld(image, op["old"]!);
                var manifest = new J();
                long bytes = 0;
                foreach (var file in Tree(root))
                {
                    var name = Relative(root, file);
                    if (name == Marker) continue;
                    manifest[name] = Sha(file);
                    bytes += new FileInfo(file).Length;
                }
                Write(Path.Combine(tmp, "manifest.json"), manifest);
                Write(Path.Combine(tmp, "metadata.json"), new
                {
                    schema = 2,
                    serverId = server,
                    id = key,
                    kind = op.Str("kind"),
                    old = op["old"],
                    created = Now,
                    bytes,
                    files = manifest.Count,
                    manifest = Sha(Path.Combine(tmp, "manifest.json"))
                });
                VerifyImage(image, manifest);
                Directory.Move(tmp, path);
            }
            finally { if (Directory.Exists(tmp)) Directory.Delete(tmp, true); }
        }
        else ValidateSavedWorld(Inside(path, "image"), op["old"]!);
        var meta = Verify(path);
        Require(meta.Str("id") == key && JsonNode.DeepEquals(meta["old"], op["old"]), "备份编号冲突");
        Items[key] = Obj(new { folder = dest, created = meta.Num("created"), manifest = meta.Str("manifest"), verified = Now });
        Save();
        return Obj(new { bytes = meta.Num("bytes"), files = meta.Num("files"), manifest = meta.Str("manifest") });
    }
    // A planned rollback first saves the live tree, then builds its replacement
    // alongside it. Both allocations must fit at once on a shared volume.
    internal static void RequireWorkingSpace(long free, long staging, long pendingSnapshot)
    {
        Require(free > checked(staging + pendingSnapshot + Margin), "游戏磁盘空间不足，需同时容纳本次备份和恢复或换图临时文件");
    }
    public void CheckWorkingSpace(J request, J current, long snapshotBytes)
    {
        string kind = request.Str("kind");
        if (kind == "backup") return;
        var disk = Disk(root);
        long staging;
        if (kind == "rollback")
        {
            staging = Size(Inside(Location(request.Str("prior")), "image"));
        }
        else
        {
            long incoming = new FileInfo(Artifact(state, request.Str("sha"))).Length;
            long previous = new FileInfo(Inside(root, current.Str("world"))).Length;
            staging = request.Flag("autoRestore")
                ? Math.Max(incoming, snapshotBytes + Math.Max(0, incoming - previous))
                : incoming;
        }
        RequireWorkingSpace(disk.AvailableFreeSpace, staging, disk.Name.Equals(Disk(Folder).Name, Case) ? snapshotBytes : 0);
    }
    public J CheckRestore(string key, J current)
    {
        var dir = Location(key);
        var meta = Verify(dir);
        var old = meta["old"]!;
        var image = Path.Combine(dir, "image");
        var rel = old.Str("world");
        if (Path.IsPathRooted(rel))
        {
            // v1 stored absolute paths. Resolve via the archived WLD and identity, never by opening that absolute path.
            var matches = Tree(image).Where(f => Path.GetFileName(f).Equals(Path.GetFileName(rel), Case))
                .Where(f => World(f).Num("worldId") == old.Num("worldId")).ToList();
            Require(matches.Count == 1, "旧版备份无法唯一确定世界文件");
            rel = Relative(image, matches[0]);
        }
        Require(!Path.IsPathRooted(rel) && World(Inside(image, rel)).Num("worldId") == old.Num("worldId"), "备份世界与清单不符");
        Require(File.Exists(Inside(image, current.Str("db"))) && old.Flag("shared") == current.Flag("shared"), "数据库布局或共享存档模式已变更");
        Require(Disk(root).AvailableFreeSpace > Size(image) + Margin, "恢复磁盘空间不足");
        return Obj(new { world = rel, worldId = old.Num("worldId"), worldName = old.Str("worldName"), ssc = old.Flag("ssc") });
    }
    public void Restore(string key, J current)
    {
        var meta = CheckRestore(key, current);
        string source = Location(key), stage = root + ".restore-" + Key(), prior = root + ".retired-" + Key();
        try
        {
            Replicate(Path.Combine(source, "image"), stage);
            VerifyImage(stage, Read(Path.Combine(source, "manifest.json")));
            var oldWorld = Inside(stage, meta.Str("world"));
            var world = Inside(stage, current.Str("world"));
            if (!oldWorld.Equals(world, Case))
            {
                Require(!File.Exists(world), "恢复目标有同名世界，请先核对");
                Directory.CreateDirectory(Path.GetDirectoryName(world)!);
                File.Move(oldWorld, world);
            }
            // Preserve the active control plane and maintenance gate even for a 1.x snapshot.
            foreach (var name in new[]{Marker,"ServerPlugins/"+Gate,"ServerPlugins/TsWebHost.dll",
                "ServerPlugins/tsweb/Automation.dll","ServerPlugins/Automation.dll","ServerPlugins/tsweb/Base.dll","ServerPlugins/Base.dll",
                current.Str("save")+"/tsweb/automation/manifest.json",current.Str("save")+"/tsweb/base/manifest.json"})
            {
                var local = Inside(root, name);
                if (!File.Exists(local)) continue;
                var output = Inside(stage, name);
                Directory.CreateDirectory(Path.GetDirectoryName(output)!);
                File.Copy(local, output, true);
            }
            Directory.Move(root, prior);
            try { Directory.Move(stage, root); }
            catch { Directory.Move(prior, root); throw; }
        }
        finally { if (Directory.Exists(stage)) Directory.Delete(stage, true); }
        // The verified pre-restore snapshot remains in the backup library.
        try { Directory.Delete(prior, true); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }
}
