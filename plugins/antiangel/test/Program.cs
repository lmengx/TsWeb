using AntiAngel;
using Terraria;
using Terraria.Net.Sockets;
using TShockAPI;

static class Program
{
    private static int passed;
    private static void Check(bool value, string label)
    { if (!value) throw new Exception(label); passed++; Console.WriteLine("PASS " + label); }
    private static byte[] Packet(byte movement = 0, byte misc = 0, float x = -114514, float y = -1919810)
    {
        using var stream = new MemoryStream(); using var w = new BinaryWriter(stream);
        w.Write((byte)13); w.Write((byte)1); w.Write((byte)0); w.Write(movement); w.Write(misc); w.Write((byte)32);
        w.Write((byte)0); w.Write(0f); w.Write(0f);
        if ((movement & 4) != 0) { w.Write(0f); w.Write(0f); }
        if ((movement & 128) != 0) w.Write((ushort)1);
        if ((misc & 64) != 0) for (int i = 0; i < 4; i++) w.Write(0f);
        w.Write(x); w.Write(y); return stream.ToArray();
    }
    private static MessageBuffer Buffer(byte[] data)
    { var buffer = new MessageBuffer(); data.CopyTo(buffer.readBuffer, 0); return buffer; }
    public static void Main()
    {
        var data = Packet();
        Check(PacketFingerprint.HasHiddenPresence(data, 0, data.Length, 1), "exact presence fingerprint");
        int layouts = 0;
        for (int flags = 0; flags < 256; flags++) for (int home = 0; home < 2; home++)
        {
            var p = Packet((byte)flags, (byte)(home * 64));
            if (!PacketFingerprint.HasHiddenPresence(p, 0, p.Length, 1)) throw new Exception("layout " + flags);
            for (int n = 0; n < p.Length; n++)
                if (PacketFingerprint.HasHiddenPresence(p, 0, n, 1)) throw new Exception("truncated " + flags);
            layouts++;
        }
        Check(layouts == 512, "512 flag layouts and every truncated prefix");
        Check(!PacketFingerprint.HasHiddenPresence(Packet(x: -114514.5f), 0, data.Length, 1), "nearby float is not truncated into a match");
        Check(!PacketFingerprint.HasHiddenPresence(Packet(y: -1919810.5f), 0, data.Length, 1), "nearby Y is not a match");
        Check(!PacketFingerprint.HasHiddenPresence(Packet(x: float.NaN), 0, data.Length, 1), "NaN ignored");
        Check(!PacketFingerprint.HasHiddenPresence(Packet(y: float.PositiveInfinity), 0, data.Length, 1), "infinity ignored");
        Check(!PacketFingerprint.HasHiddenPresence(new byte[] {201, 0}, 0, 2, 1), "unknown packet 201 is not client identification");
        Check(!PacketFingerprint.HasHiddenPresence(data, 0, data.Length, 2), "spoofed player index ignored");
        Check(!PacketFingerprint.HasHiddenPresence(data, int.MaxValue, int.MaxValue, 1), "overflow bounds ignored");
        Check(!PacketFingerprint.HasHiddenPresence(data, -1, data.Length, 1), "negative bounds ignored");
        Check(!PacketFingerprint.HasHiddenPresence(data, 0, data.Length, 255), "server slot ignored");
        Check(!PacketFingerprint.HasHiddenPresence(data.Concat(new byte[] {0}).ToArray(), 0, data.Length + 1, 1), "trailing payload not fingerprinted");
        var padded = new byte[data.Length + 10]; data.CopyTo(padded, 5);
        Check(PacketFingerprint.HasHiddenPresence(padded, 5, data.Length, 1), "nonzero packet offset");
        var missingFlag = data.ToArray(); missingFlag[5] = 0;
        Check(!PacketFingerprint.HasHiddenPresence(missingFlag, 0, missingFlag.Length, 1), "camera flag required");

        TShock.SavePath = Path.Combine(AppContext.BaseDirectory, "test-data", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(TShock.SavePath);
        using var detector = new Detector(); detector.Initialize();
        var buffer = Buffer(data);
        Netplay.Clients[1].State = 1;
        Check(!detector.Check(buffer, 0, data.Length) && TShock.Log.Warnings == 0, "unfinished handshake ignored");
        Netplay.Clients[1].State = 10; Terraria.Main.netMode = 1;
        Check(!detector.Check(buffer, 0, data.Length), "client netmode ignored"); Terraria.Main.netMode = 2;
        detector.Config.Enabled = false;
        Check(!detector.Check(buffer, 0, data.Length), "disabled detector ignored"); detector.Config.Enabled = true;
        Netplay.Clients[1].PendingTermination = true;
        Check(!detector.Check(buffer, 0, data.Length), "terminating connection ignored"); Netplay.Clients[1].PendingTermination = false;
        ((FakeSocket)Netplay.Clients[1].Socket).Connected = false;
        Check(!detector.Check(buffer, 0, data.Length), "disconnected socket ignored");
        Netplay.Clients[1].Socket = new FakeSocket();
        Check(detector.Check(buffer, 0, data.Length) && TShock.Players[1]!.Kicks == 1 && TShock.Log.Warnings == 1, "confirmed fingerprint kicks actual sender");
        Check(!detector.Check(buffer, 0, data.Length) && TShock.Log.Warnings == 1, "repeated fingerprint rate limits logs and broadcasts");
        Netplay.Clients[1].Socket = new FakeSocket(); detector.Config.Kick = false; detector.Config.Broadcast = false;
        Check(!detector.Check(buffer, 0, data.Length) && TShock.Log.Warnings == 2 && TShock.Utils.Broadcasts == 1, "warning only config respects toggles on a new socket");
        detector.Config.Enabled = false; Check(detector.SaveConfig(), "configuration saved");
        var configPath = Path.Combine(TShock.SavePath, "antiangel/config.json");
        File.WriteAllText(configPath, "null");
        Check(!detector.LoadConfig() && !detector.Config.Enabled, "null reload retains current config");
        File.WriteAllText(configPath, "{");
        Check(!detector.LoadConfig() && !detector.Config.Enabled, "invalid reload retains current config");
        detector.SaveConfig(); detector.Dispose();
        Check(!detector.Check(buffer, 0, data.Length), "unload disables detector");

        var foreign = new Command("foreign", _ => { }, "antiangel"); Commands.ChatCommands.Add(foreign);
        using var plugin = new AntiAngelPlugin(new Terraria.Main()); plugin.Initialize();
        Check(Commands.ChatCommands.Count == 2, "plugin registers its command");
        plugin.Dispose();
        Check(Commands.ChatCommands.Count == 1 && ReferenceEquals(Commands.ChatCommands[0], foreign), "unload preserves foreign same named command");
#if !REAL_HOOKS
        MonoMod.RuntimeDetour.Hook.Fail = true; bool failed = false;
        try { plugin.Initialize(); } catch { failed = true; }
        Check(failed && Commands.ChatCommands.Count == 1, "hook failure aborts activation without orphan commands");
        MonoMod.RuntimeDetour.Hook.Fail = false; plugin.Initialize(); plugin.Dispose();
        Check(MonoMod.RuntimeDetour.Hook.Created.All(h => h.Disposed), "all owned hooks disposed after rollback and reload");
#else
        using var live = new Detector(); live.Initialize(); live.Config.Enabled = true; live.Config.Kick = true;
        Netplay.Clients[1].Socket = new FakeSocket();
        int before = MessageBuffer.OriginalCalls;
        var normal = Buffer(new byte[] {201, 0});
#if TWO_PARAMETER_HOST
        normal.GetData(0, 2); buffer.GetData(0, data.Length);
#else
        normal.GetData(0, 2, out _); buffer.GetData(0, data.Length, out _);
#endif
        Check(MessageBuffer.OriginalCalls == before + 1, "real detour forwards unknown packets and suppresses kicked fingerprint");
        live.Dispose();
#if TWO_PARAMETER_HOST
        buffer.GetData(0, data.Length);
#else
        buffer.GetData(0, data.Length, out _);
#endif
        Check(MessageBuffer.OriginalCalls == before + 2, "real detour unload restores original parser");
#endif
        Console.WriteLine($"PASS: {passed} checks and 512 packet layouts with all truncated prefixes (actual source, stub host)");
    }
}
