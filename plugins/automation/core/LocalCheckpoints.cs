namespace TSWeb.Automation;

// Dimensions v2 checks these receipts on the next local SSC login. They belong
// to the same generation as tsCharacter, including accounts missing from SQL.
internal static class LocalCheckpoints
{
    internal const string CountKey = "dimensions.localCheckpoints";

    internal static List<string> Inspect(string save, string server)
    {
        var dir = Inside(save, "tsweb/dimensions/local-checkpoints");
        var files = new List<string>();
        if (!Directory.Exists(dir))
        {
            Require(!File.Exists(dir), "维度本地校验目录异常");
            return files;
        }
        foreach (var path in Directory.EnumerateFileSystemEntries(dir))
        {
            var name = Path.GetFileName(path);
            Require(!name.EndsWith(".pending", StringComparison.OrdinalIgnoreCase),
                "维度仍有未确认的本地角色存档，请先核对交档状态");
            var match = Regex.Match(name, @"\A([1-9][0-9]*)\.json(\.unused)?\z");
            if (!match.Success) continue;
            Require(File.Exists(Plain(path)), "维度校验记录路径异常");
            var row = Read(path);
            Require(server.Length > 0 && row.Str("serverId") == server &&
                row.Str("localId") == match.Groups[1].Value && row["pending"] == null &&
                (match.Groups[2].Success ? row.Flag("unused") && row["digest"] == null :
                    Regex.IsMatch(row.Str("digest"), @"\A[0-9a-fA-F]{64}\z")),
                "维度本地校验记录归属或状态异常，请检查 " + name);
            files.Add(path);
        }
        return files;
    }

    // Only the offline worker calls this, after verifying the whole-server
    // snapshot. Keep the original receipts available until SQLite commits.
    internal static int Reset(string database, List<string> files)
    {
        var suffix = ".reset-" + Key();
        int staged = 0, rows;
        try
        {
            foreach (var path in files)
            {
                File.Move(path, path + suffix);
                staged++;
            }
            rows = Sql.Rows(database, " FROM tsCharacter", true);
        }
        catch
        {
            for (int i = staged - 1; i >= 0; i--) File.Move(files[i] + suffix, files[i]);
            throw;
        }
        foreach (var path in files) File.Delete(path + suffix);
        return rows;
    }
}
