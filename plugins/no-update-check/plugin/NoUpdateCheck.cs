using System;
using System.Diagnostics;
using System.Net;
using System.Net.Http;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;

namespace NoUpdateCheck
{
    /// <summary>
    /// NoUpdateCheck —— 关闭 TShock 内置的远端更新检查。
    ///
    /// 背景（行号以 TShock 6.1.0.0 源码为例）：
    ///   - TShock.cs:1052        无条件执行 `UpdateManager = new UpdateManager();`
    ///   - UpdateManager.cs:52-66 构造函数里启动后台线程 "TShock Update Thread"，
    ///                            循环 `Task.Delay(30 分钟)` → CheckForUpdatesAsync
    ///   - UpdateManager.cs:112   `_client.GetAsync("https://update.tshock.co/latest/")`（5 秒超时）
    ///   - UpdateManager.cs:88    失败时退避为每 5 分钟重试，并打印完整异常堆栈
    ///   - 配置里没有任何开关；后台线程也无法安全终止（.NET Core 不再支持 Thread.Abort）
    ///
    /// 做法：
    ///   不杀线程，而是用反射把 UpdateManager 的私有字段 `_client` 换成一个本地假客户端，
    ///   它总是返回 200 + {"version":"0.0.0.0"}。
    ///   于是 ServerIsOutOfDateAsync 里的 `TShock.VersionNum.CompareTo(version) < 0`
    ///   恒为 false → 不判定过期、不通知管理员、不抛异常、不写日志，且不产生任何网络访问。
    ///
    /// 不修改 TShock 的任何文件、不修改任何配置。
    /// 卸载（删除 DLL 或 /hr unload）后即完全恢复原行为。
    /// 反射失败时只写一行日志并放弃，服务器行为保持不变。
    /// </summary>
    [ApiVersion(2, 1)]
    public class NoUpdateCheckPlugin : TerrariaPlugin
    {
        private const string UpdateManagerTypeName = "TShockAPI.UpdateManager";
        private const string ClientFieldName = "_client";

        // 保存原始对象，Dispose 时还原（便于 /hr unload 后彻底回到原行为）
        private object? _manager;
        private FieldInfo? _clientField;
        private HttpClient? _originalClient;
        private HttpClient? _replacementClient;
        private bool _waitingForWorld;

        public override string Name => "NoUpdateCheck";
        public override string Author => "local";
        public override string Description => "关闭 TShock 内置的远端更新检查（update.tshock.co），不改动任何文件";
        public override Version Version => new(1, 0, 0, 0);

        public NoUpdateCheckPlugin(Main game) : base(game) { }

        public override void Initialize()
        {
            // TShock creates UpdateManager in GamePostInitialize; the first game
            // update runs after all world initialization handlers have completed.
            var managerType = typeof(TShock).Assembly.GetType(UpdateManagerTypeName, false);
            if (managerType != null && GetManagerInstance(managerType) == null)
            {
                _waitingForWorld = true;
                ServerApi.Hooks.GameUpdate.Register(this, OnFirstGameUpdate);
                Log("[NoUpdateCheck] 等待世界初始化完成后接管更新检查", TraceLevel.Info);
                return;
            }

            InstallAndLog();
        }

        private void OnFirstGameUpdate(EventArgs args)
        {
            ServerApi.Hooks.GameUpdate.Deregister(this, OnFirstGameUpdate);
            _waitingForWorld = false;
            InstallAndLog();
        }

        private void InstallAndLog()
        {
            try
            {
                if (Install())
                {
                    Log("[NoUpdateCheck] 已接管更新检查：不再访问 update.tshock.co，也不会再产生更新检查日志",
                        TraceLevel.Info);
                }
                else
                {
                    Log("[NoUpdateCheck] 未定位到 UpdateManager（成员可能已改名），未做任何改动，服务器行为不变",
                        TraceLevel.Warning);
                }
            }
            catch (Exception ex)
            {
                Log("[NoUpdateCheck] 安装失败，未做任何改动，服务器行为不变: " + ex.Message,
                    TraceLevel.Error);
            }
        }

