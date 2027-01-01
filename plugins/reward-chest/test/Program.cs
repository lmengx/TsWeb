using TsWebRewardChest;
using Microsoft.Data.Sqlite;

static void Check(bool ok)
{
    if (!ok) throw new Exception("奖励箱存储测试失败");
}

var legacy = Newtonsoft.Json.JsonConvert.DeserializeObject<Loot[]>(
    """[{"id":3,"stack":5,"prefix":0},{"id":3,"stack":2,"prefix":0},{"id":5,"stack":1,"prefix":2}]""")!;
Check(legacy.All(i => i.slot == null));
var inferred = Loot.RestoreSlots(legacy, [new(3, 2, 0, 9), new(3, 12, 0, 39)]);
Check(inferred.SequenceEqual([new(5, 1, 2, 0), new(3, 2, 0, 9), new(3, 5, 0, 39)]));
Check(Loot.RestoreSlots(legacy, []).Select(i => i.slot).SequenceEqual([0, 1, 2]));
Check(Loot.ValidSlots(inferred, 40) && !Loot.ValidSlots(inferred, 39));
Check(!Loot.ValidSlots([inferred[0], inferred[0]], 40) && !Loot.ValidSlots(legacy, 40));

var path = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N") + ".sqlite");
try
{
    var box = new Reward(23, 46, "original", [new Loot(3, 20, 0)]);
    using (var store = new Store(path))
    {
        store.Save(1, [box]);
        store.Save(2, [box with { Id = "other" }]);
        Check(store.Claim("original", 1) && !store.Claim("original", 1));
        Check(store.Claim("original", 2) && store.Claim("other", 1));
        store.Save(1, [box with { Items = inferred }], true);
    }
    using (var store = new Store(path))
    {
        var restored = store.Load(1)[(23, 46)];
        Check(restored.Claims == 2 && restored.Items.SequenceEqual(inferred) && !store.Claim("original", 1));
        try { store.Save(1, [box with { Id = "new", X = 15 }, box]); }
        catch (SqliteException e) when (e.SqliteErrorCode == 19) { }
        Check(store.Load(1).Count == 1);
        store.Remove(1, "original");
        store.Save(1, [box]);
        Check(store.Load(1)[(23, 46)].Claims == 0 && store.Claim("original", 1));
        store.Remove(1, null);
        Check(store.Load(1).Count == 0 && store.Load(2)[(23, 46)].Claims == 1);
    }
    Console.WriteLine("奖励箱存储测试通过");
}
finally { File.Delete(path); }
