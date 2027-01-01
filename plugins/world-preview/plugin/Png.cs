using System.Buffers.Binary;
using System.IO.Compression;
using System.Text;

namespace TsWebWorldPreview;

internal static class Png
{
    private static readonly uint[] CrcTable = Enumerable.Range(0, 256).Select(n =>
    {
        var crc = (uint)n;
        for (var i = 0; i < 8; i++) crc = (crc & 1) != 0 ? 0xedb88320 ^ (crc >> 1) : crc >> 1;
        return crc;
    }).ToArray();
    // Only encodes trusted RGBA bytes; no image decoder or native library is needed.
    public static byte[] Encode(int width, int height, byte[] rgba)
    {
        using var output = new MemoryStream(); output.Write(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 });
        void Chunk(string name, byte[] data) { var kind = Encoding.ASCII.GetBytes(name); Span<byte> n = stackalloc byte[4]; BinaryPrimitives.WriteInt32BigEndian(n, data.Length); output.Write(n); output.Write(kind); output.Write(data); uint crc = 0xffffffff; foreach (var b in kind) crc = CrcTable[(crc ^ b) & 255] ^ (crc >> 8); foreach (var b in data) crc = CrcTable[(crc ^ b) & 255] ^ (crc >> 8); BinaryPrimitives.WriteUInt32BigEndian(n, ~crc); output.Write(n); }
        var header = new byte[13]; BinaryPrimitives.WriteInt32BigEndian(header, width); BinaryPrimitives.WriteInt32BigEndian(header.AsSpan(4), height); header[8] = 8; header[9] = 6; Chunk("IHDR", header);
        // Map colors repeat from a palette. Unfiltered RGBA retains those exact
        // byte sequences; Sub/Up filters cost more and compress this data worse.
        // Encoding stays off game-thread and Optimal substantially cuts transfer.
        var stride = checked(width * 4);
        if (rgba.Length != checked(stride * height)) throw new ArgumentException("RGBA length does not match map dimensions");
        using var compressed = new MemoryStream();
        using (var z = new ZLibStream(compressed, CompressionLevel.Optimal, true))
        {
            for (var y = 0; y < height; y++)
            {
                z.WriteByte(0);
                z.Write(rgba, y * stride, stride);
            }
        }
        Chunk("IDAT", compressed.ToArray()); Chunk("IEND", Array.Empty<byte>()); return output.ToArray();
    }
}
