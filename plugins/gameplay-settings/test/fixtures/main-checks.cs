using System.Reflection;
using System.Reflection.Emit;
using TsWebGameplay;
int checks=0;
void Check(bool b,string label){if(!b)throw new Exception(label);checks++;}
var type=typeof(GameplaySettingsPlugin);
var legacy=type.GetMethod("HasLegacyPvpModule",BindingFlags.NonPublic|BindingFlags.Static)!;
Type Entry(bool old) {
 var a=AssemblyBuilder.DefineDynamicAssembly(new AssemblyName("GameplayConflict"+Guid.NewGuid().ToString("N")),AssemblyBuilderAccess.Run);
 var m=a.DefineDynamicModule("test");if(old)m.DefineType("TShockData.PvPLockManager",TypeAttributes.Public).CreateType();
 return m.DefineType("TShockData.TShockData",TypeAttributes.Public).CreateType()!;
}
Check(!(bool)legacy.Invoke(null,[Entry(false)])!,"standalone anti-cheat coexistence");
Check((bool)legacy.Invoke(null,[Entry(true)])!,"legacy pvp manager conflict");
var plugin=new GameplaySettingsPlugin(null!);
var dispatch=type.GetMethod("Dispatch",BindingFlags.NonPublic|BindingFlags.Instance)!;
var drain=type.GetMethod("DrainIdle",BindingFlags.NonPublic|BindingFlags.Instance)!;
var queue=type.GetField("pending",BindingFlags.NonPublic|BindingFlags.Instance)!.GetValue(plugin)!;
int Count()=>(int)queue.GetType().GetProperty("Count")!.GetValue(queue)!;
var task=Task.Run(()=>dispatch.Invoke(plugin,[new Func<object>(()=>new {ok=true})]));
for(int i=0;i<100 && Count()==0;i++)await Task.Delay(10);
Check(Count()==1 && !task.IsCompleted,"request queued until game-thread idle tick");
drain.Invoke(plugin,null);Check((bool)(await task)!.GetType().GetProperty("ok")!.GetValue(await task)!,"idle tick returns handler result without online players");
var failing=Task.Run(()=>dispatch.Invoke(plugin,[new Func<object>(()=>throw new GameplayException(409,"stale"))]));
for(int i=0;i<100 && Count()==0;i++)await Task.Delay(10);drain.Invoke(plugin,null);
Check(Newtonsoft.Json.JsonConvert.SerializeObject(await failing).Contains("409"),"structured operation conflict retained");
type.GetField("stopping",BindingFlags.NonPublic|BindingFlags.Instance)!.SetValue(plugin,true);
Check(Newtonsoft.Json.JsonConvert.SerializeObject(dispatch.Invoke(plugin,[new Func<object>(()=>throw new Exception("must not run"))])).Contains("503"),"unloaded plugin rejects new work");
// Real OTAPI item arrays/objects, including metadata, with an intercepted native-drop body.
// Skip Player's constructor: it starts Terraria.Main's process-wide runtime.
var player=(Terraria.Player)System.Runtime.CompilerServices.RuntimeHelpers.GetUninitializedObject(typeof(Terraria.Player));
player.inventory=Enumerable.Range(0,59).Select(_=>new Terraria.Item()).ToArray();
player.armor=Enumerable.Range(0,20).Select(_=>new Terraria.Item()).ToArray();
var retained=new Terraria.Item{type=8,stack=27,prefix=3,favorited=true};player.inventory[0]=retained;
player.inventory[1]=new(){type=9,stack=15};player.armor[0]=new(){type=10,stack=1};
var retention=type.Assembly.GetType("TsWebGameplay.MediumcoreRetention")!.GetMethod("Drop",BindingFlags.Static|BindingFlags.NonPublic)!;
int drops=0;retention.Invoke(null,[player,new MediumcoreDropRules{Enabled=true},new Action(()=>{
 Check(player.inventory[0].IsAir,"real protected slot hidden from native drop");
 foreach(var items in new[]{player.inventory,player.armor})foreach(var item in items)if(!item.IsAir){drops++;item.type=0;item.stack=0;}
})]);
Check(drops==2 && ReferenceEquals(player.inventory[0],retained) && retained.stack==27 && retained.prefix==3 && retained.favorited,"real items retain metadata and unprotected items clear once");
Console.WriteLine($"{checks} gameplay main checks passed");
