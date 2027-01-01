using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Channels;
using HttpServer;
using HttpServer.Headers;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Rests;
using TShockAPI;

namespace TsWebHost;

public partial class TsWebHostPlugin
{
    private const string StreamRoute = "/tsweb/stream";
    private const string TaskRoute = "/tsweb/plugins/task";
    private const int ChunkSize = 48 * 1024;
    private const int MaxUpload = 128 * 1024 * 1024;
    private readonly object _transportLock = new();
    private readonly Dictionary<string, RestSession> _restSessions = new();
    private object? _restListener;
    private EventInfo? _requestEvent;
    private Delegate? _originalRequests;
    private EventHandler<RequestEventArgs>? _restDispatcher;
    private bool _transportStarted;
    private bool _attachFailed;
    private bool _restUnavailableLogged;

    // TShock's stock OnRequest always JSON-serializes a response. Intercept only
    // our SSE route on its EXISTING listener, after native SecureRest dispatch.
    // All other requests continue through the original listener subscribers.
    private void StartRestTransport()
    {
        if (TShock.RestApi == null)
        {
            if (!_restUnavailableLogged) TShock.Log.ConsoleWarn("[TsWebHost] TShock REST 尚未启用，插件部署暂不可用；本地插件恢复不受影响");
            _restUnavailableLogged = true;
            return;
        }
        TShock.RestApi.Register(new SecureRestCommand(StreamRoute, OpenRestStream, "tshock.rest.manage") { DoLog = false });
        TShock.RestApi.Register(new SecureRestCommand(TaskRoute, ReceiveRestTask, "tshock.rest.manage") { DoLog = false });
        _transportStarted = true;
        TryAttachRestListener();
    }

    private void TryAttachRestListener()
    {
        if (_lifetime.IsCancellationRequested || _restListener != null || _attachFailed) return;
        if (!_transportStarted) { StartRestTransport(); return; }
        object? listener = null;
        var detached = new List<Delegate>();
        try
        {
            listener = typeof(Rest).GetField("listener", BindingFlags.Instance | BindingFlags.NonPublic)?.GetValue(TShock.RestApi);
            if (listener == null) return; // REST starts later during a cold game startup.
            var type = listener.GetType();
            _requestEvent = type.GetEvent("RequestReceived") ?? throw new MissingMemberException("REST RequestReceived");
            var field = type.GetField("RequestReceived", BindingFlags.Instance | BindingFlags.NonPublic)
                ?? throw new MissingMemberException("REST RequestReceived subscribers");
            _originalRequests = field.GetValue(listener) as Delegate
                ?? throw new InvalidOperationException("REST listener has no request handler");
            _restDispatcher = DispatchRestRequest;
            foreach (var handler in _originalRequests.GetInvocationList())
            {
                _requestEvent.RemoveEventHandler(listener, handler);
                detached.Add(handler);
            }
            _requestEvent.AddEventHandler(listener, _restDispatcher);
            _restListener = listener;
            TShock.Log.ConsoleInfo("[TsWebHost] 插件部署已接入现有 TShock REST（认证上传 + SSE 回执，无额外端口）");
        }
        catch (Exception error)
        {
            if (listener != null && _requestEvent != null)
            {
                if (_restDispatcher != null) _requestEvent.RemoveEventHandler(listener, _restDispatcher);
                foreach (var handler in detached) _requestEvent.AddEventHandler(listener, handler);
            }
            _attachFailed = true;
            TShock.Log.ConsoleError($"[TsWebHost] REST SSE 接入失败: {error.Message}");
        }
    }

