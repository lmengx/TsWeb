using Microsoft.Data.Sqlite;
using Newtonsoft.Json;

namespace TsWebRewardChest;

internal sealed record Loot(int id, int stack, int prefix, int? slot = null)
{
    public const int MaxSlots = 200;

    public static bool ValidSlots(Loot[] items, int capacity) =>
        items.All(i => i?.slot is >= 0 and < MaxSlots && i.slot < capacity)
        && items.Select(i => i.slot).Distinct().Count() == items.Length;

    // v1.0 stored a dense list. Reserve exact matches before matching edited stacks
    // so an earlier duplicate cannot take the only correct slot of a later one.
    public static Loot[] RestoreSlots(Loot[] stored, Loot[] source)
    {
        var result = stored.ToArray();
        var free = new SortedSet<int>(Enumerable.Range(0, MaxSlots));
        void Match(Func<Loot, Loot, bool> matches)
        {
            for (int i = 0; i < result.Length; i++)
            {
                var item = result[i];
                if (item.slot != null) continue;
                var match = source.FirstOrDefault(s => s.slot is int n && free.Contains(n) && matches(item, s));
                if (match?.slot is not int slot) continue;
                result[i] = item with { slot = slot };
                free.Remove(slot);
            }
        }
        Match((a, b) => a.id == b.id && a.stack == b.stack && a.prefix == b.prefix);
        Match((a, b) => a.id == b.id);
        for (int i = 0; i < result.Length; i++)
        {
            if (result[i].slot != null) continue;
            result[i] = result[i] with { slot = free.Min };
            free.Remove(free.Min);
        }
        return result.OrderBy(i => i.slot).ToArray();
    }
}
internal sealed record Reward(int X, int Y, string Id, Loot[] Items, int Claims = 0);

// All access is serialized by the plugin. A new registration gets a fresh identity,
// while an edit keeps its identity and its claims.
internal sealed class Store : IDisposable
{
    private readonly SqliteConnection db;
    public Store(string path)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        db = new(new SqliteConnectionStringBuilder {
            DataSource = path, Pooling = false, ForeignKeys = true, DefaultTimeout = 2
        }.ToString());
        try
        {
            db.Open();
            using var cmd = db.CreateCommand();
            cmd.CommandText = """
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS rewards (
                    world INTEGER, x INTEGER, y INTEGER, id TEXT UNIQUE NOT NULL, items TEXT NOT NULL,
                    PRIMARY KEY(world,x,y));
                CREATE TABLE IF NOT EXISTS claims (
                    reward TEXT REFERENCES rewards(id) ON DELETE CASCADE, account INTEGER,
                    PRIMARY KEY(reward,account));
                """;
            cmd.ExecuteNonQuery();
        }
        catch { db.Dispose(); throw; }
    }

    public Dictionary<(int, int), Reward> Load(int world)
    {
        using var cmd = db.CreateCommand();
        cmd.CommandText = """
            SELECT x,y,id,items,(SELECT count(*) FROM claims WHERE reward=rewards.id)
            FROM rewards WHERE world=$world
            """;
        cmd.Parameters.AddWithValue("$world", world);
        using var reader = cmd.ExecuteReader();
        var result = new Dictionary<(int, int), Reward>();
        while (reader.Read())
        {
            var items = JsonConvert.DeserializeObject<Loot[]>(reader.GetString(3));
            if (items is not { Length: > 0 and <= 40 } || items.Any(i => i == null)
                || (items.Any(i => i.slot != null) && !Loot.ValidSlots(items, Loot.MaxSlots)))
                throw new InvalidDataException("奖励内容损坏");
            var reward = new Reward(reader.GetInt32(0), reader.GetInt32(1), reader.GetString(2), items, reader.GetInt32(4));
            result.Add((reward.X, reward.Y), reward);
        }
        return result;
    }

    public void Save(int world, IEnumerable<Reward> rewards, bool edit = false)
    {
        using var tx = db.BeginTransaction();
        using var cmd = db.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = edit
            ? "UPDATE rewards SET items=$items WHERE world=$world AND x=$x AND y=$y AND id=$id"
            : "INSERT INTO rewards(world,x,y,id,items) VALUES($world,$x,$y,$id,$items)";
        cmd.Parameters.AddWithValue("$world", world);
        var x = cmd.Parameters.Add("$x", SqliteType.Integer);
        var y = cmd.Parameters.Add("$y", SqliteType.Integer);
        var id = cmd.Parameters.Add("$id", SqliteType.Text);
        var items = cmd.Parameters.Add("$items", SqliteType.Text);
        foreach (var r in rewards)
        {
            x.Value = r.X;
            y.Value = r.Y;
            id.Value = r.Id;
            items.Value = JsonConvert.SerializeObject(r.Items);
            if (cmd.ExecuteNonQuery() != 1) throw new InvalidOperationException("登记已变化，请刷新");
        }
        tx.Commit();
    }

    public void Remove(int world, string? id)
    {
        using var cmd = db.CreateCommand();
        cmd.CommandText = "DELETE FROM rewards WHERE world=$world AND ($id IS NULL OR id=$id)";
        cmd.Parameters.AddWithValue("$world", world);
        cmd.Parameters.AddWithValue("$id", (object?)id ?? DBNull.Value);
        cmd.ExecuteNonQuery();
    }

    public bool Claim(string id, int account, bool undo = false)
    {
        using var cmd = db.CreateCommand();
        cmd.CommandText = undo
            ? "DELETE FROM claims WHERE reward=$id AND account=$account"
            : "INSERT INTO claims(reward, account) VALUES ($id,$account) ON CONFLICT DO NOTHING";
        cmd.Parameters.AddWithValue("$id", id);
        cmd.Parameters.AddWithValue("$account", account);
        return cmd.ExecuteNonQuery() == 1;
    }

    public void Dispose() => db.Dispose();
}
