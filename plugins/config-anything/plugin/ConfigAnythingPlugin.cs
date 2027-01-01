using System.Reflection;
using System.Runtime.Loader;
using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json.Linq;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;

namespace TsWeb.ConfigAnything;

[ApiVersion(2, 1)]
public sealed partial class ConfigAnythingPlugin(Main game) : TerrariaPlugin(game)
{
    public override string Name => "ConfigAnything";
    public override string Author => "TSWeb";
    public override string Description => "原生插件加载期文件读取发现与配置位置确认";
    public override Version Version => new(1, 5, 0);
    private readonly HashSet<RestCommand> routes = new(ReferenceEqualityComparer.Instance);
    private ReadCatalog? catalog;
    private ReadHooks? hooks;
    private ReloadSubscriptions? subscriptions;
    private readonly PackageUploads uploads = new();
    public override void Initialize()
    {
        lock (AppDomain.CurrentDomain)
        {
            if (AppDomain.CurrentDomain.GetData(ReadCatalog.ObserverKey) is { } previous && !ReferenceEquals(previous, this))
                throw new InvalidOperationException("ConfigAnything 已加载，请勿重复加载");
            catalog = new ReadCatalog(TShock.SavePath, AppContext.BaseDirectory);
            subscriptions = new ReloadSubscriptions(catalog);
            hooks = new ReadHooks(catalog, subscriptions);
            try
            {
                hooks.Install();
                subscriptions.Install();
                AppDomain.CurrentDomain.SetData(ReadCatalog.ObserverKey, this);
                // Existing instances remain visible, without inventing historical reads.
                _ = catalog.Snapshot(ServerApi.Plugins.ToArray());
                Route("plugins", _ => new { plugins = catalog.Snapshot(ServerApi.Plugins.ToArray()),
                    observation = new { hooks = hooks.Count, failures = hooks.Failures.ToArray(), dropped = catalog.Dropped } });
                Route("resolve", fields => catalog.Resolve(Required(fields, "pluginId"), Required(fields, "path")));
                Route("load", Load);
                Route("install", Install, 100 * 1024 * 1024);
                Route("install/begin", fields => new { uploadId = uploads.Begin(
                    int.Parse(Required(fields, "length")), Required(fields, "sha256")), chunkBytes = PackageUploads.ChunkBytes });
                Route("install/chunk", fields => new { received = uploads.Append(Required(fields, "uploadId"),
                    int.Parse(Required(fields, "offset")), Required(fields, "data")) });
                Route("install/commit", fields => Install(JObject.Parse(uploads.Take(Required(fields, "uploadId")))
                    .ToObject<Dictionary<string, string>>() ?? throw new ArgumentException("上传插件包格式无效")));
                Route("install/abort", fields => { uploads.Abort(Required(fields, "uploadId")); return new { aborted = true }; });
                Route("unload", Unload);
                Route("runtime", fields => OnGame(() => Runtime(FindPlugin(Required(fields, "pluginId")))));
                Route("reload", fields => OnGame(() => {
                    var plugin = FindPlugin(Required(fields, "pluginId"));
                    return new { applied = true, action = "reload", handlers = subscriptions.Reload(plugin), pluginName = plugin.Name };
                }));
                Route("hot-reload", HotReload);
            }
            catch { uploads.Dispose(); subscriptions?.Dispose(); hooks.Dispose(); if (ReferenceEquals(AppDomain.CurrentDomain.GetData(ReadCatalog.ObserverKey), this)) AppDomain.CurrentDomain.SetData(ReadCatalog.ObserverKey, null); throw; }
        }
    }
    public void PrepareAssembly(string assemblyName, string fileName) => catalog?.PrepareAssembly(assemblyName, fileName);
    private sealed record ConstructionScope(ReadCatalog.Scope Catalog, ReloadSubscriptions.LoadAttempt? Subscriptions);
    public object? BeginConstruction(Type type) => catalog is { } reads
        ? new ConstructionScope(reads.BeginType(type), subscriptions?.BeginLoad()) : null;
    public void EndConstruction(object scope, bool success)
    {
        if (scope is not ConstructionScope value) return;
        try { if (success) value.Subscriptions?.Complete(); }
        finally { value.Subscriptions?.Dispose(); catalog?.End(value.Catalog, success); }
    }
    public void PluginDisposed(TerrariaPlugin plugin) => subscriptions?.Remove(plugin);

