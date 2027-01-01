using Newtonsoft.Json;
using TsWebCurfew;

var checks = 0;
void Check(bool value, string message) { checks++; if (!value) throw new Exception(message); }
DateTime At(string value) => DateTime.Parse(value, System.Globalization.CultureInfo.InvariantCulture);
CurfewEntry Daily(string id = "night", string start = "22:00", string end = "06:00", string[]? groups = null) => new(id, id, true, true, start, end, "", "", "", groups ?? []);
CurfewEntry Once(string id, string start, string end, string[]? groups = null) { var a = At(start); var b = At(end); return new(id, id, true, false, a.ToString("HH:mm"), b.ToString("HH:mm"), a.ToString("yyyy-MM-dd"), b.ToString("yyyy-MM-dd"), "", groups ?? []); }
CurfewConfig Config(params CurfewEntry[] entries) => CurfewConfig.Empty with { Entries = entries };
var nightly = Config(Daily());
Check(!CurfewSchedule.Evaluate(nightly, At("2026-10-24 21:59:59")).Restricted, "before start");
Check(CurfewSchedule.Evaluate(nightly, At("2026-10-24 22:00")).Restricted, "inclusive start");
Check(!CurfewSchedule.Evaluate(nightly, At("2026-10-25 06:00")).Restricted, "exclusive end");
Check(CurfewSchedule.Evaluate(nightly, At("2026-10-25 02:00")).Recovery == At("2026-10-25 06:00"), "overnight");
var extended = Config(Daily(), Once("update", "2026-10-25 00:00", "2026-10-25 08:00"));
Check(CurfewSchedule.Evaluate(extended, At("2026-10-24 23:00")).Recovery == At("2026-10-25 08:00"), "future overlap extends recovery");
var state = CurfewSchedule.Evaluate(extended, At("2026-10-25 01:00"));
Check(CurfewSchedule.FormatMessage(extended, state, At("2026-10-25 01:00"), "server").Contains("2026-10-25 08:00"), "message uses combined recovery");
Check(CurfewSchedule.Evaluate(Config(Daily(), Once("gap", "2026-10-25 07:00", "2026-10-25 08:00")), At("2026-10-24 23:00")).Recovery == At("2026-10-25 06:00"), "does not merge gap");
Check(CurfewSchedule.Evaluate(Config(Daily(), Once("touch", "2026-10-25 06:00", "2026-10-25 08:00")), At("2026-10-24 23:00")).Recovery == At("2026-10-25 08:00"), "touching intervals merge");
Check(CurfewSchedule.Evaluate(Config(Daily("all", "00:00", "00:00")), At("2026-10-24 14:00")).Recovery == null, "all-day no invented recovery");
Check(CurfewSchedule.Evaluate(Config(Daily("a", "00:00", "12:00"), Daily("b", "12:00", "00:00")), At("2026-10-24 14:00")).Recovery == null, "union full day terminates");
var longOnce = Config(Daily(), Once("long", "2026-10-24 18:00", "2036-10-24 23:00"));
Check(CurfewSchedule.Evaluate(longOnce, At("2026-10-24 20:00")).Recovery == At("2036-10-25 06:00"), "long date range does not iterate every day");
var groups = Config(Daily(groups: ["VIP"]), Once("maint", "2026-10-24 20:00", "2026-10-25 08:00"));
state = CurfewSchedule.Evaluate(groups, At("2026-10-24 23:00"));
Check(state.Allows("vip") && state.Allows("OWNER") && !state.Allows("guest") && !state.Allows(null), "case-insensitive union and default inheritance");
Check(!CurfewSchedule.Evaluate(Config(Daily(groups: ["VIP"])), At("2026-10-24 23:00")).Allows("owner"), "entry override");
var expired = Once("expired", "2026-10-23 20:00", "2026-10-24 02:00") with { Enabled = false };
Check(CurfewSchedule.Expired(expired, At("2026-10-24 03:00")), "expired flag independent of enabled");
Check(!CurfewSchedule.Evaluate(Config(expired), At("2026-10-23 22:00")).Restricted, "disabled ignored");
foreach (var bad in new[] { "24:00", "01:60", "-1:00" }) { try { CurfewConfig.Time(bad); throw new Exception("invalid time accepted"); } catch (CurfewException) { checks++; } }
var root = args[0]; Directory.CreateDirectory(Path.Combine(root, "TSWeb"));
var old = Path.Combine(root, "TSWeb", "curfew.json"); var original = JsonConvert.SerializeObject(extended); File.WriteAllText(old, original);
var store = new CurfewConfigStore(root); store.Load();
Check(store.Current.Config.Entries.Length == 0, "old config must be ignored");
Check(File.ReadAllText(old) == original && Directory.GetFiles(Path.GetDirectoryName(store.FilePath)!, "legacy-*.json").Length == 0, "legacy backup and source untouched");
var revision = store.Current.Revision;
store.Save(JsonConvert.SerializeObject(nightly), revision);
Check(store.Current.Revision != revision && store.Current.Config.Entries.Length == 1, "save publishes durable snapshot");
try { store.Save(original, revision); throw new Exception("stale write accepted"); } catch (CurfewException ex) { Check(ex.Status == 409, "revision conflict"); }
var current = store.Current; File.Delete(store.FilePath); Directory.CreateDirectory(store.FilePath);
try { store.Save(original, current.Revision); throw new Exception("failed persistence accepted"); } catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { Check(store.Current == current, "failed write retains current state"); }
Directory.Delete(store.FilePath); File.WriteAllText(store.FilePath, "invalid");
try { store.Load(); throw new Exception("invalid reload accepted"); } catch (CurfewException) { Check(store.Current == current, "invalid reload retains last valid configuration"); }
// Exercise production lifecycle with the real REST handler and isolated TShock hooks.
var runtimePath = Path.Combine(root, "runtime");
var runtimeStore = new CurfewConfigStore(runtimePath); runtimeStore.Load();
var allDay = Config(Daily("all", "00:00", "00:00"));
runtimeStore.Save(JsonConvert.SerializeObject(allDay), runtimeStore.Current.Revision);
TShockAPI.TShock.SavePath = runtimePath;
var plugin = new CurfewPlugin(new Terraria.Main()); plugin.Initialize();
Check(TerrariaApi.Server.ServerApi.Hooks.ServerJoin.Handlers.Count == 1 && TShockAPI.Commands.ChatCommands.Count == 1, "hooks and command registered");
TShockAPI.TShock.Players[1] = new(1, "visitor");
var join = new TerrariaApi.Server.JoinEventArgs(1); TerrariaApi.Server.ServerApi.Hooks.ServerJoin.Fire(join);
Check(join.Handled && TShockAPI.TShock.Players[1]!.KickMessage != null, "guest immediately rejected at join");
TShockAPI.TShock.UserAccounts.Items["owner"] = new("owner"); TShockAPI.TShock.Players[2] = new(2, "owner");
join = new(2); TerrariaApi.Server.ServerApi.Hooks.ServerJoin.Fire(join); Check(!join.Handled, "legacy account group allows initial join");
TShockAPI.TShock.Players[2]!.Group = new("guest"); TShockAPI.Hooks.PlayerHooks.Login(TShockAPI.TShock.Players[2]!);
Check(TShockAPI.TShock.Players[2]!.KickMessage != null, "post-login checks actual group");
TShockAPI.TShock.Players[3] = new(3, "already-online") { Group = new("guest") }; TShockAPI.Hooks.PlayerHooks.Login(TShockAPI.TShock.Players[3]!);
Check(TShockAPI.TShock.Players[3]!.KickMessage == null, "already-online players remain connected");
join = new(4); TerrariaApi.Server.ServerApi.Hooks.ServerJoin.Fire(join);
TShockAPI.TShock.Players[4] = new(4, "late-player") { Group = new("guest") }; TShockAPI.Hooks.PlayerHooks.Login(TShockAPI.TShock.Players[4]!);
Check(TShockAPI.TShock.Players[4]!.KickMessage != null, "missing join player tracked for login recheck");
var rest = TShockAPI.TShock.RestApi.Routes; var read = rest.Single(r => r.UriTemplate == "/data/curfew/config"); var write = rest.Single(r => r.UriTemplate.EndsWith("/set"));
var snap = Newtonsoft.Json.Linq.JObject.FromObject(read.Handler(new()));
Check(snap.Value<int>("activeCount") == 1 && snap["recovery"]!.Type == Newtonsoft.Json.Linq.JTokenType.Null, "REST truthful all-day status");
var post = new Rests.RestRequestArgs(); post.Parameters["config"] = JsonConvert.SerializeObject(CurfewConfig.Empty); post.Parameters["expectedRevision"] = snap.Value<string>("revision");
Check(Newtonsoft.Json.Linq.JObject.FromObject(write.Handler(post)).Value<string>("status") == "200", "REST saves only with revision");
Check(Newtonsoft.Json.Linq.JObject.FromObject(write.Handler(post)).Value<string>("status") == "409", "REST stale writes rejected");
var valid = File.ReadAllText(runtimeStore.FilePath); File.WriteAllText(runtimeStore.FilePath, "broken"); TShockAPI.Hooks.GeneralHooks.Reload();
Check(Newtonsoft.Json.Linq.JObject.FromObject(read.Handler(new())).Value<string>("warning")!.Contains("重新读取失败"), "reload error exposed"); File.WriteAllText(runtimeStore.FilePath, valid); TShockAPI.Hooks.GeneralHooks.Reload();
TShockAPI.Commands.ChatCommands.Single().Handler(new(TShockAPI.TShock.Players[3]!, "add", "night", "22:00", "06:00", "daily"));
Check(Newtonsoft.Json.Linq.JObject.FromObject(read.Handler(new()))["config"]!["entries"]!.Count() == 1, "game command saves via same store");
TerrariaApi.Server.ServerApi.Plugins.Add(new(new TShockData.TShockData(new Terraria.Main())));
Check(Newtonsoft.Json.Linq.JObject.FromObject(read.Handler(new())).Value<string>("warning")!.Contains("旧版"), "legacy coexistence exposed");
Check(Newtonsoft.Json.Linq.JObject.FromObject(write.Handler(post)).Value<string>("status") == "409", "legacy conflict refuses writes");
TerrariaApi.Server.ServerApi.Plugins.Clear();
plugin.Dispose();
Check(TShockAPI.TShock.RestApi.Routes.Length == 0 && TerrariaApi.Server.ServerApi.Hooks.ServerJoin.Handlers.Count == 0 && TShockAPI.Commands.ChatCommands.Count == 0, "unload removes routes hooks commands");
Check(Newtonsoft.Json.Linq.JObject.FromObject(read.Handler(new())).Value<string>("status") == "503", "old handler cannot run after unload");
Console.WriteLine($"{checks} curfew game checks passed");
