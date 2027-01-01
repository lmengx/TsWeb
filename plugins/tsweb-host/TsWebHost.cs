using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;

namespace TsWebHost
{
    /// <summary>
    /// Plugin lifecycle and deployment through the existing authenticated TShock REST listener.
    /// DLL uploads use REST POST; inventory and acknowledgements use REST SSE.
    /// No independent listener and no game-to-panel callback connection.
    /// </summary>
    [ApiVersion(2, 1)]
    public partial class TsWebHostPlugin : TerrariaPlugin
    {
        public override string Author => "lmx12330";
        public override string Description => "TSWeb 后端插件下发接收端（SSE + DLL 热加载）";
        public override string Name => "TsWebHost";
        public override Version Version => new(2, 3, 5, 0);

        public TsWebHostPlugin(Main game) : base(game) { }

        // DLL 平铺落盘目录：<服务器根>/ServerPlugins/tsweb/（TShock 标准插件目录的 tsweb 子目录，DLL 直接平铺）
        private static readonly string ServerRoot = Path.GetDirectoryName(TShock.SavePath) ?? ".";
        private static readonly string DataDir = Path.Combine(ServerRoot, "ServerPlugins", "tsweb");
        // 各插件配置/数据目录：<tshock>/tsweb/<插件名>/（manifest.json 记录平铺 DLL 归属）
        private static readonly string PluginDataRoot = Path.Combine(TShock.SavePath, "tsweb");
        private static readonly string ManifestFileName = "manifest.json";
        public override void Initialize()
        {
            // A third-party loader may leave a container behind when Initialize throws.
            // Retire stale receivers before attaching REST routes or adopting business instances.
            foreach (var previous in ApiPlugins.Where(c => !ReferenceEquals(c.Plugin, this)
                && c.Plugin.GetType().Assembly.GetName().Name == GetType().Assembly.GetName().Name).ToArray())
            {
                previous.Plugin.Dispose();
                ApiPlugins.Remove(previous);
            }
            Directory.CreateDirectory(DataDir);
            Directory.CreateDirectory(PluginDataRoot);
            lock (_pluginStateLock) {
            // First-install injection can occur while the main thread is waiting
            // at world selection. The injecting worker is never a game thread.
            // Some compatible test/runtime builds do not expose gameMenu as a
            // compile-time field. Reflection keeps startup injection compatible
            // while still identifying the world-selection phase when available.
            _gameThreadId = IsGameMenu() ? 0 : Environment.CurrentManagedThreadId;
            ServerApi.Hooks.GameUpdate.Register(this, OnGameUpdate);
            // 1.4.5 skips Main.Update when nobody is connected. Its third-party
            // tick still runs on the server thread, so plugin inventory/install must use it too.
            Main.OnTickForThirdPartySoftwareOnly += OnServerTick;
            Store.Recover();
            AdoptRunningPlugins();
            NormalizeExternalPackages();
            StartRestTransport();
            // TShock 重启后恢复之前下发并落盘的插件（扫描 tshock/tsweb/*/manifest.json 重新加载）
            LoadPersistedPlugins();
            NormalizeExternalPackages();
            }
        }

        private static bool IsGameMenu()
        {
            var field = typeof(Main).GetField("gameMenu", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic);
            return field?.GetValue(null) is bool value && value;
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                _lifetime.Cancel();
                ServerApi.Hooks.GameUpdate.Deregister(this, OnGameUpdate);
                Main.OnTickForThirdPartySoftwareOnly -= OnServerTick;
                while (_gameActions.TryDequeue(out var action)) action();
                StopRestTransport();
            }
            base.Dispose(disposing);
        }

        // ═══════════════ 启动恢复（TShock 重启后加载已落盘插件）═══════════════

