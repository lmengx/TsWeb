using System.Net;
using System.Reflection;
using Newtonsoft.Json.Linq;
using Rests;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.Hooks;
using TsWebRiskControl;

static class Checks
{
    static int assertions;
    static void Check(bool ok, string label) { assertions++; if (!ok) throw new Exception(label); }
    static void Throws<T>(Action action) where T: Exception { try { action(); } catch(T) { assertions++; return; } throw new Exception("Expected " + typeof(T).Name); }
    public static async Task Main()
    {
        var dir = Path.Combine(Path.GetTempPath(), "risk-control-test-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            var f = new PlayerFacts(true, "default", false, 10, 15, "proxy"); var cfg = new RiskConfig();
            Check(Policy.Match(f, ["proxy", "register-under-1h"], cfg), "union");
            Check(!Policy.Match(f with { PlayMinutes = null }, ["playtime-under-1h"], cfg), "unknown playtime never means zero");
            Check(!Policy.Match(f with { RegisterMinutes = -1 }, ["register-under-1h"], cfg), "invalid date");
            Check(!Policy.Match(f with { RegisterMinutes = 60 }, ["register-under-1h"], cfg), "threshold 60");
            Check(Policy.Protected(f with { QqBound = true }, cfg), "QQ protected");
            Check(Policy.Protected(f with { QqBound = null }, cfg), "unknown QQ protected");
            Check(Policy.Protected(f with { Group = "SUPERADMIN" }, cfg), "group ignore case");
            Check(!Policy.Protected(f with { LoggedIn = false, QqBound = null }, cfg), "guest not QQ exempt");
            Check(Policy.RegisteredMinutes(DateTime.UtcNow.AddHours(1).ToString("O"), DateTime.UtcNow) == null, "future registration unknown");
            var legacy = Path.Combine(dir, "legacy.json"); File.WriteAllText(legacy, "{\"blockAllChat\":true}");
            var file = Path.Combine(dir, "store", "config.json"); var store = new ConfigStore(file); store.Load();
            Check(!store.Current.BlockChat.Enabled, "old config ignored");
            store.Update(store.Current.Revision, JObject.Parse("{blockChat:{enabled:true,targets:['all']}}"));
            Check(File.ReadAllText(legacy) == "{\"blockAllChat\":true}", "legacy untouched");
            var rev = store.Current.Revision;
            store.Update(rev, JObject.Parse("{blockEnter:{enabled:true,targets:['proxy']}}"));
            Check(store.Current.BlockChat.Enabled && store.Current.Revision != rev, "patch preserves other rule");
            Throws<ConflictException>(() => store.Update(rev, new()));
            Throws<ArgumentException>(() => store.Update(store.Current.Revision, JObject.Parse("{blockEnter:{enabled:true,targets:['not-logged-in']}}")));
            Throws<ArgumentException>(() => store.Update(store.Current.Revision, JObject.Parse("{qqBindExempt:'false'}")));
            Throws<ArgumentException>(() => store.Update(store.Current.Revision, JObject.Parse("{revision:'spoof'}")));
            var previous = store.Current; var saved = File.ReadAllText(file);
            File.Delete(file); Directory.CreateDirectory(file); // Force atomic replacement failure.
            try { store.Update(store.Current.Revision, JObject.Parse("{qqBindExempt:false}")); throw new Exception("write should fail"); }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { assertions++; }
            Check(ReferenceEquals(previous, store.Current), "write failure preserves published config");
            Directory.Delete(file); File.WriteAllText(file, saved);
            var restored = new ConfigStore(file); restored.Load(); Check(restored.Current.Revision == previous.Revision, "revision survives restart");
            Check(ProxyDetector.Parse("{country_code:'US',isp:'China Telecom'}", cfg.Proxy).Status == "proxy", "country precedence");
            Check(ProxyDetector.Parse("{country_code:'CN',isp:'China Telecom cloud hosting'}", cfg.Proxy).Status == "proxy", "explicit proxy precedence");
            Check(ProxyDetector.Parse("{country_code:'CN',isp:'China Telecom'}", cfg.Proxy).Status == "normal", "ISP allowed");
            Check(ProxyDetector.Parse("{}", cfg.Proxy).Status == "unknown", "successful empty geo is unknown");
            Check(ProxyDetector.Parse("{error:'rate limit'}", cfg.Proxy).Status == "unavailable", "provider error fail open");
            Check(ProxyDetector.Local(IPAddress.Parse("::ffff:192.168.1.1")), "mapped IPv4 local");
            var handler = new DeferredHandler();
            using (var detector = new ProxyDetector(handler))
            {
                _ = detector.Start("8.8.8.8", cfg.Proxy); _ = detector.Start("8.8.8.8", cfg.Proxy);
                Check(handler.Calls == 1, "same IP deduplicates");
                detector.Refresh(); handler.Result.SetResult(new(HttpStatusCode.OK) { Content = new StringContent("{isp:'hosting'}") });
                await Task.Delay(30); Check(detector.Lookup("8.8.8.8") == null, "old request cannot restore refreshed cache");
            }
            var queuedHandler = new QueuedHandler();
            using (var detector = new ProxyDetector(queuedHandler))
            {
                var tasks = Enumerable.Range(1, 6).Select(i => detector.Start("8.8.8." + i, cfg.Proxy)).ToArray();
                Check(queuedHandler.Calls == 5 && !tasks[5].IsCompleted, "sixth lookup waits for an HTTP slot");
                queuedHandler.Release.SetResult(true);
                var results = await Task.WhenAll(tasks).WaitAsync(TimeSpan.FromSeconds(5));
                Check(queuedHandler.Calls == 6 && results.All(r => r.Status == "proxy"), "queued callers retain actual completed classification");
            }
            await Plugin(dir);
            await PendingEntryRegressions(dir);
            Console.WriteLine("PASS:  " + assertions + " production assertions");
        }
        finally { Directory.Delete(dir, true); }
    }
    static async Task Plugin(string dir)
    {
        TShock.SavePath = Path.Combine(dir, "game");
        var cfg = new ConfigStore(Path.Combine(TShock.SavePath, "risk-control", "config.json")); cfg.Load();
        cfg.Update(cfg.Current.Revision, JObject.Parse("{qqBindExempt:false,blockEnter:{enabled:true,targets:['proxy']},blockChat:{enabled:true,targets:['all']}}"));
        var plugin = new RiskControlPlugin(new()); plugin.Initialize();
        Check(TShock.RestApi.Count == 5, "five routes registered");
        var player = new TSPlayer { Index = 0 }; TShock.Players[0] = player;
        var chat = new ServerChatEventArgs { Who = 0, Text = "/login abc" }; ServerApi.Hooks.ServerChat.Invoke(chat); Check(!chat.Handled, "login command passes");
        chat = new() { Who = 0, Text = "ordinary" }; ServerApi.Hooks.ServerChat.Invoke(chat); Check(chat.Handled, "ordinary chat blocked");
        // Install a pending entry with a cached hostile IP, then replace the slot before game tick.
        var detector = (ProxyDetector)typeof(RiskControlPlugin).GetField("detector", BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(plugin)!;
        var entryType = typeof(RiskControlPlugin).GetNestedType("EntryCheck", BindingFlags.NonPublic)!;
        var pending = (System.Collections.IList)typeof(RiskControlPlugin).GetField("entries", BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(plugin)!;
        var runtimeStore = (ConfigStore)typeof(RiskControlPlugin).GetField("store", BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(plugin)!;
        var cache = detector.GetType().GetField("cache", BindingFlags.NonPublic | BindingFlags.Instance)!.GetValue(detector)!;
        cache.GetType().GetProperty("Item")!.SetValue(cache, (new GeoResult("proxy"), DateTime.UtcNow.AddHours(1)), [player.IP]);
        pending.Add(Activator.CreateInstance(entryType, player, player.IP, player.Account!.Name, detector.Generation, Task.FromResult(new GeoResult("proxy")))!);
        var replacement = new TSPlayer { Index = 0 }; TShock.Players[0] = replacement;
        ServerApi.Hooks.GameUpdate.Invoke(EventArgs.Empty); Check(replacement.Kicks == 0 && pending.Count == 0, "slot reuse cannot kick replacement");
        TShock.Players[0] = player;
        pending.Add(Activator.CreateInstance(entryType, player, player.IP, player.Account.Name, detector.Generation, Task.FromResult(new GeoResult("proxy")))!);
        ServerApi.Hooks.GameUpdate.Invoke(EventArgs.Empty); Check(player.Kicks == 1, "matching original connection blocked on game thread");
        player.Active = true; player.Group.Name = "superadmin";
        var response = await Call("kick", new() { ["confirmed"] = "true", ["targets"] = "all", ["revision"] = runtimeStore.Current.Revision });
        Check((int)response["skipped"] == 1 && (int)response["kicked"] == 0, "kick respects groups");
        player.Group.Name = "default"; player.KickSucceeds = false;
        response = await Call("kick", new() { ["confirmed"] = "true", ["targets"] = "all", ["revision"] = runtimeStore.Current.Revision });
        Check((int)response["failed"] == 1 && (int)response["kicked"] == 0, "kick counts real success");
        player.Name = "DifferentCharacter";
        response = await Call("players", new());
        Check(TShock.DB.LastName == "DifferentCharacter", "playtime follows actual online-stats player.Name writer, not account name");
        TShock.DB.Fail = true;
        typeof(RiskControlPlugin).GetField("playCache", BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(plugin)!.GetType().GetMethod("Clear")!.Invoke(typeof(RiskControlPlugin).GetField("playCache", BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(plugin), null);
        response = await Call("players", new());
        var first = ((IEnumerable<object>)response["players"]).First();
        Check(first.GetType().GetProperty("playtimeMinutes")!.GetValue(first) == null, "SQL failure is null not zero");
        Check(!((string[])first.GetType().GetProperty("targets")!.GetValue(first)!).Contains("playtime-under-1h"), "SQL failure cannot trigger low-time match");
        plugin.Dispose(); Check(TShock.RestApi.Count == 0 && ServerApi.Hooks.ServerChat.Items.Count == 0 && ServerApi.Hooks.GameUpdate.Items.Count == 0, "unload removes routes and hooks");
    }
    static async Task PendingEntryRegressions(string dir)
    {
        TShock.SavePath = Path.Combine(dir, "pending"); TShock.DB.Fail = false;
        var cfg = new ConfigStore(Path.Combine(TShock.SavePath, "risk-control", "config.json")); cfg.Load();
        cfg.Update(cfg.Current.Revision, JObject.Parse("{qqBindExempt:false,blockEnter:{enabled:true,targets:['proxy']}}"));
        using var plugin = new RiskControlPlugin(new()); plugin.Initialize();
        var flags = BindingFlags.Instance | BindingFlags.NonPublic;
        var store = (ConfigStore)typeof(RiskControlPlugin).GetField("store", flags)!.GetValue(plugin)!;
        var detector = (ProxyDetector)typeof(RiskControlPlugin).GetField("detector", flags)!.GetValue(plugin)!;
        var pending = (System.Collections.IList)typeof(RiskControlPlugin).GetField("entries", flags)!.GetValue(plugin)!;
        var type = typeof(RiskControlPlugin).GetNestedType("EntryCheck", BindingFlags.NonPublic)!;
        Check(type.GetProperty("Until") == null, "pending enforcement has no wall-clock deadline");
        TSPlayer Player() { var p = new TSPlayer { Index = 0 }; TShock.Players[0] = p; return p; }
        TaskCompletionSource<GeoResult> Queue(TSPlayer p)
        {
            var done = new TaskCompletionSource<GeoResult>(TaskCreationOptions.RunContinuationsAsynchronously);
            pending.Add(Activator.CreateInstance(type, p, p.IP, p.Account!.Name, detector.Generation, done.Task)!);
            return done;
        }
        async Task Save(string patch)
        {
            var result = await Call("config/set", new() { ["revision"] = store.Current.Revision, ["patch"] = patch });
            Check((string)result["status"] == "200", "configuration update confirmed");
        }
        var player = Player(); var task = Queue(player);
        for (var i = 0; i < 1000; i++) Terraria.Main.Tick();
        Check(pending.Count == 1 && player.Kicks == 0, "queued lookup survives repeated idle ticks without a cache result");
        task.SetResult(new("proxy")); Terraria.Main.Tick();
        Check(player.Kicks == 1 && pending.Count == 0, "late task result enforces entry even without a cache entry");

        player = Player(); task = Queue(player);
        await Save("{blockChat:{enabled:true,targets:['all']}}");
        Check(pending.Count == 1 && player.Kicks == 0, "chat-only save preserves pending entry across revision change");
        task.SetResult(new("proxy")); Terraria.Main.Tick();
        Check(player.Kicks == 1, "pending entry remains enforceable after unrelated save");

        player = Player(); task = Queue(player);
        await Save("{blockEnter:{enabled:false,targets:['proxy']}}");
        task.SetResult(new("proxy")); Terraria.Main.Tick();
        Check(player.Kicks == 0 && pending.Count == 0, "disabled entry rule cancels pending enforcement");
        await Save("{blockEnter:{enabled:true,targets:['proxy']}}");

        player = Player(); task = Queue(player);
        await Save("{exemptGroups:['default']}");
        task.SetResult(new("proxy")); Terraria.Main.Tick();
        Check(player.Kicks == 0 && pending.Count == 0, "latest exemptions govern completed detections");
        await Save("{exemptGroups:['owner','superadmin']}");

        player = Player(); task = Queue(player);
        detector.Refresh(); task.SetResult(new("proxy")); Terraria.Main.Tick(); Terraria.Main.Tick();
        Check(player.Kicks == 0 && pending.Count == 0, "refresh replaces stale task with current generation local result");

        player = Player(); task = Queue(player);
        player.Account = new() { Name = "OtherAccount" }; task.SetResult(new("proxy")); Terraria.Main.Tick();
        Check(player.Kicks == 0 && pending.Count == 0, "account switch invalidates original connection check");

        player = Player(); task = Queue(player); task.SetResult(new("unavailable")); Terraria.Main.Tick();
        Check(player.Kicks == 0 && pending.Count == 0, "failed lookup remains fail-open");
    }
    static async Task<RestObject> Call(string suffix, System.Collections.Specialized.NameValueCollection parameters)
    {
        var route = TShock.RestApi.Find("/" + suffix);
        var task = Task.Run(() => (RestObject)route.Callback(new() { Parameters = parameters }));
        while (!task.IsCompleted) { Terraria.Main.Tick(); await Task.Delay(1); }
        return await task;
    }
    sealed class QueuedHandler : HttpMessageHandler
    {
        public int Calls;
        public TaskCompletionSource<bool> Release = new(TaskCreationOptions.RunContinuationsAsynchronously);
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage req, CancellationToken token)
        {
            Interlocked.Increment(ref Calls);
            await Release.Task.WaitAsync(token);
            return new(HttpStatusCode.OK) { Content = new StringContent("{isp:'hosting'}") };
        }
    }
    sealed class DeferredHandler : HttpMessageHandler
    {
        public int Calls; public TaskCompletionSource<HttpResponseMessage> Result = new(TaskCreationOptions.RunContinuationsAsynchronously);
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage req, CancellationToken token) { Calls++; return Result.Task; }
    }
}
