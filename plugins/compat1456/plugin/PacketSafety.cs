namespace Compat1456;

internal static class PacketSafety
{
    internal static bool HasPacket(byte[]? bytes, int start, int length)
        => bytes != null && start >= 0 && length > 0 && start <= bytes.Length - length;

    internal static bool ValidReplay(byte[] bytes, int start, int length, int sender)
    {
        if (!HasPacket(bytes, start, length) || (uint)sender >= 255) return false;
        var packet = bytes.AsSpan(start, length);
        if (packet[0] == 39) return length == 3;
        if (packet[0] == 29)
            return length == 4 && packet[3] == sender && Identity(packet) is >= 0 and < 1000;
        if (packet[0] != 27 || length < 23 || packet[19] != sender || Identity(packet) is < 0 or >= 1000)
            return false;
        for (int offset = 3; offset < 19; offset += 4)
            if (!float.IsFinite(BitConverter.ToSingle(packet.Slice(offset, 4)))) return false;
        byte flags = packet[22];
        int cursor = 23;
        byte flags2 = 0;
        if ((flags & 4) != 0)
        {
            if (cursor >= length) return false;
            flags2 = packet[cursor++];
            if ((flags2 & ~1) != 0) return false;
        }
        if ((flags & 1) != 0 && !ReadFloat(packet, ref cursor)) return false;
        if ((flags & 2) != 0 && !ReadFloat(packet, ref cursor)) return false;
        if ((flags & 8) != 0) cursor += 2;
        if ((flags & 16) != 0) cursor += 2;
        if ((flags & 32) != 0 && !ReadFloat(packet, ref cursor)) return false;
        if ((flags & 64) != 0) cursor += 2;
        if ((flags & 128) != 0) cursor += 2;
        if ((flags2 & 1) != 0 && !ReadFloat(packet, ref cursor)) return false;
        return cursor == length;
    }

    private static short Identity(ReadOnlySpan<byte> packet)
        => (short)(packet[1] | (packet[2] << 8));

    private static bool ReadFloat(ReadOnlySpan<byte> packet, ref int cursor)
    {
        if (cursor < 0 || cursor > packet.Length - 4) return false;
        bool finite = float.IsFinite(BitConverter.ToSingle(packet.Slice(cursor, 4)));
        cursor += 4;
        return finite;
    }
}
