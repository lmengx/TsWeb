using Rests;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.DB;
using TsWebOnlineStats;
using static TerrariaApi.Server.ServerApi.Hooks.GameUpdate;

static void Check(bool ok, string reason)
{
    if (!ok) throw new Exception(reason);
    Console.WriteLine("PASS " + reason);
}
static List<Dictionary<string,object>> Rows(object response, string key)
    => (List<Dictionary<string,object>>)((RestObject)response)[key];
static Dictionary<string,object> Current()
{
    var result = (RestObject)OnlineStatsData.GetHourlyOnline(new RestRequestArgs {
        Parameters = { ["date"] = DateTime.Now.ToString("yyyy-MM-dd") }
    });
    return Rows(result,"hours").Single(h => Equals(h["hour_ts"],result["server_hour_ts"]));
}
static long Rank(string user)
{
    var ranking = Rows(OnlineStatsData.GetRankingStats(new RestRequestArgs { Parameters = { ["type"]="online" } }),"ranking");
    return (long)ranking.Single(row => (string)row["name"] == user)["value"];
}

TShock.DB.Open();
TShock.DB.Query("CREATE TABLE hourly_online_snapshot(hour_ts INTEGER PRIMARY KEY, online_names VARCHAR(2048))");
TShock.DB.Query("INSERT INTO hourly_online_snapshot VALUES (2020010112,'Alice Bob'),(2020010113,''),(@0,'Earlier')",
    OnlineStatsData.CurrentHourTs());
TShock.DB.Query("CREATE TABLE player_daily_stat(uid TEXT,date TEXT,daily_min INTEGER,PRIMARY KEY(uid,date))");
TShock.DB.Query("INSERT INTO player_daily_stat VALUES ('Red Fox','2020-01-01',120),('Bob','2020-01-01',80)");
OnlineStatsData.Initialize(new TerrariaPlugin());
var legacy = Rows(OnlineStatsData.GetHourlyOnline(new RestRequestArgs { Parameters = { ["date"]="2020-01-01" } }),"hours");
Check(legacy.Count == 2 && (bool)legacy[0]["legacy"] && (int)legacy[0]["count"] == 2 && (int)legacy[1]["count"] == 0,
    "legacy snapshots and real zero remain distinguishable from gaps");
Check(Rank("Red Fox")==120 && Rank("Bob")==80,"existing ranking unchanged on initialization");
TShock.Players = Enumerable.Range(1,12).Select(i=>new Player(i==1?"Red Fox":"P"+i, i<=9))
    .Append(new Player("offline",true,false)).Append(new Player("pending",false,true,false)).ToArray();
Tick(3599);
var first = Current();
Check((int)first["count"]==12 && ((string[])first["online_players"]).Contains("Red Fox"),"12 active handshakes including 3 guests, spaces preserved");
Check(((string[])first["activity_players"]).Length==10 && ((string[])first["activity_players"]).Contains("Earlier"),"activity includes earlier legacy players and excludes guests");
Check(Rank("Red Fox")==120,"no extra playtime from hourly samples");
Tick(1);
Check(Rank("Red Fox")==121 && Rank("Bob")==80,"one minute for logged in players only");
var all = Rows(OnlineStatsData.GetRanking(new RestRequestArgs { Parameters = { ["mode"]="all" } }),"ranking");
Check(all.Count==10 && (string)all[0]["uid"]=="Red Fox" && (long)all[0]["total_min"]==121,"ranking order, no guest or inactive player");
OnlineStatsData.Dispose();
TShock.Players = [new("Late Player",true)];
OnlineStatsData.Initialize(new TerrariaPlugin());
Tick(1);
var later = Current();
Check((int)later["count"]==12 && (int)later["latest_count"]==1 && ((string[])later["online_players"]).Contains("Red Fox"),
    "restart preserves peak and JSON names");
Check(((string[])later["activity_players"]).Contains("Late Player"),"non-peak player still visible in activity");
Tick(3599);
Check(Rank("Late Player")==1 && Rank("Red Fox")==121,"reload does not double-register minute tick");
OnlineStatsData.Dispose();

Check(Terraria.Main.Listeners == 0, "idle callback removed on unload");
TShock.Players = [];
OnlineStatsData.Initialize(new TerrariaPlugin());
Terraria.Main.Idle();
Check((int)Current()["latest_count"] == 1, "no invented zero before world is loaded");
Terraria.Main.ActiveWorldFileData = new object();
Terraria.Main.Idle();
Check((int)Current()["latest_count"] == 0 && (int)Current()["count"] == 12, "idle server records zero without erasing peak");
TShock.Players = [new("Late Player",true)];
for (var i = 0; i < 7200; i++) Terraria.Main.Idle();
Check(Rank("Late Player") == 1, "idle ticks never count toward logged-in time");
OnlineStatsData.Dispose();

var stats = new HourlySnapshots();
stats.Initialize();
TShock.Players = [new("one",true)];
stats.SampleIfDue(0);
TShock.Players = [];
stats.SampleIfDue(9999);
var stamp = OnlineStatsData.CurrentHourTs();
Check((int)stats.Read(stamp, stamp).Single()["latest_count"]==1,"no premature sampling");
stats.SampleIfDue(10000);
Check((int)stats.Read(stamp, stamp).Single()["latest_count"]==0,"10-second sample visible before disk flush");
var names = Enumerable.Range(0,200).Select(i=>"Long player name "+i).ToArray();
stats.Record(2020010123,20000,names,names);
stats.Record(2020010123,30000,["new"],["new"]);
stats.Record(2020010200,40000,[],[]);
stats.Stop();
stats.Initialize();
var prior=stats.Read(2020010123,2020010200);
Check(prior.Count==2 && (int)prior[0]["count"]==200 && (int)prior[0]["latest_count"]==1 &&
    ((string[])prior[0]["activity_players"]).Length==201 && (int)prior[1]["count"]==0,
    "midnight flush and long JSON names, separate peak and activity");
TShock.DB.Query("CREATE TRIGGER block_write BEFORE INSERT ON hourly_online_stats BEGIN SELECT RAISE(ABORT, 'blocked write'); END");
TShock.Log.ExpectWriteFailure = true;
stats.Record(2020010201,50000,["a","b"],["b"]);
Check(!TShock.Log.ExpectWriteFailure && (int)stats.Read(2020010201,2020010201).Single()["count"]==2,
    "hour remains readable during a failed write");
TShock.DB.Query("DROP TRIGGER block_write");
stats.Record(2020010202,60000,["c"],["c"]);
stats.Stop();
stats.Initialize();
Check((int)stats.Read(2020010201,2020010201).Single()["count"]==2,"pending peak retried across hour boundary");
stats.Record(2020010112,70000,["new"],["new"]);
var upgrade = stats.Read(2020010112,2020010112).Single();
Check((int)upgrade["count"]==2 && (int)upgrade["latest_count"]==1 && ((string[])upgrade["activity_players"]).Length==3,
    "mid-hour upgrade preserves larger old sample and activity");
stats.Stop();
using var old = TShock.DB.QueryReader("SELECT online_names FROM hourly_online_snapshot WHERE hour_ts=@0",stamp);
Check(old.Read() && old.Get<string>("online_names")=="Earlier","legacy table not overwritten");
