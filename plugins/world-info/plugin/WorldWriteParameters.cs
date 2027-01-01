using System.Text;
using System.Web;
using Rests;

namespace TsWebWorldInfo;

public static class WorldWriteParameters
{
    private const int MaxBody = 2 * 1024 * 1024;
    private static readonly string[] Keys = ["fields", "expected", "worldToken", "requestId", "npcId", "count", "target", "x", "y", "playerId", "playerToken"];

    // TShock's HttpListener adapter does not populate Parameters from a POST body.
    // Decode on the HTTP thread, before queueing any work on the game thread.
    public static IReadOnlyDictionary<string, string> Read(RestRequestArgs args)
    {
        var request = args.Request;
        if (request == null || !string.Equals(request.Method, "POST", StringComparison.OrdinalIgnoreCase))
            return Keys.ToDictionary(key => key, key => { try { return args.Parameters[key] ?? ""; } catch { return ""; } });

        if (!string.Equals(request.ContentType?.Value, "application/x-www-form-urlencoded", StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("保存请求须使用表单编码");
        if (request.Form != null)
            return Keys.ToDictionary(key => key, key => request.Form[key] ?? "");

        var body = request.Body;
        if (body == null) throw new ArgumentException("缺少保存请求体");
        if (body.CanSeek && body.Length > MaxBody) throw new ArgumentException("保存请求体过大");
        var position = body.CanSeek ? body.Position : 0;
        try
        {
            if (body.CanSeek) body.Position = 0;
            using var reader = new StreamReader(body, Encoding.UTF8, true, 1024, leaveOpen: true);
            var buffer = new char[MaxBody + 1];
            var length = reader.ReadBlock(buffer, 0, buffer.Length);
            if (length > MaxBody) throw new ArgumentException("保存请求体过大");
            var form = HttpUtility.ParseQueryString(new string(buffer, 0, length));
            return Keys.ToDictionary(key => key, key =>
            {
                var values = form.GetValues(key);
                if (values?.Length > 1) throw new ArgumentException("保存参数重复：" + key);
                return values?.FirstOrDefault() ?? "";
            });
        }
        finally { if (body.CanSeek) body.Position = position; }
    }
}
