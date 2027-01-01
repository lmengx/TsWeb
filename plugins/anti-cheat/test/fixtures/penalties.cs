using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using TShockData;
using TShockAPI;

static class Check {
    static int n;
    static void Is(bool ok,string reason){n++;if(!ok)throw new Exception(reason);}
    static void Reject(Action f){try{f();}catch(ArgumentException){n++;return;}throw new Exception("Write accepted");}
    static void Main(){
        var json=File.ReadAllText("penalties.json");
        long now=2000000000000L;
        var hit=new PenaltyHit(7,"Player","A","物品","持有违禁物品",42,"石头",1,CanTake:true);
        var proj=hit with{Item=0,ItemName="",Source="弹幕",Reason="发射受限弹幕",Proj=1,ProjName="水流",CanTake=false};
        var severe=PenaltyPolicy.Parse(json).Single(x=>x.id=="severe");
        foreach(var (name,stack) in new[]{("小明",653),("小李",510),("恰好达到",500)}) {
            var star=hit with{Player=name,Item=75,ItemName="坠落之星",Stack=stack,Threshold=500,Global=true};
            var result=new PenaltyDecision(severe,severe.At(1),1,true,star);
            string expected=$"{name} 持有违禁物品「坠落之星」×{stack}（单格阈值 500），累计违规 1 次。本次没收并封禁 1 小时。下次违规将封禁 1 天。";
            Is(result.Message()==expected,"single slot notification");
            Is(result.Message(announcement:true)==$"玩家“{name}”持有[i:75]×{stack}，超过当前阶段合理值，累计违规 1 次，已没收并封禁 1 小时。下次违规将封禁 1 天。","compact public announcement");
            Is(result.Message("封禁失败",true).Contains("已没收，封禁失败。"),"failed ban never appears as successful");
            Is((result with{Hit=star with{Reason="阻止丢出违禁物品",CanTake=false}}).Message(announcement:true).Contains("尝试丢出[i:75]×"+stack+"，超过当前阶段合理值，累计违规 1 次，已封禁"),"drop count without confiscation");
            Is((result with{Hit=star with{Reason="阻止存入箱子违禁物品",Threshold=1,CanTake=false}}).Message(announcement:true).Contains("尝试将违禁品[i:75]×"+stack+"存入箱子，累计违规"),"chest operation, single item ban");
            Is((result with{Hit=proj}).Message(announcement:true).Contains("发射受限弹幕「水流」，累计违规"),"projectile announcement");
            Is((result with{Hit=proj with{Reason="弹幕伤害超限"}}).Message(announcement:true).Contains("发射「水流」，弹幕伤害异常，累计违规"),"abnormal damage");
            Console.WriteLine("[反作弊] "+result.Message());
            severe.template="{stack}/{threshold}/{count}";
            Is(result.Message()==$"{stack}/500/1","template count independent of stack");
            Is(result.Message(announcement:true)==result.Message(),"custom announcements unchanged");
            Is((result with{Hit=proj}).Message()=="//1","no quantity in projectile templates");
            severe.template="";
            Is(!(result with{Hit=proj}).Message().Contains("阈值"),"no quantity for projectile");
        }
        using(var s=new PenaltyStore("test.sqlite",json)){
            var one=s.Record(7,"A",[("item",hit),("item",hit)],true,now).Single();
            Is(one.Count==1 && one.Take && one.New,"overlap");
            Is(!s.Record(7,"A",[("item",hit)],false,now+30000).Single().New,"continued possession");
            Is(s.Record(7,"A",[("item",proj)],false,now+31000).Single().Count==2,"shared item + projectile");
            Is(s.Record(7,"A",[("item",proj)],false,now+32000).Count==0,"burst");
            Is(s.Record(7,"B",[("item",proj)],false,now+35000).Single().Count==1,"world");
        }
        using(var s=new PenaltyStore("test.sqlite",json)){
            s.Record(7,"A",[],true,now+39000);
            var three=s.Record(7,"A",[("item",hit)],true,now+43000).Single();
            Is(three.Count==3 && three.Level.Minutes==60 && three.Message().Contains("下次违规将封禁 1 天")&&!three.Message().Contains("永久"),"durable threshold");
            Reject(()=>s.Adjust(1,7,"Player","A","item",2,0,now+45000));
            s.Adjust(1,7,"Player","A","item",3,0,now+45000);
            Is(!JObject.FromObject(s.Snapshot("A",true,now+45000))["players"]!.Any(),"hide cleared");
            var all=PenaltyPolicy.Parse(json);
            all[0].group=all[2].group="a";all[0].scope=all[2].scope="当前服务器";
            all[0].period=all[2].period="最近 24 小时";
            s.Save(1,JsonConvert.SerializeObject(all),["item"]);
            Reject(()=>s.Save(1,json,[]));
            Reject(()=>s.Save(2,JsonConvert.SerializeObject(all[..3]),["broadcast"]));
            var next=s.Record(7,"B",[("friendly",proj),("item",proj)],false,now+46000);
            Is(next.Count==1 && next[0].Count==1,"shared group");
            Is(s.Record(7,"A",[("item",proj)],false,now+66000).Single().Count==2,"server scope");
            Is(s.Record(7,"A",[("item",proj)],false,now+86500000).Single().Count==1,"expiry");
            all[0].period=all[2].period="连续无违规后清零";all[0].days=all[2].days=1;
            s.Save(2,JsonConvert.SerializeObject(all),[]);
            Is(s.Record(7,"A",[("item",proj)],false,now+86500001).Count==0,"merge on reload");
            Is(s.Record(7,"A",[("item",proj)],false,now+173000000).Single().Count==1,"inactivity reset");
            int accepted=0;
            Parallel.For(0,30,i=>{if(s.Record(7,"A",[("item",proj)],false,now+173020000).Count>0)Interlocked.Increment(ref accepted);});
            Is(accepted==1,"concurrency");
        }
        var p=new TSPlayer();
        TShock.Players=[p];
        Penalties.Start();
        JObject Call(string op,object? payload=null){
            var response=Penalties.Api(new Rests.RestRequestArgs{Parameters=new(){{"op",op},{"payload",JsonConvert.SerializeObject(payload)}}});
            return JObject.FromObject(response);
        }
        var cfg=Call("list")["config"]!;
        Is(cfg["policies"]!.Count()==4,"list");
        cfg["policies"]![0]!["merge"]=0;
        Is((int)Call("save",cfg)["status"]! ==200,"save");
        var callback=OtherPlugin.Current;
        Is(callback!=null,"discover");
        Is(callback!(new TSPlayer(),"item","other","reason")==-1,"reject slot reuse");
        Is(callback(p,"missing","other","reason")==-1,"unknown policy");
        Is(callback(p,"item","other","reason")==1,"external plugin");
        Penalties.Projectiles(p,10,["tier:item"],0);
        Is(TShock.Utils.Last.Contains("下次违规将封禁 1 小时"),"next only");
        var item=new CheatResult{PlayerName=p.Name,ItemID=40,ItemName="石头",FoundStack=653,AllowedStack=500,Method="tier:item"};
        var rules=new List<CheatResult>{item,item,new(){Method="kick"}};
        int taken=0;
        Penalties.Items(p,7,rules,false,true,items=>taken+=items.Count);
        Is(TShock.Utils.Last=="[反作弊] 玩家“Player”持有[i:40]×653，超过当前阶段合理值，累计违规 3 次，已没收并封禁 1 小时。下次违规将封禁 1 天。","actual item scan broadcast");
        Is(p.LastWhisper.Contains("「石头」×653（单格阈值 500）"),"whisper retains actual quantity and threshold");
        Is(AntiCheatLog.Last.Contains("石头×653（单格阈值 500）"),"record contains threshold");
        Is(taken>0&&rules.Count==0&&ViolationExecutor.Bans.SequenceEqual(new[]{60}),"confiscate and one ban");
        Is((int)Call("report",new{account=7,id="item",source="plugin",reason="test"})["count"]! ==4,"REST plugin");
        Is(ViolationExecutor.Bans.SequenceEqual(new[]{60,1440}),"day ban");
        Is(callback(p,"item","other","reason")==5 && ViolationExecutor.Bans.Last()==0,"permanent");
        var state=Call("counts");
        Is((int)state["config"]!["rows"]![0]!["count"]! ==5,"snapshot");
        Is(state.ToString().Contains("石头×653（单格阈值 500）"),"persisted event");
        var req=new{account=7,id="item",player=p.Name,before=5,count=2,revision=2,world=(string)state["world"]!};
        Is((int)Call("adjust",req)["status"]! ==200 && (int)Call("adjust",req)["status"]! ==400,"compare before adjust");
        Penalties.Stop();
        Is(OtherPlugin.Current==null,"unload");
        Penalties.Start();
        Is(OtherPlugin.Current!(p,"item","other","test")==3,"restart");
        Penalties.Stop();
        Penalties.Start();
        var held = new CheatResult{ItemID=88,PlayerName=p.Name,ItemName="测试",Method="tier:broadcast"};
        void Hold()=>Penalties.Items(p,7,[held],false,false,_=>throw new Exception("unexpected take"));
        int Count()=> (int)Call("counts")["config"]!["rows"]!.Single(r=>(string?)r["key"]=="id:broadcast")!["count"]!;
        Hold(); Hold();
        Is(Count()==1,"same held item");
        InventoryReader.Items=[new(9,88,1)];
        Penalties.ReleaseHeld(p,0,[new(88,1,held.Method)]);Hold();
        Is(Count()==1,"other slot still held");
        InventoryReader.Items=[new(9,0,0)];
        Penalties.ReleaseHeld(p,9,[new(88,1,held.Method)]);Hold();
        Is(Count()==2,"released and reacquired");
        var mix=Call("list")["config"]!;
        mix["policies"]![0]!["group"]="both";
        mix["policies"]![2]!["group"]="both";
        mix["policies"]![2]!["levels"]![1]!["loot"]="不没收";
        Is((int)Call("save",mix)["status"]! ==200,"shared config");
        var note=new CheatResult{ItemID=99,PlayerName=p.Name,ItemName="提示",Method="tier:friendly"};
        var gone=new List<int>();
        Penalties.Items(p,7,[item,note],false,true,r=>gone.AddRange(r.Select(x=>x.ItemID)));
        Is(gone.SequenceEqual(new[]{40}),"separate confiscation in shared group");
        Penalties.Stop();
        Console.WriteLine(n+" penalty checks passed");
    }
}
namespace Rests { public class RestRequestArgs{public Dictionary<string,string> Parameters=new();} }
namespace Terraria{public static class Main{public static Data? ActiveWorldFileData=new();public static int worldID=1;} public class Data{public Guid UniqueId=Guid.Empty;}}
namespace Microsoft.Xna.Framework{ public static class Color{public static int OrangeRed=1;} }
namespace TShockData {
 public record RestrictedItem(int ID,int Stack,string Method);
 public record Inv(int slot,int netID,int stack);
 public static class InventoryReader{public static List<Inv> Items=[new(1,0,0)];public static List<Inv> GetOnlinePlayerInventory(TSPlayer p)=>Items;}
 public class Rule{public string Method="log";}
 public class Config { public List<Rule> Items=[],Projectiles=[];public List<Config> Restrictions=[];public string DamageMethod="log"; }
 public static class AntiCheat{public static Config GetConfig()=>new(); public static Config GetProjConfig()=>new(); public static string GetProjectileName(int id)=>"水流";}
 public class CheatResult{public string PlayerName="",Method="",ItemName=""; public int ItemID,FoundStack,AllowedStack,BanDurationMinutes;}
 public static class AntiCheatLog{ public static string Last=""; public static void Record(params object[] args){ Last=(string)args[4]; } }
 public static class AntiCheatBan{public record Result(bool Success,string ActionWord);public static int Capture(TSPlayer? p,string n)=>7;}
 public static class ViolationExecutor{
   public static List<int> Bans=[];
   public static AntiCheatBan.Result ExecuteBan(int t,string r,int d){Bans.Add(d);return new(true,"");}
   public static void DisconnectBannedPlayer(params object?[] args){}
   public static void ExecuteCommand(string command){}
   public static string ReplacePlaceholders(params object[] args)=>"";
 }
 public static class PacketDropManager{public static int CheatOutputTypes;public static void Drop(params object[] args){}}
}
