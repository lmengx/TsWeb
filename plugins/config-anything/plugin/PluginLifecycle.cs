using System.Reflection;
using Newtonsoft.Json.Linq;
using TerrariaApi.Server;
using TShockAPI;

namespace TsWeb.ConfigAnything;

public sealed partial class ConfigAnythingPlugin
{
    private static TerrariaPlugin Host() => ServerApi.Plugins.Select(c => c.Plugin).SingleOrDefault(p => p.Name == "TsWebHost")
        ?? throw new InvalidOperationException("请先加载 TsWebHost");
    private static TerrariaPlugin FindPlugin(string id)
    {
        var plugins = ServerApi.Plugins.Select(c => c.Plugin).Where(p => ReadCatalog.Identity(p.GetType()) == id).ToArray();
        if (plugins.Length != 1) throw new InvalidOperationException("目标插件未加载或存在重复实例，请刷新后重试");
        return plugins[0];
    }
    private static object OnGame(Func<object> action)
    {
        var host = Host();
        if (host.GetType().GetMethod("RunPluginActionAsync")?.Invoke(host, new object[] { action }) is not Task<object> task)
            throw new InvalidOperationException("请更新 TsWebHost 至 2.2.0 或以上以支持配置生效操作");
        return task.GetAwaiter().GetResult();
    }
    private static MethodInfo? NativeLoader() => ServerApi.Plugins.Select(c => c.Plugin)
        .FirstOrDefault(p => p.GetType().Assembly.GetName().Name == "HotReload")?.GetType().Assembly.GetType("HotReload.Core")
        ?.GetMethod("UpdatePlugin", BindingFlags.Public | BindingFlags.Static);
    private static (string Id, string Path)? NativeRecord(MethodInfo loader, Assembly assembly)
    {
        if (loader.DeclaringType?.GetMethod("ListPlugins", BindingFlags.Public | BindingFlags.Static)?.Invoke(null, null)
            is not System.Collections.IEnumerable records) return null;
        var matches = records.Cast<object>().Where(record =>
            record.GetType().GetProperty("AssemblyName")?.GetValue(record) as string == assembly.GetName().Name
            && record.GetType().GetProperty("IsLoaded")?.GetValue(record) is true).ToArray();
        if (matches.Length != 1) return null;
        var match = matches[0];
        if (match.GetType().GetProperty("Id")?.GetValue(match) is not int id
            || match.GetType().GetProperty("FullPath")?.GetValue(match) is not string path) return null;
        return (id.ToString(System.Globalization.CultureInfo.InvariantCulture), path);
    }
    private static string? RestartReason(TerrariaPlugin plugin)
    {
        var assembly = plugin.GetType().Assembly;
        var name = assembly.GetName().Name!;
        if (name is "TsWebHost" or "ConfigAnything" or "TShockAPI" or "HotReload") return "此系统组件不能从配置页热重载";
        var key = ReadCatalog.PackageOwner(assembly);
        if (key != null)
        {
            var host = Host();
            var check = host.GetType().GetMethod("RestartBlockReason")
                ?? throw new InvalidOperationException("请更新 TsWebHost 至 2.2.0 或以上");
            return check.Invoke(host, new object[] { key }) as string;
        }
        var nativeBlock = Host().GetType().GetMethod("NativeRestartBlockReason")?.Invoke(Host(), new object[] { name }) as string;
        if (nativeBlock != null) return nativeBlock;
        if (ServerApi.Plugins.Count(c => c.Plugin.GetType().Assembly == assembly) != 1) return "此程序集包含多个插件，不能从单个配置页整体热重载";
        var loader = NativeLoader();
        if (loader == null) return "此原生插件需要 HotReload 加载器才能热重载";
        var record = NativeRecord(loader, assembly);
        return record is { } source && File.Exists(source.Path) ? null : "未找到此原生插件的 HotReload 台账或对应 DLL，无法热重载";
    }
    private object Runtime(TerrariaPlugin plugin)
    {
        var result = JObject.FromObject(subscriptions!.Status(plugin));
        var reason = RestartReason(plugin);
        result["hotReloadAvailable"] = reason == null;
        result["hotReloadReason"] = reason ?? "";
        result["pluginId"] = ReadCatalog.Identity(plugin.GetType());
        result["pluginName"] = plugin.Name;
        result["assemblyName"] = plugin.GetType().Assembly.GetName().Name;
        return result;
    }
    private object HotReload(Dictionary<string, string> fields)
    {
        var id = Required(fields, "pluginId");
        var target = (TerrariaPlugin)OnGame(() => {
            var plugin = FindPlugin(id);
            if (RestartReason(plugin) is { } reason) throw new InvalidOperationException(reason);
            return plugin;
        });
        var name = target.Name;
        if (ReadCatalog.PackageOwner(target.GetType().Assembly) is { } key)
        {
            var host = Host();
            if (host.GetType().GetMethod("RestartPluginAsync")?.Invoke(host, new object[] { key }) is not Task<(bool ok, string error)> task)
                throw new InvalidOperationException("宿主不支持热重载，请更新 TsWebHost");
            var result = task.GetAwaiter().GetResult();
            if (!result.ok) throw new InvalidOperationException("热重载失败：" + result.error);
        }
        else OnGame(() => {
            // Recheck on the same game-thread action that performs the replacement.
            if (!ReferenceEquals(FindPlugin(id), target)) throw new InvalidOperationException("目标插件实例已变化，请刷新后重试");
            if (RestartReason(target) is { } reason) throw new InvalidOperationException(reason);
            var method = NativeLoader() ?? throw new InvalidOperationException("HotReload 加载器已停用");
            var record = NativeRecord(method, target.GetType().Assembly)
                ?? throw new InvalidOperationException("目标插件的 HotReload 台账已变化，请刷新后重试");
            var containers = typeof(ServerApi).GetField("plugins", BindingFlags.NonPublic | BindingFlags.Static)?.GetValue(null)
                as IList<PluginContainer> ?? throw new InvalidOperationException("无法访问游戏服插件容器");
            var before = containers.ToArray();
            using var attempt = subscriptions?.BeginLoad();
            try
            {
                // Use the ledger id so renamed DLLs and numeric assembly names resolve unambiguously.
                if (method.Invoke(null, new object[] { record.Id }) is not ValueTuple<bool, string> result)
                    throw new InvalidOperationException("HotReload 接口不兼容");
                if (!result.Item1) throw new InvalidOperationException(result.Item2);
                attempt?.Complete();
            }
            catch
            {
                var assemblyName = target.GetType().Assembly.GetName().Name;
                foreach (var container in containers.Where(container => !before.Contains(container)
                    && container.Plugin.GetType().Assembly.GetName().Name == assemblyName).ToArray())
                {
                    try { container.Plugin.Dispose(); }
                    catch (Exception error) { TShock.Log.ConsoleError($"[ConfigAnything] 清理失败初始化的插件时出错: {error}"); }
                    finally { subscriptions?.Remove(container.Plugin); containers.Remove(container); }
                }
                if (typeof(ServerApi).GetField("loadedAssemblies", BindingFlags.NonPublic | BindingFlags.Static)?.GetValue(null)
                    is IDictionary<string, Assembly> assemblies)
                foreach (var pair in assemblies.Where(pair => pair.Value.GetName().Name == assemblyName
                    && !containers.Any(container => container.Plugin.GetType().Assembly == pair.Value)).ToArray()) assemblies.Remove(pair.Key);
                throw;
            }
            finally
            {
                // Failed loading can still have successfully retired the original instance.
                if (!containers.Any(container => ReferenceEquals(container.Plugin, target))) subscriptions?.Remove(target);
            }
            return true;
        });
        return new { applied = true, action = "hotReload", pluginName = name };
    }
}
