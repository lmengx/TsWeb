using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using TsWebEmoteCommand;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.Hooks;
using Rests;

int checks = 0;
void Check(bool value, string message) { if (!value) throw new Exception(message); checks++; }
void Throws(Action action, int code = 0)
{
    try { action(); throw new Exception("operation unexpectedly succeeded"); }
    catch (EmoteException ex) { Check(code == 0 || ex.Status == code, "wrong error status"); }
}
var dir = args[0]; Directory.CreateDirectory(Path.Combine(dir, "TSWeb"));
var legacy = Path.Combine(dir, "TSWeb", "emote_command_config.json");
const string old = "{\"cooldownMs\":700,\"emotes\":[{\"emojiId\":0,\"enabled\":true,\"commands\":[\" heal \ufeff\",\"\",\"/give {player} 3500 1\"],\"remark\":\"爱心\",\"ignorePermission\":true}]}";
File.WriteAllText(legacy, old);
var store = new EmoteConfigStore(dir); store.Load();
Check(store.Current.Config == EmoteConfig.Empty || store.Current.Config.Emotes.Length == 0, "old emotes ignored");
Check(File.ReadAllText(legacy) == old, "old file unchanged");
Check(Directory.GetFiles(Path.GetDirectoryName(store.FilePath)!, "legacy-*.json").Length == 0, "no migration backup");
File.WriteAllText(legacy, "{"); store.Load(); Check(store.Current.Config.Emotes.Length == 0, "invalid old file ignored");
var previous = store.Current;
var next = new EmoteConfig(0, [new(255, false, ["/heal"], "custom", false)]);
store.Save(JsonConvert.SerializeObject(next), previous.Revision);
Check(store.Current.Config.CooldownMs == 0 && store.Current.Config.Emotes[0].EmojiId == 255, "zero/custom lost");
Throws(() => store.Save(JsonConvert.SerializeObject(next), previous.Revision), 409);
var diskBefore = File.ReadAllText(store.FilePath); previous = store.Current;
Throws(() => store.Save("{\"cooldownMs\":-1}", previous.Revision), 400);
Check(File.ReadAllText(store.FilePath) == diskBefore && store.Current == previous, "invalid input mutated store");
File.WriteAllText(store.FilePath, "{\"cooldownMs\":123,\"emotes\":[]}");
Throws(() => store.Save(JsonConvert.SerializeObject(next), previous.Revision), 409);
Check(store.Current.Config.CooldownMs == 123, "external edit not observed");
File.WriteAllText(store.FilePath, "{"); previous = store.Current; Throws(store.Load, 400);
Check(store.Current == previous && File.ReadAllText(store.FilePath) == "{", "invalid reload overwrote data");
File.Delete(store.FilePath); Directory.CreateDirectory(store.FilePath);
try { store.Save(JsonConvert.SerializeObject(next), previous.Revision); throw new Exception("write succeeded"); }
catch (IOException) { } catch (UnauthorizedAccessException) { }
Check(store.Current == previous, "failed write changed memory"); Directory.Delete(store.FilePath);
File.WriteAllText(store.FilePath, JsonConvert.SerializeObject(EmoteConfig.Empty)); store.Load();
foreach (var bad in new[] { "{\"emotes\":[null]}", "{\"emotes\":[{\"emojiId\":256}]}", "{\"emotes\":[{\"enabled\":\"false\"}]}", "{\"emotes\":[{\"commands\":[2]}]}", "{\"cooldownMs\":9007199254740992}" }) Throws(() => EmoteConfig.Parse(bad), 400);
Check(EmoteConfig.Parse("{\"emotes\":[{}]}").Emotes[0].Enabled, "legacy defaults lost");

