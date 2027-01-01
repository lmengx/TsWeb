using System.Reflection;
using Compat1456;
using Terraria;
using Terraria.Net;
using Terraria.Net.Sockets;

internal static class Program
{
    private static readonly Type Plugin=typeof(Compat1456Plugin);
    private const BindingFlags Private=BindingFlags.NonPublic|BindingFlags.Static;
    private static int passed, originalCalls;
    private static byte[]? sentModule, sentPacket;
    private static MethodInfo Method(string name)=>Plugin.GetMethod(name,Private)!;
    private static void Check(bool value,string label)
    { if(!value) throw new Exception(label); passed++; Console.WriteLine("PASS "+label); }
    private static Delegate OriginalDelegate(string type,string method)
        => Delegate.CreateDelegate(Plugin.GetNestedType(type,BindingFlags.NonPublic)!,typeof(Program).GetMethod(method,Private)!);
    private static void Original(MessageBuffer self,int start,int length,out int type)
    { originalCalls++; type=self.readBuffer[start]; }
    private static void OriginalModule(NetManager manager,ISocket socket,NetPacket packet)
    { sentModule=packet.Buffer.Data.AsSpan(0,packet.Length).ToArray(); }
    private static void OriginalPacket(byte[] bytes,int client) => sentPacket=bytes.ToArray();
    private static byte[] NewProjectile(byte flags=0,byte second=0)
    {
        using var stream=new MemoryStream(); using var writer=new BinaryWriter(stream);
        writer.Write((byte)27); writer.Write((short)42);
        for(int i=0;i<4;i++) writer.Write(0f);
        writer.Write((byte)1); writer.Write((short)1); writer.Write(flags);
        if((flags&4)!=0) writer.Write(second);
        if((flags&1)!=0) writer.Write(0f); if((flags&2)!=0) writer.Write(0f);
        if((flags&8)!=0) writer.Write((ushort)0); if((flags&16)!=0) writer.Write((short)10);
        if((flags&32)!=0) writer.Write(0f); if((flags&64)!=0) writer.Write((short)10);
        if((flags&128)!=0) writer.Write((short)0); if((second&1)!=0) writer.Write(0f);
        return stream.ToArray();
    }
    private static MessageBuffer Receive(byte[] bytes,int length=-1)
    {
        var buffer=new MessageBuffer { whoAmI=1 }; bytes.CopyTo(buffer.readBuffer,0);
        object?[] args={OriginalDelegate("OrigGetData",nameof(Original)),buffer,0,length<0?bytes.Length:length,0};
        Method("OnGetData").Invoke(null,args);
        return buffer;
    }
    public static void Main()
    {
        var clients=(HashSet<int>)Plugin.GetField("_compatClients",Private)!.GetValue(null)!;
        clients.Add(1);
        var valid=NewProjectile();
        Check(PacketSafety.ValidReplay(valid,0,valid.Length,1),"valid legacy projectile accepted");
        Check(!PacketSafety.ValidReplay(valid,0,valid.Length,2),"projectile owner spoof rejected");
        Check(!PacketSafety.HasPacket(valid,int.MaxValue,2),"overflowed packet start rejected");
        Check(!PacketSafety.HasPacket(valid,0,int.MaxValue),"oversized packet length rejected");
        Check(!PacketSafety.ValidReplay(new byte[]{29,42,0,2},0,4,1),"kill owner spoof rejected");
        Check(PacketSafety.ValidReplay(new byte[]{29,42,0,1},0,4,1),"own kill accepted");
        Check(!PacketSafety.ValidReplay(new byte[]{29,255,255,1},0,4,1),"negative projectile identity rejected");
        Check(!PacketSafety.ValidReplay(new byte[]{29,232,3,1},0,4,1),"out-of-range identity rejected");
        Check(PacketSafety.ValidReplay(new byte[]{39,1,0},0,3,1),"legacy item ownership accepted");
        int variants=0;
        for(int f=0;f<256;f++)
        {
            byte second=(byte)((f&4)!=0?1:0); var bytes=NewProjectile((byte)f,second);
            if(!PacketSafety.ValidReplay(bytes,0,bytes.Length,1)) throw new Exception("flags "+f);
            for(int length=0;length<bytes.Length;length++)
                if(PacketSafety.ValidReplay(bytes,0,length,1)) throw new Exception("truncated flags "+f);
            variants++;
        }
        Check(variants==256,"all 256 flag variants reject every truncated prefix");
        var nan=NewProjectile(); BitConverter.GetBytes(float.NaN).CopyTo(nan,3);
        Check(!PacketSafety.ValidReplay(nan,0,nan.Length,1),"NaN position rejected");
        var infinity=NewProjectile(); BitConverter.GetBytes(float.PositiveInfinity).CopyTo(infinity,11);
        Check(!PacketSafety.ValidReplay(infinity,0,infinity.Length,1),"infinite velocity rejected");
        var extra=valid.Concat(new byte[]{0}).ToArray();
        Check(!PacketSafety.ValidReplay(extra,0,extra.Length,1),"unexpected trailing fields rejected");
        OTAPI.Hooks.MessageBuffer.Allow=false; Receive(valid);
        Check(Projectile.Created==0 && OTAPI.Hooks.MessageBuffer.Calls==1,"TShock cancellation prevents replay");
        OTAPI.Hooks.MessageBuffer.Allow=true; Receive(valid);
        Check(Projectile.Created==1 && NetMessage.Sent==1,"allowed packet replays through receive hooks");
        Receive(valid,1);
        Check(Projectile.Created==1 && OTAPI.Hooks.MessageBuffer.Calls==2,"short frame cannot borrow buffer residue");
        Netplay.Clients[1].State=1; Receive(valid);
        Check(OTAPI.Hooks.MessageBuffer.Calls==2,"unfinished handshake cannot replay entities");
        Netplay.Clients[1].State=10; Receive(new byte[]{29,42,0,2});
        Check(Projectile.Killed==0,"spoofed kill does not mutate entity");
        Receive(new byte[]{29,42,0,1});
        Check(Projectile.Killed==1,"own kill runs after hook approval");
        Check(originalCalls==0,"replay does not invoke incompatible native parser");

        var module=new NetPacket(6,2); module.Writer.Write((ushort)123);
        var before=module.Buffer.Data.ToArray();
        var send=OriginalDelegate("OrigSendModule",nameof(OriginalModule));
        Method("OnSendModule").Invoke(null,new object[]{send,new NetManager(),Netplay.Clients[1].Socket,module});
        Check(sentModule!=null && BitConverter.ToUInt16(sentModule,3)==5,"module ID translated at shared send path");
        Check(module.Buffer.Data.SequenceEqual(before) && module.Buffer.Recycles==0,"broadcast source buffer and ownership preserved");
        Method("OnSendModule").Invoke(null,new object[]{send,new NetManager(),Netplay.Clients[2].Socket,module});
        Check(sentModule!.SequenceEqual(before),"native broadcast recipient receives original module");
        var unsupported=new NetPacket(5,0); sentModule=null;
        Method("OnSendModule").Invoke(null,new object[]{send,new NetManager(),Netplay.Clients[1].Socket,unsupported});
        Check(sentModule==null && unsupported.Buffer.Recycles==0,"filtered module does not recycle caller packet");
        var padded=new byte[131070]; padded[0]=12; padded[2]=17;
        Method("OnSendPacket").Invoke(null,new object[]{OriginalDelegate("OrigSendPacket",nameof(OriginalPacket)),padded,1});
        Check(sentPacket?.Length==11 && sentPacket[0]==11,"output translation honors declared length in oversized buffer");
        var generations=(Dictionary<long,ushort>)Plugin.GetField("_replayGen",Private)!.GetValue(null)!;
        generations[((long)1<<16)|42]=16383;
        Check((ushort)Method("NextReplayGeneration").Invoke(null,new object[]{1,42})! == 1,"generation wraps at fourteen bits and skips zero");
        using var plugin=new Compat1456Plugin(new Terraria.Main());
        MonoMod.RuntimeDetour.Hook.FailFor="SendData";
        bool failed=false;
        try { plugin.Initialize(); } catch { failed=true; }
        Check(failed && MonoMod.RuntimeDetour.Hook.Created.All(h=>h.Disposed),"mandatory hook failure rolls back partial installation");
        MonoMod.RuntimeDetour.Hook.FailFor=null;
        plugin.Initialize();
        Check((bool)Plugin.GetField("_initialized",Private)!.GetValue(null)!,"headless DLL can initialize after rollback");
        using (var duplicate=new Compat1456Plugin(new Terraria.Main()))
        {
            bool rejected=false;
            try { duplicate.Initialize(); } catch (InvalidOperationException) { rejected=true; }
            duplicate.Dispose();
            Check(rejected && MonoMod.RuntimeDetour.Hook.Created.Count(h=>!h.Disposed)==3,
                "duplicate instance cannot unload active owner's hooks");
        }
        byte[] Hello(string version) => new byte[]{1,(byte)version.Length}.Concat(System.Text.Encoding.ASCII.GetBytes(version)).ToArray();
        Netplay.Clients[1].State=0;
        var hello=Receive(Hello("Terraria319"));
        Check(clients.Contains(1) && System.Text.Encoding.ASCII.GetString(hello.readBuffer,2,11)=="Terraria326",
            "initial legacy handshake registers and rewrites protocol");
        Netplay.Clients[1].State=10; int callsBefore=originalCalls;
        Receive(Hello("Terraria326"));
        Check(clients.Contains(1) && originalCalls==callsBefore,"repeated in-game Hello cannot switch wire format");
        Netplay.Clients[1].State=0; generations[((long)1<<16)|42]=2;
        Receive(Hello("Terraria326"));
        Check(!clients.Contains(1) && !generations.ContainsKey(((long)1<<16)|42),
            "fresh native handshake clears stale slot translation and generations");
        callsBefore=originalCalls;
        Receive(Hello("Terraria319").Concat(new byte[]{0}).ToArray());
        Check(!clients.Contains(1) && originalCalls==callsBefore,"trailing Hello bytes cannot register compatibility");
        Receive(Hello("Terraria319"),5);
        Check(!clients.Contains(1) && originalCalls==callsBefore,"short Hello cannot read buffer residue");
        clients.Add(1); Netplay.Clients[1].State=10;
        Receive(new byte[]{82,255,255});
        Check(originalCalls==callsBefore,"overflow module ID cannot become module zero");
        plugin.Dispose();
        Check(MonoMod.RuntimeDetour.Hook.Created.All(h=>h.Disposed) && clients.Count==0 && generations.Count==0,
            "unload releases hooks and compatibility state");
        Console.WriteLine($"PASS: {passed} checks plus all truncated prefixes of 256 packet layouts (stubbed host)");
    }
}
