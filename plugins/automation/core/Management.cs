namespace TSWeb.Automation;

internal sealed partial class Library
{
    J Browse(string path)
    {
        var drives = DriveInfo.GetDrives().Where(d => d.IsReady && d.DriveType == DriveType.Fixed).Select(d => d.Name).ToArray();
        if (path == "") return Obj(new { drives, path, children = Array.Empty<string>() });
        path = Validate(path, true);
        var children = new List<string>();
        foreach (var dir in Directory.EnumerateDirectories(path))
        {
            if (Path.GetFileName(dir).StartsWith('.') || Path.GetFileName(dir).StartsWith('$')) continue;
            try { children.Add(Validate(dir, true)); } catch (Exception e) when (e is InvalidOperationException or IOException or UnauthorizedAccessException) { }
            if (children.Count > 500) break;
        }
        return Obj(new { drives, path, parent = Path.GetDirectoryName(path) ?? "", children = children.Order().Take(500), truncated = children.Count > 500, free = Disk(path).AvailableFreeSpace });
    }
    J Inventory()
    {
        var rows = new JsonArray();
        foreach (var (key, item) in Items.OrderByDescending(x => x.Value.Num("created")))
        {
            var row = item!.Copy();
            row["key"] = key;
            row["path"] = item.Str("folder");
            row["protected"] = item.Flag("protected");
            row.Remove("manifest"); row.Remove("folder");
            try
            {
                var path = Location(key);
                var meta = Metadata(path);
                row["path"] = path;
                row["world"] = meta["old"].Str("worldName");
                row["bytes"] = meta.Num("bytes", item.Num("bytes"));
                row["files"] = meta.Num("files");
            }
            catch (Exception) { row["unavailable"] = true; }
            rows.Add(row);
        }
        return Obj(new { items = rows, deleted = data["deleted"], folder = Folder, initialized = data.Flag("initialized"), revision = Revision, keep = data.Num("keep") });
    }
    void Retire(string key, bool manual)
    {
        string path = Location(key);
        Require(!Items[key].Flag("protected"), "请先解除保护");
        Verify(path);
        var retired = path + ".retired-" + Key();
        Directory.Move(path, retired);
        Items.Remove(key);
        var receipt = manual ? "deleted" : "pruned";
        data[receipt] ??= new JsonArray();
        var ids = data[receipt]!.AsArray(); ids.Add(key);
        if (manual && ids.Count > 64) ids.RemoveAt(0);
        try { Save(); }
        catch
        {
            if (Read(index)["items"]![key] != null) Directory.Move(retired, path);
            throw;
        }
        Directory.Delete(retired, true);
    }
    public J Prune(string current)
    {
        string? warning = null;
        try
        {
            if (data.Str("lastPrune") != current)
            {
                data["lastPrune"] = current; data["pruned"] = new JsonArray(); Save();
            }
            if (data.Num("keep") > 0)
            {
                foreach (var key in Items.OrderByDescending(x => x.Value.Num("created")).Skip((int)data.Num("keep")).Select(x => x.Key).ToArray())
                {
                    if (key == current || Items[key].Flag("protected") || Items[key].Flag("failed")) continue;
                    Retire(key, false);
                }
            }
        }
        catch (Exception e) { warning = e.Message; }
        return Obj(new { removed = data["pruned"], warning });
    }
    public J Manage(J request)
    {
        var action = request.Str("action");
        var folder = request.Str("folder");
        if (action == "browse") return Browse(folder);
        if (action == "inspect") return Inspect(folder);
        if (action == "list") return Inventory();
        Require(request.Str("revision") == Revision, "备份列表已更新，请刷新");
        if (action is "capacity" or "save")
        {
            var target = Destination(folder, action == "save");
            var estimate = Inspect(folder);
            var move = Items.Where(i => !i.Value.Str("folder").Equals(target, Case)).Select(i => i.Key).ToList();
            long migrationBytes = action == "capacity" || request.Flag("migrate") ? move.Sum(k => Size(Location(k))) : 0;
            long shortfall = Math.Max(0, migrationBytes + Margin + estimate.Num("bytes") + 1 - estimate.Num("free"));
            if (action == "capacity") return Obj(new { migrationBytes, shortfall });
            Require(request.Num("keep", -1) is >= 0 and <= 999 && shortfall == 0, "保留数量无效或磁盘空间不足");
            var moved = 0;
            if (request.Flag("migrate")) foreach (var id in move)
            {
                var source = Location(id);
                var dest = Inside(target, NameOf(id));
                Verify(source);
                if (!Directory.Exists(dest))
                {
                    var tmp = dest + ".move-" + Key();
                    try
                    {
                        Replicate(source, tmp);
                        Verify(tmp);
                        Directory.Move(tmp, dest);
                    }
                    finally { if (Directory.Exists(tmp)) Directory.Delete(tmp, true); }
                }
                Verify(dest);
                Require(Sha(Path.Combine(dest, "metadata.json")) == Sha(Path.Combine(source, "metadata.json")), "目标已有不同的备份");
                Items[id]!["folder"] = target;
                Save();
                Verify(source);
                Directory.Delete(source, true);
                moved++;
            }
            LoadMirror(folder);
            data["folder"] = Full(folder);
            data["initialized"] = true;
            data["keep"] = request.Num("keep");
            Save();
            var result = Inspect(); result["moved"] = moved; return result;
        }
        var key = Id(request.Str("key"));
        var path = Location(key);
        var item = Items[key]!;
        switch (action)
        {
            case "delete":
                Require(request.Str("confirm") == key, "删除确认无效");
                Retire(key, true); return Obj(new { removed = true });
            case "protect":
                Require(request["protected"]?.GetValueKind() is JsonValueKind.True or JsonValueKind.False, "保护状态无效");
                item["protected"] = request.Flag("protected"); break;
            case "verify":
                try { Verify(path); item["verified"] = Now; item["failed"] = false; }
                catch { item["failed"] = true; item["verified"] = null; Save(); throw; }
                break;
            default: throw new InvalidOperationException("未知备份操作");
        }
        Save();
        return item.Copy();
    }
}