long now = 100; int failures = 0;
var calls = new List<(string Player, string Command, bool Ignore)>();
var rules = new EmoteConfig(2000, [new(0, true, [" heal ", ".spawn", "give {player} 1 1", "bad", "after"], "", false), new(0, true, ["second"], "", true), new(0, false, ["disabled"], "", true)]);
var runner = new EmoteRunner<string>(() => rules, (p, c, bypass) => { if (c == "/bad") throw new Exception(); calls.Add((p, c, bypass)); }, _ => failures++, () => now);
runner.Trigger(1, "one", "小 明", 0);
Check(calls.Count == 5 && failures == 1 && calls[0].Command == "/heal" && calls[1].Command == ".spawn", "command normalization or failure continuation");
Check(calls[2].Command == "/give 小 明 1 1" && calls[^1].Ignore && calls.All(c => c.Player == "one"), "identity or order changed");
runner.Trigger(1, "one", "one", 0); Check(calls.Count == 5, "cooldown missed");
runner.Trigger(2, "two", "two", 99); runner.Trigger(2, "two", "two", 0); Check(calls.Count == 5, "unmatched must share cooldown");
now += 2000; runner.Trigger(1, "one", "one", 0); Check(calls.Count == 10, "cooldown boundary");
runner.Forget(1); runner.Trigger(1, "replacement", "replacement", 0); Check(calls.Count == 15, "slot cooldown leaked after leave");
rules = rules with { CooldownMs = 0 }; runner.Trigger(1, "one", "one", 0); runner.Trigger(1, "one", "one", 0); Check(calls.Count == 25, "zero cooldown limited");

