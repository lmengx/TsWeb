using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Runtime.CompilerServices;
using TsWebPerformance;

static class Checks
{
    private static int count;
    static void Check(bool condition, string message) { count++; if (!condition) throw new Exception(message); }
    public static void Main()
    {
        var path = Path.Combine(Path.GetTempPath(), "tsweb-performance-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(path);
        try
        {
            var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            using (var r = new Recorder(path))
            {
                r.World(new(1,2,3,4,"world",new[]{"Alice","Bob"})); r.Alive();
                r.Update(2,100);r.Update(20,200);r.Update(100,300);
                var capture = new NetworkCapture(r);
                // Two outbound frames, delivered separately to two recipients.
                byte[] frames={3,0,10,5,0,20,1,2};
                capture.Outgoing(frames,0,frames.Length,0);capture.Outgoing(frames,0,frames.Length,1);
                capture.Incoming(new byte[]{10},0,1,0);
                capture.Outgoing(frames,int.MaxValue,3,1);capture.Outgoing(new byte[]{0,0,5},0,3,0);capture.Incoming(frames,0,int.MaxValue,0);
                r.SampleNow(now,1); var s=r.History().Last();
                Check(s.Tps==3 && s.Update.P95==100 && s.Update.OverBudget==2,"update quantiles and budget");
                Check(s.Network.OutBytes==16 && s.Network.OutPackets==4 && s.Network.InBytes==3,"frame sizes and per-recipient fanout");
                Check(s.Players.Length==2 && s.Packets.Length==2,"traffic dimensions");
                Check(s.World.Online==1 && s.State=="running","world snapshot");
                var id=r.Capture("snapshot",now);Check(r.Capture("coalesced",now)==id,"coalesced capture");
                r.Mark("backup started");r.SampleNow(now+31000,31);
                var record=r.Event(id);Check(record.Complete&&record.Samples.Count==2&&record.Markers.Count==1,"pre/post evidence and markers");
                Check(File.Exists(Path.Combine(path,id+".json")),"local file persists without any panel");
                try{r.Event("../bad");throw new Exception("path traversal accepted");}catch(ArgumentException){count++;}
                Check(r.BeginProfile(5),"profile begins");r.Span("Plugin/GameUpdate",12,true);r.Span("Plugin/GameUpdate",3,true);
                Check(r.Profile().Rows.Single().TotalMs==15&&r.Profile().Rows.Single().Calls==2,"profile aggregation");
                Check(!r.BeginProfile(5),"profile cannot overlap");r.EndProfile();r.Span("ignored",1,true);Check(r.Profile().Rows.Length==1,"stopped profile excludes new work");
                using(var hooks=new TimingHooks(r))
                {
                    Check(r.UpdateTimingAvailable,"runtime update detour installed");
                    new Terraria.Main().Run();r.Alive();r.SampleNow(now+32000,1);
                    Check(r.History().Last().Update.Count==1,"real runtime trampoline records one update");
                    Check(hooks.Coverage.Contains("WorldFile.InternalSaveWorld"),"actual world file writer measured");
                    Terraria.IO.WorldFile.InternalSaveWorld(false,false,false);
                    r.SampleNow(now+32500,1);Check(r.History().Last().Stages.Any(s=>s.Name=="WorldFile.InternalSaveWorld"&&s.Calls==1),"world writer records actual elapsed stage");
                }
                new Terraria.Main().Run();r.SampleNow(now+33000,1);Check(r.History().Last().Update.Count==0,"unload restores original method");
                new Terraria.NPC().UpdateNPC(0);
                using(var deep=new TimingHooks(r,true))
                {
                    new Terraria.NPC().UpdateNPC(0);r.SampleNow(now+33200,1);
                    Check(r.History().Last().Stages.Any(s=>s.Name=="NPC.UpdateNPC"&&s.Calls==1),"OTAPI implementation timing survives inlined forwarding wrappers");
                }
                var hotHooks=new TimingHooks(r);Terraria.Main.DuringUpdate=hotHooks.Dispose;
                new Terraria.Main().Run();Terraria.Main.DuringUpdate=null;
                r.SampleNow(now+33500,1);Check(r.History().Last().Update.Count==0,"hot unload inside observed update preserves finally callback");
                using(var hooks=new LifecycleHooks(r))
                {
                    Check(hooks.Coverage.Count==2&&hooks.Failures.Count==0,"lifecycle detours installed");
                    var eventId=r.Capture("lifecycle",now+34000);
                    var container=new TerrariaApi.Server.PluginContainer();container.Initialize();container.Dispose();
                    Check(r.Event(eventId).Markers.Any(m=>m.Text.Contains("初始化完成"))&&r.Event(eventId).Markers.Any(m=>m.Text.Contains("卸载完成")),"plugin lifecycle markers");
                }
                using(var profile=new CallbackProfiler(r))
                {
                    profile.Start(5);Check(TerrariaApi.Server.ServerApi.Profiler.ProfilerName!=null,"API profiler attached");
                    profile.InputPluginHandlerTime(new(),"GameUpdate",TimeSpan.FromMilliseconds(8));
                    Check(r.Profile().Rows.Single().TotalMs==8,"native profiler callback collected");
                    try{profile.Start(5);throw new Exception("overwrote profiler");}catch(InvalidOperationException){count++;}
                }
                Check(TerrariaApi.Server.ServerApi.Profiler.ProfilerName==null,"profiler released");
                var native=new byte[88];BitConverter.GetBytes(12345u).CopyTo(native,20);BitConverter.GetBytes(987u).CopyTo(native,68);
                var tcp=TcpMetrics.Windows(0,"test",native);Check(tcp.RttMs==12.345&&tcp.RetransmittedBytes==987&&tcp.RttVariationMs==null,"Windows SDK TCP_INFO layout and microseconds");
                var linuxBytes=new byte[104];BitConverter.GetBytes(12345u).CopyTo(linuxBytes,68);BitConverter.GetBytes(987u).CopyTo(linuxBytes,72);
                var linux=TcpMetrics.Linux(0,"test",linuxBytes);Check(linux.RttMs==12.345&&linux.RttVariationMs==.987&&linux.RetransmittedBytes==null,"Linux TCP_INFO RTT and variation layout");
                Check(TcpMetrics.Linux(0,"test",new byte[104]).RttMs==null,"uninitialized Linux RTT is missing, not zero");
                Check(TcpMetrics.Read(0,"test",null).ErrorCode=="socket-not-found","missing socket has explicit reason code");
                var listener=new TcpListener(IPAddress.Loopback,0);listener.Start();
                using(var client=new TcpClient())
                {
                    client.Connect((IPEndPoint)listener.LocalEndpoint);using var accepted=listener.AcceptTcpClient();
                    client.GetStream().Write(new byte[]{1});accepted.GetStream().ReadByte();
                    var value=TcpMetrics.Read(0,"loopback",client);
                    Check(value.Source=="windows-tcp-info-v0"||value.Source=="linux-tcp-info"||value.Unavailable!=null,"real TCP telemetry reports result or explicit unsupported");
                    if(OperatingSystem.IsWindows()||OperatingSystem.IsLinux())Check(value.RttMs is >0,"supported test OS reads a real socket RTT");
                    var inherited=new InheritedConnection(new ClientConnection(client));
                    Check(ReferenceEquals(TcpMetrics.Resolve(inherited).Socket,client.Client),"private inherited connection field resolves");
                    object nested=new ClientConnection(client);for(var i=0;i<5;i++)nested=new ObjectConnection(nested);
                    var wrapped=TcpMetrics.Read(0,"wrapped",nested);
                    Check(wrapped.RttMs is >0&&wrapped.SocketResolution!.Contains("_connection.Client")&&wrapped.SocketImplementation==typeof(ObjectConnection).FullName&&wrapped.SampledAt>0,"multi-layer object and auto-property wrappers read real RTT with provenance");
                    var cycle=new CyclicConnection();cycle.Inner=cycle;Check(TcpMetrics.Resolve(cycle).Socket==null,"cyclic socket wrappers terminate");
                    object excessive=nested;for(var i=0;i<8;i++)excessive=new ObjectConnection(excessive);
                    Check(TcpMetrics.Resolve(excessive).Failure.Contains("上限"),"socket traversal has a visible depth bound");
                    using var datagram=new Socket(AddressFamily.InterNetwork,SocketType.Dgram,ProtocolType.Udp);
                    Check(TcpMetrics.Read(0,"test",datagram).ErrorCode=="not-tcp","non-TCP transport cannot invent RTT");
                    Console.WriteLine("TCP loopback: "+value.Source+" RTT="+value.RttMs+" "+value.Unavailable);
                }
                listener.Stop();
                for(int i=0;i<610;i++){r.Alive();r.SampleNow(now+34000+i*1000,1);}
                Check(r.History().Length==600,"history bounded");
                r.World(new(0,0,0,0,"world",Array.Empty<string>()));r.Alive();r.SampleNow(now+700000,1);Check(r.History().Last().State=="idle","empty server marked idle");
            }
            using(var restored=new Recorder(path))Check(restored.Events().Length>0,"event restoration after restart");
            var exportPath=Path.Combine(path,"export-checks");
            string profileEventId;
            using(var r=new Recorder(exportPath))
            {
                r.UpdateTimingAvailable=true;
                r.EnvironmentInfo=new { pluginVersion="1.1.0", logicalProcessors=Environment.ProcessorCount };
                r.World(new(1,2,3,4,"world",new[]{"PRIVATE_PLAYER"}));r.Alive();
                r.Connections(new[]{new ConnectionView(0,"PRIVATE_PLAYER","fixture",12,null,null,null)});
                r.Packet(false,0,13,20);
                var stamp=Stopwatch.GetTimestamp()-Stopwatch.Frequency;
                r.Update(4,stamp);r.Update(6,stamp+Stopwatch.Frequency/2);
                Check(r.BeginProfile(5),"export profile begins");
                r.Capabilities=new[]{"Main.Update","不可用：NPC.UpdateNPC"};r.SetProfileCoverage();
                r.Span("Plugin/GameUpdate",12,true);r.Span("Plugin/GameUpdate",3,true);r.Span("NPC.UpdateNPC",7);
                r.EndProfile();
                var exportedAt=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();r.SampleNow(exportedAt,1);
                var profile=r.Profile();
                Check(profile.StartedAt>0&&profile.EndedAt.HasValue&&profile.ElapsedSeconds>=0&&profile.State=="stopped","profile keeps real start/end after stopping");
                Check(profile.Rows.Single().MeanMs==7.5&&profile.Stages.Single().TotalMs==7&&profile.TimingCoverage.Length==2,"callback means, cumulative stages and unavailable coverage survive stop");
                Check(r.History().Last().ProfileId==profile.Id&&r.History().Last().Callbacks.Single().TotalMs==15,"per-second callbacks correlate to profile id");
                var report=System.Text.Json.JsonSerializer.Serialize(r.Report(120),Recorder.Json);
                using var doc=System.Text.Json.JsonDocument.Parse(report);var root=doc.RootElement;
                Check(root.GetProperty("format").GetString()=="tsweb-performance-report"&&root.GetProperty("schema").GetInt32()==2,"versioned diagnostic report");
                var raw=root.GetProperty("rawFrames");
                Check(raw.GetArrayLength()==2&&raw[0].GetProperty("intervalMs").ValueKind==System.Text.Json.JsonValueKind.Null,"raw frames and unavailable first interval");
                Check(Math.Abs(raw[1].GetProperty("outsidePreviousUpdateMs").GetDouble()-496)<.01,"outside-update time uses previous duration");
                Check(root.GetProperty("summary").GetProperty("meanUpdateMs").GetDouble()==5&&root.GetProperty("summary").GetProperty("weightedTps").GetDouble()==2,"summary uses counts and actual seconds");
                Check(!report.Contains("PRIVATE_PLAYER")&&root.GetProperty("samples")[0].GetProperty("players")[0].GetProperty("name").GetString()=="玩家#0","report anonymizes snapshot, traffic and TCP names");
                Check(root.GetProperty("profiles")[0].GetProperty("rows")[0].GetProperty("totalMs").GetDouble()==15,"report contains complete callback snapshot");
                var profileEvent=r.Events().Select(x=>System.Text.Json.JsonSerializer.SerializeToElement(x,Recorder.Json)).Single(x=>x.GetProperty("trigger").GetString()=="profile");
                profileEventId=profileEvent.GetProperty("id").GetString()!;
                Check(File.Exists(Path.Combine(exportPath,profileEventId+".json")),"profile report persisted off-thread sampling path");
                var saved=r.Event(profileEventId);Check(saved.Profiles.Single().Id==profile.Id&&saved.Samples.Single().Callbacks.Length==1,"saved report includes final callback window");
                var boundedStamp=Stopwatch.GetTimestamp()-Stopwatch.Frequency/4;
                for(var i=0;i<Recorder.FrameLimit+10;i++)r.Update(1,boundedStamp+i);
                using var bounded=System.Text.Json.JsonDocument.Parse(System.Text.Json.JsonSerializer.Serialize(r.Report(120),Recorder.Json));
                Check(bounded.RootElement.GetProperty("rawFrames").GetArrayLength()==Recorder.FrameLimit&&bounded.RootElement.GetProperty("range").GetProperty("framesTruncated").GetBoolean(),"raw frame buffer bounded and truncation explicit");
                Check(r.BeginProfile(5),"first consecutive profile begins");r.Span("same-hook",2,true);var firstId=r.Profile().Id;r.EndProfile();
                Check(r.BeginProfile(5),"second consecutive profile begins");r.Span("same-hook",3,true);var secondId=r.Profile().Id;r.EndProfile();r.SampleNow(windowOverride:1);
                var consecutive=r.History().Last();
                Check(consecutive.ProfileId==null&&consecutive.Callbacks.Length==2&&consecutive.Callbacks.Single(x=>x.ProfileId==firstId).TotalMs==2&&consecutive.Callbacks.Single(x=>x.ProfileId==secondId).TotalMs==3,"consecutive profiles preserve and distinguish the final partial-second callback windows");
                for(var i=0;i<12;i++){Check(r.BeginProfile(5),"bounded profile begins");r.EndProfile();}
                using var profiles=System.Text.Json.JsonDocument.Parse(System.Text.Json.JsonSerializer.Serialize(r.Report(120),Recorder.Json));
                Check(profiles.RootElement.GetProperty("profiles").GetArrayLength()==Recorder.ProfileLimit,"profile history bounded");
                try{r.Report(601);throw new Exception("oversized report accepted");}catch(ArgumentException){count++;}
            }
            using(var restored=new Recorder(exportPath))Check(restored.Event(profileEventId).Profiles.Single().Rows.Single().TotalMs==15,"callback evidence survives game process restart");
            using(var background=new Recorder(Path.Combine(path,"background-without-browser"),options:new(){AfterSeconds=1,BeforeSeconds=1}))
            {
                background.World(new(1,0,0,0,"world",Array.Empty<string>()));background.Alive();background.Update(150);background.Start();
                Check(SpinWait.SpinUntil(()=>background.Events().Select(x=>System.Text.Json.JsonSerializer.SerializeToElement(x,Recorder.Json)).Any(x=>x.GetProperty("complete").GetBoolean()),5000),"background timer automatically finishes an incident without any browser or HTTP calls");
                Check(Directory.GetFiles(Path.Combine(path,"background-without-browser"),"*.json").Length>0||SpinWait.SpinUntil(()=>Directory.GetFiles(Path.Combine(path,"background-without-browser"),"*.json").Length>0,1000),"background incident writes to disk without an open page");
            }
            using(var r=new Recorder(Path.Combine(path,"profile-sample-race")))
            {
                r.BeginProfile(5);r.Span("race-hook",2,true);
                var flags=System.Reflection.BindingFlags.NonPublic|System.Reflection.BindingFlags.Instance;
                var gate=typeof(Recorder).GetField("gate",flags)!.GetValue(r)!;
                var spans=typeof(Recorder).GetField("spanGate",flags)!.GetValue(r)!;
                var callbacks=(System.Collections.IDictionary)typeof(Recorder).GetField("callbackWindow",flags)!.GetValue(r)!;
                Task sampleTask;
                lock(gate)
                {
                    sampleTask=Task.Run(()=>r.SampleNow(windowOverride:1));
                    Check(SpinWait.SpinUntil(()=>{lock(spans)return callbacks.Count==0;},5000),"sampling drains callbacks before waiting on snapshot lock");
                    r.Span("race-hook",3,true);r.EndProfile();
                }
                sampleTask.GetAwaiter().GetResult();
                Check(r.Events().Length==0,"profile ending after callback drain is not prematurely persisted");
                r.SampleNow(windowOverride:1);
                var profileEvent=r.Events().Select(x=>System.Text.Json.JsonSerializer.SerializeToElement(x,Recorder.Json)).Single();
                var record=r.Event(profileEvent.GetProperty("id").GetString()!);
                Check(record.Samples.Sum(s=>s.Callbacks.Sum(c=>c.TotalMs))==5&&record.Profiles.Single().Rows.Single().TotalMs==5,"persisted profile includes callbacks arriving during sample snapshot race");
            }
            var interrupted=Path.Combine(path,"interrupted");Directory.CreateDirectory(interrupted);
            var partial=new Incident{Label="interrupted",StartedAt=now,EndAt=now+30000,Complete=false};
            File.WriteAllText(Path.Combine(interrupted,partial.Id+".json"),System.Text.Json.JsonSerializer.Serialize(partial,Recorder.Json));
            using(var restored=new Recorder(interrupted))Check(restored.Event(partial.Id).Complete&&restored.Event(partial.Id).Findings.Any(x=>x.Contains("检查点")),"incomplete checkpoint recovered after restart");
            try{new RecorderOptions{AfterSeconds=1000}.Validate();throw new Exception("invalid options accepted");}catch(ArgumentException){count++;}
            using(var body=new MemoryStream(System.Text.Encoding.UTF8.GetBytes("seconds=5&text=%E6%9C%AC%E6%9C%BA+%2B%26")))
            {
                var fields=RequestParameters.Read(body);Check(fields["seconds"]=="5"&&fields["text"]=="本机 +&"&&body.Position==0,"unparsed form body and Unicode read without consuming request stream");
            }
            foreach(var bad in new[]{"stop=true&stop=false","bad",new string('x',5000)})
            {
                using var body=new MemoryStream(System.Text.Encoding.UTF8.GetBytes(bad));
                try{RequestParameters.Read(body);throw new Exception("invalid form accepted");}catch(ArgumentException){count++;}
            }
            using(var frozen=new Recorder(Path.Combine(path,"frozen"),options:new(){MainThreadTimeoutMs=1000}))
            {
                frozen.World(new(0,0,0,0,"world",Array.Empty<string>()));Thread.Sleep(1100);frozen.SampleNow(now,1);
                Check(frozen.History().Last().State=="unresponsive","stale empty world must not be reported as healthy idle");
            }
            Console.WriteLine($"Performance runtime checks passed: {count}");
        }
        finally {Directory.Delete(path,true);}
    }
}

interface IRuntimeConnection { }
class ClientConnection(TcpClient client) : IRuntimeConnection { private readonly TcpClient _connection=client; }
class BaseConnection(IRuntimeConnection inner) { private readonly IRuntimeConnection _inner=inner; }
class InheritedConnection(IRuntimeConnection inner) : BaseConnection(inner) { }
class ObjectConnection(object inner) { public object Inner {get;}=inner; public object UnrelatedGetter=>throw new Exception("must not invoke arbitrary getters"); }
class CyclicConnection { public object? Inner; }

namespace Terraria
{
    public class Main { public static Action? DuringUpdate; [MethodImpl(MethodImplOptions.NoInlining)] private void Update(object time) { Thread.SpinWait(100);DuringUpdate?.Invoke(); } public void Run()=>Update(new()); }
    public class NPC
    {
        [MethodImpl(MethodImplOptions.AggressiveInlining)] public void UpdateNPC(int i)=>mfwh_UpdateNPC(i);
        [MethodImpl(MethodImplOptions.NoInlining)] public void mfwh_UpdateNPC(int i){Thread.SpinWait(100);}
    }
    public class Projectile { [MethodImpl(MethodImplOptions.NoInlining)] public void Update(int i){} }
    public class WorldGen { [MethodImpl(MethodImplOptions.NoInlining)] public static void SaveWorld(bool cloud=false){} [MethodImpl(MethodImplOptions.NoInlining)] public static void UpdateWorld(){} }
    public class Wiring { [MethodImpl(MethodImplOptions.NoInlining)] public static void UpdateMech(){} }
}
namespace Terraria.IO
{
    public class WorldFile { [MethodImpl(MethodImplOptions.NoInlining)] public static void InternalSaveWorld(bool cloud,bool reset,bool temps){Thread.SpinWait(100);} }
}
namespace TerrariaApi.Server
{
    public class TerrariaPlugin { public string Name=>"TestPlugin"; }
    public class PluginContainer
    {
        public TerrariaPlugin Plugin{get;}=new();
        [MethodImpl(MethodImplOptions.NoInlining)] public void Initialize(){Thread.SpinWait(100);}
        [MethodImpl(MethodImplOptions.NoInlining)] public void Dispose(){Thread.SpinWait(100);}
    }
    public interface IProfiler
    {
        string Name{get;} void Detach(); void InputServerInitTime(TimeSpan t); void InputServerWorldLoadTime(TimeSpan t); void InputServerWorldSaveTime(TimeSpan t);
        void InputServerGameUpdateTime(TimeSpan t);void InputServerGameUpdateTimeWithoutHooks(TimeSpan t);void InputPluginInitTime(TerrariaPlugin p,TimeSpan t);
        void InputPluginHandlerTime(TerrariaPlugin p,string h,TimeSpan t);void InputPluginCustomProcessingTime(TerrariaPlugin p,string op,TimeSpan t);
        void InputPluginHandlerExceptionThrown(TerrariaPlugin p,string h,Exception e);void InputPluginUnloadTime(TerrariaPlugin p,TimeSpan t);
    }
    public class ProfilerManager
    {
        internal IProfiler? WrappedProfiler{get;private set;} public string? ProfilerName=>WrappedProfiler?.Name;
        public void Attach(IProfiler p){WrappedProfiler?.Detach();WrappedProfiler=p;}
        internal void Deatch(){WrappedProfiler?.Detach();WrappedProfiler=null;}
    }
    public static class ServerApi{public static ProfilerManager Profiler=new();}
}
