using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
namespace TSWeb.Automation;

internal static class Actions
{
    // Only registered game-side operations can touch files or SQL. Never interpolate a panel-supplied identifier.
    internal static J Execute(string root, J old, JsonArray actions, bool apply, string server, JsonArray? plugins = null)
    {
        var counts = new J();
        var save = Inside(root, old.Str("save"));
        foreach (var a in actions)
        {
            var id = a.Str("id");
            Require(!counts.ContainsKey(id), "重复动作");
            string? plugin = null;
            string? db = null;
            string? table = null;
            switch (id)
            {
                case "base.world": Require(a.Str("kind") == "world", "换图动作无效"); break;
                case "dimensions.characters": Require(a.Str("kind") == "shared" && old.Flag("shared"), "共享档状态已变化"); break;
                case "base.characters":
                    Require(old.Flag("ssc") && !old.Flag("shared"), "请先启用本地 SSC 角色存档");
                    db = Inside(root, old.Str("db")); table = "tsCharacter"; break;
                case "house.clear":
                    plugin = "House"; db = Inside(save, "HouseRegion.sqlite"); table = "HousingDistrict"; break;
                case "anti-cheat.logs":
                    plugin = "AntiCheat"; db = Inside(save, "AntiCheatLog.sqlite"); table = "CheatLog"; break;
                case "base.logs":
                case "base.backups":
                    bool logs = id == "base.logs";
                    var folder = Inside(root, old.Str(logs ? "logs" : "backups"));
                    Require(a.Str("kind") == "directory" && (logs ? !old.Flag("sqlLogs") && Path.GetFileName(folder).ToLowerInvariant() is "logs" or "log" :
                        Path.GetFileName(folder).ToLowerInvariant() is "backups" or "backup"), "请核对日志或备份目录，暂不支持 SQL 日志清理");
                    foreach (var field in new[] { "world", "db", "save" })
                    {
                        var value = Inside(root, old.Str(field));
                        Require(!folder.Equals(value, Case) && !Under(folder, value), "清理目录包含存档或数据库");
                    }
                    counts[id] = Directory.Exists(folder) ? Tree(folder).Count() : 0;
                    if (apply && Directory.Exists(folder))
                    {
                        Directory.Delete(folder, true);
                        Directory.CreateDirectory(folder);
                    }
                    break;
                default: throw new InvalidOperationException("游戏服不支持此动作，请更新插件");
            }
            if (db == null) continue;
            Require(a.Str("kind") == "rows" && a.Str("table") == table && a.Str("file") == (plugin == null ? "$database" : Path.GetFileName(db)) &&
                    a.Str("gamePlugin") == (plugin ?? "") && a.Str("worldColumn") == (plugin == null ? "" : plugin == "House" ? "WorldID" : "WorldId"), "数据库动作与游戏插件不一致 " + id);
            Require(plugin == null || plugins == null || plugins.Any(v => v!.ToString() == plugin), "所选游戏插件未加载");
            if (id == "base.characters")
            {
                var files = LocalCheckpoints.Inspect(save, server);
                if (files.Count > 0) counts[LocalCheckpoints.CountKey] = files.Count;
                counts[id] = apply ? LocalCheckpoints.Reset(db, files) : Sql.Rows(db, " FROM tsCharacter", false);
                continue;
            }
            var where = plugin == null ? "" : " WHERE WorldID='" + checked((int)old.Num("worldId")) + "'";
            counts[id] = Sql.Rows(db, " FROM " + table + where, apply);
        }
        return counts;
    }
}

// Use the platform SQLite ABI, independent of the lifetime of TShock's providers.
internal static class Sql
{
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int Open([MarshalAs(UnmanagedType.LPUTF8Str)] string name, out IntPtr db, int flags, IntPtr vfs);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int Exec(IntPtr db, [MarshalAs(UnmanagedType.LPUTF8Str)] string sql, Callback? cb, IntPtr arg, IntPtr error);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int Callback(IntPtr arg, int n, IntPtr data, IntPtr columns);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int Close(IntPtr db);
    [DllImport("kernel32.dll")] static extern bool GetFileInformationByHandle(SafeFileHandle handle, [Out] uint[] info);
    static void CheckFile(string file)
    {
        if (!File.Exists(Plain(file))) return;
        if (OperatingSystem.IsWindows())
        {
            using var h = File.OpenHandle(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            var info = new uint[13];
            Require(GetFileInformationByHandle(h, info) && info[10] == 1, "数据库含硬链接或无法核对");
        }
        else if (OperatingSystem.IsLinux() && RuntimeInformation.ProcessArchitecture == Architecture.X64)
        {
            var data = new byte[256];
            Require(stat(file, data) == 0 && BitConverter.ToUInt64(data, 16) == 1, "数据库含硬链接");
        }
        else throw new InvalidOperationException("该平台暂不支持数据库清理");
    }
    [DllImport("libc")] static extern int stat(string file, [Out] byte[] data);
    internal static void CheckDatabase(string file) => Run(file, null, false);
    internal static int Rows(string file, string spec, bool change) => Run(file, spec, change);
    static int Run(string file, string? spec, bool change)
    {
        foreach (var ext in new[] { "", "-journal", "-wal", "-shm" }) CheckFile(file + ext);
        Require(File.Exists(file), "数据库不存在 " + Path.GetFileName(file));
        var lib = NativeLibrary.Load(OperatingSystem.IsWindows() ? Path.Combine(Environment.SystemDirectory, "winsqlite3.dll") : "libsqlite3.so.0");
        T Fn<T>(string name) where T : Delegate => Marshal.GetDelegateForFunctionPointer<T>(NativeLibrary.GetExport(lib, "sqlite3_" + name));
        IntPtr db = IntPtr.Zero;
        try
        {
            Require(Fn<Open>("open_v2")(file, out db, change ? 2 : 1, IntPtr.Zero) == 0, "数据库打开失败");
            var exec = Fn<Exec>("exec");
            string Query(string sql)
            {
                string result = "";
                int Capture(IntPtr _, int n, IntPtr values, IntPtr names)
                {
                    result = Marshal.PtrToStringUTF8(Marshal.ReadIntPtr(values)) ?? ""; return 0;
                }
                Require(exec(db, sql, Capture, IntPtr.Zero, IntPtr.Zero) == 0, "数据库操作失败 " + Path.GetFileName(file));
                return result;
            }
            if (spec == null)
            {
                Require(Query("PRAGMA quick_check(1)") == "ok" &&
                    Query("SELECT count(*) FROM sqlite_master WHERE type='table'") != "0", "游戏数据库损坏或为空");
                return 0;
            }
            if (change) Query("BEGIN IMMEDIATE");
            int count = int.Parse(Query("SELECT count(*)" + spec));
            if (change)
            {
                Query("DELETE" + spec);
                Require(Query("SELECT count(*)" + spec) == "0" && Query("PRAGMA quick_check") == "ok", "数据库清理核验失败");
                Query("COMMIT");
            }
            return count;
        }
        finally
        {
            if (db != IntPtr.Zero) Fn<Close>("close")(db);
            NativeLibrary.Free(lib);
        }
    }
}
