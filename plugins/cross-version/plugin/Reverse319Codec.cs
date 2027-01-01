using System.Buffers.Binary;
using Compat146;

namespace TsWebCrossVersion;

// Per connection. All inputs/outputs include the two-byte length. Conversion is
// done before the original 319 parser, so TShock/Bouncer still see native packets.
internal sealed class Reverse319Codec
{
    private readonly Dictionary<int, int> keys = new();
    private readonly HashSet<int> live = new();
    private readonly Dictionary<int, byte> npcs = new();
    private readonly HashSet<int> npcSpawns = new();
    private readonly Dictionary<byte, short> animations = new();
    private readonly Func<int, (float X, float Y)> npcSize;
    private readonly Func<int, bool> needsUuid;
    private readonly Func<int, int?> projectileKey;
    private readonly Func<byte, short> animationMaximum;
    internal Reverse319Codec(Func<int, (float X, float Y)>? npcSize = null, Func<int, bool>? needsUuid = null, Func<int, int?>? projectileKey = null, Func<byte, short>? animationMaximum = null)
    { this.npcSize = npcSize ?? (_ => (0, 0)); this.needsUuid = needsUuid ?? (_ => false); this.projectileKey = projectileKey ?? (_ => null); this.animationMaximum = animationMaximum ?? (_ => 0); }
    private static int U16(ReadOnlySpan<byte> b, int p) => BinaryPrimitives.ReadUInt16LittleEndian(b[p..]);
    private static int I32(ReadOnlySpan<byte> b, int p) => BinaryPrimitives.ReadInt32LittleEndian(b[p..]);
    internal static byte[] Frame(byte type, ReadOnlySpan<byte> body)
    {
        byte[] result = new byte[body.Length + 3];
        BinaryPrimitives.WriteUInt16LittleEndian(result, checked((ushort)result.Length)); result[2] = type; body.CopyTo(result.AsSpan(3)); return result;
    }
    private static void Require(bool valid) { if (!valid) throw new InvalidDataException("跨版本网络包格式无效"); }
    private int Key(int owner, int identity)
    {
        int slot = owner | (identity << 8);
        if (!live.Contains(slot)) { keys.TryGetValue(slot, out int old); int generation = ((int)((uint)old >> 18) + 1) & 16383; if (generation == 0) generation = 1; keys[slot] = slot | (generation << 18); live.Add(slot); }
        return keys[slot];
    }
    internal byte[]? Inbound(ReadOnlySpan<byte> frame, int clientProtocol, int player)
    {
        Require(frame.Length >= 3 && U16(frame, 0) == frame.Length);
        byte type = frame[2]; byte[] b = frame.ToArray();
        switch (type)
        {
            case 1:
                return Frame(1, [11, ..System.Text.Encoding.ASCII.GetBytes("Terraria319")]);
            case 27:
            {
                Require(frame.Length >= 26);
                int key = I32(frame, 3), owner = key & 255, identity = (key >> 8) & 1023;
                Require(owner == player && identity < 1000 && (uint)key >> 18 != 0);
                short projectileType = BinaryPrimitives.ReadInt16LittleEndian(frame[23..]);
                byte flags = frame[25]; Require((flags & 128) == 0);
                int cursor = 26; byte flags2 = 0;
                if ((flags & 4) != 0) { Require(cursor < frame.Length); flags2 = frame[cursor++]; Require((flags2 & ~1) == 0); }
                int tailStart = cursor;
                foreach (var (bit, size) in new[] { (1, 4), (2, 4), (8, 2), (16, 2), (32, 4), (64, 2) }) if ((flags & bit) != 0) cursor += size;
                int uuidPosition = cursor;
                if ((flags2 & 1) != 0) cursor += 4;
                Require(cursor == frame.Length);
                for (int p = 7; p < 23; p += 4) Require(float.IsFinite(BitConverter.ToSingle(frame.Slice(p, 4))));
                // A new generation supersedes the old key; stale generations cannot
                // kill the replacement. Original Bouncer validates native type/damage.
                int slot = owner | identity << 8;
                if (live.Contains(slot) && keys.TryGetValue(slot, out int previous) && previous != key)
                {
                    int delta = (int)(((uint)key >> 18) - ((uint)previous >> 18)) & 16383;
                    if (delta == 0 || delta >= 8192) return null;
                }
                keys[slot] = key; live.Add(slot);
                bool uuid = needsUuid(projectileType);
                using MemoryStream output = new(); using BinaryWriter w = new(output);
                w.Write((short)identity); w.Write(frame.Slice(7, 16)); w.Write((byte)owner); w.Write(projectileType);
                w.Write((byte)(flags | (uuid ? 128 : 0))); if ((flags & 4) != 0) w.Write(flags2);
                w.Write(frame.Slice(tailStart, uuidPosition - tailStart)); if (uuid) w.Write((short)identity);
                w.Write(frame[uuidPosition..]); return Frame(27, output.ToArray());
            }
            case 29:
            {
                Require(frame.Length == 15); int key = I32(frame, 3), slot = key & 0x3ffff;
                Require((key & 255) == player && ((key >> 8) & 1023) < 1000);
                if (!live.Contains(slot) || !keys.TryGetValue(slot, out int current) || current != key) return null;
                return Frame(29, [(byte)(key >> 8), (byte)((key >> 16) & 3), (byte)player]);
            }
            case 28:
                Require(frame.Length == 13);
                if (!npcs.TryGetValue(frame[3], out byte gen) || frame[4] != gen) return null;
                b[4] = 0; return b;
            case 39:
                Require(frame.Length == 6 && frame[5] <= 1); return Frame(39, frame.Slice(3, 2));
            case 82:
                Require(frame.Length >= 5); int module = U16(frame, 3);
                if (module == 5) return null;
                if (module > 5) BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(3), (ushort)(module - 1)); return b;
            case 41 when clientProtocol == 329:
                Require(frame.Length == 12 && frame[3] == player && BinaryPrimitives.ReadInt16LittleEndian(frame[10..]) >= 0);
                animations[frame[3]] = BinaryPrimitives.ReadInt16LittleEndian(frame[10..]);
                return Frame(41, frame.Slice(3, 7));
            case 21: case 90:
                Require(frame.Length >= 27); int expected = 27 + ((frame[24] & 4) != 0 ? 5 : 0) + ((frame[24] & 8) != 0 ? 1 : 0);
                Require(frame.Length == expected); b = Frame(type, frame.Slice(3, 24)); b[24] &= 3; return b;
            case 22:
                Require(frame.Length >= 17);
                int ownershipCursor = 6; Skip7Bit(frame, ref ownershipCursor);
                Require(ownershipCursor < frame.Length); ownershipCursor++; Skip7Bit(frame, ref ownershipCursor);
                Require(ownershipCursor + 8 == frame.Length);
                return Frame(22, [..frame.Slice(3, 3), ..frame[ownershipCursor..]]);
            case 142: return Trackers(frame, false);
            case 163: case 164: case 165: return null; // handled/validated by adapter
            case > 161: throw new InvalidDataException("服务端不支持此网络消息");
            default: return b;
        }
    }
    internal byte[]? Outbound(ReadOnlySpan<byte> frame, int clientProtocol)
    {
        Require(frame.Length >= 3 && U16(frame, 0) == frame.Length);
        byte type = frame[2]; byte[] b = frame.ToArray();
        switch (type)
        {
            case 27:
            {
                Require(frame.Length >= 25); int identity = U16(frame, 3), owner = frame[21]; Require(identity < 1000);
                byte flags = frame[24]; int cursor = 25; byte flags2 = 0;
                if ((flags & 4) != 0) { Require(cursor < frame.Length); flags2 = frame[cursor++]; Require((flags2 & ~1) == 0); }
                int tail = cursor;
                foreach (var (bit, size) in new[] { (1, 4), (2, 4), (8, 2), (16, 2), (32, 4), (64, 2) }) if ((flags & bit) != 0) cursor += size;
                int uuid = cursor; if ((flags & 128) != 0) cursor += 2; int afterUuid = cursor; if ((flags2 & 1) != 0) cursor += 4; Require(cursor == frame.Length);
                using MemoryStream output = new(); using BinaryWriter w = new(output);
                w.Write(Key(owner, identity)); w.Write(frame.Slice(5, 16)); w.Write(frame.Slice(22, 2)); w.Write((byte)(flags & 127));
                if ((flags & 4) != 0) w.Write(flags2); w.Write(frame.Slice(tail, uuid - tail)); w.Write(frame[afterUuid..]); return Frame(27, output.ToArray());
            }
            case 29:
            {
                Require(frame.Length == 6); int identity = U16(frame, 3), owner = frame[5]; Require(identity < 1000);
                int key = Key(owner, identity); live.Remove(owner | identity << 8);
                using MemoryStream output = new(); using BinaryWriter w = new(output); w.Write(key); w.Write(float.NaN); w.Write(float.NaN); return Frame(29, output.ToArray());
            }
            case 23:
            {
                Require(frame.Length >= 27 && frame[4] == 0); int npc = frame[3];
                // Latch the spawn flag: movement while spawnNeedsSyncing is set
                // must not fabricate another generation for the same NPC.
                bool spawning = (frame[24] & 8) != 0;
                bool newSpawn = spawning && npcSpawns.Add(npc);
                if (!spawning) npcSpawns.Remove(npc);
                if (!npcs.ContainsKey(npc) || newSpawn)
                { npcs.TryGetValue(npc, out byte gen); npcs[npc] = gen == 255 ? (byte)1 : (byte)(gen + 1); }
                b[4] = npcs[npc];
                int pos = 25; for (int i = 0; i < 4; i++) if ((frame[23] & (1 << (i + 2))) != 0) pos += 4; Require(pos + 2 <= frame.Length);
                // 326 NPCID.Sets.SyncAnchor has exactly one non-zero entry: King Slime.
                if (BinaryPrimitives.ReadInt16LittleEndian(frame[pos..]) == 50)
                { var size = npcSize(npc); BitConverter.GetBytes(BitConverter.ToSingle(frame.Slice(5, 4)) + size.X * .5f).CopyTo(b, 5); BitConverter.GetBytes(BitConverter.ToSingle(frame.Slice(9, 4)) + size.Y).CopyTo(b, 9); }
                return b;
            }
            case 28:
                Require(frame.Length == 13 && frame[4] == 0); b[4] = npcs.GetValueOrDefault(frame[3], (byte)1); return b;
            case 22:
                Require(frame.Length == 14); return Frame(22, [..frame.Slice(3, 3), 0, 255, 0, ..frame[6..]]);
            case 21: case 90: case 145: case 148:
                Require(frame.Length == (type == 145 ? 32 : type == 148 ? 28 : 27)); b[24] &= 3;
                if (type is 145 or 148) { b[2] = 21; b[24] |= (byte)(type == 145 ? 4 : 8); } return b;
            case 82:
                Require(frame.Length >= 5); int module = U16(frame, 3); Require(module < ushort.MaxValue);
                if (module >= 5) BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(3), (ushort)(module + 1)); return b;
            case 142: return Trackers(frame, true);
        }
        if (clientProtocol == 329 && type is 41 or 88 or 91)
            return ProtocolCodec.TranslateOutbound(frame, frame.Length > 3 ? animations.GetValueOrDefault(frame[3], animationMaximum(frame[3])) : (short)0, index => projectileKey(index));
        return b;
    }
    internal int? ExistingKey(int owner, int identity) => live.Contains(owner | identity << 8) ? keys.GetValueOrDefault(owner | identity << 8) : null;
    private static void Skip7Bit(ReadOnlySpan<byte> frame, ref int cursor)
    {
        for (int i = 0; i < 5; i++)
        { Require(cursor < frame.Length); byte value = frame[cursor++]; Require(i < 4 || value <= 15); if ((value & 128) == 0) return; }
        throw new InvalidDataException("所有权延时编码无效");
    }
    private byte[] Trackers(ReadOnlySpan<byte> frame, bool outbound)
    {
        Require(frame.Length >= 4);
        using MemoryStream output = new(); using BinaryWriter w = new(output); w.Write(frame[3]); int pos = 4;
        for (int i = 0; i < 2; i++)
        {
            if (outbound)
            {
                Require(pos + 2 <= frame.Length); short owner = BinaryPrimitives.ReadInt16LittleEndian(frame[pos..]); pos += 2;
                if (owner == -1) { w.Write(0); w.Write((short)0); continue; }
                Require(owner is >= 0 and <= 255 && pos + 4 <= frame.Length);
                int identity = U16(frame, pos); short type = BinaryPrimitives.ReadInt16LittleEndian(frame[(pos + 2)..]); pos += 4; Require(identity < 1000);
                int? key = ExistingKey(owner, identity); w.Write(key ?? 0); w.Write(key.HasValue ? type : (short)0);
            }
            else
            {
                Require(pos + 6 <= frame.Length); int key = I32(frame, pos); short type = BinaryPrimitives.ReadInt16LittleEndian(frame[(pos + 4)..]); pos += 6;
                int owner = key & 255, identity = key >> 8 & 1023;
                if (key == 0 || ExistingKey(owner, identity) != key) { w.Write((short)-1); continue; }
                w.Write((short)owner); w.Write((short)identity); w.Write(type);
            }
        }
        Require(pos == frame.Length); return Frame(142, output.ToArray());
    }
}
