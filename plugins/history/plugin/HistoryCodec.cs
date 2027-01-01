using System.IO.Compression;
using System.Security.Cryptography;
using Newtonsoft.Json;

namespace TsWebHistory;

// Keep query columns out of the binary payload. Null means a removed key,
// distinct from "0", which is an explicit field and participates in cell hashes.
internal static class HistoryCodec
{
    private sealed record Delta(int X, int Y, SortedDictionary<string, string> Before, Dictionary<string, string?> Patch);
    private sealed record Body(string? Kind, string Operation, Dictionary<long, string[]> OriginalFields, Delta[] Changes);
    private const int Limit = 64 * 1024 * 1024;
    public static byte[] Encode(Edit edit)
    {
        var changes = edit.Changes.Select(c =>
        {
            if (c.Before.X != c.After.X || c.Before.Y != c.After.Y) throw new InvalidDataException("History 图格坐标不一致");
            var patch = new Dictionary<string, string?>();
            foreach (var (k, v) in c.After.Fields)
                if (!c.Before.Fields.TryGetValue(k, out var old) || old != v) patch[k] = v;
            foreach (var k in c.Before.Fields.Keys) if (!c.After.Fields.ContainsKey(k)) patch[k] = null;
            return new Delta(c.Before.X, c.Before.Y, c.Before.Fields, patch);
        }).ToArray();
        return Pack(new Body(edit.Kind, edit.Operation, edit.OriginalFields, changes));
    }

    public static byte[] EncodeHead(Cell cell) => Pack(cell.Fields);
    public static Cell DecodeHead(int x, int y, byte[] data)
    {
        long budget = Limit;
        var fields = Unpack<Dictionary<string,string>>(data, ref budget);
        return new Cell(x, y, new(fields, StringComparer.Ordinal));
    }
    private static byte[] Pack<T>(T value)
    {
        var bytes = System.Text.Json.JsonSerializer.SerializeToUtf8Bytes(value);
        if (bytes.Length > Limit) throw new InvalidDataException("History 单条记录超过 64 MiB");
        using var stream = new MemoryStream();
        using var writer = new BinaryWriter(stream);
        writer.Write((byte)1);
        writer.Write(bytes.Length);
        writer.Write(SHA256.HashData(bytes));
        var start = stream.Position;
        if (bytes.Length >= 256)
        {
            using var zipper = new DeflateStream(stream, CompressionLevel.Fastest, true);
            zipper.Write(bytes);
        }
        if (stream.Length == start || stream.Length - start >= bytes.Length)
        {
            stream.SetLength(start);
            stream.Position = 0;
            writer.Write((byte)0);
            stream.Position = start;
            writer.Write(bytes);
        }
        return stream.ToArray();
    }

    private static T Unpack<T>(byte[] data, ref long budget)
    {
        using var stream = new MemoryStream(data, false);
        using var reader = new BinaryReader(stream);
        var codec = reader.ReadByte();
        var length = reader.ReadInt32();
        if (codec > 1 || length < 1 || length > Limit || (budget -= length) < 0)
            throw new InvalidDataException("记录内容过大或编码未知，请缩小查询范围或检查版本");
        var expected = reader.ReadBytes(32);
        var bytes = new byte[length];
        using Stream payload = codec == 1 ? new DeflateStream(stream, CompressionMode.Decompress) : stream;
        payload.ReadExactly(bytes);
        if (payload.ReadByte() != -1 || !SHA256.HashData(bytes).SequenceEqual(expected))
            throw new InvalidDataException("History 历史记录校验失败");
        return System.Text.Json.JsonSerializer.Deserialize<T>(bytes) ?? throw new InvalidDataException("History 记录为空");
    }

    public static Edit Decode(byte[] data, long id, string world, long time, string account, string player, string source, int packet, string domain, string originals, ref long budget)
    {
        var body = Unpack<Body>(data, ref budget);
        var changes = body.Changes.Select(d =>
        {
            var before = new Cell(d.X, d.Y, new(d.Before, StringComparer.Ordinal));
            var after = before.CloneCell();
            foreach (var (k, v) in d.Patch)
                if (v == null) after.Fields.Remove(k); else after.Fields[k] = v;
            return new Change(before, after);
        }).ToList();
        return new(id, world, time, account, player, source, packet, changes)
        {
            Kind = body.Kind, Operation = body.Operation, OriginalFields = body.OriginalFields, Domain = domain,
            Originals = JsonConvert.DeserializeObject<long[]>(originals) ?? throw new InvalidDataException("原事件引用缺失")
        };
    }
}
