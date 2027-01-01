namespace TsWebGameplay;

/// <summary>1.4.5.8 PlayerInfo 包体；只改变难度位，保留外观及额外饰品栏。</summary>
internal static class PlayerInfoPacket
{
    public static bool TryNormalize(byte[] buffer, int offset, int length, out byte originalDifficulty, byte targetDifficulty = 1)
    {
        originalDifficulty = 0;
        if (offset < 0 || length < 8 || offset > buffer.Length - length)
            return false;

        int end = offset + length;
        int cursor = offset + 8; // index, skin, voice, pitch(float), hair
        uint nameLength = 0;
        bool terminated = false;
        for (int shift = 0; shift <= 28 && cursor < end; shift += 7)
        {
            byte part = buffer[cursor++];
            if (shift == 28 && (part & 0xF0) != 0)
                return false;
            nameLength |= (uint)(part & 0x7F) << shift;
            if ((part & 0x80) == 0)
            {
                terminated = true;
                break;
            }
        }

        // 名字后：hairDye(1), hideVisual(2), hideMisc(1), 七个 RGB(21)，三个标志字节。
        if (!terminated || end - cursor < 28 || nameLength > (uint)(end - cursor - 28))
            return false;

        int flagOffset = cursor + (int)nameLength + 25;
        byte flags = buffer[flagOffset];
        originalDifficulty = (byte)((flags & 8) != 0 ? 3 : (flags & 2) != 0 ? 2 : (flags & 1) != 0 ? 1 : 0);
        buffer[flagOffset] = (byte)((flags & ~0x0B) | (targetDifficulty == 2 ? 2 : 1));
        return true;
    }
}