    private void DispatchRestRequest(object? sender, RequestEventArgs args)
    {
        if (!string.Equals(args.Request.Uri.AbsolutePath.TrimEnd('/'), StreamRoute, StringComparison.OrdinalIgnoreCase))
        {
            _originalRequests!.DynamicInvoke(sender, args);
            return;
        }
        var process = typeof(Rest).GetMethod("ProcessRequest", BindingFlags.Instance | BindingFlags.NonPublic)
            ?? throw new MissingMethodException("REST ProcessRequest");
        // This calls SecureRest.ExecuteCommand, including token and group checks.
        var result = process.Invoke(TShock.RestApi, new object?[] { sender, args });
        if (result is not RestSession session)
        {
            args.Response.ContentType = new ContentTypeHeader("application/json; charset=utf-8");
            if (result is RestObject error && int.TryParse(error.Status, out var code)) args.Response.Status = (System.Net.HttpStatusCode)code;
            var bytes = Encoding.UTF8.GetBytes(JsonConvert.SerializeObject(result));
            args.Response.Body.Write(bytes, 0, bytes.Length);
            return;
        }
        args.IsHandled = true;
        // Keep the native request context alive until the stream ends. No second
        // listener, REST port takeover, proxy or callback to the panel is needed.
        try { StreamRestEventsAsync(session, args.Context, () => process.Invoke(TShock.RestApi, new object?[] { sender, args }) is RestSession).GetAwaiter().GetResult(); }
        catch (Exception error) when (error is IOException or OperationCanceledException or ObjectDisposedException) { }
        finally
        {
            session.Close();
            lock (_transportLock) _restSessions.Remove(session.Id);
            args.Context.Disconnect();
        }
    }

    private object OpenRestStream(RestRequestArgs args)
    {
        if (args.Request.Method != "GET") return new RestObject("405") { Error = "Use GET" };
        // Native authorization is also re-run every heartbeat. On that path,
        // return the original session instead of allocating another connection.
        lock (_transportLock)
        {
            var existing = _restSessions.Values.FirstOrDefault(s => ReferenceEquals(s.Context, args.Context));
            if (existing != null) return existing;
            var token = Param(args, "token");
            // A reconnect replaces this token's old session immediately, even
            // before its abandoned socket fails the next heartbeat write.
            foreach (var old in _restSessions.Values.Where(s => s.Token == token).ToArray())
            {
                _restSessions.Remove(old.Id);
                old.Close();
            }
            if (_restSessions.Count >= 4) return new RestObject("429") { Error = "Too many deployment streams" };
            var session = new RestSession(args.Context, token);
            _restSessions.Add(session.Id, session);
            return session;
        }
    }

    private static string Param(RestRequestArgs args, string name) => Uri.UnescapeDataString(args.Parameters[name] ?? "");

    private async Task StreamRestEventsAsync(RestSession session, IHttpContext context, Func<bool> authorized)
    {
        using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(_lifetime.Token, session.Cancellation.Token);
        var ct = lifetime.Token;
        var stream = context.Stream;
        var headers = Encoding.ASCII.GetBytes("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\nCache-Control: no-cache\r\nX-Accel-Buffering: no\r\nConnection: close\r\n\r\n");
        await stream.WriteAsync(headers, ct);
        async Task Write(string name, object body)
        {
            var frame = Encoding.UTF8.GetBytes($"event: {name}\ndata: {JsonConvert.SerializeObject(body)}\n\n");
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeout.CancelAfter(TimeSpan.FromSeconds(10));
            await stream.WriteAsync(frame, timeout.Token);
            await stream.FlushAsync(timeout.Token);
        }
        await Write("connected", new {
            protocol = 2, sessionId = session.Id,
            receiverVersion = Version.ToString(),
            receiverModuleId = GetType().Assembly.ManifestModule.ModuleVersionId.ToString("D"),
            receiverInstances = 1 + ApiPlugins.Count(c => !ReferenceEquals(c.Plugin, this)
                && c.Plugin.GetType().Assembly.GetName().Name == GetType().Assembly.GetName().Name)
        });
        using var heartbeat = new PeriodicTimer(TimeSpan.FromSeconds(10));
        var tick = heartbeat.WaitForNextTickAsync(ct).AsTask();
        var ready = session.Events.Reader.WaitToReadAsync(ct).AsTask();
        while (!ct.IsCancellationRequested)
        {
            await Task.WhenAny(tick, ready);
            if (tick.IsCompleted)
            {
                if (!await tick || !authorized()) return;
                await Write("ping", new { });
                tick = heartbeat.WaitForNextTickAsync(ct).AsTask();
            }
            if (ready.IsCompleted)
            {
                if (!await ready) return;
                while (session.Events.Reader.TryRead(out var item)) await Write(item.Event, item.Body);
                ready = session.Events.Reader.WaitToReadAsync(ct).AsTask();
            }
        }
    }