    private object Unload(Dictionary<string, string> fields)
    {
        var assemblyName = Required(fields, "assemblyName");
        if (string.IsNullOrWhiteSpace(assemblyName) || assemblyName.Length > 200 || new AssemblyName(assemblyName).Name != assemblyName)
            throw new ArgumentException("插件程序集名称无效");
        var key = PluginPackage.ExternalKey(assemblyName);
        var main = ServerApi.Plugins.Where(c => c.Plugin.GetType().Assembly.GetName().Name == assemblyName).ToArray();
        if (main.Length == 0) throw new FileNotFoundException("插件未加载，请刷新列表");
        if (main.Any(c => ReadCatalog.PackageOwner(c.Plugin.GetType().Assembly) != key))
            throw new InvalidOperationException("该插件由其他加载器或插件包管理，不能从此处卸载");
        var owned = ServerApi.Plugins.Where(c => ReadCatalog.PackageOwner(c.Plugin.GetType().Assembly) == key).ToArray();
        var reloadable = JArray.Parse(Required(fields, "reloadableAssemblies"));
        if (reloadable.Count > 100 || reloadable.Any(t => t.Type != JTokenType.String)) throw new ArgumentException("热卸载清单无效");
        var names = reloadable.Values<string>().ToHashSet(StringComparer.OrdinalIgnoreCase);
        if (owned.Any(c => !names.Contains(c.Plugin.GetType().Assembly.GetName().Name)))
            throw new InvalidOperationException("插件包包含未确认支持热卸载的插件，不能在线卸载");
        var host = ServerApi.Plugins.Select(c => c.Plugin).FirstOrDefault(p => p.Name == "TsWebHost")
            ?? throw new InvalidOperationException("请先加载 TsWebHost");
        var unload = host.GetType().GetMethod("UnloadPluginAsync") ?? throw new InvalidOperationException("请更新 TsWebHost 接收端");
        var ids = owned.Select(c => ReadCatalog.Identity(c.Plugin.GetType())).Distinct().ToArray();
        if (unload.Invoke(host, new object[] { key }) is not Task<(bool ok, string error)> task)
            throw new InvalidOperationException("TsWebHost 卸载接口不兼容");
        var result = task.GetAwaiter().GetResult();
        if (!result.ok) throw new InvalidOperationException(result.error);
        if (ServerApi.Plugins.Any(c => ReadCatalog.PackageOwner(c.Plugin.GetType().Assembly) == key))
            throw new InvalidOperationException("卸载后仍发现活动插件实例，请检查服务器日志");
        return new { unloaded = true, key, pluginIds = ids };
    }

    private object Install(Dictionary<string, string> fields)
    {
        var package = PluginPackage.Parse(Required(fields, "mainFile"), Required(fields, "files"));
        var replace = fields.GetValueOrDefault("replace") == "true";
        var reloadable = fields.GetValueOrDefault("reloadable") == "true";
        var existing = ServerApi.Plugins.Where(c => ReadCatalog.PackageOwner(c.Plugin.GetType().Assembly) == package.Key).ToArray();
        foreach (var plugin in ServerApi.Plugins.Where(c => c.Plugin.GetType().Assembly.GetName().Name == package.AssemblyName))
        {
            if (ReadCatalog.PackageOwner(plugin.Plugin.GetType().Assembly) != package.Key)
                throw new InvalidOperationException($"{plugin.Plugin.Name} 已由其他加载器或插件包管理，不能覆盖");
        }
        if (existing.Length > 0 && !replace) throw new InvalidOperationException("插件已加载，请明确选择更新");
        if (existing.Length > 0 && !reloadable) throw new InvalidOperationException("该插件包包含不支持热更新的插件");
        var host = ServerApi.Plugins.Select(c => c.Plugin).FirstOrDefault(p => p.Name == "TsWebHost")
            ?? throw new InvalidOperationException("请先加载 TsWebHost");
        var shared = JArray.Parse(fields.GetValueOrDefault("sharedDependencies", "[]"));
        var install = host.GetType().GetMethod("InstallExternalPluginAsync")
            ?? throw new InvalidOperationException("请将 TsWebHost 接收端更新到 2.1.0 或更高版本以支持共享依赖");
        if (install.Invoke(host, new object[] { package.Key, package.Version, package.Files, package.Hash, shared }) is not Task<(bool ok, string error)> task)
            throw new InvalidOperationException("TsWebHost 加载接口不兼容");
        var result = task.GetAwaiter().GetResult();
        if (!result.ok) throw new InvalidOperationException("插件加载失败：" + result.error);
        return new { loaded = true, name = package.AssemblyName, version = package.Version, key = package.Key, hash = package.Hash };
    }

