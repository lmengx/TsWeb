using Microsoft.Data.Sqlite;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace TsWebHistory;

public sealed partial class HistoryStore
{
    private readonly string chestPath;
    public static string MapFile(string path) => Path.ChangeExtension(path, null) + "-map.sqlite";
    public static string ChestFile(string path) => Path.ChangeExtension(path, null) + "-chest.sqlite";
    private int chestLimit = 128;
    public int ChestLimit => Volatile.Read(ref chestLimit);
    private long chestDeleted;
    public long ChestDeleted => Interlocked.Read(ref chestDeleted);
    public int ChestDays { get; private set; } = 30;
    private const string BothTasks = "(SELECT * FROM main.tasks UNION ALL SELECT * FROM chest.tasks)";
    private const string Both = "(SELECT * FROM main.events UNION ALL SELECT * FROM chest.events)";
    private const string Columns = "e.id,e.payload,e.world,e.time,e.account,e.player,e.source,e.packet,e.domain,e.originals";
    private static string Schema(bool box) => box ? "chest" : "main";

    public HistoryStore(string path, Action<long>? progress = null)
    {
        path = Path.GetFullPath(path);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        databasePath = MapFile(path);
        chestPath = ChestFile(path);
        connectionString = new SqliteConnectionStringBuilder { DataSource = new Uri(databasePath).AbsoluteUri, Mode = SqliteOpenMode.ReadWrite, Pooling = false }.ToString();
        // Both files are created and versioned by one SQLite transaction. Never
        // silently fall back to an old snapshot when one side has gone missing.
        using var lease = new FileStream(path + ".split", FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
        var committed = lease.Length != 0;
        var existing = File.Exists(databasePath) && File.Exists(chestPath);
        if (committed && !existing) throw new InvalidDataException("History 分库文件缺失，请从同一份备份恢复两个库");
        if (!existing && (File.Exists(databasePath) && new FileInfo(databasePath).Length != 0 || File.Exists(chestPath) && new FileInfo(chestPath).Length != 0))
            throw new InvalidDataException("History 分库仅有一侧存在，请检查备份");
        using var db = Open(true);
        using var sql = db.CreateCommand();
        foreach (var name in new[] { "main", "chest" })
        {
            sql.CommandText = $"PRAGMA {name}.journal_mode=DELETE";
            if (!Equals(sql.ExecuteScalar(), "delete")) throw new InvalidDataException("无法启用跨库回滚日志");
        }
        var map = Scalar(sql, "SELECT COUNT(*) FROM main.sqlite_master WHERE type='table' AND name='identity_v1'");
        var box = Scalar(sql, "SELECT COUNT(*) FROM chest.sqlite_master WHERE type='table' AND name='identity_v1'");
        if (map != box || committed && map == 0) throw new InvalidDataException("History 数据库配对不完整，已停止初始化");
        if (map == 0)
        {
            if (Scalar(sql, "SELECT (SELECT COUNT(*) FROM main.sqlite_master)+(SELECT COUNT(*) FROM chest.sqlite_master)") != 0)
                throw new InvalidDataException("目标库已有未知数据，拒绝覆盖");
            var migrate = File.Exists(path) && new FileInfo(path).Length > 0;
            if (migrate)
            {
                sql.CommandText = "ATTACH DATABASE $legacy AS legacy";
                sql.Parameters.AddWithValue("$legacy", new Uri(path).AbsoluteUri + "?mode=ro");
                sql.ExecuteNonQuery(); sql.Parameters.Clear();
                if (Scalar(sql, "SELECT COUNT(*) FROM legacy.sqlite_master WHERE name='events'") != 1)
                    throw new InvalidDataException("旧库缺少 events 表，已保留原文件");
                var root = Path.GetPathRoot(path);
                if (root != null && DriveInfo.GetDrives().FirstOrDefault(d => d.Name.Equals(root,StringComparison.OrdinalIgnoreCase)) is { IsReady:true } volume &&
                    volume.AvailableFreeSpace < 16 * 1048576L)
                    throw new IOException("可用空间不足 16 MiB，已停止旧库迁移");
                sql.CommandText = "PRAGMA legacy.quick_check";
                if (!Equals(sql.ExecuteScalar(), "ok")) throw new InvalidDataException("旧库完整性检查失败");
            }
            Exec(sql, "PRAGMA main.auto_vacuum=INCREMENTAL; PRAGMA chest.auto_vacuum=INCREMENTAL;");
            using var tx = new StoreTransaction(db);
            sql.Transaction = tx.Transaction;
            var id = Guid.NewGuid().ToString("N");
            foreach (var name in new[] { "main", "chest" })
                Exec(sql, $"""
                    CREATE TABLE {name}.identity_v1(id TEXT PRIMARY KEY);
                    INSERT INTO {name}.identity_v1 VALUES('{id}');
                    CREATE TABLE {name}.events(id INTEGER PRIMARY KEY AUTOINCREMENT, world TEXT NOT NULL,time INTEGER NOT NULL,account TEXT NOT NULL,player TEXT NOT NULL,source TEXT NOT NULL,packet INTEGER NOT NULL,x INTEGER,y INTEGER,r INTEGER,b INTEGER,payload BLOB NOT NULL,domain TEXT NOT NULL,action TEXT NOT NULL,n INTEGER NOT NULL,originals TEXT NOT NULL);
                    CREATE INDEX {name}.events_player ON events(world,account,time,id);
                    CREATE INDEX {name}.events_time ON events(world,time,id);
                    CREATE INDEX {name}.events_retention ON events(time,id);
                    CREATE INDEX {name}.events_undo_refs ON events(time,id) WHERE originals<>'[]';
                    CREATE TABLE {name}.tasks(id TEXT PRIMARY KEY,world TEXT,owner TEXT,state TEXT,payload TEXT,updated INTEGER);
                    CREATE TABLE {name}.traffic(day INTEGER PRIMARY KEY,bytes INTEGER NOT NULL);
                    CREATE TABLE {name}.settings(key TEXT PRIMARY KEY,value INTEGER NOT NULL);
                    INSERT INTO {name}.settings VALUES('retentionDays',{(name == "main" ? 7 : 30)}),('maxDatabaseSizeMB',{(name == "main" ? 384 : 128)});
                    """);
            Exec(sql, """
                CREATE TABLE main.cells(event INTEGER NOT NULL,x INTEGER,y INTEGER,beforeTile INTEGER,afterTile INTEGER,beforeStyle INTEGER,afterStyle INTEGER,beforeWall INTEGER,afterWall INTEGER,structural INTEGER,PRIMARY KEY(event,x,y)) WITHOUT ROWID;
                CREATE INDEX main.cells_xy ON cells(x,y,event);
                CREATE INDEX main.cells_before ON cells(beforeTile,event);
                CREATE INDEX main.cells_after ON cells(afterTile,event);
                CREATE TABLE chest.chest_heads(world TEXT,x INTEGER,y INTEGER,payload BLOB,PRIMARY KEY(world,x,y));
                CREATE TABLE chest.chest_items(event INTEGER,item INTEGER,side TEXT,PRIMARY KEY(event,item,side));
                CREATE INDEX chest.chest_items_lookup ON chest_items(item,side,event);
                CREATE TABLE chest.chest_coords(event INTEGER,x INTEGER,y INTEGER,container TEXT,width INTEGER NOT NULL,blocked INTEGER DEFAULT 0,PRIMARY KEY(event,x,y)) WITHOUT ROWID;
                CREATE INDEX chest.chest_coords_xy ON chest_coords(x,y,event);
                CREATE TABLE chest.chest_reversed(original INTEGER,x INTEGER,y INTEGER,task TEXT NOT NULL,PRIMARY KEY(original,x,y));
                CREATE TABLE chest.chest_field_reversed(original INTEGER,x INTEGER,y INTEGER,field TEXT,task TEXT NOT NULL,PRIMARY KEY(original,x,y,field));
                """);
            if (migrate) Import(db, sql, tx.Transaction, progress);
            tx.Commit(); sql.Transaction = null;
        }
        sql.CommandText = "SELECT a.id FROM main.identity_v1 a JOIN chest.identity_v1 b ON a.id=b.id";
        var pair = sql.ExecuteScalar() as string ?? throw new InvalidDataException("History 地图与箱子数据库来自不同实例");
        var identity = System.Text.Encoding.ASCII.GetBytes(pair);
        if (committed)
        {
            var marker = new byte[identity.Length];
            lease.ReadExactly(marker);
            if (!identity.SequenceEqual(marker)) throw new InvalidDataException("History 分库标记不匹配");
        }
        else { lease.Write(identity); lease.Flush(true); }
        maxDatabaseSizeMB = (int)Scalar(sql, "SELECT value FROM main.settings WHERE key='maxDatabaseSizeMB'");
        chestLimit = (int)Scalar(sql, "SELECT value FROM chest.settings WHERE key='maxDatabaseSizeMB'");
        ChestDays = (int)Scalar(sql, "SELECT value FROM chest.settings WHERE key='retentionDays'");
        Exec(sql, "UPDATE main.tasks SET state='needs-review' WHERE state IN ('queued','running','prepared'); UPDATE chest.tasks SET state='needs-review' WHERE state IN ('queued','running','prepared')");
    }

    internal static string BufferPath(string path) => Path.Combine(path + ".upgrade", "history.sqlite");

    internal static IEnumerable<ChestHead> LegacyHeads(string path)
    {
        using var db = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource=path, Mode=SqliteOpenMode.ReadOnly, Pooling=false }.ToString());
        db.Open();
        using var sql = db.CreateCommand();
        if (Scalar(sql, "SELECT COUNT(*) FROM sqlite_master WHERE name='chest_heads'") == 0) yield break;
        sql.CommandText = "SELECT world,x,y,payload FROM chest_heads";
        using var rows = sql.ExecuteReader();
        while (rows.Read())
        {
            var cell = JsonConvert.DeserializeObject<Cell>(rows.GetString(3)) ?? throw new InvalidDataException("旧箱子基线为空");
            if (cell.X != rows.GetInt32(1) || cell.Y != rows.GetInt32(2)) throw new InvalidDataException("旧箱子基线坐标不符");
            yield return new(rows.GetString(0), new(cell.X, cell.Y, new(cell.Fields, StringComparer.Ordinal)));
        }
    }

    // Only capture writes are allowed during upgrade. Their binary payloads
    // contain no event ID. Remap all indexes and consume the buffer atomically
    // so even a crash after committing the import cannot duplicate new edits.
    internal long MergeBuffer(HistoryStore buffer)
    {
        using var db = Open();
        using var sql = db.CreateCommand();
        foreach (var (schema, file) in new[] { ("bm", buffer.databasePath), ("bc", buffer.chestPath) })
        {
            sql.CommandText = $"ATTACH DATABASE $file AS {schema}";
            sql.Parameters.AddWithValue("$file", new Uri(file).AbsoluteUri + "?mode=rw");
            sql.ExecuteNonQuery();
            Exec(sql, $"PRAGMA {schema}.synchronous=FULL");
        }
        using var tx = new StoreTransaction(db);
        sql.Transaction = tx.Transaction;
        var count = Scalar(sql,"SELECT (SELECT count(*) FROM bm.events)+(SELECT count(*) FROM bc.events)");
        if (count == 0 && Scalar(sql,"SELECT count(*) FROM bc.chest_heads") == 0) { tx.Commit(); return 0; }
        var offset = Scalar(sql, HighWater);
        foreach (var (src,dst) in new[] { ("bm","main"), ("bc","chest") })
        {
            if (Scalar(sql,$"SELECT count(*) FROM {src}.events WHERE originals<>'[]'") != 0)
                throw new InvalidDataException("迁移暂存库出现回档引用，已保留暂存记录");
            // The previous budget may be too small for a large pending batch.
            Scalar(sql, $"PRAGMA {dst}.max_page_count=2147483646");
            Exec(sql, $"""
                INSERT INTO {dst}.events SELECT id+{offset},world,time,account,player,source,packet,x,y,r,b,payload,domain,action,n,originals FROM {src}.events;
                INSERT INTO {dst}.traffic SELECT day,bytes FROM {src}.traffic WHERE true ON CONFLICT(day) DO UPDATE SET bytes=bytes+excluded.bytes;
                DELETE FROM {src}.traffic;
                DELETE FROM {src}.events;
                """);
        }
        Exec(sql, $"""
            INSERT INTO main.cells SELECT event+{offset},x,y,beforeTile,afterTile,beforeStyle,afterStyle,beforeWall,afterWall,structural FROM bm.cells;
            INSERT INTO chest.chest_coords SELECT event+{offset},x,y,container,width,blocked FROM bc.chest_coords;
            INSERT INTO chest.chest_items SELECT event+{offset},item,side FROM bc.chest_items;
            INSERT OR REPLACE INTO chest.chest_heads SELECT * FROM bc.chest_heads;
            DELETE FROM bm.cells;
            DELETE FROM bc.chest_coords;
            DELETE FROM bc.chest_items;
            DELETE FROM bc.chest_heads;
            """);
        foreach (var dst in new[] { "main", "chest" })
        {
            var minimum = (long)Math.Ceiling(Scalar(sql,$"PRAGMA {dst}.page_count") * Scalar(sql,$"PRAGMA {dst}.page_size") / (1048576d * 0.75));
            Exec(sql,$"UPDATE {dst}.settings SET value=MAX(value,{minimum}) WHERE key='maxDatabaseSizeMB'");
        }
        var mapMB = (int)Scalar(sql,"SELECT value FROM main.settings WHERE key='maxDatabaseSizeMB'");
        var boxMB = (int)Scalar(sql,"SELECT value FROM chest.settings WHERE key='maxDatabaseSizeMB'");
        tx.Commit();
        maxDatabaseSizeMB = mapMB; chestLimit = boxMB;
        return count;
    }

    private static long Scalar(SqliteCommand sql, string query)
    {
        sql.Parameters.Clear(); sql.CommandText = query; return Convert.ToInt64(sql.ExecuteScalar());
    }
    private static void Exec(SqliteCommand sql, string query)
    {
        sql.Parameters.Clear(); sql.CommandText = query; sql.ExecuteNonQuery();
    }

    // The original database stays intact, including committed WAL pages.
    // Stream the journal in ID order. Never replay old edits against today's
    // baseline or re-apply their reversal side effects during import.
    private static void Import(SqliteConnection db, SqliteCommand sql, SqliteTransaction tx, Action<long>? progress)
    {
        bool Has(string name) => Scalar(sql, $"SELECT COUNT(*) FROM legacy.sqlite_master WHERE type='table' AND name='{name}'") != 0;
        long total = 0;
        using var scan = db.CreateCommand(); scan.Transaction = tx;
        scan.CommandText = "SELECT id,payload,world,time,account,player,source,packet FROM legacy.events ORDER BY id";
        using (var rows = scan.ExecuteReader())
        {
            while (rows.Read())
            {
                var id = rows.GetInt64(0);
                var edit = JsonConvert.DeserializeObject<Edit>(rows.GetString(1)) ?? throw new InvalidDataException($"旧记录 {id} 无内容");
                if (edit.Domain is not ("map" or "chest") || edit.Changes.Count == 0 || edit.World != rows.GetString(2) ||
                    edit.Time != rows.GetInt64(3) || edit.Account != rows.GetString(4) || edit.Player != rows.GetString(5) ||
                    edit.Source != rows.GetString(6) || edit.Packet != rows.GetInt32(7)) throw new InvalidDataException($"旧记录 {id} 元数据不匹配");
                edit = edit with { Id = id };
                var data = HistoryCodec.Encode(edit);
                Save(sql, edit, data, id, importing: true);
                var budget = long.MaxValue;
                sql.Parameters.Clear(); sql.Parameters.AddWithValue("$id", id);
                sql.CommandText = $"SELECT {Columns} FROM {Schema(edit.Domain == "chest")}.events e WHERE id=$id";
                using var inserted = sql.ExecuteReader();
                if (!inserted.Read()) throw new InvalidDataException($"未写入事件 {id}");
                var restored = DecodeRow(inserted, ref budget);
                if (edit.Originals.Length != restored.Originals.Length || !edit.Originals.SequenceEqual(restored.Originals) ||
                    edit.Operation != restored.Operation || edit.Kind != restored.Kind || edit.Domain != restored.Domain ||
                    !JToken.DeepEquals(JToken.FromObject(edit.OriginalFields), JToken.FromObject(restored.OriginalFields)) ||
                    edit.Changes.Count != restored.Changes.Count || !edit.Changes.Zip(restored.Changes).All(p =>
                    p.First.Before.Key == p.Second.Before.Key && p.First.Before.Fields.Count == p.Second.Before.Fields.Count && p.First.After.Fields.Count == p.Second.After.Fields.Count &&
                    p.First.Before.Fields.All(f => p.Second.Before.Fields.Contains(f)) && p.First.After.Fields.All(f => p.Second.After.Fields.Contains(f))))
                    throw new InvalidDataException($"旧记录 {id} 迁移校验失败");
                total++;
                if (total % 128 == 0) progress?.Invoke(total);
            }
        }
        progress?.Invoke(total);
        if (total != Scalar(sql, "SELECT (SELECT COUNT(*) FROM main.events)+(SELECT COUNT(*) FROM chest.events)"))
            throw new InvalidDataException("History 迁移条数不一致");
        if (Has("sqlite_sequence"))
            Exec(sql, """
                INSERT INTO main.sqlite_sequence(name,seq) SELECT 'events',0 WHERE NOT EXISTS(SELECT 1 FROM main.sqlite_sequence WHERE name='events');
                UPDATE main.sqlite_sequence SET seq=MAX(seq,COALESCE((SELECT seq FROM legacy.sqlite_sequence WHERE name='events'),0)) WHERE name='events';
                """);
        if (Has("tasks")) Exec(sql, "INSERT INTO main.tasks SELECT id,world,owner,state,payload,updated FROM legacy.tasks");
        if (Has("chest_heads"))
        {
            scan.CommandText = "SELECT world,x,y,payload FROM legacy.chest_heads";
            using var heads = scan.ExecuteReader();
            while (heads.Read())
            {
                var cell = JsonConvert.DeserializeObject<Cell>(heads.GetString(3)) ?? throw new InvalidDataException("旧箱子基线为空");
                var data = HistoryCodec.EncodeHead(cell);
                var restored = HistoryCodec.DecodeHead(cell.X, cell.Y, data);
                if (cell.X != heads.GetInt32(1) || cell.Y != heads.GetInt32(2) || cell.Fields.Count != restored.Fields.Count || restored.Fields.Any(f => !cell.Fields.Contains(f)))
                    throw new InvalidDataException("箱子基线迁移校验失败");
                sql.CommandText = "INSERT INTO chest.chest_heads VALUES($w,$x,$y,$p)";
                sql.Parameters.Clear(); sql.Parameters.AddWithValue("$w", heads.GetString(0));
                sql.Parameters.AddWithValue("$x", cell.X); sql.Parameters.AddWithValue("$y", cell.Y); sql.Parameters.AddWithValue("$p", data);
                sql.ExecuteNonQuery();
            }
        }
        if (Has("chest_field_reversed")) Exec(sql, "INSERT INTO chest.chest_field_reversed SELECT original,x,y,field,task FROM legacy.chest_field_reversed");
        if (Has("chest_reversed"))
        {
            var coords = Scalar(sql, "SELECT COUNT(*) FROM pragma_table_info('chest_reversed','legacy') WHERE name IN ('x','y')") == 2;
            Exec(sql, coords ? "INSERT INTO chest.chest_reversed SELECT original,x,y,task FROM legacy.chest_reversed" :
                "INSERT INTO chest.chest_reversed SELECT r.original,c.x,c.y,r.task FROM legacy.chest_reversed r JOIN legacy.cells c ON c.event=r.original");
            scan.CommandText = $"SELECT {Columns},r.x,r.y,r.task FROM chest.chest_reversed r JOIN chest.events e ON e.id=r.original";
            var markers = new List<(long Id, int X, int Y, string Task, string[] Fields)>();
            using (var rows = scan.ExecuteReader())
            {
                while (rows.Read())
                {
                    long budget = long.MaxValue;
                    var e = DecodeRow(rows, ref budget);
                    int x = rows.GetInt32(10), y = rows.GetInt32(11);
                    markers.Add((e.Id,x,y,rows.GetString(12),e.Changes.Where(c => c.Before.X==x && c.Before.Y==y).SelectMany(c=>c.Fields).Distinct().ToArray()));
                }
            }
            foreach (var m in markers.Where(m=>m.Fields.Length>0))
            {
                sql.Parameters.Clear(); sql.Parameters.AddWithValue("$id", m.Id); sql.Parameters.AddWithValue("$x", m.X); sql.Parameters.AddWithValue("$y", m.Y); sql.Parameters.AddWithValue("$task", m.Task);
                sql.CommandText = "INSERT OR IGNORE INTO chest.chest_field_reversed VALUES($id,$x,$y,$field,$task)";
                var field = sql.Parameters.Add("$field", SqliteType.Text);
                foreach (var key in m.Fields) { field.Value=key; sql.ExecuteNonQuery(); }
                sql.CommandText = "DELETE FROM chest.chest_reversed WHERE original=$id AND x=$x AND y=$y";
                sql.ExecuteNonQuery();
            }
        }
        long days = 10, limit = 1024;
        if (Has("settings"))
        {
            days = Scalar(sql, "SELECT COALESCE((SELECT value FROM legacy.settings WHERE key='retentionDays'),10)");
            limit = Scalar(sql, "SELECT COALESCE((SELECT value FROM legacy.settings WHERE key='maxDatabaseSizeMB'),1024)");
        }
        if (days is < 1 or > 3650 || limit is < 1 or > 1048576) throw new InvalidDataException("旧库容量或天数设置无效");
        long Minimum(string schema) => Math.Max(1,(long)Math.Ceiling(Scalar(sql,$"PRAGMA {schema}.page_count") * Scalar(sql,$"PRAGMA {schema}.page_size") / (1048576d * 0.75)));
        var minMap = Minimum("main"); var minChest = Minimum("chest");
        var allocated = Math.Max(limit,minMap + minChest);
        var mapSize = Math.Clamp(allocated * 3 / 4, minMap, allocated-minChest);
        Exec(sql, $"""
            UPDATE main.settings SET value={days} WHERE key='retentionDays';
            UPDATE chest.settings SET value={days} WHERE key='retentionDays';
            UPDATE main.settings SET value={mapSize} WHERE key='maxDatabaseSizeMB';
            UPDATE chest.settings SET value={allocated-mapSize} WHERE key='maxDatabaseSizeMB';
            """);
        foreach(var s in new[]{"main","chest"})
        {
            sql.CommandText = $"PRAGMA {s}.quick_check";
            if (!Equals(sql.ExecuteScalar(),"ok")) throw new InvalidDataException("History 新库校验失败");
        }
    }

    private SqliteConnection Open(bool setup = false)
    {
        var db = new SqliteConnection(setup ? new SqliteConnectionStringBuilder(connectionString) { Mode = SqliteOpenMode.ReadWriteCreate }.ToString() : connectionString);
        try
        {
            db.Open(); using var sql = db.CreateCommand();
            sql.CommandText = "ATTACH DATABASE $file AS chest";
            sql.Parameters.AddWithValue("$file",setup ? chestPath : new Uri(chestPath).AbsoluteUri + "?mode=rw");
            sql.ExecuteNonQuery();
            foreach(var name in new[]{"main","chest"})
            {
                Exec(sql,$"PRAGMA {name}.synchronous=FULL");
                if (setup) continue;
                var page = Scalar(sql,$"PRAGMA {name}.page_size");
                var limit = name == "main" ? MaxDatabaseSizeMB : ChestLimit;
                Scalar(sql,$"PRAGMA {name}.max_page_count={(long)limit * 1048576 / page}");
            }
            return db;
        }
        catch { db.Dispose(); throw; }
    }

    private static Edit DecodeRow(SqliteDataReader row, ref long budget) =>
        HistoryCodec.Decode((byte[])row[1],row.GetInt64(0),row.GetString(2),row.GetInt64(3),row.GetString(4),row.GetString(5),row.GetString(6),row.GetInt32(7),row.GetString(8),row.GetString(9),ref budget);
}
