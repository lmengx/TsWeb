using System.Net.Http.Headers;
using Newtonsoft.Json.Linq;
using TShockAPI;

namespace TsWebQqBind;

/// <summary>QqBind owns the authenticated SSE, polling and game-thread queue.</summary>
public sealed class QqCredentialSync : IDisposable
{
    private readonly CancellationTokenSource _stop = new();
    private readonly HttpClient _http = new(new HttpClientHandler { AllowAutoRedirect = false }) { Timeout = TimeSpan.FromSeconds(8) };
    private readonly Action<Action> _localDispatch;
    public QqCredentialSync(Action<Action> localDispatch, IQqCredentialChannel? channel = null)
    { _localDispatch = localDispatch; _channel = channel ?? new QqCredentialChannel(); _current = this; }
    private static QqCredentialSync? _current;
    private readonly IQqCredentialChannel _channel;
    private readonly int _gameThreadId = Environment.CurrentManagedThreadId;
    public static string? BackendConnection() => _current?._channel.BackendConnection();
    public static JObject Configure(string serverId, string secret, string hookBase) =>
        (_current?._channel as QqCredentialChannel)?.Configure(serverId, secret, hookBase)
        ?? throw new InvalidOperationException("QqBind channel is unavailable");
    public static Task OnGameThread(Action action)
    {
        var sync = _current ?? throw new InvalidOperationException("QqBind is not active");
        if (sync._stop.IsCancellationRequested) return Task.FromCanceled(sync._stop.Token);
        if (Environment.CurrentManagedThreadId == sync._gameThreadId) { action(); return Task.CompletedTask; }
        var completion = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var registration = sync._stop.Token.Register(() => completion.TrySetCanceled());
        sync._localDispatch(() => {
            try { if (!completion.Task.IsCompleted) { action(); completion.TrySetResult(); } }
            catch (Exception error) { completion.TrySetException(error); }
            finally { registration.Dispose(); }
        });
        return completion.Task;
    }
    public void Start() => _ = PollLoop();
    private async Task PollLoop()
    {
        while (!_stop.IsCancellationRequested)
        {
            try { await Reconcile(); }
            catch (OperationCanceledException) when (_stop.IsCancellationRequested) { break; }
            catch (Exception error) { TShock.Log.ConsoleDebug("[QqBind] 凭据核对暂不可用：" + error.GetType().Name); }
            try { await Task.Delay(TimeSpan.FromSeconds(30), _stop.Token); }
            catch (OperationCanceledException) { break; }
        }
    }
    public async Task Reconcile()
    {
        var raw = BackendConnection();
        if (string.IsNullOrEmpty(raw)) return;
        var connection = JObject.Parse(raw);
        var generation = QqSnapshot.Table.Generation;
        async Task<JObject> Get(string suffix)
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, (string)connection["hookBase"]! + "/tsweb/qq-bind/credentials" + suffix);
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", (string)connection["secret"]!);
            request.Headers.Add("X-Server-Id", (string)connection["serverId"]!);
            using var response = await _http.SendAsync(request, _stop.Token);
            response.EnsureSuccessStatusCode();
            return JObject.Parse(await response.Content.ReadAsStringAsync(_stop.Token));
        }
        var remote = await Get("/hash");
        if ((int?)remote["protocol"] != 2) throw new InvalidDataException("凭据协议不兼容");
        if ((string?)remote["hash"] == QqSnapshot.Table.Hash) return;
        var snapshot = await Get("");
        await OnGameThread(() =>
        {
            var connected = BackendConnection();
            if (!_stop.IsCancellationRequested && connected == raw) QqSnapshot.ApplyDocument(snapshot, generation);
        });
    }
    public async Task ReportLogin(QqCredential expected, string uuid)
    {
        if (!QqUuid.IsValidUuid(uuid) || _stop.IsCancellationRequested) return;
        var sent = false;
        try
        {
            var json = new JObject { ["username"] = expected.Username, ["qq"] = expected.Qq, ["uuid"] = uuid, ["fingerprint"] = expected.Fingerprint };
            sent = await _channel.Publish(json);
        }
        catch { /* No queued/replayed UUIDs. Failed SSE sends become local-only updates. */ }
        if (!sent && !_stop.IsCancellationRequested)
            _localDispatch(() => { if (!_stop.IsCancellationRequested) QqSnapshot.Table.UpdateOffline(expected, uuid); });
    }
    public void Dispose() { _stop.Cancel(); _channel.Dispose(); _http.Dispose(); if (ReferenceEquals(_current, this)) _current = null; }
}
