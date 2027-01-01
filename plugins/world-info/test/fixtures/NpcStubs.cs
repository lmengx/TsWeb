using System.Collections.Generic;
namespace Terraria {
 public class Main { public static bool gameMenu;public static int spawnTileX=150,spawnTileY=80,maxTilesX=4200,maxTilesY=1200,maxNPCs=5;public static NPC[] npc=Enumerable.Range(0,maxNPCs).Select(_=>new NPC()).ToArray(); }
 public class NPC { public bool active,boss,townNPC;public static int Spawns,X,Y,Type;public static int NewNPC(object source,int x,int y,int id){var slot=Array.FindIndex(Main.npc,n=>!n.active);if(slot<0)return Main.maxNPCs;Main.npc[slot].active=true;Spawns++;X=x;Y=y;Type=id;return slot;} }
 public static class Lang {public static string GetNPCNameValue(int id)=>"NPC "+id;}
 public static class NetMessage {public static int Packets;public static void SendData(int type,int a,int b,object text,int slot){Packets++;}}
 public class Player {public Position Center=new(){X=1610,Y=1000},Bottom=new(){X=1610,Y=1042};}public class Position{public float X,Y;}
}
namespace Terraria.ID {public static class NPCID{public const int Count=800;public static Names Search=new();}public class Names{public string GetName(int id)=>"Npc"+id;}}
namespace Terraria.DataStructures {public class EntitySource_DebugCommand{}}
namespace TShockAPI {
 public enum PacketTypes{NpcUpdate=23}
 public class TSPlayer {public bool Active=true,RealPlayer=true;public int Index;public string Name="测试玩家";public Terraria.Player TPlayer=new();}
 public static class TShock {public static TSPlayer[] Players=new TSPlayer[255];public static Utils Utils=new();public static Logger Log=new();}
 public class Utils{public Terraria.NPC GetNPCById(int id)=>new(){boss=id==50,townNPC=id==22};}
 public class Logger {public void ConsoleError(string s){}}
}
namespace Rests {public class RestObject:Dictionary<string,object>{public RestObject(string status="200"){Add("status",status);}}}
namespace TsWebWorldInfo {public static class WorldFields {public static string WorldToken="test-world";}}
