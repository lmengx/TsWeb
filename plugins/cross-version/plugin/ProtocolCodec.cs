using System.Buffers.Binary;
using System.Text;

namespace Compat146;

// 只转换已核对的 326 -> 329 线格式；与 Terraria 运行时分离，便于逐字节验证。
internal static class ProtocolCodec
{
    internal const string ServerVersion = "Terraria326";
    internal const string ClientVersion = "Terraria329";

    internal static string? ReadHello(ReadOnlySpan<byte> message)
    {
        if (message.Length != 13 || message[0] != 1 || message[1] != 11)
            return null;
        foreach (byte value in message[2..])
            if (value > 127) return null;
        return Encoding.ASCII.GetString(message[2..]);
    }

    internal static bool TryReadAnimation(ReadOnlySpan<byte> message, out short maximum)
    {
        maximum = 0;
        if (message.Length != 10 || message[0] != 41) return false;
        maximum = BinaryPrimitives.ReadInt16LittleEndian(message[8..]);
        return maximum >= 0;
    }

    internal static bool TryReadProjectile(ReadOnlySpan<byte> message, out short type, out int key)
    {
        type = -1;
        key = 0;
        if (message.Length < 24 || message[0] != 27) return false;
        type = BinaryPrimitives.ReadInt16LittleEndian(message[21..]);
        key = BinaryPrimitives.ReadInt32LittleEndian(message[1..]);
        return true;
    }

    internal static bool IsAcknowledgement(ReadOnlySpan<byte> message)
    {
        if (message.Length < 2 || message.Length > 6 || message[0] != 165) return false;
        for (int i = 1; i < message.Length; i++)
        {
            byte b = message[i];
            if (i == 5 && b > 15) return false;
            if ((b & 128) == 0) return i == message.Length - 1;
        }
        return false;
    }

    internal static bool IsPlatformInfo(ReadOnlySpan<byte> message, int player)
    {
        if (message.Length < 5 || message[0] != 164 || message[1] != player || message[2] >= 8) return false;
        int position = 3;
        if (!SkipString(message, ref position, 1024)) return false;
        if (message[2] == 5 && !SkipString(message, ref position, 1024)) return false; // Nintendo
        return position == message.Length - 1 && message[position] <= 1;
    }

    private static bool SkipString(ReadOnlySpan<byte> data, ref int position, int limit)
    {
        uint length = 0;
        for (int i = 0; i < 5 && position < data.Length; i++)
        {
            byte b = data[position++];
            if (i == 4 && b > 7) return false;
            length |= (uint)(b & 127) << (i * 7);
            if ((b & 128) != 0) continue;
            if (length > limit || length > data.Length - position) return false;
            try { _ = new UTF8Encoding(false, true).GetCharCount(data.Slice(position, (int)length)); }
            catch (DecoderFallbackException) { return false; }
            position += (int)length;
            return true;
        }
        return false;
    }

    // TSPlayer.SendRawData 可包含多帧。返回 null 时原数组保持不变并直接复用。
    internal static byte[]? TranslateBatch(ReadOnlySpan<byte> data, Func<byte, short> animationMaximum,
        Func<ushort, int?> projectileKey)
    {
        using MemoryStream output = new();
        bool changed = false;
        int position = 0;
        while (position < data.Length)
        {
            if (data.Length - position < 3) throw new InvalidDataException("原始发包包含不完整帧。");
            int length = BinaryPrimitives.ReadUInt16LittleEndian(data[position..]);
            if (length < 3 || length > data.Length - position) throw new InvalidDataException("原始发包长度无效。");
            ReadOnlySpan<byte> frame = data.Slice(position, length);
            if (frame[2] is 41 or 88 or 91)
            {
                if (!changed)
                {
                    output.Write(data[..position]);
                    changed = true;
                }
                try
                {
                    short maximum = frame[2] == 41 && frame.Length > 3 ? animationMaximum(frame[3]) : (short)0;
                    output.Write(TranslateOutbound(frame, maximum, projectileKey));
                }
                catch (MissingEmoteAnchorException) { /* 已消失的锚点只取消这一帧。 */ }
            }
            else if (changed) output.Write(frame);
            position += length;
        }
        return changed ? output.ToArray() : null;
    }

    // null 表示锚点已经消失，不把旧弹幕索引当成新版 ProjectileKey 发出。
    internal static byte[] TranslateOutbound(ReadOnlySpan<byte> frame, short animationMaximum,
        Func<ushort, int?> projectileKey)
    {
        ValidateFrame(frame);
        return frame[2] switch
        {
            41 => TranslateAnimation(frame, animationMaximum),
            88 => TranslateItemTweaker(frame),
            91 => TranslateEmote(frame, projectileKey),
            _ => throw new ArgumentException("该消息不需要翻译。", nameof(frame))
        };
    }

    private static byte[] TranslateAnimation(ReadOnlySpan<byte> frame, short maximum)
    {
        if (frame.Length != 10) throw new InvalidDataException("41 号旧包长度无效。");
        byte[] result = new byte[12];
        frame.CopyTo(result);
        BinaryPrimitives.WriteUInt16LittleEndian(result, 12);
        BinaryPrimitives.WriteInt16LittleEndian(result.AsSpan(10), Math.Max((short)0, maximum));
        return result;
    }

