using System.Collections.Concurrent;
using System.Reflection;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using System.Runtime.Loader;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;

namespace TsWebHost;

public partial class TsWebHostPlugin
{
    private readonly ConcurrentQueue<Action> _gameActions = new();
    private readonly SemaphoreSlim _installGate = new(1, 1);
    private readonly CancellationTokenSource _lifetime = new();
    private int _gameThreadId;
    private readonly object _pluginStateLock = new();
    private bool _hasGameTick;
    private readonly Dictionary<string, string?> _staged = new(StringComparer.Ordinal);
    private readonly Dictionary<string, RuntimeRelease> _running = new(StringComparer.Ordinal);
    private PluginReleaseStore Store => new(DataDir, PluginDataRoot);

    private sealed class RuntimeRelease
    {
        public AssemblyLoadContext Context = null!;
        public List<PluginContainer> Containers = new();
        public string? Hash;
        public string Version = "";
        public bool BeforeWorld;
        public List<SharedDependency> Shared = new();
        public List<string> Files = new();
        public HashSet<string> Assemblies = new(StringComparer.OrdinalIgnoreCase);
    }

    private sealed class SharedDependency
    {
        public string AssemblyName { get; set; } = "";
        public string? Provider { get; set; }
        public string? MinimumVersion { get; set; }
        public string Identity { get; set; } = "";
        public string? Sha256 { get; set; }
    }

    // Share game/framework identities; keep each business release isolated so the old
    // assembly can be collected once its hooks, tasks and other external roots are gone.
    private sealed class PluginContext(string key, Dictionary<string, byte[]> files,
        Dictionary<string, Assembly> shared, string sharedManifest) : AssemblyLoadContext($"tsweb:{key}:{Guid.NewGuid()}", true)
    {
        // Captured values survive receiver hot reload without retaining its instance.
        public string SharedManifest => sharedManifest;
        protected override Assembly? Load(AssemblyName name)
        {
            if (name.Name == null) return null;
            if (IsDependencyDll(name.Name + ".dll"))
                return AppDomain.CurrentDomain.GetAssemblies().FirstOrDefault(a => a.GetName().Name == name.Name);
            if (shared.TryGetValue(name.Name, out var dependency)) return dependency;
            if (files.TryGetValue(name.Name, out var bytes)) return LoadFromStream(new MemoryStream(bytes, false));
            return AssemblyLoadContext.Default.Assemblies.FirstOrDefault(a => a.GetName().Name == name.Name);
        }

        public Assembly Open(string name) => Assemblies.FirstOrDefault(a => a.GetName().Name == name)
            ?? LoadFromAssemblyName(new AssemblyName(name));
    }

    private void OnGameUpdate(EventArgs args)
    {
        _gameThreadId = Environment.CurrentManagedThreadId;
        TryAttachRestListener();
        lock (_pluginStateLock)
        {
            _hasGameTick = true;
            foreach (var name in _staged.Where(pair => pair.Value == null).Select(pair => pair.Key).ToArray())
            {
                try
                {
                    var manifest = ReadManifest(name) ?? throw new InvalidDataException("暂存插件清单不存在");
                    var hash = DiskHash(manifest);
                    if (hash == null || hash != manifest.Hash) throw new InvalidDataException("暂存插件文件哈希不一致");
                    LoadBusinessPlugin(name, manifest.Version, manifest.Dlls, hash, manifest.Shared);
                    _staged.Remove(name);
                }
                catch (Exception error)
                {
                    _staged[name] = error.ToString();
                    TShock.Log.ConsoleError($"[TsWebHost] 暂存插件激活失败 {name}: {error.Message}");
                }
            }
        }
        // An install/initialization is one atomic game-thread operation.
        while (_gameActions.TryDequeue(out var action)) action();
    }

    private void OnServerTick() => OnGameUpdate(EventArgs.Empty);

    private async Task<T> OnGameThread<T>(Func<T> action, TimeSpan? timeout = null)
    {
        _lifetime.Token.ThrowIfCancellationRequested();
        if (Environment.CurrentManagedThreadId == _gameThreadId) { lock (_pluginStateLock) return action(); }
        var completion = new TaskCompletionSource<T>(TaskCreationOptions.RunContinuationsAsynchronously);
        var claimed = 0;
        using var deadline = new CancellationTokenSource(timeout ?? TimeSpan.FromSeconds(30));
        using var expired = deadline.Token.Register(() => {
            if (Interlocked.CompareExchange(ref claimed, 1, 0) == 0)
                completion.TrySetException(new TimeoutException(
                    "等待游戏线程超时；请先在 TShock 窗口完成世界选择并启动游戏服，或检查游戏线程是否无响应"));
        });
        using var registration = _lifetime.Token.Register(() => {
            if (Interlocked.CompareExchange(ref claimed, 1, 0) == 0) completion.TrySetCanceled(_lifetime.Token);
        });
        _gameActions.Enqueue(() => {
            // Claim execution against the deadline. A timed-out operation
            // must never run later when the user eventually starts a world.
            if (Interlocked.CompareExchange(ref claimed, 1, 0) != 0) return;
            try { lock (_pluginStateLock) completion.TrySetResult(action()); }
            catch (Exception error) { completion.TrySetException(error); }
        });
        return await completion.Task;
    }

