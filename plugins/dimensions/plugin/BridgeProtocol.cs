using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace TsWebDimensions;

public sealed class BridgeProtocol
{
    public const short Hello = 32700, Ack = 32701;
    private readonly Dictionary<string, long> nonces = new();
#if DIMENSIONS_CORE
    internal Dictionary<string, long> Snapshot() { lock (nonces) return new(nonces); }
    internal void Restore(Dictionary<string, long> used) { foreach (var row in used) nonces.Add(row.Key, row.Value); }
#endif
    public static string Hash(string key) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(key))).ToLowerInvariant();
    public static string Sign(string key, string value) => Convert.ToHexString(HMACSHA256.HashData(Encoding.UTF8.GetBytes(key), Encoding.UTF8.GetBytes(value))).ToLowerInvariant();
    public static bool Equal(string a, string b) => a.Length == b.Length && CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(a), Encoding.UTF8.GetBytes(b));
    public sealed record Verified(string Ip, string Session, string Reply, string AccountId = "", long Fence = 0, bool Protocol329 = false);
    // NetGetData.Index is after MsgID, while Length still includes MsgID.
    public static string ReadHello(byte[] buffer, int index, int hookLength)
    {
        var count = hookLength - 1;
        if (index < 0 || index > buffer.Length || count < 3 || count > 8192 || count > buffer.Length - index) throw new ArgumentException("中转报文长度无效");
        using var stream = new MemoryStream(buffer, index, count, false);
        using var reader = new BinaryReader(stream, Encoding.UTF8);
        if (reader.ReadInt16() != Hello) throw new ArgumentException("中转报文类型无效");
        var value = reader.ReadString();
        if (stream.Position != stream.Length) throw new ArgumentException("中转报文存在多余数据");
        return value;
    }
    public Verified Accept(string value, string key, string dimension, long now)
    {
        if (value.Length > 4096 || value.Split('.').Length != 2) throw new ArgumentException("中转签名格式无效");
        var pieces = value.Split('.');
        if (!Equal(pieces[1], Sign(key, pieces[0]))) throw new ArgumentException("中转签名校验失败");
        var encoded = pieces[0].Replace('-', '+').Replace('_', '/');
        encoded = encoded.PadRight((encoded.Length + 3) / 4 * 4, '=');
        using var document = JsonDocument.Parse(Convert.FromBase64String(encoded));
        var data = document.RootElement;
        if (data.GetProperty("v").GetInt32() != 1 || data.GetProperty("dimension").GetString() != dimension) throw new ArgumentException("中转目标不匹配");
        var timestamp = data.GetProperty("at").GetInt64();
        if (timestamp < now - 30000 || timestamp > now + 5000) throw new ArgumentException("中转签名已过期，请核对时钟");
        var ip = data.GetProperty("ip").GetString() ?? "";
        if (!IPAddress.TryParse(ip, out var address)) throw new ArgumentException("玩家地址无效");
        var nonce = data.GetProperty("nonce").GetString() ?? "";
        var session = data.GetProperty("session").GetString() ?? "";
        if (nonce.Length != 36 || session.Length is < 1 or > 64) throw new ArgumentException("中转会话无效");
        lock (nonces)
        {
            foreach (var expired in nonces.Where(pair => pair.Value < now - 30000).Select(pair => pair.Key).ToArray()) nonces.Remove(expired);
            if (nonces.Count >= 10000 || !nonces.TryAdd(nonce, timestamp)) throw new ArgumentException("中转签名已使用或请求过多");
        }
        var accountId = data.TryGetProperty("accountId", out var account) ? account.GetString() ?? "" : "";
        var fence = data.TryGetProperty("fence", out var epoch) ? epoch.GetInt64() : 0;
        return new Verified(address.ToString(), session, pieces[0] + "." + Sign(key, "ack:" + pieces[0]), accountId, fence, data.TryGetProperty("protocol329", out var compatibility) && compatibility.GetBoolean());
    }
    public static byte[] Packet(short subtype, string value)
    {
        using var stream = new MemoryStream(); using var writer = new BinaryWriter(stream, Encoding.UTF8);
        writer.Write((ushort)0); writer.Write((byte)67); writer.Write(subtype); writer.Write(value);
        writer.Flush(); stream.Position = 0; writer.Write(checked((ushort)stream.Length));
        return stream.ToArray();
    }
}