        /// <summary>把 UpdateManager 的 HttpClient 换成本地假客户端。返回是否成功。</summary>
        private bool Install()
        {
            var managerType = typeof(TShock).Assembly.GetType(UpdateManagerTypeName, throwOnError: false);
            if (managerType == null) return false;

            var manager = GetManagerInstance(managerType);
            if (manager == null) return false;

            var clientField = FindClientField(managerType);
            if (clientField == null) return false;

            // 已被接替过（例如热重载后又加载了一次）就不重复替换，
            // 避免把假客户端当成"原始对象"存起来，导致卸载时还原成假的
            if (ReferenceEquals(clientField.GetValue(manager), _replacementClient) && _replacementClient != null)
                return true;
            if (IsStub(clientField.GetValue(manager) as HttpClient))
                throw new InvalidOperationException("已有另一个 NoUpdateCheck 实例接管，请先卸载旧实例");

            _manager = manager;
            _clientField = clientField;
            _originalClient = clientField.GetValue(manager) as HttpClient;
            var replacement = new StubHttpClient();
            try { clientField.SetValue(manager, replacement); }
            catch { replacement.Dispose(); throw; }
            _replacementClient = replacement;
            return true;
        }

        /// <summary>判断某个客户端是不是本插件装的假客户端（按类型名，兼容热重载后类型标识变化）。</summary>
        private static bool IsStub(HttpClient? client)
            => client != null && client.GetType().Name == nameof(StubHttpClient);

        /// <summary>取 UpdateManager 实例：优先 TShock.UpdateManager 字段，找不到则按类型扫静态字段。</summary>
        private static object? GetManagerInstance(Type managerType)
        {
            var field = typeof(TShock).GetField("UpdateManager",
                BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static);
            if (field != null && managerType.IsAssignableFrom(field.FieldType))
                return field.GetValue(null);

            foreach (var fi in typeof(TShock).GetFields(
                BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static))
            {
                if (fi.FieldType == managerType) return fi.GetValue(null);
            }
            return null;
        }

        /// <summary>找持有 HttpClient 的字段：优先 _client，否则退化为按类型找第一个。</summary>
        private static FieldInfo? FindClientField(Type managerType)
        {
            var named = managerType.GetField(ClientFieldName,
                BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);
            if (named != null && typeof(HttpClient).IsAssignableFrom(named.FieldType))
                return named;

            foreach (var fi in managerType.GetFields(
                BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic))
            {
                if (typeof(HttpClient).IsAssignableFrom(fi.FieldType)) return fi;
            }
            return null;
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                if (_waitingForWorld)
                {
                    ServerApi.Hooks.GameUpdate.Deregister(this, OnFirstGameUpdate);
                    _waitingForWorld = false;
                }

                try
                {
                    if (_clientField != null && _manager != null && _originalClient != null &&
                        ReferenceEquals(_clientField.GetValue(_manager), _replacementClient))
                        _clientField.SetValue(_manager, _originalClient);
                }
                catch
                {
                    // 还原失败不影响卸载
                }

                // Dispose only our replacement, never the host-owned original client.
                _replacementClient?.Dispose();
                _replacementClient = null;
                _manager = null;
                _clientField = null;
                _originalClient = null;
            }

            base.Dispose(disposing);
        }

        /// <summary>写日志；日志器不可用时降级，绝不让日志本身抛异常影响插件加载。</summary>
        private void Log(string message, TraceLevel level)
        {
            try
            {
                ServerApi.LogWriter.PluginWriteLine(this, message, level);
            }
            catch
            {
                try { TShock.Log.ConsoleError(message); } catch { /* 放弃 */ }
            }
        }

        /// <summary>永远认为"当前已是最新版本"的假客户端，不产生任何网络访问。</summary>
        private sealed class StubHttpClient : HttpClient
        {
            public StubHttpClient() : base(new AlwaysCurrentHandler(), disposeHandler: true)
            {
                Timeout = TimeSpan.FromSeconds(5);
            }
        }

        private sealed class AlwaysCurrentHandler : HttpMessageHandler
        {
            // 版本号必须能被 new Version(...) 解析，且低于 TShock.VersionNum，
            // 使 TShock.VersionNum.CompareTo(version) < 0 为 false → 判定为"不过期"
            private const string Body = "{\"version\":\"0.0.0.0\",\"changes\":\"\"}";

            protected override Task<HttpResponseMessage> SendAsync(
                HttpRequestMessage request, CancellationToken cancellationToken)
            {
                var response = new HttpResponseMessage(HttpStatusCode.OK)
                {
                    RequestMessage = request,
                    Content = new StringContent(Body, Encoding.UTF8, "application/json")
                };
                return Task.FromResult(response);
            }
        }
    }
}
