using System.Collections.Concurrent;
using System.Net;
using Newtonsoft.Json.Linq;

namespace TsWebRiskControl;

public sealed record GeoResult(string Status, string Country = "", string Isp = "", string Organization = "");
public sealed class ProxyDetector : IDisposable
{
    private readonly HttpClient http;
    private readonly SemaphoreSlim gate = new(5);
    private readonly CancellationTokenSource shutdown = new();
    private readonly ConcurrentDictionary<string, (GeoResult Result, DateTime Expires)> cache = new();
    private readonly ConcurrentDictionary<string, Lazy<Task<GeoResult>>> inflight = new();
    private readonly object stateLock = new();
    private int generation;
    private volatile bool disposed;
    public int Generation => Volatile.Read(ref generation);
    public bool Healthy => !cache.Any(item => item.Value.Expires > DateTime.UtcNow && item.Value.Result.Status == "unavailable");
    public ProxyDetector(HttpMessageHandler? handler = null)
    {
        http = handler == null ? new() : new(handler);
        http.Timeout = TimeSpan.FromSeconds(3);
        http.DefaultRequestHeaders.UserAgent.ParseAdd("TSWeb-RiskControl/1.0");
    }
    public GeoResult? Lookup(string ip) => cache.TryGetValue(ip, out var v) && v.Expires > DateTime.UtcNow ? v.Result : null;
    public Task<GeoResult> Start(string ip, ProxySettings settings)
    {
        if (disposed || !settings.Enabled) return Task.FromResult(new GeoResult("unavailable"));
        var cached = Lookup(ip);
        if (cached != null) return Task.FromResult(cached);
        var epoch = Volatile.Read(ref generation);
        var key = epoch + ":" + ip;
        return inflight.GetOrAdd(key, _ => new Lazy<Task<GeoResult>>(() => Run(ip, key, epoch, settings))).Value;
    }
    public void Refresh() { lock (stateLock) { Interlocked.Increment(ref generation); cache.Clear(); } }
    private async Task<GeoResult> Run(string ip, string key, int epoch, ProxySettings settings)
    {
        GeoResult result;
        try
        {
            if (!IPAddress.TryParse(ip, out var address)) result = new("unavailable");
            else if (Local(address)) result = new("normal", "本地网络");
            else
            {
                await gate.WaitAsync(shutdown.Token);
                try
                {
                    if (epoch != Volatile.Read(ref generation)) { inflight.TryRemove(key, out _); return new("unavailable"); }
                    var json = await http.GetStringAsync("https://api.ip.sb/geoip/" + Uri.EscapeDataString(address.ToString()), shutdown.Token);
                    result = Parse(json, settings);
                }
                finally { gate.Release(); }
            }
        }
        catch (Exception) { result = new("unavailable"); }
        lock (stateLock)
        {
            if (!disposed && epoch == generation)
            {
                if (cache.Count >= 4096)
                    foreach (var old in cache.OrderBy(v => v.Value.Expires).Take(512)) cache.TryRemove(old.Key, out _);
                cache[ip] = (result, DateTime.UtcNow.AddMinutes(result.Status == "unavailable" ? 1 : settings.CacheTtlHours * 60));
            }
        }
        inflight.TryRemove(key, out _);
        return result;
    }
    public static GeoResult Parse(string json, ProxySettings settings)
    {
        var doc = JObject.Parse(json);
        string Text(string field) => doc[field]?.Type == JTokenType.String ? doc.Value<string>(field) ?? "" : "";
        if (doc["error"] != null) return new("unavailable");
        string country = Text("country"), code = Text("country_code"), isp = Text("isp"), org = Text("organization");
        var text = string.Join(' ', isp, org, Text("asn_organization"));
        var status = "unknown";
        // Legacy heuristic is retained, with explicit country/keyword precedence. It is not a VPN proof.
        if (code.Length > 0 && !code.Equals("CN", StringComparison.OrdinalIgnoreCase)) status = "proxy";
        else if (settings.ProxyKeywords.Any(s => text.Contains(s, StringComparison.OrdinalIgnoreCase))) status = "proxy";
        else if (settings.AllowIsps.Any(s => text.Contains(s, StringComparison.OrdinalIgnoreCase))) status = "normal";
        else if (!string.IsNullOrWhiteSpace(text)) status = "proxy";
        return new(status, country, isp, org);
    }
    public static bool Local(IPAddress address)
    {
        if (address.IsIPv4MappedToIPv6) address = address.MapToIPv4();
        if (IPAddress.IsLoopback(address)) return true;
        var bytes = address.GetAddressBytes();
        if (bytes.Length == 4) return bytes[0] == 10 || bytes[0] == 192 && bytes[1] == 168 || bytes[0] == 172 && bytes[1] is >= 16 and <= 31;
        return address.IsIPv6LinkLocal || (bytes[0] & 0xfe) == 0xfc;
    }
    public void Dispose() { disposed = true; Refresh(); shutdown.Cancel(); http.Dispose(); cache.Clear(); }
}
