using System.Buffers.Binary;
using System.Reflection;
using Compat146;
using MonoMod.RuntimeDetour;
using Terraria;
using Terraria.Localization;
using Terraria.Net;
using Terraria.Net.Sockets;
using TerrariaApi.Server;
using TShockAPI;

namespace TsWebCrossVersion;

internal sealed class Reverse319Adapter : IDisposable
{
    private sealed record Profile(object Socket, int Protocol, Reverse319Codec Codec);
    private readonly Profile?[] profiles = new Profile?[255];
    private readonly List<Hook> hooks = new();
    private readonly object sync = new();
    private Action<byte[], int>? send;
    private bool disposed;
    private delegate void OrigReceive(MessageBuffer self, int start, int length, out int messageType);
    private delegate void ReceiveHook(OrigReceive orig, MessageBuffer self, int start, int length, out int messageType);
    private delegate void OrigSend(byte[] data, int player);
    private delegate void OrigRaw(TSPlayer self, byte[] data);
    private delegate void OrigModule(NetManager self, ISocket socket, NetPacket packet);
    internal Reverse319Adapter()
    {
        try
        {
            var method = typeof(NetMessage).GetMethod("SendPacket", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static, [typeof(byte[]), typeof(int)]) ?? throw new MissingMethodException("NetMessage.SendPacket");
            send = method.CreateDelegate<Action<byte[], int>>();
            hooks.Add(new(method, new Action<OrigSend, byte[], int>(Send)));
            hooks.Add(new(typeof(TSPlayer).GetMethod("SendRawData", [typeof(byte[])])!, new Action<OrigRaw, TSPlayer, byte[]>(Raw)));
            hooks.Add(new(typeof(NetManager).GetMethod("SendData", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public, [typeof(ISocket), typeof(NetPacket)])!, new Action<OrigModule, NetManager, ISocket, NetPacket>(Module)));
            hooks.Add(new(typeof(MessageBuffer).GetMethod("GetData", [typeof(int), typeof(int), typeof(int).MakeByRefType()])!, new ReceiveHook(Receive)));
        }
        catch { Dispose(); throw; }
    }
    private Profile? Get(int player)
    {
        if (disposed || (uint)player >= profiles.Length) return null;
        var profile = profiles[player];
        return profile != null && ReferenceEquals(profile.Socket, Netplay.Clients[player]?.Socket) ? profile : null;
    }
    private Reverse319Codec Codec()
    {
        Reverse319Codec? codec = null;
        codec = new(n => n < Main.npc.Length ? (Main.npc[n].Size.X, Main.npc[n].Size.Y) : (0, 0),
            type => {
                // NeedsUUID and identity belong to the actual 319 engine; avoid
                // binding any 326 ProjectileKey or new ownership APIs on this path.
                var sets = typeof(Terraria.ID.ProjectileID).GetNestedType("Sets");
                return sets?.GetField("NeedsUUID")?.GetValue(null) is bool[] ids && (uint)type < ids.Length && ids[type];
            }, index => {
                if ((uint)index >= Main.projectile.Length || Main.projectile[index] is not { active: true } p) return null;
                var identity = p.GetType().GetField("identity")?.GetValue(p);
                return identity is int id ? codec!.ExistingKey(p.owner, id) : null;
            }, player => player < Main.player.Length && Main.player[player] is { } character
                ? (short)Math.Clamp(Math.Max(character.itemAnimationMax, character.itemAnimation), 0, short.MaxValue) : (short)0);
        return codec;
    }
    private void Receive(OrigReceive orig, MessageBuffer self, int start, int length, out int messageType)
    {
        messageType = 0;
        if (disposed || Main.netMode != 2) { orig(self, start, length, out messageType); return; }
        if ((uint)self.whoAmI >= profiles.Length || start < 0 || length < 1 || start > self.readBuffer.Length - length) return;
        messageType = self.readBuffer[start];
        Profile? profile;
        lock (sync)
        {
            if (messageType == 1 && Netplay.Clients[self.whoAmI].State == 0)
            {
                profiles[self.whoAmI] = null;
                int protocol = AdmissionStore.ReadHello(self.readBuffer.AsSpan(start, length));
                if (protocol is 326 or 329 && Netplay.Clients[self.whoAmI]?.Socket is { } socket)
                    profiles[self.whoAmI] = new(socket, protocol, Codec());
            }
            profile = Get(self.whoAmI);
        }
        if (profile == null) { orig(self, start, length, out messageType); return; }
        byte[]? translated;
        try
        {
            var frame = Reverse319Codec.Frame((byte)messageType, self.readBuffer.AsSpan(start + 1, length - 1));
            if (messageType == 27 && frame.Length >= 26)
            {
                int type = BinaryPrimitives.ReadInt16LittleEndian(frame.AsSpan(23));
                int count = Convert.ToInt32(typeof(Terraria.ID.ProjectileID).GetField("Count")!.GetValue(null));
                if (type < 0 || type >= count) throw new InvalidDataException("此弹幕类型超出 1.4.5.6 引擎支持范围");
            }
            if (profile.Protocol == 329)
            {
                if (messageType == 163)
                {
                    if (length != 1) throw new InvalidDataException("服务器信息请求无效");
                    Info(self.whoAmI); return;
                }
                if (messageType == 164) { if (!ProtocolCodec.IsPlatformInfo(frame.AsSpan(2), self.whoAmI)) throw new InvalidDataException("平台信息无效"); return; }
                if (messageType == 165) { if (!ProtocolCodec.IsAcknowledgement(frame.AsSpan(2))) throw new InvalidDataException("确认消息无效"); return; }
            }
            if (messageType == 28 && length == 11) send!(Reverse319Codec.Frame(162, []), self.whoAmI);
            lock (sync) translated = profile.Codec.Inbound(frame, profile.Protocol, self.whoAmI);
            if (translated == null) return;
            if (messageType == 1 && profile.Protocol == 329) Info(self.whoAmI);
        }
        catch (InvalidDataException e) { Reject(self.whoAmI, e.Message); return; }
        int size = translated.Length - 2, touched = Math.Max(size, length);
        if (start > self.readBuffer.Length - touched) { Reject(self.whoAmI, "协议转换缓冲区不足"); return; }
        byte[] original = self.readBuffer.AsSpan(start, touched).ToArray();
        try { translated.AsSpan(2).CopyTo(self.readBuffer.AsSpan(start)); orig(self, start, size, out messageType); }
        finally { original.CopyTo(self.readBuffer, start); }
    }
    private void Info(int player) => send!(ProtocolCodec.ServerInfo(Netplay.ListenPort, Main.worldName ?? "", "TShock", Main.maxTilesX, WorldGen.crimson, Main.GameMode, TShock.Config.Settings.MaxSlots, Main.player.Count(p => p is { active: true })), player);
    private byte[] Translate(Profile profile, byte[] data)
    {
        using MemoryStream output = new();
        lock (sync)
        {
            for (int cursor = 0; cursor < data.Length;)
            {
                if (data.Length - cursor < 3) throw new InvalidDataException("出站帧不完整");
                int size = BinaryPrimitives.ReadUInt16LittleEndian(data.AsSpan(cursor));
                if (size < 3 || size > data.Length - cursor) throw new InvalidDataException("出站帧长度无效");
                try { var next = profile.Codec.Outbound(data.AsSpan(cursor, size), profile.Protocol); if (next != null) output.Write(next); }
                catch (MissingEmoteAnchorException) { }
                cursor += size;
            }
        }
        return output.ToArray();
    }
    private void Send(OrigSend orig, byte[] data, int player)
    {
        var profile = Get(player); if (profile == null) { orig(data, player); return; }
        try { var next = Translate(profile, data); if (next.Length > 0) orig(next, player); }
        catch (InvalidDataException) { Reject(player, "协议转换遇到无效的出站包，请重连"); }
    }
    private void Raw(OrigRaw orig, TSPlayer self, byte[] data)
    {
        var profile = Get(self.Index); if (profile == null) { orig(self, data); return; }
        try { var next = Translate(profile, data); if (next.Length > 0) orig(self, next); }
        catch (InvalidDataException) { Reject(self.Index, "协议转换遇到无效的原始包，请重连"); }
    }
    private void Module(OrigModule orig, NetManager self, ISocket socket, NetPacket packet)
    {
        bool adapted;
        lock (sync) adapted = profiles.Any(p => p != null && ReferenceEquals(p.Socket, socket));
        if (!adapted || packet.Id < 5) { orig(self, socket, packet); return; }
        int length = checked((int)packet.Writer.BaseStream.Position);
        if (length < 5 || length > packet.Length || length > packet.Buffer.Data.Length || packet.Id == ushort.MaxValue) return;
        var next = new NetPacket((ushort)(packet.Id + 1), length - 5);
        try { next.Writer.Write(packet.Buffer.Data, 5, length - 5); orig(self, socket, next); }
        finally { next.Recycle(); }
    }
    internal void Leave(int player) { lock (sync) if ((uint)player < profiles.Length) profiles[player] = null; }
    private static void Reject(int player, string reason) => NetMessage.BootPlayer(player, NetworkText.FromLiteral(reason));
    public void Dispose()
    {
        disposed = true;
        for (int i = hooks.Count - 1; i >= 0; i--) hooks[i].Dispose();
        hooks.Clear(); Array.Clear(profiles); send = null;
    }
}