    private object ReceiveRestTask(RestRequestArgs args)
    {
        if (args.Request.Method != "POST") return new RestObject("405") { Error = "Use POST" };
        Dictionary<string, string> form;
        try { form = ReadUploadForm(args.Request.Body); }
        catch (ArgumentException error) { return new RestObject("400") { Error = error.Message }; }
        string Field(string key) => form.GetValueOrDefault(key, "");
        lock (_transportLock)
        {
            if (!_restSessions.TryGetValue(Field("sessionId"), out var session) || session.Token != Param(args, "token"))
                return new RestObject("409") { Error = "Stale deployment session" };
            try
            {
                if (!Guid.TryParse(Field("transferId"), out var transferId)
                    || !int.TryParse(Field("part"), out var part)
                    || !int.TryParse(Field("parts"), out var parts) || parts < 1 || parts > (MaxUpload / ChunkSize + 1)
                    || part < 0 || part >= parts) throw new ArgumentException("Invalid upload sequence");
                var encoded = Field("data");
                if (encoded.Length > ChunkSize * 4 / 3) throw new ArgumentException("Upload chunk too large");
                var bytes = Convert.FromBase64String(encoded);
                if (session.UploadAt.AddMinutes(2) < DateTime.UtcNow) session.ResetUpload();
                if (part == 0)
                {
                    if (session.Busy) return new RestObject("409") { Error = "Deployment task is running" };
                    session.ResetUpload();
                    session.Transfer = transferId;
                    session.Parts = parts;
                }
                if (session.Transfer != transferId || session.NextPart != part || session.Parts != parts)
                    throw new ArgumentException("Upload chunk out of order");
                if (session.Upload.Length + bytes.Length > MaxUpload) throw new ArgumentException("Upload too large");
                session.Upload.Write(bytes);
                session.NextPart++;
                session.UploadAt = DateTime.UtcNow;
                if (part + 1 != parts) return new RestObject("200") { { "accepted", false } };
                var task = JObject.Parse(Encoding.UTF8.GetString(session.Upload.ToArray()));
                session.ResetUpload();
                var eventName = (string?)task["event"];
                var payload = task["payload"] as JObject ?? throw new ArgumentException("Missing payload");
                if ((string?)payload["sessionId"] != session.Id) throw new ArgumentException("Stale task session");
                if (eventName != "plugin.inventory" && eventName != "plugin.install" && eventName != "plugin.unload")
                    throw new ArgumentException("Unknown deployment operation");
                if (eventName != "plugin.inventory" && (!Guid.TryParse((string?)payload["taskId"], out _) ||
                    !System.Text.RegularExpressions.Regex.IsMatch((string?)payload["name"] ?? "", "^[a-zA-Z0-9][a-zA-Z0-9._-]*$")))
                    throw new ArgumentException("Invalid deployment task");
                session.Busy = true;
                _ = ExecuteRestTaskAsync(session, eventName, payload);
                return new RestObject("200") { { "accepted", true } };
            }
            catch (Exception error) when (error is ArgumentException or FormatException or JsonException)
            {
                session.ResetUpload();
                return new RestObject("400") { Error = error.Message };
            }
        }
    }

