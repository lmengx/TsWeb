using System.Buffers.Binary;
using System.Reflection;
using MonoMod.RuntimeDetour;
using Terraria;
using TShockAPI;

namespace TsWebDimensions;

#if DIMENSIONS_LOADER
public sealed partial class DimensionsLoader
#else
public sealed partial class DimensionsBridge
#endif
{
#if !DIMENSIONS_LOADER
    private readonly HashSet<int> protocol329Connections = new();
#endif
#if !DIMENSIONS_CORE
    private Hook? protocolSendHook, protocolRawHook;
    [ThreadStatic] private static bool sendingProtocolHints;
    private delegate void ProtocolSend(byte[] data, int remote);
    private delegate void ProtocolRaw(TSPlayer player, byte[] data);
    private void InitializeProtocolHints()
    {
        protocolSendHook = new Hook(typeof(NetMessage).GetMethod("SendPacket", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static, null, [typeof(byte[]), typeof(int)], null)!, (ProtocolSendHook)SendWithProtocolHints);
        protocolRawHook = new Hook(typeof(TSPlayer).GetMethod(nameof(TSPlayer.SendRawData), [typeof(byte[])])!, (ProtocolRawHook)RawWithProtocolHints);
    }
    private delegate void ProtocolSendHook(ProtocolSend orig, byte[] data, int remote);
    private delegate void ProtocolRawHook(ProtocolRaw orig, TSPlayer player, byte[] data);
    private void SendWithProtocolHints(ProtocolSend orig, byte[] data, int remote)
    {
        if (sendingProtocolHints) { orig(data, remote); return; }
        sendingProtocolHints = true;
        try
        {
            var translated = WithProtocolHints(data, remote);
            if (translated == null) orig(data, remote);
            else for (int offset = 0; offset < translated.Length;)
            {
                int length = BinaryPrimitives.ReadUInt16LittleEndian(translated.AsSpan(offset));
                // NetMessage.SendPacket sends one framed message, unlike SendRawData.
                orig(translated.AsSpan(offset, length).ToArray(), remote); offset += length;
            }
        }
        finally { sendingProtocolHints = false; }
    }
    private void RawWithProtocolHints(ProtocolRaw orig, TSPlayer player, byte[] data)
    {
        if (sendingProtocolHints) { orig(player, data); return; }
        sendingProtocolHints = true;
        try { orig(player, WithProtocolHints(data, player.Index) ?? data); }
        finally { sendingProtocolHints = false; }
    }
#endif
#if DIMENSIONS_LOADER
    private byte[]? WithProtocolHints(byte[] data, int remote) => Current.Translate(data, remote);
#else
    private byte[]? WithProtocolHints(byte[] data, int remote)
    {
        lock (gate) if (stopping || !settings.Enabled || !protocol329Connections.Contains(remote)) return null;
        using var output = new MemoryStream();
        bool changed = false;
        for (int offset = 0; offset < data.Length;)
        {
            if (data.Length - offset < 3) return null;
            int length = BinaryPrimitives.ReadUInt16LittleEndian(data.AsSpan(offset));
            if (length < 3 || length > data.Length - offset) return null;
            var frame = data.AsSpan(offset, length);
            byte[]? hint = null;
            if (frame[2] == 41 && length == 10 && frame[3] < 255 && Main.player[frame[3]] is { } player)
            {
                hint = new byte[9]; hint[5] = 1; hint[6] = frame[3];
                BinaryPrimitives.WriteInt16LittleEndian(hint.AsSpan(7), (short)Math.Clamp(Math.Max(player.itemAnimationMax, player.itemAnimation), 0, short.MaxValue));
            }
            if (frame[2] == 91 && length == 13 && frame[7] == 2)
            {
                ushort index = BinaryPrimitives.ReadUInt16LittleEndian(frame[8..]);
                if (index < Main.projectile.Length && Main.projectile[index] is { active: true } projectile)
                {
                    hint = new byte[12]; hint[5] = 2;
                    BinaryPrimitives.WriteUInt16LittleEndian(hint.AsSpan(6), index);
                    BinaryPrimitives.WriteInt32LittleEndian(hint.AsSpan(8), (int)projectile.key);
                }
            }
            if (hint != null)
            {
                if (!changed) { output.Write(data.AsSpan(0, offset)); changed = true; }
                BinaryPrimitives.WriteUInt16LittleEndian(hint, (ushort)hint.Length); hint[2] = 67;
                BinaryPrimitives.WriteInt16LittleEndian(hint.AsSpan(3), 32702); output.Write(hint);
            }
            if (changed) output.Write(frame);
            offset += length;
        }
        return changed ? output.ToArray() : null;
    }
#endif
#if !DIMENSIONS_CORE
    private void CloseProtocolHints()
    {
        protocolSendHook?.Dispose(); protocolSendHook = null;
        protocolRawHook?.Dispose(); protocolRawHook = null;
#if !DIMENSIONS_LOADER
        lock (gate) protocol329Connections.Clear();
#endif
    }
#endif
}
