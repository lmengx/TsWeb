using Microsoft.Data.Sqlite;
using System.Text.Json;
using TShockData;
using static TShockData.ItemAudit;

// Run on an immutable old snapshot. The output is in memory. IDs are copied
// only to compare evidence back to the source, never to choose a finding.
if (args.Length < 2) throw new ArgumentException("Replay <snapshot.sqlite> <world> [endMs]");
int world = int.Parse(args[1]);
string source = new SqliteConnectionStringBuilder { DataSource = args[0], Mode = SqliteOpenMode.ReadOnly, Pooling = false }.ToString();
using var input = new SqliteConnection(source);
input.Open();
using var select = input.CreateCommand();
select.CommandText = "SELECT MAX(Ms) FROM Events WHERE World=$world";
select.Parameters.AddWithValue("$world", world);
long end = args.Length > 2 ? long.Parse(args[2]) : Convert.ToInt64(select.ExecuteScalar());
var legacy = ItemReview.Build(source, world, end, default);
string dest = $"Data Source={Guid.NewGuid():N};Mode=Memory;Cache=Shared;Pooling=False";
using var output = new SqliteConnection(dest);
output.Open();
using var insert = output.CreateCommand();
insert.CommandText = "CREATE TABLE Events(Id INTEGER PRIMARY KEY,World INTEGER,Name TEXT,Session TEXT,Ms INTEGER,Tick INTEGER,Seq INTEGER,Data TEXT)";
insert.ExecuteNonQuery();
insert.CommandText = "INSERT INTO Events VALUES ($id,$world,$name,$session,$ms,$tick,$seq,$fact)";
foreach (var p in new[] { "$id", "$world", "$name", "$session", "$ms", "$tick", "$seq", "$fact" }) insert.Parameters.AddWithValue(p, 0);
var kept = new Dictionary<long, string>();
void Save(Entry x)
{
    kept.Add(x.EventId, x.Fact.Finding!);
    int i = 0;
    foreach (var v in new object[] { x.EventId, world, x.Session.Name, x.Session.Id, x.Time, x.Tick, x.Seq, JsonSerializer.Serialize(x.Fact, Json) })
        insert.Parameters[i++].Value = v;
    insert.ExecuteNonQuery();
}
int gaps = 0, clipped = 0;
var checks = new SortedDictionary<string, int>();
var failures = new List<long>();
void Expect(Entry e, string key, string? expected)
{
    checks[key] = checks.GetValueOrDefault(key) + 1;
    if (kept.GetValueOrDefault(e.EventId) != expected) failures.Add(e.EventId);
}
static int Added(Fact f) => f.After.Count - (f.Before.Type == f.After.Type && f.Before.Prefix == f.After.Prefix ? f.Before.Count : 0);
static int Removed(Fact f) => f.Before.Count - (f.Before.Type == f.After.Type && f.Before.Prefix == f.After.Prefix ? f.After.Count : 0);
// Independent checks on the *raw* neighborhood. An isolated increase is
// not a positive control if its full recipe or a priced purchase is visible.
using var catalogStream = typeof(ItemAuditWindow).Assembly.GetManifestResourceStream("AntiCheat.review-catalog.json")!;
using var catalog = JsonDocument.Parse(catalogStream);
var recipes = catalog.RootElement.GetProperty("recipes").EnumerateArray().ToLookup(x => x.GetProperty("item").GetInt32());
static long Copper(ItemAudit.Stack item) => item.Count * (item.Type switch { 71 => 1L, 72 => 100L, 73 => 10000L, 74 => 1000000L, _ => 0 });
string? Alternative(List<Entry> events, Entry gain)
{
    var f = gain.Fact;
    var count = Added(f);
    var near = events.Where(e => e.Time >= gain.Time - 8000 && e.Time <= gain.Time + 250 &&
        e.Fact.Kind is "slot" or "craft_material" && e.Fact.Result != "unverified").ToList();
    if (f.Npc > 0 && catalog.RootElement.GetProperty("shops").TryGetProperty(f.Npc.ToString(), out var shop) &&
        shop.TryGetProperty(f.After.Type.ToString(), out var price))
    {
        long paid = near.Where(e => e.Fact.Npc == f.Npc && e.Time >= gain.Time - 5000 && e.Tick <= gain.Tick)
            .Sum(e => Copper(e.Fact.Before) - Copper(e.Fact.After));
        if (paid > 0 && paid % count == 0 && paid / count >= price.GetInt32()/2 && paid / count <= price.GetInt32()*1.5)
            return "pricedPurchase";
    }
    var consumed = near.Where(e => Removed(e.Fact) > 0).ToLookup(e => e.Fact.Before.Type);
    foreach (var recipe in recipes[f.After.Type])
    {
        int size = recipe.GetProperty("count").GetInt32();
        if (count % size != 0) continue;
        bool recent = false, complete = true;
        foreach (var list in recipe.GetProperty("needs").EnumerateArray())
        {
            var need = list.EnumerateArray().Select(v => v.GetInt32()).ToArray();
            var losses = need.Skip(1).SelectMany(t => consumed[t]).ToArray();
            recent |= losses.Any(e => e.Time >= gain.Time - 1500);
            if (losses.Sum(e => Removed(e.Fact)) < count / size * need[0]) { complete = false; break; }
        }
        if (recent && complete) return "recipeInputs";
    }
    return null;
}
void Replay(List<Entry> events)
{
    var window = new ItemAuditWindow(Save, () => clipped++);
    foreach (var tick in events.GroupBy(x => x.Tick))
    {
        var frame = tick.ToList();
        window.Flush(frame, frame[^1].Time);
    }
    window.Finish();
    // Independent local patterns with an unambiguous expected disposition.
    // This deliberately makes no assertion about all other events.
    for (int i = 0; i < events.Count; i++)
    {
        var x = events[i]; var f = x.Fact;
        if (i > 0 && events[i - 1].Seq + 1 != x.Seq) gaps++;
        if (f.Kind == "delivery")
        {
            bool ok = f.Result == "committed" && f.Authorized != null && f.Delivered == f.Authorized && f.Paid == f.Price && (f.Source != "ShopUI" || f.Price != null);
            Expect(x, "receipts", ok ? null : "conflict");
        }
        if (f.Kind != "slot") continue;
        if (f.Result == "unverified") { Expect(x, "mismatch", "mismatch"); continue; }
        if (Added(f) <= 0) continue;
        int type = f.After.Type;
        if (type is 73 or 74 && Added(f) == 2 && f.Result == "verified" && f.Npc == 0)
        {
            int lower = 0, debits = 0;
            for (int j = i - 1; j >= 0 && debits < 2 && x.Time - events[j].Time <= 500; j--)
            {
                var p = events[j].Fact;
                if (Copper(p.Before) == 0 && Copper(p.After) == 0) continue;
                if (p.Result != "verified" || p.Npc != 0 || p.Kind != "slot" || p.Before.Type != type-1 ||
                    (p.After.Type != 0 && p.After.Type != type-1) || Removed(p) <= 0) break;
                debits++;
                lower += Removed(p);
                if (lower == 100) { Expect(x, "exchange", "exchange"); break; }
            }
        }
        bool jump = f.Before.Type == type && f.Before.Prefix == f.After.Prefix && f.Before.Count > 0 &&
            f.After.Count >= 10L * f.Before.Count && f.After.Count % f.Before.Count == 0 && f.Result == "verified" &&
            f.Npc == 0 && (type == 74 || f.After.Count >= 100);
        if (type is >= 71 and <= 73 || !jump && (type == 74 || Added(f) < 999)) continue;
        bool other = false, sourceSeen = false;
        string? adjacent = null;
        foreach (int dir in new[] { -1, 1 }) for (int j = i + dir; j >= 0 && j < events.Count; j += dir)
        {
            var y = events[j]; var p = y.Fact;
            if (y.Time < x.Time - 3000 || y.Time > x.Time + 250) break;
            if (y.Tick == x.Tick && p.Kind == "slot" && p.After.Type == type && Added(p) > 0) other = true;
            if (p.Kind is not ("slot" or "pickup" or "chest") || p.Result == "unverified" ||
                Removed(p) <= 0 || p.Before.Type != type || p.Before.Prefix != f.After.Prefix) continue;
            sourceSeen = true;
            if (Math.Abs(y.Seq - x.Seq) == 1 && Math.Abs(y.Time - x.Time) <= 250 && Removed(p) == Added(f) &&
                (p.Kind != "slot" || p.Slot != f.Slot)) adjacent = p.Kind;
        }
        if (other) continue;
        if (adjacent != null) Expect(x, adjacent, null);
        else if (!sourceSeen && Alternative(events, x) is string evidence) Expect(x, evidence, null);
        else if (!sourceSeen) Expect(x, jump ? "jump" : "isolatedGain", jump ? "jump" : f.Npc > 0 ? "npc" : "gain");
    }
}
select.CommandText = "SELECT Id,Name,Session,Ms,Tick,Seq,Data FROM Events WHERE World=$world AND Ms BETWEEN $start AND $end ORDER BY Session,Seq,Id";
select.Parameters.AddWithValue("$start", end - 72 * 3600000L);
select.Parameters.AddWithValue("$end", end);
using (var rows = select.ExecuteReader())
{
    var batch = new List<Entry>();
    Session? session = null;
    while (rows.Read())
    {
        if (session?.Id != rows.GetString(2))
        {
            if (batch.Count > 0) Replay(batch);
            batch.Clear();
            session = new(world, 0, rows.GetString(1), rows.GetString(2));
        }
        var fact = JsonSerializer.Deserialize<Fact>(rows.GetString(6), Json);
        if (fact.Finding != null) throw new ArgumentException("Use a legacy snapshot, not previously filtered output");
        batch.Add(new(session, rows.GetInt64(3), rows.GetInt64(4), rows.GetInt64(5),
            fact with { Trigger = null, Amount = null }, rows.GetInt64(0)));
    }
    if (batch.Count > 0) Replay(batch);
}
var compact = ItemReview.Build(dest, world, end, default);
bool equal = JsonSerializer.Serialize(legacy.cases, Json) == JsonSerializer.Serialize(compact.cases, Json);
Console.WriteLine(JsonSerializer.Serialize(new
{
    input = legacy.scanned,
    retained = kept.Count,
    groups = compact.cases.Count,
    gaps,
    clipped,
    equal,
    checks,
    failures,
    legacy.omitted
}, Json));
if (!equal || clipped > 0 || failures.Count > 0 || legacy.omitted > 0 || legacy.scanned == 0) Environment.ExitCode = 1;

// Only the real game entrypoints require Terraria or TShock.
namespace Terraria { public static class Main { public static int worldID => 0; } }
namespace TShockAPI { public static class TShock { public static string SavePath => throw new NotSupportedException(); public static class Log { public static void ConsoleError(string msg) => Console.Error.WriteLine(msg); } } }
namespace Rests { public class RestRequestArgs { public Dictionary<string, string> Parameters = new(); } }
