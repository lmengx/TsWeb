using System.Diagnostics;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Runtime.Loader;
using TerrariaApi.Server;

namespace TsWeb.ConfigAnything;

public sealed class ReadCatalog
{
    public const string ObserverKey = "tsweb.config-anything.observer";
    private readonly string root, gameRoot;
    private readonly object gate = new();
    private readonly Dictionary<string, Entry> entries = new();
    private readonly Dictionary<string, string> fileNames = new(StringComparer.OrdinalIgnoreCase);
    private readonly AsyncLocal<string?> current = new();
    [ThreadStatic] private static bool observing;
    private long sequence;
    public int Dropped { get; private set; }
    public sealed class Entry
    {
        public required string Id, AssemblyName, TypeName, Name, FileName;
        public WeakReference<Type>? PluginType;
        public string State = "loading";
        public long Generation;
        public readonly Dictionary<string, Read> Reads = new(OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal);
    }
    public sealed record Read(string Path, long Order, DateTime FirstRead, string Source);
    public sealed record Ticket(string PluginId, long Generation, string Path, long Order, DateTime Time, string Source);
    public sealed record Scope(string? Previous, string Id);
    public ReadCatalog(string directory, string baseDirectory)
    {
        root = Path.TrimEndingDirectorySeparator(Path.GetFullPath(directory));
        gameRoot = Path.TrimEndingDirectorySeparator(Path.GetFullPath(baseDirectory));
    }
    public static string Identity(Type type) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(
        type.Assembly.GetName().Name + "|" + type.FullName))).ToLowerInvariant()[..24];
    private Entry Ensure(Type type, string? title = null, string state = "loading")
    {
        var id = Identity(type);
        if (!entries.TryGetValue(id, out var entry))
        {
            var assemblyName = type.Assembly.GetName().Name ?? type.Name;
            var location = type.Assembly.Location;
            entry = new Entry { Id = id, AssemblyName = assemblyName, TypeName = type.FullName ?? type.Name,
                Name = title ?? type.Name, FileName = fileNames.GetValueOrDefault(assemblyName)
                    ?? (string.IsNullOrEmpty(location) ? assemblyName + ".dll" : Path.GetFileName(location)), State = state };
            entries.Add(id, entry);
        }
        if (title != null) entry.Name = title;
        entry.PluginType = new(type);
        return entry;
    }
    public Type? LoadingType()
    {
        lock (gate)
        {
            if (current.Value is { } id && entries.TryGetValue(id, out var entry) && entry.State == "loading"
                && entry.PluginType != null && entry.PluginType.TryGetTarget(out var type)) return type;
            return null;
        }
    }
    // Optional integration used by TsWebHost before constructing a new business instance.
    public void PrepareAssembly(string assemblyName, string fileName)
    {
        lock (gate)
        {
            fileNames[assemblyName] = Path.GetFileName(fileName);
            foreach (var entry in entries.Values.Where(e => e.AssemblyName == assemblyName))
            { entry.Generation++; entry.State = "loading"; entry.Reads.Clear(); entry.FileName = Path.GetFileName(fileName); }
        }
    }
    public Scope Begin(TerrariaPlugin plugin)
        => BeginType(plugin.GetType(), plugin.Name);
    public Scope BeginType(Type type, string? title = null)
    {
        lock (gate)
        {
            var entry = Ensure(type, title);
            if (entry.State != "loading") { entry.Generation++; entry.Reads.Clear(); }
            entry.State = "loading";
            var scope = new Scope(current.Value, entry.Id); current.Value = entry.Id; return scope;
        }
    }
    public void End(Scope scope, bool success)
    {
        lock (gate) if (entries.TryGetValue(scope.Id, out var entry)) entry.State = success ? "loaded" : "failed";
        current.Value = scope.Previous;
    }
    public Ticket? Capture(string? path, string source = "read")
    {
        if (observing || path == null) return null;
        observing = true;
        try
        {
            var relative = RelativeReadPath(path);
            if (relative == null) return null;
            lock (gate)
            {
                Entry? entry = current.Value is { } id ? entries.GetValueOrDefault(id) : null;
                if (entry == null)
                {
                    // Stack attribution only supplements the explicit initialization scope.
                    foreach (var frame in new StackTrace(false).GetFrames())
                    {
                        var type = frame.GetMethod()?.DeclaringType;
                        if (type == null || type.Assembly == typeof(ReadCatalog).Assembly) continue;
                        if (!type.IsAbstract && type.IsSubclassOf(typeof(TerrariaPlugin))) { entry = Ensure(type); break; }
                        var assemblyName = type.Assembly.GetName().Name;
                        var candidates = entries.Values.Where(e => e.AssemblyName == assemblyName).Take(2).ToArray();
                        if (candidates.Length == 1 && candidates[0].State == "loading") { entry = candidates[0]; break; }
                    }
                }
                if (entry == null || entry.State != "loading") return null;
                return new Ticket(entry.Id, entry.Generation, relative, Interlocked.Increment(ref sequence), DateTime.UtcNow, source);
            }
        }
        catch { return null; }
        finally { observing = false; }
    }
    public void Complete(Ticket? ticket)
    {
        if (ticket == null) return;
        lock (gate)
        {
            if (!entries.TryGetValue(ticket.PluginId, out var entry) || entry.Generation != ticket.Generation) return;
            if (entry.Reads.TryGetValue(ticket.Path, out var previous) && previous.Order <= ticket.Order) return;
            if (!entry.Reads.ContainsKey(ticket.Path) && entry.Reads.Count >= 2048) { Dropped++; return; }
            entry.Reads[ticket.Path] = new(ticket.Path, ticket.Order, ticket.Time, ticket.Source);
        }
    }
    private static bool Within(string path, string directory) => path.StartsWith(directory + Path.DirectorySeparatorChar,
        OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal);
    private string? RelativeReadPath(string path)
    {
        var full = Path.GetFullPath(path);
        if (!Within(full, root)) return null;
        var relative = Path.GetRelativePath(root, full).Replace('\\', '/');
        return relative.Equals("config.json", StringComparison.OrdinalIgnoreCase) ? null : relative;
    }
    public object Resolve(string pluginId, string path)
    {
        Entry entry;
        lock (gate) entry = entries.GetValueOrDefault(pluginId) ?? throw new FileNotFoundException("插件记录不存在，请刷新列表");
        if (string.IsNullOrWhiteSpace(path) || path.Contains('\0')) throw new ArgumentException("请输入配置文件路径");
        var parts = path.Replace('\\', '/').Split('/');
        if (parts.Any(p => p is "." or "..")) throw new ArgumentException("路径不能包含上级目录");
        var full = Path.GetFullPath(Path.IsPathRooted(path) ? path : Path.Combine(root, path));
        var relative = RelativeReadPath(full) ?? throw new ArgumentException("只能选择 tshock 目录内的文件，且不能选择 TShock 自身 config.json");
        if (!Within(full, gameRoot)) throw new ArgumentException("当前 tshock 目录超出文件管理范围");
        var target = full;
        while (target != null && target != Path.GetDirectoryName(gameRoot))
        {
            if ((File.GetAttributes(target) & FileAttributes.ReparsePoint) != 0) throw new ArgumentException("不能选择符号链接或目录联接");
            target = Path.GetDirectoryName(target);
        }
        if (!File.Exists(full)) throw new FileNotFoundException("配置文件不存在");
        return new { path = relative, filePath = Path.GetRelativePath(gameRoot, full).Replace('\\', '/'), pluginName = entry.Name };
    }
    public object[] Snapshot(IEnumerable<PluginContainer> containers)
    {
        lock (gate)
        {
            return containers.Select(container =>
            {
                var plugin = container.Plugin;
                var entry = Ensure(plugin.GetType(), plugin.Name, "unobserved");
                return (object)new { id = entry.Id, name = plugin.Name, author = plugin.Author, version = plugin.Version.ToString(),
                    fileName = entry.FileName, assemblyName = entry.AssemblyName,
                    assemblyVersion = plugin.GetType().Assembly.GetName().Version?.ToString(),
                    loadContext = AssemblyLoadContext.GetLoadContext(plugin.GetType().Assembly)?.Name,
                    packageKey = PackageOwner(plugin.GetType().Assembly),
                    typeName = entry.TypeName, state = entry.State,
                    configurationHints = InitializedConfigurationHints(plugin.GetType().Assembly),
                    reads = entry.Reads.Values.OrderBy(read => read.Order).Select(read => new { path = read.Path, order = read.Order, firstRead = read.FirstRead, source = read.Source }).ToArray() };
            }).ToArray();
        }
    }
    private object[] InitializedConfigurationHints(Assembly assembly)
    {
        var paths = new HashSet<string>(OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal);
        Type[] types;
        try { types = assembly.GetTypes(); } catch { return Array.Empty<object>(); }
        foreach (var type in types)
        {
            for (var parent = type.BaseType; parent != null; parent = parent.BaseType)
            {
                if (parent.Assembly.GetName().Name != "LazyAPI" || !parent.IsGenericType
                    || parent.GetGenericTypeDefinition().FullName != "LazyAPI.ConfigFiles.JsonConfigBase`1") continue;
                try
                {
                    // Read only an already initialized singleton. Never call Load/Instance or
                    // reinitialize a user plugin to reconstruct historical file activity.
                    var instance = parent.GetField("_instance", BindingFlags.NonPublic | BindingFlags.Static)?.GetValue(null);
                    if (instance == null) break;
                    var path = parent.GetProperty("FullFilename", BindingFlags.NonPublic | BindingFlags.Instance)?.GetValue(instance) as string;
                    if (path != null && RelativeReadPath(path) is { } relative && File.Exists(path)) paths.Add(relative);
                }
                catch { }
                break;
            }
        }
        return paths.Select(path => (object)new { path, source = "lazyapi", order = long.MaxValue }).ToArray();
    }
    public static string? PackageOwner(Assembly assembly)
    {
        if (AppDomain.CurrentDomain.GetData("tsweb.plugin-owners") is System.Collections.Concurrent.ConcurrentDictionary<Assembly, string> owners
            && owners.TryGetValue(assembly, out var key)) return key;
        var context = AssemblyLoadContext.GetLoadContext(assembly)?.Name;
        return context?.StartsWith("tsweb:", StringComparison.Ordinal) == true ? context.Split(':')[1] : null;
    }
}
