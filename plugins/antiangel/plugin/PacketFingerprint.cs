using System.Buffers.Binary;

namespace AntiAngel;

internal static class PacketFingerprint
{
    // Layout verified against the local TerraAngel PacketBuilderExtensions source.
    // Match only the exact advertised presence coordinate; unknown packet IDs are not evidence.
    internal static bool HasHiddenPresence(byte[]? buffer, int start, int length, int sender)
    {
        if (buffer == null || (uint)sender >= 255 || start < 0 || length < 23 ||
            start > buffer.Length - length) return false;
        var packet = buffer.AsSpan(start, length);
        if (packet[0] != 13 || packet[1] != sender || (packet[5] & 32) == 0) return false;
        int camera = 15 + ((packet[3] & 4) != 0 ? 8 : 0)
                        + ((packet[3] & 128) != 0 ? 2 : 0)
                        + ((packet[4] & 64) != 0 ? 16 : 0);
        if (camera + 8 != length) return false;
        float x = BitConverter.Int32BitsToSingle(BinaryPrimitives.ReadInt32LittleEndian(packet.Slice(camera, 4)));
        float y = BitConverter.Int32BitsToSingle(BinaryPrimitives.ReadInt32LittleEndian(packet.Slice(camera + 4, 4)));
        return x == -114514f && y == -1919810f;
    }
}
