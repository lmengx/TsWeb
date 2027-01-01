using System.Collections.Concurrent;
using System.Reflection;
using System.Runtime.Loader;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using MonoMod.RuntimeDetour;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.DB;
using TShockAPI.Hooks;

namespace TsWebDimensions;

[ApiVersion(2, 1)]
public sealed partial class DimensionsLoader(Main game) : TerrariaPlugin(game)
{
    public override string Name => "Dimensions.Loader";
    public override string Author => "TSWeb";
    public override Version Version => new(2, 0, 0);
    public override string Description => "维度独立桥接入口";
    private string Root => Path.Combine(TShock.SavePath, "tsweb", "dimensions");
    private readonly List<IDisposable> hooks = new();
    private readonly HashSet<RestCommand> routes = new(ReferenceEqualityComparer.Instance);
    private DimensionIdentities directory = null!;
    private volatile Release active = null!;
    private Release? candidate;
    private ICore Current => active.Core;
    private long generation;
    private long reads, saves, handoffs;
    private bool registered;
    private volatile bool stopping;
    private sealed class Context() : AssemblyLoadContext(isCollectible: true)
    {
        protected override Assembly? Load(AssemblyName name)
        {
            if (name.Name == typeof(ICore).Assembly.GetName().Name) return typeof(ICore).Assembly;
            return AssemblyLoadContext.GetLoadContext(typeof(ICore).Assembly)?.Assemblies
                .FirstOrDefault(a => a.GetName().Name == name.Name);
        }
    }
    private sealed record Release(string Id, Context Context, ICore Core) : IDisposable
    {
        public void Dispose() { try { Core.Dispose(); } finally { Context.Unload(); } }
    }
    private Release Open(string id)
    {
        if (!Regex.IsMatch(id, @"\A[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9_-]+)?\z")) throw new InvalidDataException();
        var file = Path.Combine(Root, "releases", id, "Dimensions.Core.dll");
        var bytes = File.ReadAllBytes(file);
        if (!string.Equals(File.ReadAllText(file + ".sha256").Trim(), Convert.ToHexString(SHA256.HashData(bytes)), StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("桥接文件不匹配");
        var context = new Context();
        try
        {
            var asm = context.LoadFromStream(new MemoryStream(bytes, false));
            if (asm.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion.Split('+')[0] != id)
                throw new InvalidDataException("桥接声明版本不匹配");
            var type = asm.GetType("TsWebDimensions.DimensionsBridge", true)!;
            return new(id, context, (ICore)Activator.CreateInstance(type)!);
        }
        catch { context.Unload(); throw; }
    }
    private readonly List<WeakReference> retired = new();
    private readonly Dictionary<string,long> conflicts = new();
    private long errors;
    private string lastError = "";
    private RestObject Status() => new("200"){
        {"retiredAlive",retired.Count(r=>r.IsAlive)},
        {"conflicts",new Dictionary<string,long>(conflicts)}, {"errors",errors},{"lastError",lastError},
        {"active",active.Id},{"candidate",candidate?.Id??""},{"generation",generation},
        {"reads",reads},{"saves",saves},{"handoffs",handoffs},{"unconfirmed",Current.Unconfirmed}
    };
    private object Control(string op, string version)
    {
        // Test processes explicitly opt in. Production never forces a GC.
        if (op=="status" && Environment.GetEnvironmentVariable("DIMENSIONS_LAB_COLLECT")=="1" &&
            generation>0 && generation%10==0 && retired.Count>0){
            GC.Collect();
            GC.WaitForPendingFinalizers();
            GC.Collect();
        }
        if (op == "status") return Status();
        if (op == "abort")
        {
            if (candidate?.Id == version) { candidate.Dispose(); candidate = null; }
            return Status();
        }
        if (op == "prepare")
        {
            if (candidate != null && candidate.Id != version) throw new InvalidOperationException();
            if (version != active.Id) candidate ??= Open(version);
            return Status();
        }
        if (op != "activate") throw new InvalidOperationException();
        if (active.Id == version) return Status();
        if (candidate == null || candidate.Id != version) throw new InvalidOperationException();
        var old = active;
        var image = old.Core.Capture();
        var next = candidate;
        candidate = null;
        try
        {
            next.Core.Bind(directory, image);
            string pointer = Path.Combine(Root, "active.txt");
            File.WriteAllText(pointer + ".tmp", version);
            File.Move(pointer + ".tmp", pointer, true);
        }
        catch { next.Dispose(); throw; }
        active = next;
        generation++; reads = saves = handoffs = 0;
        retired.RemoveAll(r=>!r.IsAlive);
        retired.Add(new WeakReference(old.Context));
        old.Dispose();
        return Status();
    }

    private sealed record Job(string Route, Func<object> Run)
    {
        internal readonly TaskCompletionSource<object> Done = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal int State;
    }
    private readonly ConcurrentQueue<Job> jobs = new();
    private object OnThread(string route, Func<object> run)
    {
        if (stopping || jobs.Count >= 128) return new RestObject("503");
        var job = new Job(route, run); jobs.Enqueue(job);
        if (job.Done.Task.Wait(TimeSpan.FromSeconds(4))) return job.Done.Task.Result;
        Interlocked.CompareExchange(ref job.State, 2, 0);
        return new RestObject("503");
    }
    private bool groupReady;
    private string? managedToken;
    private SecureRest.TokenData? ownedToken;
    private void RegisterStandaloneToken()
    {
        var json = Newtonsoft.Json.Linq.JObject.Parse(File.ReadAllText(Path.Combine(Root, "bridge.json")));
        var token = (string?)json["ServiceToken"];
        if (token == null) return; // Local installer provisions a dedicated application token.
        if (!Regex.IsMatch(token, @"\A[0-9a-f]{64}\z") || token == (string?)json["Key"])
            throw new InvalidDataException("独立服务对接配置无效");
        var value = new SecureRest.TokenData { Username="dimensions_rest_v2", UserGroupName="dimensions_rest_v2" };
        if (!TShock.RestApi.AppTokens.TryAdd(token, value)) throw new InvalidDataException("独立服务身份重复");
        managedToken = token;
        ownedToken = value;
    }
    private void Tick(EventArgs args)
    {
        if (stopping) return;
        // The installer provisions a dedicated local REST token, never a superadmin token.
        if (!groupReady && TShock.Groups != null)
        {
            const string group = "dimensions_rest_v2";
            if (!TShock.Groups.GroupExists(group))
                TShock.Groups.AddGroup(group, "", "tsweb.dimensions.manage", "255,255,255");
            RegisterStandaloneToken();
            groupReady = true;
        }
        Current.Tick(args);
        for (int i = 0; i < 32 && jobs.TryDequeue(out var job); i++)
        {
            if (Interlocked.CompareExchange(ref job.State, 1, 0) != 0) continue;
            try { job.Done.TrySetResult(job.Run()); }
            catch (BridgeBusy busy)
            {
                var key = job.Route + "/" + busy.Message;
                conflicts[key] = conflicts.GetValueOrDefault(key) + 1;
                job.Done.TrySetResult(new RestObject("409") { { "error", "桥接正在处理其他操作" } });
            }
            catch (Exception e)
            {
                errors++;
                lastError = job.Route + "/" + e.GetType().Name + "/" + e.TargetSite?.Name;
                TShock.Log.ConsoleError("[Dimensions.Loader] 请求未执行 " + lastError);
                job.Done.TrySetResult(new RestObject("409") { { "error", "操作尚未完成，需核对状态" } });
            }
        }
    }
    private void Idle() => Tick(EventArgs.Empty);
    private void Join(JoinEventArgs args) => Current.Join(args);
    private void Leave(LeaveEventArgs args) => Current.Leave(args);
    private void Data(GetDataEventArgs args) => Current.Data(args);
    private void Collision(NameCollisionEventArgs args) => Current.Collision(args);
    private void Chat(ServerChatEventArgs args) => Current.Chat(args);
    private void PreLogin(PlayerPreLoginEventArgs args) => Current.PreLogin(args);
    private void Info(object? sender, GetDataHandlers.PlayerInfoEventArgs args) => Current.Info(sender, args);
    private PlayerData Read(Func<CharacterManager, TSPlayer, int, PlayerData> orig, CharacterManager m, TSPlayer p, int id)
    {
        reads++; return Current.Read(orig, m, p, id);
    }
    private bool Save(Func<CharacterManager, TSPlayer, bool, bool> orig, CharacterManager m, TSPlayer p, bool cmd)
    {
        saves++; return Current.Save(orig, m, p, cmd);
    }
    private bool SaveSpecific(Func<CharacterManager, TSPlayer, PlayerData, bool> orig, CharacterManager m, TSPlayer p, PlayerData d)
    {
        saves++; return Current.SaveSpecific(orig, m, p, d);
    }
    private object Request(string route, RestRequestArgs args)
    {
        if (route == "release")
        {
            if (args.Request.Method == "GET") return Status();
            if (args.Request.Method != "POST" || args.Request.Body == null) return new RestObject("400");
            using var reader = new StreamReader(args.Request.Body, leaveOpen: true);
            var buf = new char[257];
            int count = reader.ReadBlock(buf, 0, buf.Length);
            if (count >= buf.Length) return new RestObject("400");
            var form = System.Web.HttpUtility.ParseQueryString(new string(buf, 0, count));
            return Control(form["action"] ?? "", form["version"] ?? "");
        }
        if (route == "session/flush") handoffs++;
        return Current.Request(route, args);
    }
    public override void Initialize()
    {
        try
        {
            active = Open(File.ReadAllText(Path.Combine(Root, "active.txt")).Trim());
            directory = new DimensionIdentities(() => Current.Managed);
            active.Core.Bind(directory, null);
            hooks.Add(TsWeb.Login.LoginProviders.Publish("dimensions", _ => Current.Managed ? 1 : 0));
            hooks.Add(TsWeb.Login.SessionPolicies.Publish("dimensions", (index, action) =>
            {
                if (action != "read") throw new InvalidOperationException("维度登录须交由入口中心处理");
                var player = index >= 0 && index < TShock.Players.Length ? TShock.Players[index] : null;
                var sessionId = Current.Session(index);
                if (sessionId.Length == 0) sessionId = player?.GetData<string>("tsweb.dimensions.guest-session") ?? "";
                return new() { ["mode"] = Current.Managed ? "managed" : "disabled", ["location"] = "target", ["stage"] = player?.IsLoggedIn == true ? "authenticated" : "guest", ["sessionId"] = sessionId };
            }));
            hooks.Add(TsWeb.Identity.DimensionAccountDirectory.Publish(field => field switch
            {
                "managed" => Current.Managed ? "1" : "0",
                "shared" => Current.Shared ? "1" : "0",
                "users" => DimensionIdentities.Source,
                _ => ""
            }));
            var type = typeof(CharacterManager);
            hooks.Add(new Hook(type.GetMethod(nameof(CharacterManager.GetPlayerData), [typeof(TSPlayer), typeof(int)])!,
                (Func<Func<CharacterManager, TSPlayer, int, PlayerData>, CharacterManager, TSPlayer, int, PlayerData>)Read));
            hooks.Add(new Hook(type.GetMethod(nameof(CharacterManager.InsertPlayerData), [typeof(TSPlayer), typeof(bool)])!,
                (Func<Func<CharacterManager, TSPlayer, bool, bool>, CharacterManager, TSPlayer, bool, bool>)Save));
            hooks.Add(new Hook(type.GetMethod(nameof(CharacterManager.InsertSpecificPlayerData), [typeof(TSPlayer), typeof(PlayerData)])!,
                (Func<Func<CharacterManager, TSPlayer, PlayerData, bool>, CharacterManager, TSPlayer, PlayerData, bool>)SaveSpecific));
            hooks.Add(new Hook(type.GetMethod(nameof(CharacterManager.RemovePlayer), [typeof(int)])!,
                (Func<Func<CharacterManager, int, bool>, CharacterManager, int, bool>)((orig, m, id) =>
                {
                    TsWeb.Identity.DimensionAccountDirectory.RequireLocalCharacters(); return orig(m, id);
                })));
            registered = true;
            ServerApi.Hooks.NetGetData.Register(this, Data, int.MaxValue);
            ServerApi.Hooks.ServerJoin.Register(this, Join, int.MaxValue);
            ServerApi.Hooks.ServerLeave.Register(this, Leave, int.MinValue);
            PlayerHooks.PlayerPreLogin += PreLogin;
            GetDataHandlers.PlayerInfo.Register(Info, HandlerPriority.Highest, gethandled: true);
            ServerApi.Hooks.NetNameCollision.Register(this, Collision, int.MaxValue);
            ServerApi.Hooks.GameUpdate.Register(this, Tick);
            Main.OnTickForThirdPartySoftwareOnly += Idle;
            ServerApi.Hooks.ServerChat.Register(this, Chat, int.MinValue);
            InitializeProtocolHints();
            foreach (var path in new[] { "status", "settings", "configure", "session/authorize", "session/flush", "session/ack", "accounts/export", "archive/export", "chat", "release" })
            {
                var route = new SecureRestCommand("/data/dimensions/" + path, args => OnThread(path, () => Request(path, args)), "tsweb.dimensions.manage");
                TShock.RestApi.Register(route); routes.Add(route);
            }
        }
        catch { Cleanup(); throw; }
    }
    private void Cleanup()
    {
        if (stopping) return;
        stopping = true;
        if (managedToken != null && TShock.RestApi.AppTokens.TryGetValue(managedToken, out var token) &&
            ownedToken.HasValue && token.Equals(ownedToken.Value)) TShock.RestApi.AppTokens.Remove(managedToken);
        if (registered)
        {
            ServerApi.Hooks.NetGetData.Deregister(this, Data);
            ServerApi.Hooks.ServerJoin.Deregister(this, Join);
            ServerApi.Hooks.ServerLeave.Deregister(this, Leave);
            ServerApi.Hooks.NetNameCollision.Deregister(this, Collision);
            ServerApi.Hooks.GameUpdate.Deregister(this, Tick);
            ServerApi.Hooks.ServerChat.Deregister(this, Chat);
            Main.OnTickForThirdPartySoftwareOnly -= Idle;
            PlayerHooks.PlayerPreLogin -= PreLogin;
            GetDataHandlers.PlayerInfo.UnRegister(Info);
        }
        foreach (var hook in hooks.AsEnumerable().Reverse()) hook.Dispose();
        CloseProtocolHints();
        while (jobs.TryDequeue(out var job)) job.Done.TrySetResult(new RestObject("503"));
        if (typeof(Rest).GetField("commands", BindingFlags.Instance | BindingFlags.NonPublic)?.GetValue(TShock.RestApi) is List<RestCommand> commands)
            commands.RemoveAll(routes.Contains);
        candidate?.Dispose(); active?.Dispose(); directory?.Dispose();
    }
    protected override void Dispose(bool disposing) { if (disposing) Cleanup(); base.Dispose(disposing); }
}