    private static List<PluginContainer> ApiPlugins => (List<PluginContainer>?)typeof(ServerApi)
        .GetField("plugins", BindingFlags.NonPublic | BindingFlags.Static)?.GetValue(null)
        ?? throw new InvalidOperationException("无法访问游戏服插件容器");

    private void AdoptRunningPlugins()
    {
        // /hr load disposes the old receiver, but its business containers remain in
        // ServerApi. Adopt those exact instances instead of initializing duplicates.
        foreach (var directory in Directory.GetDirectories(PluginDataRoot))
        {
            var name = DirectoryPluginName(Path.GetFileName(directory));
            if (name.StartsWith('.') || _running.ContainsKey(name)) continue;
            var manifest = ReadManifest(name);
            if (manifest == null) continue;
            var existing = ApiPlugins.Select(container => (Container: container,
                Context: AssemblyLoadContext.GetLoadContext(container.Plugin.GetType().Assembly)))
                .Where(entry => entry.Context?.IsCollectible == true
                    && (entry.Context.Name?.StartsWith($"tsweb:{name}:", StringComparison.Ordinal) == true
                        || entry.Context.Name == manifest.OriginContext)).ToArray();
            if (existing.Length == 0) continue;
            // An orphaned manifest with no live instance belongs to cold recovery;
            // missing files there must not abort adoption of unrelated live plugins.
            var identities = manifest.Dlls.Select(file => File.Exists(Path.Combine(DataDir, file))
                ? AssemblyName.GetAssemblyName(Path.Combine(DataDir, file)).Name : Path.GetFileNameWithoutExtension(file)).ToHashSet();
            existing = existing.Where(entry => identities.Contains(entry.Container.Plugin.GetType().Assembly.GetName().Name)).ToArray();
            if (existing.Length == 0) continue;
            var contexts = existing.Select(entry => entry.Context!).Distinct().ToArray();
            if (contexts.Length != 1) throw new InvalidOperationException($"插件 {name} 存在多个运行上下文，停止接管");
            var context = contexts[0];
            // 2.0.0's context retained the original release bytes in its constructor
            // capture. Read those bytes: the disk may already contain a different DLL.
            var releaseFiles = RuntimeFiles(context);
            string? runningHash = null;
            if (releaseFiles != null && manifest.Dlls.All(file => releaseFiles.ContainsKey(Path.GetFileNameWithoutExtension(file))))
                runningHash = PluginReleaseStore.Hash(manifest.Dlls.Select(file =>
                    (file, Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(
                        releaseFiles[Path.GetFileNameWithoutExtension(file)])).ToLowerInvariant())));
            _running[name] = new RuntimeRelease {
                Context = context, Containers = existing.Select(entry => entry.Container).ToList(),
                Hash = runningHash, Version = manifest.Version, Files = manifest.Dlls, Assemblies = identities.OfType<string>().ToHashSet(StringComparer.OrdinalIgnoreCase),
                BeforeWorld = releaseFiles != null && CanInitializeBeforeWorld(name, releaseFiles.Values),
                Shared = manifest.UseManifestShared ? manifest.Shared : JsonConvert.DeserializeObject<List<SharedDependency>>(
                    context.GetType().GetProperty("SharedManifest")?.GetValue(context) as string ?? "null") ?? manifest.Shared
            };
            TShock.Log.ConsoleInfo($"[TsWebHost] 已接管运行插件: {name}（{existing.Length} 个实例，未重复初始化）");
        }
    }

    private void StopBusinessPlugin(string name)
    {
        if (!_running.TryGetValue(name, out var release)) return;
        RequireNoConsumers(name);
        release.Hash = null;
        var failures = new List<Exception>();
        foreach (var container in release.Containers.ToArray())
        {
            try
            {
                container.Plugin.Dispose();
                try
                {
                    var observer = AppDomain.CurrentDomain.GetData("tsweb.config-anything.observer");
                    observer?.GetType().GetMethod("PluginDisposed")?.Invoke(observer, new object[] { container.Plugin });
                }
                catch { }
                ApiPlugins.Remove(container); release.Containers.Remove(container);
            }
            catch (Exception error) { failures.Add(error); }
        }
        if (failures.Count > 0) throw new AggregateException("插件清理失败，停止替换", failures);
        _running.Remove(name);
        PublishOwners();
        if (!_running.Values.Any(other => ReferenceEquals(other.Context, release.Context))) release.Context.Unload();
    }

    private void LoadBusinessPlugin(string name, string version, IReadOnlyList<string> files, string hash,
        List<SharedDependency>? dependencies = null)
    {
        if (_running.ContainsKey(name)) throw new InvalidOperationException("旧业务插件尚未清理");
        var bytes = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);
        foreach (var file in files)
        {
            var full = Path.Combine(DataDir, PluginReleaseStore.SafeFile(file));
            if (IsDependencyDll(file)) throw new InvalidDataException($"业务插件包不能替换框架依赖: {file}");
            var identity = AssemblyName.GetAssemblyName(full).Name!;
            if (IsDependencyDll(identity + ".dll")) throw new InvalidDataException($"业务插件不能替换共享程序集: {identity}");
            // Optional loading observer: retain the physical DLL name before construction.
            // Its failure must never prevent an otherwise valid business plugin from loading.
            try
            {
                var observer = AppDomain.CurrentDomain.GetData("tsweb.config-anything.observer");
                observer?.GetType().GetMethod("PrepareAssembly")?.Invoke(observer, new object[] { identity, file });
            }
            catch { }
            bytes.Add(identity, File.ReadAllBytes(full));
        }
        var shared = dependencies ?? new();
        var references = new Dictionary<string, Assembly>(StringComparer.OrdinalIgnoreCase);
        foreach (var dependency in shared)
        {
            if (bytes.ContainsKey(dependency.AssemblyName)) throw new InvalidDataException("共享依赖与包内程序集重复");
            references.Add(dependency.AssemblyName, ResolveShared(name, dependency, pinned: true).Assembly);
        }
        var context = new PluginContext(name, bytes, references, JsonConvert.SerializeObject(shared));
        var release = new RuntimeRelease { Context = context, Version = version, Shared = shared, Files = files.ToList(), Assemblies = bytes.Keys.ToHashSet(StringComparer.OrdinalIgnoreCase),
            BeforeWorld = CanInitializeBeforeWorld(name, bytes.Values) };
        _running[name] = release;
        try
        {
            var game = (Main?)typeof(ServerApi).GetField("game", BindingFlags.NonPublic | BindingFlags.Static)?.GetValue(null);
            foreach (var assemblyName in bytes.Keys)
            foreach (var type in context.Open(assemblyName).GetExportedTypes())
            {
                if (!type.IsSubclassOf(typeof(TerrariaPlugin)) || !type.IsPublic || type.IsAbstract
                    || type.GetCustomAttributes(typeof(ApiVersionAttribute), false).Length == 0) continue;
                var observer = AppDomain.CurrentDomain.GetData("tsweb.config-anything.observer");
                object? scope = null; var success = false;
                try
                {
                    try { scope = observer?.GetType().GetMethod("BeginConstruction")?.Invoke(observer, new object[] { type }); } catch { }
                    if (Activator.CreateInstance(type, game) is not TerrariaPlugin plugin) continue;
                    var container = new PluginContainer(plugin);
                    release.Containers.Add(container);
                    ApiPlugins.Add(container);
                    container.Initialize();
                    success = true;
                }
                finally
                {
                    try { if (scope != null) observer?.GetType().GetMethod("EndConstruction")?.Invoke(observer, new[] { scope, (object)success }); } catch { }
                }
            }
            if (release.Containers.Count == 0) throw new InvalidDataException("DLL 没有可加载的 TerrariaPlugin");
            release.Hash = hash; // Assigned only after every plugin initialized successfully.
            PublishOwners();
            TShock.Log.ConsoleInfo($"[TsWebHost] 业务插件已生效: {name} v{version} sha256={hash}");
        }
        catch
        {
            StopBusinessPlugin(name);
            throw;
        }
    }

    private string? DiskHash(PluginManifest? manifest)
    {
        if (manifest == null || manifest.Dlls.Count == 0) return null;
        try { return PluginReleaseStore.Hash(manifest.Dlls.Select(file => (PluginReleaseStore.SafeFile(file),
            PluginReleaseStore.FileHash(Path.Combine(DataDir, file))))); }
        catch { return null; }
    }

    private static Dictionary<string, byte[]>? RuntimeFiles(AssemblyLoadContext context) => context.GetType()
        .GetFields(BindingFlags.Instance | BindingFlags.NonPublic).Select(field => field.GetValue(context))
        .OfType<Dictionary<string, byte[]>>().SingleOrDefault();

    private static AssemblyName ReadIdentity(byte[] bytes)
    {
        using var stream = new MemoryStream(bytes, false);
        using var pe = new PEReader(stream);
        var reader = pe.GetMetadataReader();
        var definition = reader.GetAssemblyDefinition();
        var identity = new AssemblyName {
            Name = reader.GetString(definition.Name), Version = definition.Version,
            CultureName = definition.Culture.IsNil ? "" : reader.GetString(definition.Culture)
        };
        if (!definition.PublicKey.IsNil) identity.SetPublicKey(reader.GetBlobBytes(definition.PublicKey));
        else identity.SetPublicKeyToken(Array.Empty<byte>());
        return identity;
    }

    // A package may opt into pre-world loading only by declaring the explicit
    // assembly metadata marker. Inspect metadata without executing a constructor
    // or module initializer; unmarked packages retain game-thread staging.
    private static bool CanInitializeBeforeWorld(string name, IEnumerable<byte[]> files)
    {
        var images = files.ToArray();
        if (images.Length != 1) return false;
        using var pe = new PEReader(new MemoryStream(images[0], false));
        var reader = pe.GetMetadataReader();
        var assembly = reader.GetAssemblyDefinition();
        foreach (var handle in assembly.GetCustomAttributes())
        {
            var attribute = reader.GetCustomAttribute(handle);
            if (attribute.Constructor.Kind != HandleKind.MemberReference) continue;
            var constructor = reader.GetMemberReference((MemberReferenceHandle)attribute.Constructor);
            if (constructor.Parent.Kind != HandleKind.TypeReference) continue;
            var type = reader.GetTypeReference((TypeReferenceHandle)constructor.Parent);
            if (reader.GetString(type.Namespace) != "System.Reflection"
                || reader.GetString(type.Name) != "AssemblyMetadataAttribute") continue;
            var value = reader.GetBlobReader(attribute.Value);
            if (value.ReadUInt16() == 1 && value.ReadSerializedString() == "TsWeb.BeforeWorld"
                && value.ReadSerializedString() == "1") return true;
        }
        return false;
    }

    private IEnumerable<(Assembly Assembly, string? Provider, string? Sha256)> SharedCandidates(string consumer, string assemblyName)
    {
        foreach (var (key, release) in _running)
        {
            if (key == consumer) continue;
            var files = RuntimeFiles(release.Context);
            if (files == null || !files.TryGetValue(assemblyName, out var bytes)) continue;
            if (!release.Assemblies.Contains(assemblyName)) continue;
            var assembly = release.Context.Assemblies.FirstOrDefault(a => a.GetName().Name == assemblyName)
                ?? release.Context.LoadFromAssemblyName(new AssemblyName(assemblyName));
            yield return (assembly, key, Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(bytes)).ToLowerInvariant());
        }
        // Native plugins and their default-context libraries may also provide dependencies.
        var managed = _running.Values.Select(release => release.Context).ToHashSet();
        var active = ApiPlugins.Select(c => c.Plugin.GetType().Assembly).ToHashSet();
        foreach (var assembly in active
            .Concat(AssemblyLoadContext.Default.Assemblies).Distinct())
        {
            if (!string.Equals(assembly.GetName().Name, assemblyName, StringComparison.OrdinalIgnoreCase)
                || managed.Contains(AssemblyLoadContext.GetLoadContext(assembly)!)) continue;
            // A disposed native plugin can remain in Default forever; it is no longer a provider.
            if (!active.Contains(assembly))
            {
                bool isPlugin;
                try { isPlugin = assembly.GetExportedTypes().Any(t => t.IsSubclassOf(typeof(TerrariaPlugin))); }
                catch { continue; }
                if (isPlugin) continue;
            }
            string? sha = null;
            try
            {
                if (!string.IsNullOrEmpty(assembly.Location))
                {
                    var bytes = File.ReadAllBytes(assembly.Location);
                    using var pe = new PEReader(new MemoryStream(bytes, false));
                    var reader = pe.GetMetadataReader();
                    if (reader.GetGuid(reader.GetModuleDefinition().Mvid) == assembly.ManifestModule.ModuleVersionId)
                        sha = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(bytes)).ToLowerInvariant();
                }
            }
            catch { }
            yield return (assembly, null, sha);
        }
    }

    private (Assembly Assembly, SharedDependency Dependency) ResolveShared(string consumer, SharedDependency request, bool pinned = false)
    {
        var name = request.AssemblyName;
        if (string.IsNullOrWhiteSpace(name) || name.Length > 200 || new AssemblyName(name).Name != name
            || name.IndexOfAny(['/', '\\', ':', '\r', '\n']) >= 0 || IsDependencyDll(name + ".dll"))
            throw new InvalidDataException("共享依赖名称无效");
        var candidates = SharedCandidates(consumer, name).ToArray();
        if (pinned) candidates = candidates.Where(c => c.Provider == request.Provider).ToArray();
        if (candidates.Length != 1)
            throw new InvalidDataException($"共享依赖 {name} 的提供方不存在或不唯一，请先加载或消除重复插件");
        var candidate = candidates[0];
        if ((!string.IsNullOrEmpty(request.Identity) && candidate.Assembly.FullName != request.Identity)
            || (request.Sha256 != null && candidate.Sha256 != request.Sha256))
            throw new InvalidDataException($"共享依赖 {name} 与已加载版本或 DLL 内容不一致，请先更新提供方");
        if (request.MinimumVersion != null)
        {
            var plugins = ApiPlugins.Where(c => c.Plugin.GetType().Assembly == candidate.Assembly).ToArray();
            static Version Normalized(Version v) => new(v.Major, v.Minor, Math.Max(0, v.Build), Math.Max(0, v.Revision));
            if (!Version.TryParse(request.MinimumVersion, out var minimum) || plugins.Length == 0
                || plugins.Any(c => Normalized(c.Plugin.Version) < Normalized(minimum)))
                throw new InvalidDataException($"共享依赖 {name} 的插件版本过旧，请先更新提供方");
        }
        return (candidate.Assembly, new SharedDependency {
            AssemblyName = name, Provider = candidate.Provider, MinimumVersion = request.MinimumVersion,
            Identity = candidate.Assembly.FullName!, Sha256 = candidate.Sha256
        });
    }

    private void RequireNoConsumers(string provider)
    {
        var consumers = _running.Where(pair => pair.Key != provider && pair.Value.Shared.Any(d => d.Provider == provider))
            .Select(pair => string.Join("/", pair.Value.Containers.Select(c => c.Plugin.Name).DefaultIfEmpty(pair.Key))).ToArray();
        if (consumers.Length > 0)
            throw new InvalidOperationException($"无法更新或卸载：{string.Join("、", consumers)} 正在共享此插件包的依赖，请先卸载这些使用方");
    }

    private PluginManifest? ReadManifest(string name) => PluginManifest.Read(Path.Combine(PluginDataRoot, name, ManifestFileName));

    private static string ExternalKey(string assembly) => "external-" + Convert.ToHexString(
        System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(assembly))).ToLowerInvariant()[..20];

    private void PublishOwners()
    {
        var owners = new ConcurrentDictionary<Assembly, string>();
        foreach (var (key, release) in _running)
        foreach (var assembly in release.Context.Assemblies.Where(a => release.Assemblies.Contains(a.GetName().Name!))) owners[assembly] = key;
        AppDomain.CurrentDomain.SetData("tsweb.plugin-owners", owners);
    }

    private static string[] References(byte[] bytes)
    {
        using var pe = new PEReader(new MemoryStream(bytes, false));
        var reader = pe.GetMetadataReader();
        return reader.AssemblyReferences.Select(handle => reader.GetString(reader.GetAssemblyReference(handle).Name)).ToArray();
    }

    private void NormalizeExternalPackages()
    {
        // Split bundled native plugins into logical packages without touching live instances.
        // Their original ALC remains alive until its last logical owner has been released.
        var next = _running.ToDictionary(pair => pair.Key, pair => new RuntimeRelease {
            Context = pair.Value.Context, Containers = pair.Value.Containers.ToList(), Hash = pair.Value.Hash,
            Version = pair.Value.Version, Shared = pair.Value.Shared.ToList(), Files = pair.Value.Files.ToList(),
            Assemblies = pair.Value.Assemblies.ToHashSet(StringComparer.OrdinalIgnoreCase)
        });
        var moved = new Dictionary<(string Provider, string Assembly), string>();
        var changed = new HashSet<string>();
        foreach (var (key, original) in _running)
        {
            if (!key.StartsWith("external-", StringComparison.Ordinal)) continue;
            var pluginGroups = original.Containers.GroupBy(c => c.Plugin.GetType().Assembly.GetName().Name!).ToArray();
            if (pluginGroups.Length < 2 || !pluginGroups.Any(group => ExternalKey(group.Key) == key)) continue;
            if (original.Hash == null || original.Hash != DiskHash(ReadManifest(key))) continue;
            var bytes = RuntimeFiles(original.Context) ?? throw new InvalidOperationException("无法读取运行包的程序集清单");
            var owned = original.Files.ToDictionary(file => AssemblyName.GetAssemblyName(Path.Combine(DataDir, file)).Name!, file => file, StringComparer.OrdinalIgnoreCase);
            var assignments = owned.Keys.ToDictionary(name => name, _ => key, StringComparer.OrdinalIgnoreCase);
            var pluginNames = pluginGroups.Select(group => group.Key).ToHashSet(StringComparer.OrdinalIgnoreCase);
            foreach (var group in pluginGroups.Where(group => ExternalKey(group.Key) != key))
            {
                var provider = ExternalKey(group.Key);
                if (next.ContainsKey(provider) || ReadManifest(provider) != null) throw new InvalidOperationException($"独立依赖包 {group.Key} 已存在，停止迁移");
                assignments[group.Key] = provider;
                var visited = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                void AssignLibraries(string name)
                {
                    if (!visited.Add(name) || !bytes.TryGetValue(name, out var content)) return;
                    foreach (var reference in References(content))
                    {
                        if (!owned.ContainsKey(reference) || pluginNames.Contains(reference)) continue;
                        if (assignments[reference] == key) assignments[reference] = provider;
                        AssignLibraries(reference);
                    }
                }
                AssignLibraries(group.Key);
                next[provider] = new RuntimeRelease { Context = original.Context, Containers = group.ToList(), Version = group.First().Plugin.Version.ToString() };
                changed.Add(provider);
            }
            foreach (var partition in assignments.GroupBy(pair => pair.Value))
            {
                var release = next[partition.Key];
                release.Files = partition.Select(pair => owned[pair.Key]).ToList();
                release.Assemblies = partition.Select(pair => pair.Key).ToHashSet(StringComparer.OrdinalIgnoreCase);
                release.Containers = original.Containers.Where(c => release.Assemblies.Contains(c.Plugin.GetType().Assembly.GetName().Name!)).ToList();
                release.Hash = PluginReleaseStore.Hash(release.Files.Select(file => (file, PluginReleaseStore.FileHash(Path.Combine(DataDir, file)))));
                release.Shared = original.Shared.Where(d => release.Assemblies.Any(name => References(bytes[name]).Contains(d.AssemblyName))).ToList();
                foreach (var name in release.Assemblies)
                foreach (var reference in References(bytes[name]))
                {
                    if (!assignments.TryGetValue(reference, out var provider) || provider == partition.Key
                        || release.Shared.Any(d => d.AssemblyName == reference)) continue;
                    var assembly = original.Context.Assemblies.FirstOrDefault(a => a.GetName().Name == reference)
                        ?? original.Context.LoadFromAssemblyName(new AssemblyName(reference));
                    release.Shared.Add(new SharedDependency { AssemblyName = reference, Provider = provider,
                        Identity = assembly.FullName!, Sha256 = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(bytes[reference])).ToLowerInvariant() });
                }
                changed.Add(partition.Key);
            }
            foreach (var (assembly, provider) in assignments) if (provider != key) moved[(key, assembly)] = provider;
        }
        foreach (var (key, release) in next)
        {
            release.Shared = release.Shared.Select(dependency => {
                if (dependency.Provider == null || !moved.TryGetValue((dependency.Provider, dependency.AssemblyName), out var provider)) return dependency;
                changed.Add(key);
                return new SharedDependency { AssemblyName = dependency.AssemblyName, Provider = provider, MinimumVersion = dependency.MinimumVersion,
                    Identity = dependency.Identity, Sha256 = dependency.Sha256 };
            }).OrderBy(d => d.AssemblyName, StringComparer.Ordinal).ToList();
        }
        // A cyclic dependency must keep its old package rather than become unrestorable.
        var pending = next.Keys.ToHashSet();
        while (pending.Count > 0)
        {
            var ready = pending.Where(key => next[key].Shared.All(d => d.Provider == null || !pending.Contains(d.Provider))).ToArray();
            if (ready.Length == 0) { PublishOwners(); return; }
            foreach (var key in ready) pending.Remove(key);
        }
        if (changed.Count > 0)
        {
            var manifests = changed.ToDictionary(key => key, key => JsonConvert.SerializeObject(new PluginManifest {
                Name = key, Version = next[key].Version, Dlls = next[key].Files, Hash = next[key].Hash,
                Shared = next[key].Shared, OriginContext = next[key].Context.Name, UseManifestShared = true
            }, Formatting.Indented));
            Store.RewriteManifests(manifests);
            _running.Clear(); foreach (var (key, release) in next) _running.Add(key, release);
            TShock.Log.ConsoleInfo($"[TsWebHost] 已更新 {changed.Count} 个外部插件包的独立归属（保留运行实例）");
        }
        PublishOwners();
    }

    private string DirectoryPluginName(string name)
    {
        var declared = ReadManifest(name)?.Name;
        return !string.IsNullOrEmpty(declared) && string.Equals(declared, name,
            OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal) ? declared : name;
    }

    // Reading deployment state must work while the server is at world selection.
    // Serialize with lifecycle/disk mutations; never enqueue reads on a dormant game loop.
    public Task<object[]> InventoryAsync()
    {
      lock (_pluginStateLock) {
        var names = Directory.GetDirectories(PluginDataRoot).Select(dir => DirectoryPluginName(Path.GetFileName(dir)))
            .Where(name => name != null && !name.StartsWith('.') && ReadManifest(name) != null).Cast<string>()
            .Concat(_running.Keys).Distinct().ToArray();
        return Task.FromResult(names.Select(name => {
            _running.TryGetValue(name, out var running);
            return (object)new { name, runningHash = running?.Hash, installedHash = DiskHash(ReadManifest(name)), version = running?.Version,
                activation = _staged.TryGetValue(name, out var failure) ? (failure == null ? "waiting-for-world" : "failed") : null,
                activationReason = _staged.TryGetValue(name, out var stagedFailure) && stagedFailure == null
                    ? "此插件未声明 TsWeb.BeforeWorld=1；为避免在世界对象尚未建立时执行插件构造和初始化，已部署文件暂存到首次游戏线程。"
                    : null,
                activationError = failure,
                sharedDependencies = running?.Shared.Select(d => new { assemblyName = d.AssemblyName, provider = d.Provider, minimumVersion = d.MinimumVersion }).ToArray() };
        }).ToArray());
      }
    }

    public Task<(bool ok, string error)> InstallPluginAsync(string name, string version, JArray dlls, string hash)
        => InstallReleaseAsync(name, version, dlls, hash, null);

    // Keep the existing SSE protocol usable independently of the newer sync protocol.
    public Task<(bool ok, string error)> InstallPluginAsync(string name, string version, JArray dlls)
        => InstallPluginAsync(name, version, dlls, PluginReleaseStore.Hash(dlls.Select(file =>
            (Path.GetFileName(((string?)file["fileName"] ?? "").Replace('\\', '/')), (string?)file["sha256"] ?? ""))));

    public Task<(bool ok, string error)> InstallExternalPluginAsync(string name, string version, JArray dlls, string hash, JArray sharedDependencies)
        => InstallReleaseAsync(name, version, dlls, hash, sharedDependencies);

    private async Task<(bool ok, string error)> InstallReleaseAsync(string name, string version, JArray dlls, string hash, JArray? sharedDependencies)
    {
        await _installGate.WaitAsync(_lifetime.Token);
        try
        {
            PluginReleaseStore.ValidateName(name);
            if (name.Equals("tsweb-host", StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("加载器不参与业务插件更新");
            var files = dlls.Select(token => {
                var file = PluginReleaseStore.SafeFile(Path.GetFileName(((string?)token["fileName"] ?? "").Replace('\\', '/')));
                if (IsDependencyDll(file) || file.Equals("TsWebHost.dll", StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("业务更新不能覆盖加载器或游戏框架");
                return new PluginReleaseStore.Blob(file, Convert.FromBase64String((string?)token["base64"] ?? ""), (string?)token["sha256"] ?? "");
            }).ToArray();
            PluginReleaseStore.Validate(hash, files);
            var identities = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var file in files)
            {
                var identity = ReadIdentity(file.Bytes);
                if (identity.Name == null || IsDependencyDll(identity.Name + ".dll"))
                    throw new InvalidDataException("业务插件不能替换共享程序集");
                if (!identities.Add(identity.Name)) throw new InvalidDataException("插件包包含重复程序集身份");
            }
            (bool ok, string error) ApplyRelease(bool stage) {
                var shared = new List<SharedDependency>();
                if (sharedDependencies != null)
                {
                    if (sharedDependencies.Count > 100) throw new InvalidDataException("共享依赖过多");
                    foreach (var token in sharedDependencies)
                    {
                        var request = new SharedDependency {
                            AssemblyName = (string?)token["assemblyName"] ?? "",
                            MinimumVersion = (string?)token["minimumVersion"]
                        };
                        shared.Add(ResolveShared(name, request).Dependency);
                    }
                    var owned = new List<PluginReleaseStore.Blob>();
                    foreach (var file in files)
                    {
                        var identity = ReadIdentity(file.Bytes);
                        var candidates = SharedCandidates(name, identity.Name!).ToArray();
                        if (candidates.Length == 0) { owned.Add(file); continue; }
                        // Main DLL always belongs to this package. External keys use the main identity.
                        var key = "external-" + Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(
                            System.Text.Encoding.UTF8.GetBytes(identity.Name!))).ToLowerInvariant()[..20];
                        if (key == name) throw new InvalidDataException("主插件已由其他插件包加载，不能覆盖");
                        var candidate = ResolveShared(name, new SharedDependency {
                            AssemblyName = identity.Name!, Identity = identity.FullName!, Sha256 = file.Sha256
                        });
                        if (shared.Any(d => d.AssemblyName.Equals(identity.Name, StringComparison.OrdinalIgnoreCase)))
                            throw new InvalidDataException("共享依赖声明重复");
                        shared.Add(candidate.Dependency);
                    }
                    files = owned.ToArray();
                    if (files.Length == 0) throw new InvalidDataException("插件包缺少独立主 DLL");
                    hash = PluginReleaseStore.Hash(files.Select(f => (f.FileName, f.Sha256)));
                }
                if (shared.Select(d => d.AssemblyName).Distinct(StringComparer.OrdinalIgnoreCase).Count() != shared.Count)
                    throw new InvalidDataException("共享依赖声明重复");
                shared = shared.OrderBy(d => d.AssemblyName, StringComparer.Ordinal).ToList();
                var old = ReadManifest(name);
                var oldHash = DiskHash(old);
                var running = _running.GetValueOrDefault(name);
                if (stage && oldHash == hash && _staged.TryGetValue(name, out var pending) && pending == null) return (true, "");
                if (running?.Hash == hash && oldHash == hash
                    && JsonConvert.SerializeObject(running.Shared) == JsonConvert.SerializeObject(shared)) return (true, "");
                RequireNoConsumers(name);
                var manifest = new PluginManifest { Name = name, Version = version, Dlls = files.Select(f => f.FileName).ToList(), Hash = hash, Shared = shared };
                Store.Apply(name, hash, files, JsonConvert.SerializeObject(manifest, Formatting.Indented),
                    () => { if (!stage) StopBusinessPlugin(name); },
                    () => { if (!stage) LoadBusinessPlugin(name, version, manifest.Dlls, hash, shared); },
                    // Restore an old runtime only if it was actually running.
                    // A previous staged release must stay staged after rollback.
                    () => { if (!stage && running != null && old != null && oldHash != null) LoadBusinessPlugin(name, old.Version, old.Dlls, oldHash, old.Shared); });
                if (stage) {
                    _staged[name] = null;
                    TShock.Log.ConsoleInfo($"[TsWebHost] 插件已接收并校验: {name} sha256={hash}；等待游戏线程激活");
                } else _staged.Remove(name);
                if (sharedDependencies != null) NormalizeExternalPackages();
                return (true, "");
            }
            lock (_pluginStateLock)
            {
                if (!_hasGameTick)
                {
                    var running = _running.GetValueOrDefault(name);
                    if ((running == null || running.BeforeWorld) && CanInitializeBeforeWorld(name, files.Select(file => file.Bytes)))
                        return ApplyRelease(stage: false);
                    if (running == null) return ApplyRelease(stage: true);
                }
            }
            return await OnGameThread(() => ApplyRelease(stage: false));
        }
        catch (Exception error) { return (false, error.ToString()); }
        finally { _installGate.Release(); }
    }

    public Task<(bool ok, string error)> UnloadPluginAsync(string name)
    {
      (bool ok, string error) Remove() {
        try
        {
            PluginReleaseStore.ValidateName(name);
            StopBusinessPlugin(name);
            // Removing a business plugin keeps all user configuration and data.
            var manifest = ReadManifest(name);
            if (manifest != null) foreach (var file in manifest.Dlls) File.Delete(Path.Combine(DataDir, PluginReleaseStore.SafeFile(file)));
            File.Delete(Path.Combine(PluginDataRoot, name, ManifestFileName));
            _staged.Remove(name);
            return (true, "");
        }
        catch (Exception error) { return (false, error.Message); }
      }
      lock (_pluginStateLock) { if (!_hasGameTick && (!_running.TryGetValue(name, out var running) || running.BeforeWorld)) return Task.FromResult(Remove()); }
      return OnGameThread(Remove);
    }

    public (bool ok, string error) UnloadPlugin(string name) => UnloadPluginAsync(name).GetAwaiter().GetResult();

    public Task<object> RunPluginActionAsync(Func<object> action) => OnGameThread(action);

    public string? NativeRestartBlockReason(string assemblyName)
    {
        var consumers = _running.Values.Where(release => release.Shared.Any(dependency => dependency.Provider == null
            && dependency.AssemblyName.Equals(assemblyName, StringComparison.OrdinalIgnoreCase)))
            .SelectMany(release => release.Containers.Select(container => container.Plugin.Name))
            .Concat(ApiPlugins.Where(container => !string.Equals(container.Plugin.GetType().Assembly.GetName().Name,
                    assemblyName, StringComparison.OrdinalIgnoreCase)
                && container.Plugin.GetType().Assembly.GetReferencedAssemblies().Any(reference =>
                    string.Equals(reference.Name, assemblyName, StringComparison.OrdinalIgnoreCase)))
                .Select(container => container.Plugin.Name)).Distinct().ToArray();
        return consumers.Length == 0 ? null : $"{string.Join("、", consumers)} 正在使用此原生插件的程序集，请先卸载使用方";
    }

    // Called on the game thread by the config foundation; no arbitrary commands are accepted.
    public string? RestartBlockReason(string name)
    {
        if (!_running.TryGetValue(name, out var release)) return "目标插件不由此宿主管理";
        if (name is "config-anything" or "tsweb-host") return "配置基础件和宿主不能从配置页热重载";
        if (release.Containers.Count != 1) return "插件包包含多个插件，不能从单个配置页整体热重载";
        try { RequireNoConsumers(name); } catch (Exception error) { return error.Message; }
        var manifest = ReadManifest(name);
        if (manifest == null || release.Hash == null || DiskHash(manifest) != release.Hash
            || (!string.IsNullOrEmpty(manifest.Hash) && manifest.Hash != release.Hash))
            return "插件文件与当前运行版本不一致，请先完成部署";
        return null;
    }

    public async Task<(bool ok, string error)> RestartPluginAsync(string name)
    {
        await _installGate.WaitAsync(_lifetime.Token);
        try
        {
            return await OnGameThread(() => {
                PluginReleaseStore.ValidateName(name);
                if (RestartBlockReason(name) is { } reason) throw new InvalidOperationException(reason);
                var release = _running[name];
                var hash = release.Hash!;
                var manifest = ReadManifest(name)!;
                var files = manifest.Dlls.Select(file => new PluginReleaseStore.Blob(file,
                    File.ReadAllBytes(Path.Combine(DataDir, file)), PluginReleaseStore.FileHash(Path.Combine(DataDir, file)))).ToArray();
                var committed = new PluginManifest { Name = name, Version = release.Version, Dlls = manifest.Dlls,
                    Hash = hash, Shared = release.Shared };
                Store.Apply(name, hash, files, JsonConvert.SerializeObject(committed, Formatting.Indented),
                    () => StopBusinessPlugin(name),
                    () => LoadBusinessPlugin(name, release.Version, manifest.Dlls, hash, release.Shared),
                    () => LoadBusinessPlugin(name, release.Version, manifest.Dlls, hash, release.Shared));
                return (true, "");
            });
        }
        catch (Exception error) { return (false, error.ToString()); }
        finally { _installGate.Release(); }
    }
}
