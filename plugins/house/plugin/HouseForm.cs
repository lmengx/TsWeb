using System.Net;
using System.Text;
using Rests;
namespace TsWebHouse;

public sealed class HouseRequest
{
    private readonly RestRequestArgs original;
    private readonly Dictionary<string, string> form;
    public HouseRequest(RestRequestArgs request)
    {
        original = request;
        form = request.Request.Method == "POST" ? HouseForm.Decode(request.Request.Body) : new();
    }
    public string? Get(string name) => form.TryGetValue(name, out var value) ? value : original.Parameters[name];
}
internal static class HouseForm
{
    internal static Dictionary<string, string> Decode(Stream body)
    {
        const int limit = 24 * 1024;
        var origin = body.CanSeek ? body.Position : 0;
        try
        {
            if (body.CanSeek) { if (body.Length > limit) throw new ArgumentException("房屋请求超过 24 KiB"); body.Position = 0; }
            using var bytes = new MemoryStream();
            var block = new byte[2048]; int n;
            while ((n = body.Read(block, 0, Math.Min(block.Length, limit + 1 - (int)bytes.Length))) > 0) { bytes.Write(block, 0, n); if (bytes.Length > limit) throw new ArgumentException("房屋请求超过 24 KiB"); }
            var text = new UTF8Encoding(false, true).GetString(bytes.ToArray());
            var result = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (var entry in text.Split('&', StringSplitOptions.RemoveEmptyEntries))
            {
                var separator = entry.IndexOf('='); if (separator <= 0) throw new ArgumentException("房屋表单字段无效");
                var key = WebUtility.UrlDecode(entry[..separator]); var value = WebUtility.UrlDecode(entry[(separator + 1)..]);
                if (!result.TryAdd(key, value) || result.Count > 16) throw new ArgumentException("房屋表单重复字段或字段过多");
            }
            return result;
        }
        finally { if (body.CanSeek) body.Position = origin; }
    }
}