    private object Load(Dictionary<string, string> fields)
    {
        var main = ResolveDll(Required(fields, "path"));
        var mainIdentity = AssemblyName.GetAssemblyName(main);
        var existing = ServerApi.Plugins.FirstOrDefault(container => container.Plugin.GetType().Assembly.GetName().Name == mainIdentity.Name);
        if (existing != null) return new { alreadyLoaded = true, name = existing.Plugin.Name };
        var host = ServerApi.Plugins.Select(container => container.Plugin).FirstOrDefault(plugin => plugin.Name == "TsWebHost")
            ?? throw new InvalidOperationException("请先加载 TsWebHost 后再加载外部插件");
        var install = host.GetType().GetMethod("InstallExternalPluginAsync")
            ?? throw new InvalidOperationException("请将 TsWebHost 接收端更新到 2.1.0 或更高版本以支持共享依赖");
        var dependencies = JArray.Parse(fields.GetValueOrDefault("dependencies", "[]"));
        if (dependencies.Count > 20 || dependencies.Any(token => token.Type != JTokenType.String)) throw new ArgumentException("依赖文件列表无效");
        var paths = new[] { main }.Concat(dependencies.Select(token => ResolveDll((string)token!))).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        var blobs = new JArray(); var fingerprints = new List<string>(); var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase); long total = 0;
        foreach (var file in paths)
        {
            var name = Path.GetFileName(file);
            if (!names.Add(name)) throw new ArgumentException("依赖 DLL 文件名重复");
            var info = new FileInfo(file);
            if (info.Length > 20 * 1024 * 1024 || (total += info.Length) > 50 * 1024 * 1024) throw new ArgumentException("插件与依赖文件过大");
            var bytes = File.ReadAllBytes(file);
            var sha = Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
            blobs.Add(new JObject { ["fileName"] = name, ["base64"] = Convert.ToBase64String(bytes), ["sha256"] = sha });
            fingerprints.Add(name + ":" + sha + "\n");
        }
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(string.Concat(fingerprints.Order(StringComparer.Ordinal))))).ToLowerInvariant();
        var key = "external-" + Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(mainIdentity.Name!))).ToLowerInvariant()[..20];
        if (install.Invoke(host, new object[] { key, mainIdentity.Version?.ToString() ?? "0.0.0", blobs, hash, new JArray() }) is not Task<(bool ok, string error)> task)
            throw new InvalidOperationException("TsWebHost 加载接口不兼容");
        var result = task.GetAwaiter().GetResult();
        if (!result.ok) throw new InvalidOperationException("插件加载失败：" + result.error);
        return new { loaded = true, name = mainIdentity.Name };
    }
    private static string ResolveDll(string path)
    {
        var root = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, ServerApi.PluginsPath ?? "ServerPlugins"));
        var relative = path.Replace('\\', '/');
        var pluginsPrefix = (ServerApi.PluginsPath ?? "ServerPlugins").Replace('\\', '/').Trim('/') + "/";
        var full = Path.GetFullPath(Path.IsPathRooted(path) ? path :
            relative.StartsWith(pluginsPrefix, StringComparison.OrdinalIgnoreCase) ? Path.Combine(AppContext.BaseDirectory, path) : Path.Combine(root, path));
        var comparison = OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
        if (!full.StartsWith(Path.TrimEndingDirectorySeparator(root) + Path.DirectorySeparatorChar, comparison) || !full.EndsWith(".dll", StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("请选择 ServerPlugins 目录内的 DLL 文件");
        for (var current = full; current != null && current != Path.GetDirectoryName(root); current = Path.GetDirectoryName(current))
            if ((File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0) throw new ArgumentException("DLL 路径不能使用链接");
        if (!File.Exists(full)) throw new FileNotFoundException("插件 DLL 不存在");
        return full;
    }
    private void Route(string path, Func<Dictionary<string, string>, object> handler, int maxBody = 64 * 1024)
    {
        var command = new SecureRestCommand("/data/config-anything/" + path, args =>
        {
            try
            {
                var fields = new Dictionary<string, string>();
                foreach (var parameter in args.Request.QueryString) fields[parameter.Name] = parameter.Value;
                if (args.Request.Body.Length > 0)
                {
                    if (args.Request.Body.Length > maxBody) throw new ArgumentException("请求体过大");
                    if (args.Request.ContentType?.Value != "application/x-www-form-urlencoded") throw new ArgumentException("请使用表单编码");
                    args.Request.Body.Position = 0;
                    var decoded = new HttpServer.BodyDecoders.UrlDecoder().Decode(args.Request.Body, args.Request.ContentType, Encoding.UTF8);
                    foreach (var parameter in decoded.Parameters) fields[parameter.Name] = parameter.Value;
                }
                return new RestObject("200") { { "result", handler(fields) } };
            }
            catch (FileNotFoundException error) { return Error("404", error.Message); }
            catch (DirectoryNotFoundException error) { return Error("404", error.Message); }
            catch (ArgumentException error) { return Error("400", error.Message); }
            catch (Exception error) { return Error("409", error.Message); }
        }, "tsweb.configanything.manage");
        TShock.RestApi.Register(command); routes.Add(command);
    }
    private static string Required(Dictionary<string, string> fields, string name) => fields.GetValueOrDefault(name) ?? throw new ArgumentException("缺少参数：" + name);
    private static RestObject Error(string status, string message) => new(status) { { "error", message } };
    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            uploads.Dispose();
            hooks?.Dispose(); hooks = null;
            subscriptions?.Dispose(); subscriptions = null;
            lock (AppDomain.CurrentDomain)
                if (ReferenceEquals(AppDomain.CurrentDomain.GetData(ReadCatalog.ObserverKey), this)) AppDomain.CurrentDomain.SetData(ReadCatalog.ObserverKey, null);
            if (typeof(Rest).GetField("commands", BindingFlags.NonPublic | BindingFlags.Instance)?.GetValue(TShock.RestApi) is List<RestCommand> commands)
                commands.RemoveAll(command => routes.Contains(command));
            routes.Clear();
        }
        base.Dispose(disposing);
    }
}
