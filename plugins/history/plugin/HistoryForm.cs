using System.Text;

namespace TsWebHistory;

internal static class HistoryForm
{
    // TShock's HTTP listener can leave Form unparsed. Read our own bounded body,
    // keeping large conflict selections out of URLs and REST access logs.
    public static Dictionary<string, string> Read(Stream body)
    {
        var position = body.CanSeek ? body.Position : 0;
        try
        {
            if (body.CanSeek) { if (body.Length > 524288) throw new ArgumentException("请求过大"); body.Position = 0; }
            using var reader = new StreamReader(body, new UTF8Encoding(false, true), false, 4096, leaveOpen: true);
            var buffer = new char[4096]; var text = new StringBuilder(); int count;
            while ((count = reader.Read(buffer, 0, buffer.Length)) > 0)
            {
                if (text.Length + count > 524288) throw new ArgumentException("请求过大");
                text.Append(buffer, 0, count);
            }
            var fields = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (var pair in text.ToString().Split('&', StringSplitOptions.RemoveEmptyEntries))
            {
                var split = pair.IndexOf('=');
                if (split < 1) throw new ArgumentException("表单格式无效");
                string Decode(string value) => Uri.UnescapeDataString(value.Replace('+', ' '));
                if (!fields.TryAdd(Decode(pair[..split]), Decode(pair[(split + 1)..]))) throw new ArgumentException("表单参数重复");
                if (fields.Count > 16) throw new ArgumentException("表单参数过多");
            }
            return fields;
        }
        finally { if (body.CanSeek) body.Position = position; }
    }
}