    private static Dictionary<string, string> ReadUploadForm(Stream body)
    {
        // Stock TShock Parameters contains query parameters; it does not decode
        // this POST body. Decode our bounded upload form only AFTER SecureRest auth.
        const int limit = 256 * 1024;
        if (body.CanSeek) { if (body.Length > limit) throw new ArgumentException("Upload form too large"); body.Position = 0; }
        using var reader = new StreamReader(body, Encoding.UTF8, false, 4096, true);
        var buffer = new char[4096];
        var text = new StringBuilder();
        int count;
        while ((count = reader.Read(buffer, 0, buffer.Length)) > 0)
        {
            if (text.Length + count > limit) throw new ArgumentException("Upload form too large");
            text.Append(buffer, 0, count);
        }
        var form = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var pair in text.ToString().Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var parts = pair.Split('=', 2);
            if (parts.Length != 2) throw new ArgumentException("Invalid upload form");
            var key = Uri.UnescapeDataString(parts[0].Replace('+', ' '));
            if (!form.TryAdd(key, Uri.UnescapeDataString(parts[1].Replace('+', ' ')))) throw new ArgumentException("Duplicate upload field");
        }
        return form;
    }

    private async Task ExecuteRestTaskAsync(RestSession session, string eventName, JObject payload)
    {
        // Never run plugin Initialize/Dispose on the HTTP request thread.
        await Task.Yield();
        try
        {
            if (eventName == "plugin.inventory")
            {
                session.Send("plugin.report", new { sessionId = session.Id, protocol = 2, plugins = await InventoryAsync() });
                return;
            }
            var name = (string)payload["name"]!;
            var taskId = (string)payload["taskId"]!;
            var fingerprint = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(payload.ToString(Formatting.None))));
            if (session.Completed.TryGetValue(taskId, out var previous))
            {
                if (previous.Fingerprint != fingerprint) throw new ArgumentException("Task ID reused with different content");
                session.Send("plugin.ack", previous.Ack);
                return;
            }
            var operation = eventName == "plugin.install" ? "install" : "unload";
            var result = operation == "install"
                ? await InstallPluginAsync(name, (string?)payload["version"] ?? "0.0.0", payload["dlls"] as JArray ?? new(), (string?)payload["hash"] ?? "")
                : await UnloadPluginAsync(name);
            var inventory = JArray.FromObject(await InventoryAsync());
            var actual = inventory.FirstOrDefault(p => (string?)p["name"] == name);
            var ack = new { sessionId = session.Id, pluginName = name, taskId, operation, result.ok, result.error,
                runningHash = (string?)actual?["runningHash"], installedHash = (string?)actual?["installedHash"],
                activation = (string?)actual?["activation"], activationError = (string?)actual?["activationError"] };
            if (session.Completed.Count >= 64) session.Completed.Remove(session.Completed.Keys.First());
            session.Completed[taskId] = (fingerprint, ack);
            session.Send("plugin.ack", ack);
        }
        catch (Exception error)
        {
            session.Send("plugin.ack", new { sessionId = session.Id, pluginName = (string?)payload["name"],
                taskId = (string?)payload["taskId"], operation = eventName == "plugin.unload" ? "unload" : "install", ok = false, error = error.Message });
        }
        finally { lock (_transportLock) session.Busy = false; }
    }

    private void StopRestTransport()
    {
        _transportStarted = false;
        lock (_transportLock)
        {
            foreach (var session in _restSessions.Values) session.Close();
            _restSessions.Clear();
        }
        if (_restListener != null && _requestEvent != null)
        {
            _requestEvent.RemoveEventHandler(_restListener, _restDispatcher);
            if (_originalRequests != null)
                foreach (var handler in _originalRequests.GetInvocationList()) _requestEvent.AddEventHandler(_restListener, handler);
        }
        _restListener = null;
        var commands = TShock.RestApi == null ? null : typeof(Rest).GetField("commands", BindingFlags.Instance | BindingFlags.NonPublic)?.GetValue(TShock.RestApi) as List<RestCommand>;
        commands?.RemoveAll(command => command.UriTemplate == StreamRoute || command.UriTemplate == TaskRoute);
    }

    private sealed class RestSession(IHttpContext context, string token)
    {
        public string Id { get; } = Guid.NewGuid().ToString();
        public IHttpContext Context { get; } = context;
        public string Token { get; } = token;
        public CancellationTokenSource Cancellation { get; } = new();
        public Channel<(string Event, object Body)> Events { get; } = Channel.CreateBounded<(string, object)>(64);
        public MemoryStream Upload { get; private set; } = new();
        public Guid Transfer;
        public int Parts, NextPart;
        public DateTime UploadAt = DateTime.UtcNow;
        public bool Busy;
        public Dictionary<string, (string Fingerprint, object Ack)> Completed { get; } = new();
        public void ResetUpload() { Upload.Dispose(); Upload = new(); NextPart = 0; Transfer = Guid.Empty; Parts = 0; }
        public void Send(string eventName, object body) { if (!Events.Writer.TryWrite((eventName, body))) Close(); }
        public void Close()
        {
            Cancellation.Cancel();
            Events.Writer.TryComplete();
            Upload.Dispose();
            Context.Disconnect();
        }
    }
}