TShock.SavePath = dir; var plugin = new EmoteCommandPlugin(new()); plugin.Initialize(); plugin.Initialize();
Check(GetDataHandlers.Emoji.Items.Count == 1 && TShock.RestApi.Routes.Length == 2, "initialize duplicated handlers");
Check(TShock.RestApi.Routes.Cast<SecureRestCommand>().All(r => r.Permission == "tsweb.emote-command.manage"), "REST permission");
JObject Read() => JObject.FromObject(TShock.RestApi.Routes.Single(r => r.UriTemplate.EndsWith("/config")).Handler(new()));
var snapshot = Read();
var saving = TShock.RestApi.Routes.Single(r => r.UriTemplate.EndsWith("/set"));
var liveConfig = new EmoteConfig(2000, [new(0, true, ["/heal", "throw", "after"], "", true)]);
var response = JObject.FromObject(saving.Handler(new() { Parameters = new() { ["config"] = JsonConvert.SerializeObject(liveConfig), ["expectedRevision"] = snapshot.Value<string>("revision") } }));
Check(response.Value<string>("status") == "200", "REST save failed");
// Exercise real HttpServer request bodies: the listener leaves Form null and Body at EOF.
JObject Post(EmoteConfig value, string revision, string contentType = "application/x-www-form-urlencoded")
{
    var requestType = typeof(HttpServer.IRequest).Assembly.GetType("HttpServer.Messages.Request")!;
    var request = (HttpServer.IRequest)Activator.CreateInstance(requestType,
        System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic,
        null, ["POST", "/data/emote-command/config/set?token=test", "HTTP/1.1"], null)!;
    using var cleanup = (IDisposable)request;
    requestType.GetProperty("ContentType")!.SetValue(request, new HttpServer.Headers.ContentTypeHeader(contentType));
    var payload = System.Text.Encoding.UTF8.GetBytes("config=" + System.Web.HttpUtility.UrlEncode(JsonConvert.SerializeObject(value)) + "&expectedRevision=" + revision);
    request.Body.Write(payload);
    Check(request.Form == null && request.Body.Position == payload.Length, "request does not match the listener");
    var result = JObject.FromObject(saving.Handler(new() { Request = request }));
    Check(request.Body.CanRead && request.Body.Position == payload.Length, "request stream was closed or not restored");
    return result;
}
var special = new EmoteConfig(2000, [new(126, true, ["/say 中文 + 50% & %2F"], new string('长', 9000), false)]);
response = Post(special, Read().Value<string>("revision")!);
Check(response.Value<string>("status") == "200" && response["config"]!["emotes"]![0]!["commands"]![0]!.Value<string>() == special.Emotes[0].Commands[0], "form payload was lost or decoded twice");
Check(Post(special, new string('0', 64)).Value<string>("status") == "409", "POST stale revision accepted");
Check(Post(special, "").Value<string>("status") == "400", "POST missing revision accepted");
Check(Post(special, Read().Value<string>("revision")!, "application/json").Value<string>("status") == "400", "wrong POST encoding accepted");
Check(Post(liveConfig, Read().Value<string>("revision")!).Value<string>("status") == "200", "POST could not restore fixture config");
var player = new TSPlayer(1, "玩家");
var other = new TSPlayer(2, "other");
var executed = new List<string>();
Commands.Execute = (actor, command) => { Check(ReferenceEquals(actor, player), "command runs as console"); Check(actor.HasPermission("private") && !other.HasPermission("private"), "bypass leaked player"); executed.Add(command); if (command == "/throw") throw new Exception(); };
void Emote(byte claimed = 1, bool handled = false) => GetDataHandlers.Emoji.Fire(new() { Player = player, PlayerIndex = claimed, EmojiID = 0, Handled = handled });
Emote(2); Emote(1, true); player.CanSend = false; Emote(); Check(executed.Count == 0, "invalid packet or sender triggered"); player.CanSend = true;
Emote(); Check(executed.SequenceEqual(new[] { "/heal", "/throw", "/after" }), "plugin trigger sequence");
Check(!player.HasPermission("private"), "bypass remained after throw");
Emote(); Check(executed.Count == 3, "plugin cooldown"); ServerApi.Hooks.ServerLeave.Fire(new(1));
ServerApi.Plugins.Add(new(new TShockData.TShockData(new()))); Emote(); Check(executed.Count == 3 && Read().Value<string>("warning")!.Contains("旧版"), "legacy conflict not stopped"); ServerApi.Plugins.Clear();
Emote(); Check(executed.Count == 6, "leave cooldown clearing");
bool otherThread = true;
PermissionScope.Run(player, () => { Check(player.HasPermission("private"), "scope missing"); otherThread = Task.Run(() => player.HasPermission("private")).Result; PermissionScope.Run(player, () => Check(player.HasPermission("private"), "nested scope")); Check(player.HasPermission("private"), "nested scope removed outer"); });
Check(!otherThread && !player.HasPermission("private"), "scope leaked thread");
File.WriteAllText(store.FilePath, "{"); GeneralHooks.Reload(); Check(Read().Value<string>("warning")!.Contains("失败"), "reload error not reported");
File.WriteAllText(store.FilePath, JsonConvert.SerializeObject(EmoteConfig.Empty)); GeneralHooks.Reload(); Check(Read().Value<string>("warning") == "", "reload did not recover");
bool ScopedPermission()
{
    bool granted = false;
    PermissionScope.Run(player, () => granted = player.HasPermission("private"));
    return granted;
}
plugin.Dispose(); Check(GetDataHandlers.Emoji.Items.Count == 0 && ServerApi.Hooks.ServerLeave.Handlers.Count == 0 && TShock.RestApi.Routes.Length == 0, "dispose leaked handlers");
Check(!ScopedPermission(), "disposed plugin retained permission hook");
var newer = new EmoteCommandPlugin(new()); newer.Initialize();
Check(ScopedPermission(), "replacement permission hook missing");
plugin.Dispose(); plugin.Dispose();
Check(TShock.RestApi.Routes.Length == 2 && GetDataHandlers.Emoji.Items.Count == 1, "old dispose removed replacement");
Check(ScopedPermission(), "repeated old dispose removed replacement permission hook");
new EmoteCommandPlugin(new()).Dispose();
Check(ScopedPermission(), "uninitialized dispose removed replacement permission hook");
File.WriteAllText(store.FilePath, "{");
var failed = new EmoteCommandPlugin(new()); Throws(failed.Initialize, 400); failed.Dispose(); failed.Dispose();
Check(ScopedPermission(), "failed initialization cleanup removed replacement permission hook");
File.WriteAllText(store.FilePath, JsonConvert.SerializeObject(EmoteConfig.Empty));
var replacementSave = TShock.RestApi.Routes.Single(r => r.UriTemplate.EndsWith("/set"));
response = JObject.FromObject(replacementSave.Handler(new() { Parameters = new() { ["config"] = JsonConvert.SerializeObject(liveConfig), ["expectedRevision"] = Read().Value<string>("revision") } }));
Check(response.Value<string>("status") == "200", "replacement could not save config");
Emote(); Check(executed.Count == 9 && !player.HasPermission("private"), "replacement bypass failed or leaked after repeated disposal");
newer.Dispose(); newer.Dispose();
Check(!ScopedPermission(), "replacement dispose retained permission hook");
Check(GetDataHandlers.Emoji.Items.Count == 0 && ServerApi.Hooks.ServerLeave.Handlers.Count == 0 && TShock.RestApi.Routes.Length == 0, "replacement dispose leaked registrations");
newer.Initialize(); Check(ScopedPermission(), "reinitialized instance did not restore permission hook"); newer.Dispose();
Check(!ScopedPermission(), "reinitialized instance did not clean up permission hook");
Console.WriteLine($"{checks} emote game checks passed");