        /// <summary>
        /// 扫描插件数据目录（tshock/tsweb/*/manifest.json）下已落盘的插件并重新加载。
        /// 每个插件一个数据目录（名称 = 插件名），manifest.json 记录其平铺在 ServerPlugins/tsweb/ 的 DLL 文件名。
        /// 幂等：已加载（LoadedPlugins 含 key）的跳过；无有效 DLL 的插件仅告警。
        /// </summary>
        private void LoadPersistedPlugins()
        {
            var pending = new Dictionary<string, PluginManifest>(StringComparer.Ordinal);
            foreach (var dir in Directory.GetDirectories(PluginDataRoot))
            {
                var name = DirectoryPluginName(Path.GetFileName(dir));
                if (name.StartsWith('.') || _running.ContainsKey(name)) continue;
                var manifest = ReadManifest(name);
                if (manifest != null) pending[name] = manifest;
            }
            while (pending.Count > 0)
            {
                var ready = pending.Where(pair => pair.Value.Shared.All(d => d.Provider == null || !pending.ContainsKey(d.Provider))).ToArray();
                if (ready.Length == 0)
                {
                    TShock.Log.ConsoleError($"[TsWebHost] 共享依赖循环，恢复停止: {string.Join(", ", pending.Keys)}");
                    break;
                }
                foreach (var (name, manifest) in ready)
                {
                    pending.Remove(name);
                    try
                    {
                        var hash = DiskHash(manifest) ?? throw new InvalidDataException("插件文件不完整");
                        if (!string.IsNullOrEmpty(manifest.Hash) && manifest.Hash != hash)
                            throw new InvalidDataException("插件文件与清单哈希不一致，等待后端修复");
                        var images = manifest.Dlls.Select(file => File.ReadAllBytes(Path.Combine(DataDir, PluginReleaseStore.SafeFile(file))));
                        if (!_hasGameTick && !CanInitializeBeforeWorld(name, images))
                            _staged[name] = null;
                        else LoadBusinessPlugin(name, manifest.Version, manifest.Dlls, hash, manifest.Shared);
                    }
                    catch (Exception error) { TShock.Log.ConsoleError($"[TsWebHost] 恢复失败 {name}: {error.Message}"); }
                }
            }
        }

        private static readonly string[] KnownFrameworkLibs =
        {
            "TShock", "Newtonsoft", "OTAPI", "TerrariaServer", "Terraria",
            "HttpServer", "ModFramework", "MonoMod", "log4net",
            "System.", "Microsoft.", "netstandard", "TsWebHost",
        };

        private static bool IsDependencyDll(string fileName)
        {
            var baseName = Path.GetFileNameWithoutExtension(fileName);
            foreach (var prefix in KnownFrameworkLibs)
            {
                if (baseName.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                    return true;
            }
            return false;
        }

        private static string SanitizeName(string name)
        {
            var chars = name.ToCharArray().Where(c => char.IsLetterOrDigit(c) || c is '-' or '_' or '.').ToArray();
            return new string(chars);
        }

        // ═══════════════ 插件 manifest（tshock/tsweb/<插件名>/manifest.json）═══════════════

        /// <summary>
        /// 插件落盘清单：记录插件在 ServerPlugins/tsweb/ 平铺目录下的 DLL 文件名。
        /// 供 TShock 重启后恢复加载与卸载时按清单删除 DLL。
        /// </summary>
        private sealed class PluginManifest
        {
            public string Name { get; set; } = "";
            public string Version { get; set; } = "";
            public List<string> Dlls { get; set; } = new();
            public string? Hash { get; set; }
            public List<SharedDependency> Shared { get; set; } = new();
            public string? OriginContext { get; set; }
            public bool UseManifestShared { get; set; }

            public static PluginManifest? Read(string path)
            {
                try
                {
                    if (!File.Exists(path)) return null;
                    return JsonConvert.DeserializeObject<PluginManifest>(File.ReadAllText(path));
                }
                catch (Exception ex)
                {
                    TShock.Log.ConsoleError($"[TsWebHost] manifest 读取失败 {path}: {ex.Message}");
                    return null;
                }
            }

            public static void Write(string path, string name, string version, List<string> dlls)
            {
                var manifest = new PluginManifest { Name = name, Version = version, Dlls = dlls };
                File.WriteAllText(path, JsonConvert.SerializeObject(manifest, Formatting.Indented));
            }
        }

    }
}