    private static byte[] TranslateItemTweaker(ReadOnlySpan<byte> frame)
    {
        if (frame.Length < 6) throw new InvalidDataException("88 号包不完整。");
        int position = 6;
        byte flags = frame[5];
        ReadOnlySpan<int> widths = [4, 2, 4, 2, 2, 2, 4];
        for (int i = 0; i < widths.Length; i++)
            if ((flags & (1 << i)) != 0) position = Advance(frame, position, widths[i]);
        if ((flags & 128) == 0)
        {
            RequireEnd(frame, position);
            return frame.ToArray();
        }

        int secondFlagsPosition = position;
        position = Advance(frame, position, 1);
        byte second = frame[secondFlagsPosition];
        int removed = 0;
        if ((second & 1) != 0) { position = Advance(frame, position, 2); removed += 2; }
        if ((second & 2) != 0) { position = Advance(frame, position, 2); removed += 2; }
        int retainedTail = position;
        ReadOnlySpan<int> tailWidths = [4, 2, 2, 1];
        for (int i = 0; i < tailWidths.Length; i++)
            if ((second & (1 << (i + 2))) != 0) position = Advance(frame, position, tailWidths[i]);
        RequireEnd(frame, position);

        byte[] result = new byte[frame.Length - removed];
        frame[..(secondFlagsPosition + 1)].CopyTo(result);
        result[secondFlagsPosition] = (byte)(second & ~3);
        frame[retainedTail..].CopyTo(result.AsSpan(secondFlagsPosition + 1));
        BinaryPrimitives.WriteUInt16LittleEndian(result, checked((ushort)result.Length));
        return result;
    }

    private static byte[] TranslateEmote(ReadOnlySpan<byte> frame, Func<ushort, int?> projectileKey)
    {
        if (frame.Length < 8) throw new InvalidDataException("91 号包不完整。");
        byte anchor = frame[7];
        if (anchor == 255)
        {
            if (frame.Length != 8) throw new InvalidDataException("91 号删除包长度无效。");
            return frame.ToArray();
        }
        // 旧负 emote 的 metadata 用于 NPC 头像；新版已移除此绘制路径。
        if (frame.Length is not (13 or 15)) throw new InvalidDataException("91 号旧包长度无效。");
        if (frame.Length == 15)
        {
            byte[] remove = frame[..8].ToArray();
            BinaryPrimitives.WriteUInt16LittleEndian(remove, 8);
            remove[7] = 255;
            return remove;
        }
        ushort index = BinaryPrimitives.ReadUInt16LittleEndian(frame[8..]);
        using MemoryStream stream = new();
        using BinaryWriter writer = new(stream);
        writer.Write((ushort)0);
        writer.Write((byte)91);
        writer.Write(BinaryPrimitives.ReadInt32LittleEndian(frame[3..]));
        switch (anchor)
        {
            case 0:
                writer.Write((byte)0);
                writer.Write(index);
                break;
            case 1 when index < 255:
                writer.Write((byte)1);
                writer.Write((byte)index);
                break;
            case 2:
                int? key = projectileKey(index);
                if (key == null) throw new MissingEmoteAnchorException();
                writer.Write((byte)2);
                writer.Write(key.Value);
                break;
            case 1:
                throw new InvalidDataException("91 号玩家索引越界。");
            default:
                writer.Write((byte)3);
                break;
        }
        writer.Write(BinaryPrimitives.ReadUInt16LittleEndian(frame[10..]));
        writer.Write(frame[12]);
        writer.Flush();
        byte[] result = stream.ToArray();
        BinaryPrimitives.WriteUInt16LittleEndian(result, checked((ushort)result.Length));
        return result;
    }

    internal static byte[] ServerInfo(int port, string world, string host, int width, bool crimson,
        int gameMode, int maximumPlayers, int currentPlayers)
    {
        using MemoryStream stream = new();
        using BinaryWriter writer = new(stream, Encoding.UTF8, leaveOpen: true);
        writer.Write((ushort)0);
        writer.Write((byte)163);
        writer.Write(port);
        writer.Write(world);
        writer.Write(host);
        writer.Write(checked((ushort)width));
        writer.Write(crimson);
        writer.Write(gameMode);
        writer.Write((byte)Math.Clamp(maximumPlayers, 1, 255));
        writer.Write((byte)Math.Clamp(currentPlayers, 0, 255));
        writer.Write(string.Empty);
        writer.Write(false); // 不伪造公网映射信息。
        writer.Flush();
        byte[] result = stream.ToArray();
        BinaryPrimitives.WriteUInt16LittleEndian(result, checked((ushort)result.Length));
        return result;
    }

    internal static byte[] CancelProjectile(ReadOnlySpan<byte> message)
    {
        if (!TryReadProjectile(message, out _, out _)) throw new InvalidDataException("27 号包不完整。");
        byte[] result = new byte[15];
        BinaryPrimitives.WriteUInt16LittleEndian(result, 15);
        result[2] = 29;
        message.Slice(1, 12).CopyTo(result.AsSpan(3)); // key + position
        return result;
    }

    private static int Advance(ReadOnlySpan<byte> frame, int position, int count)
    {
        if (position > frame.Length - count) throw new InvalidDataException("可选字段超出包边界。");
        return position + count;
    }

    private static void RequireEnd(ReadOnlySpan<byte> frame, int position)
    {
        if (position != frame.Length) throw new InvalidDataException("包包含未识别的尾部。");
    }

    private static void ValidateFrame(ReadOnlySpan<byte> frame)
    {
        if (frame.Length < 3 || frame.Length > ushort.MaxValue || BinaryPrimitives.ReadUInt16LittleEndian(frame) != frame.Length)
            throw new InvalidDataException("帧长度无效。");
    }
}

internal sealed class MissingEmoteAnchorException : Exception;
