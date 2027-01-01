using Newtonsoft.Json.Linq;
using Terraria;
using TShockAPI;
using TsWebWorldInfo;
class NpcProgram
{
 static int checks;
 static void Check(bool condition,string message){checks++;if(!condition)throw new Exception(message);}
 static Dictionary<string,string> Parameters()=>new(){["worldToken"]=WorldFields.WorldToken,["requestId"]=Guid.NewGuid().ToString("D"),["npcId"]="22",["count"]="1",["target"]="coordinates",["x"]="150",["y"]="80",["playerId"]="",["playerToken"]=""};
 static JObject Spawn(Dictionary<string,string> p)=>JObject.FromObject(NpcGenerator.Spawn(p));
 static void Reset(){foreach(var npc in Terraria.Main.npc)npc.active=false;}
 static void Main(){
  var player=new TSPlayer{Index=0};TShock.Players[0]=player;
  var context=JObject.FromObject(NpcGenerator.Context());Check((int)context["spawn"]["x"]==150&&(int)context["spawn"]["y"]==80,"spawn defaults use tiles");
  Check(((JArray)context["npcs"]).Count==799,"catalog follows current NPCID.Count");
  var p=Parameters();var first=Spawn(p);Check((int)first["spawned"]==1&&NPC.X==2408&&NPC.Y==1296&&NetMessage.Packets==1,"coordinate tiles converted once and update broadcast");
  Check((int)Spawn(p)["spawned"]==1&&NPC.Spawns==1,"duplicate request returns receipt without generating twice");
  p["x"]="151";Check((string)Spawn(p)["status"]=="409"&&NPC.Spawns==1,"same id cannot be reused for a different payload");
  foreach(var bad in new[]{("x","0"),("x","4200"),("y","-1"),("npcId","800"),("npcId","0"),("count","0"),("count","21"),("target","other"),("worldToken","stale")}){p=Parameters();p[bad.Item1]=bad.Item2;Check((int)Spawn(p)["status"]>=400,"invalid request rejected: "+bad);}
  p=Parameters();p["target"]="player";p["playerId"]="0";p["playerToken"]=(string)context["players"][0]["token"];
  player.TPlayer.Center.X=2250;player.TPlayer.Bottom.Y=2500;
  Check((int)Spawn(p)["spawned"]==1&&NPC.X==2250&&NPC.Y==2500,"player target uses execution-time position");
  p["requestId"]=Guid.NewGuid().ToString("D");player.Active=false;Check((string)Spawn(p)["status"]=="409","offline player rejected");
  TShock.Players[0]=new TSPlayer{Index=0};Check((string)Spawn(p)["status"]=="409","reused player slot cannot redirect generation to another session");
  Reset();p=Parameters();p["count"]="7";var partial=Spawn(p);Check((int)partial["spawned"]==5&&((JArray)partial["npcIds"]).Count==5,"slot exhaustion returns exact partial count");
  Check((int)Spawn(p)["spawned"]==5,"partial request also deduplicated");
  Terraria.Main.gameMenu=true;Check((string)Spawn(Parameters())["status"]=="503","world readiness enforced");
  Console.WriteLine($"NPC generator checks passed: {checks}");
 }
}
