using System.Buffers.Binary;
using System.Reflection;
using System.Text;
using Terraria;
using TShockAPI;
using TsWebCrossVersion;

static partial class Checks
{
    static byte[] Packet(byte type, params byte[] body) => Reverse319Codec.Frame(type, body);
    static void ReverseCodecChecks()
    {
        var codec = new Reverse319Codec(_ => (100, 80), type => type == 7);
        foreach (int protocol in new[] { 326, 329 })
        {
            Check(Encoding.ASCII.GetString(codec.Inbound(Packet(1, [11, ..Encoding.ASCII.GetBytes("Terraria" + protocol)]), protocol, 1)![4..]) == "Terraria319", "reverse hello native rewrite");
            foreach (byte flags in new byte[] { 0, 1, 2, 4, 8, 16, 32, 64, 128, 255 })
            {
                using MemoryStream stream = new(); using BinaryWriter w = new(stream);
                w.Write((short)12); for (int i = 0; i < 4; i++) w.Write(1f); w.Write((byte)1); w.Write((short)7); w.Write(flags);
                if ((flags & 4) != 0) w.Write((byte)1);
                foreach (var (bit, size) in new[] { (1, 4), (2, 4), (8, 2), (16, 2), (32, 4), (64, 2), (128, 2) }) if ((flags & bit) != 0) w.Write(new byte[size]);
                if ((flags & 4) != 0) w.Write(0f);
                var native = Packet(27, stream.ToArray()); var wire = codec.Outbound(native, protocol)!;
                Check(wire.Length == native.Length + 1 - ((flags & 128) != 0 ? 2 : 0), "new projectile size and UUID removal");
                var restored = codec.Inbound(wire, protocol, 1)!;
                Check(restored[2] == 27 && restored[21] == 1 && BinaryPrimitives.ReadUInt16LittleEndian(restored.AsSpan(3)) == 12, "projectile restores owner and identity");
                Check((restored[24] & 128) != 0, "native needsUUID supplied");
                Check(native[24] == flags, "projectile conversion does not mutate input");
            }
            var spawn = codec.Outbound(Packet(27, [12, 0, ..new byte[16], 1, 7, 0, 0]), protocol)!;
            int key = BinaryPrimitives.ReadInt32LittleEndian(spawn.AsSpan(3));
            var kill = Packet(29, [..BitConverter.GetBytes(key), ..new byte[8]]);
            Check(codec.Inbound(kill, protocol, 1)!.SequenceEqual(Packet(29, 12, 0, 1)), "new kill becomes native identity");
            Check(BinaryPrimitives.ReadInt32LittleEndian(codec.Outbound(Packet(29, 12, 0, 1), protocol)!.AsSpan(3)) == key, "kill echo retains generation");
            codec.Outbound(Packet(27, [12, 0, ..new byte[16], 1, 7, 0, 0]), protocol);
            Check(codec.Inbound(kill, protocol, 1) == null, "stale kill cannot hit reused identity");
            var oldModule = Packet(82, 5, 0, 9); var newModule = codec.Outbound(oldModule, protocol)!;
            Check(newModule[3] == 6 && codec.Inbound(newModule, protocol, 1)!.SequenceEqual(oldModule), "module ids roundtrip");
            Check(codec.Inbound(Packet(82, 5, 0), protocol, 1) == null, "new creative-unlocks module omitted");
            var owner = Packet(22, [1, 0, 1, ..new byte[8]]); var newOwner = codec.Outbound(owner, protocol)!;
            Check(newOwner.Length == 17 && newOwner[7] == 255, "ownership delay defaults and position preserved");
            Check(codec.Inbound(newOwner, protocol, 1)!.SequenceEqual(owner), "ownership inbound retains native position fields");
            Check(codec.Inbound(Packet(39, 1, 0, 1), protocol, 1)!.SequenceEqual(Packet(39, 1, 0)), "ownership request removes extra bool");
            Check(codec.Outbound(Packet(142, 1, 255, 255, 255, 255), protocol)!.Length == 16, "empty trackers use two new fixed-width entries");
            Check(codec.Inbound(Packet(142, [1, ..new byte[12]]), protocol, 1)!.SequenceEqual(Packet(142, 1, 255, 255, 255, 255)), "empty trackers restore variable-width native entries");
        }
        byte[] npc = Packet(23, [2, 0, ..new byte[18], 128, 8, 50, 0]);
        var sync = codec.Outbound(npc, 326)!;
        Check(sync[4] == 1 && BitConverter.ToSingle(sync, 5) == 50 && BitConverter.ToSingle(sync, 9) == 80, "NPC generation and King Slime sync anchor applied");
        Check(codec.Outbound(npc, 326)![4] == 1, "identical spawn does not advance generation");
        npc[5] = 17; Check(codec.Outbound(npc, 326)![4] == 1, "movement during pending spawn does not advance generation");
        byte[] hit = Packet(28, [2, 1, ..new byte[8]]);
        Check(codec.Inbound(hit, 326, 1)![4] == 0, "NPC hit returns native short index");
        hit[4] = 9; Check(codec.Inbound(hit, 326, 1) == null, "stale NPC generation rejected");
        byte[] animation = Packet(41, [1, ..new byte[6]]);
        Check(codec.Outbound(animation, 329)!.Length == 12 && codec.Outbound(animation, 326)!.Length == 10, "only 329 appends animation maximum");
        Check(codec.Inbound(codec.Outbound(animation, 329)!, 329, 1)!.SequenceEqual(animation), "329 animation strips safely");
        var timed = codec.Outbound(animation, 329)!; timed[10] = 30; codec.Inbound(timed, 329, 1);
        Check(codec.Outbound(animation, 329)![10] == 30, "329 animation duration survives native parser roundtrip");
        foreach (byte type in new byte[] { 27, 29, 28, 39, 82, 142 })
        { try { codec.Inbound(Packet(type), 329, 1); throw new Exception("truncated reverse packet accepted"); } catch (InvalidDataException) { checks++; } }
        var store = new AdmissionStore(Path.Combine(TShock.SavePath, "reverse-store"));
        foreach (string id in new[] { "319-326", "319-329" })
        {
            var entry = store.Catalog[id]; store.Install(store.State.Revision, id, Convert.ToBase64String(entry.Bytes), entry.Hash);
            Check(store.Decide(entry.Package.ClientProtocol, 319, "1.4.5.6", true) == "unsupported", "reverse download remains disabled");
            Error(() => store.SetEnabled(store.State.Revision, id, true, 326, "1.4.5.8", true), 409);
            store.SetEnabled(store.State.Revision, id, true, 319, "1.4.5.6", true);
            Check(store.Decide(entry.Package.ClientProtocol, 319, "1.4.5.6", true) == "adapted", "319 base enabled adapter admission");
            store.SetEnabled(store.State.Revision, id, false, 319, "1.4.5.6", true);
            Check(store.Decide(entry.Package.ClientProtocol, 319, "1.4.5.6", true) == "unsupported", "reverse disable stops admission");
            store.Delete(store.State.Revision, id); Check(!File.Exists(Path.Combine(TShock.SavePath, "reverse-store", "packages", id + ".json")), "reverse delete removes package");
        }
    }
    static void ReverseHookChecks()
    {
        using var plugin = new CrossVersionPlugin(new Main()); plugin.Initialize();
        var store = (AdmissionStore)typeof(CrossVersionPlugin).GetField("store", BindingFlags.NonPublic | BindingFlags.Instance)!.GetValue(plugin)!;
        foreach (string id in new[] { "319-326", "319-329" })
        {
            var e = store.Catalog[id]; store.Install(store.State.Revision, id, Convert.ToBase64String(e.Bytes), e.Hash);
            store.SetEnabled(store.State.Revision, id, true, 319, "1.4.5.6", true);
        }
        Receive(1, 326); Receive(2, 329); Receive(3, 319);
        Check(Netplay.Clients.Take(4).Skip(1).All(c => c.State == 1), "both reverse clients and native accepted through hooks");
        Check(MessageBuffer.Received.TakeLast(3).All(p => Encoding.ASCII.GetString(p[2..]) == "Terraria319"), "reverse hooks preserve original native parser");
        byte[] animation = Packet(41, [1, ..new byte[6]]); NetMessage.Packets.Clear();
        NetMessage.SendPacket(animation, 1); NetMessage.SendPacket(animation, 2); NetMessage.SendPacket(animation, 3);
        Check(NetMessage.Packets.Select(p => p.Data.Length).SequenceEqual(new[] { 10, 12, 10 }), "reverse outbound per-socket 329 translation");
        MessageBuffer.RequirePassword = true; Receive(4, 329); Check(Netplay.Clients[4].State == -1, "reverse keeps password hook"); MessageBuffer.RequirePassword = false;
        store.SetEnabled(store.State.Revision, "319-329", false, 319, "1.4.5.6", true); int before = MessageBuffer.Received.Count; Receive(5, 329);
        Check(MessageBuffer.Received.Count == before, "disabled reverse denies new client");
        NetMessage.Packets.Clear(); NetMessage.SendPacket(animation, 2); Check(NetMessage.Packets.Single().Data.Length == 12, "disabled reverse preserves existing socket");
        int rejected = NetMessage.Rejected.Count; plugin.Dispose();
        Check(NetMessage.Rejected.Skip(rejected).Any(p => p.Player == 2) && NetMessage.Rejected.Skip(rejected).All(p => p.Player != 3), "reverse unload disconnects only translated clients");
        Receive(7, 319); Check(Netplay.Clients[7].State == 1, "reverse unload restores original hooks");
    }
}
