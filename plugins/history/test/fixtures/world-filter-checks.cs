using TsWebHistory;
static class WorldFilterChecks {
 static void Check(bool value) { if (!value) throw new Exception("World source filter regression"); }
 static Edit Row(string source, string account, long time) {
  var before = new Cell(10, 20, new(StringComparer.Ordinal) { ["active"]="0", ["type"]="0" });
  var after = new Cell(10, 20, new(StringComparer.Ordinal) { ["active"]="1", ["type"]="0" });
  return new(0,"world",time,account,account,source,17,new(){new(before,after)});
 }
 static void Main(string[] args) {
  using var store = new HistoryStore(args[0]);
  var guest = store.Save(Row("player","guest:a",1));
  store.Save(Row("world","",2)); store.Save(Row("world","",3));
  var all = new Filter("world","",0,100);
  var filtered = all with { IgnoreWorld = true };
  Check(!filtered.Matches(Row("world","",2)) && filtered.Matches(guest));
  Check(store.Query(filtered,3,1).Single().Id == guest.Id);
  Check(store.MapIndex(filtered,3).Single().Id == guest.Id);
  Check(store.MapIndex(all,3).Count == 3);
  Console.WriteLine("World source checks passed");
 }
}
