using System.Runtime.CompilerServices;
using TsWebHistory;
namespace Terraria {
 public static class Main { public static bool gameMenu=false,remixWorld=false;public static double worldSurface=16,rockLayer=32;public static int UnderworldLayer=56;public static int maxTilesX=128,maxTilesY=64,spawnTileX=64,spawnTileY=14;public static object? ActiveWorldFileData=new();public static Player[] player=Enumerable.Range(0,256).Select(_=>new Player()).ToArray();public static Chest?[] chest=new Chest?[8000];public const int curRelease=326; }
 public class Chest {public int x,y,index;public bool bankChest;public string name="";public int maxItems=40;public Item[] item=Enumerable.Range(0,40).Select(_=>new Item()).ToArray();public static int FindChest(int x,int y)=>Array.FindIndex(Main.chest,c=>c!=null&&c.x==x&&c.y==y);public void Resize(int size){Array.Resize(ref item,size);for(var i=0;i<size;i++)item[i]??=new Item();maxItems=size;}}
 public struct PositionedChest {public Chest chest;}
 public class Player { public int direction=1,chest=-1;public bool active; }
 public class Item {public int type,stack,prefix,createTile=-1,createWall=0,placeStyle;public void Serialize(BinaryWriter w,bool favorite){w.Write(type);w.Write(stack);w.Write(prefix);}public void DeserializeFrom(BinaryReader r,bool favorite){type=r.ReadInt32();stack=r.ReadInt32();prefix=r.ReadInt32();}public string Name="";public void SetDefaults(int i){createTile=i==1?0:i==2?21:-1;createWall=i==3?4:0;Name="item "+i;} }
 public class MessageBuffer {
  public byte[] readBuffer=Array.Empty<byte>();public int whoAmI;public bool Reject,Fail;public int Calls;
  [MethodImpl(MethodImplOptions.NoInlining)]public void GetData(int start,int length,out int type){Calls++;type=readBuffer[start];byte packet=(byte)type;var offset=start+1;if(!OTAPI.Hooks.MessageBuffer.InvokeGetData(this,ref packet,ref offset,ref start,ref length,ref type,200))return;using var s=new MemoryStream(readBuffer,offset,length-(offset-start));using var r=new BinaryReader(s);if(type==17){var action=r.ReadByte();var x=r.ReadInt16();var y=r.ReadInt16();var tile=r.ReadInt16();if(action==0)WorldGen.KillTile(x,y,Fail,false,true);else WorldGen.PlaceTile(x,y,tile,false,Fail,whoAmI,0);}
else if(type==31){var x=r.ReadInt16();var y=r.ReadInt16();var i=Chest.FindChest(x,y);if(i>=0&&!Fail)Main.player[whoAmI].chest=i;}
else if(type==32){var i=r.ReadInt16();var slot=r.ReadByte();var stack=r.ReadInt16();var prefix=r.ReadByte();var item=r.ReadInt16();if(!Fail&&i>=0&&Main.chest[i] is {} ch&&slot<ch.maxItems){ch.item[slot]=new(){type=item,stack=stack,prefix=prefix};}}
else if(type==33){var i=r.ReadInt16();r.ReadInt16();r.ReadInt16();var flag=r.ReadByte();var old=Main.player[whoAmI].chest;if(!Fail){if(flag>0&&old>=0)Main.chest[old]!.name=r.ReadString();Main.player[whoAmI].chest=i;}}
else if(type==85){Terraria.GameContent.QuickStacking.Transfer(new(),Main.chest.Where(c=>c!=null).Select(c=>new PositionedChest{chest=c!}).ToList(),out _,false);}
else if(type==155){var i=r.ReadInt16();var n=r.ReadInt16();if(!Fail&&Main.chest[i] is {} ch)ch.Resize(n);}
else if(type==34){r.ReadByte();var x=r.ReadInt16();var y=r.ReadInt16();var i=Chest.FindChest(x,y);if(i>=0&&!Fail)Main.chest[i]=null;}
 }
 }
 public static class WorldGen {
  public static bool generatingWorld;public static bool Cascade;
  [MethodImpl(MethodImplOptions.NoInlining)]public static void KillTile(int x,int y,bool fail,bool effect,bool noItem){if(fail)return;var c=WorldState.Read(x,y);c.Fields["active"]="0";WorldState.Set(c);if(Cascade){Cascade=false;KillTile(x+4,y,false,false,true);} }
  [MethodImpl(MethodImplOptions.NoInlining)]public static bool PlaceTile(int x,int y,int type,bool mute,bool forced,int player,int style){if(forced)return false;var c=WorldState.ReadRaw(x,y);c.Fields["active"]="1";c.Fields["type"]=type.ToString();WorldState.Set(c);return true;}
  [MethodImpl(MethodImplOptions.NoInlining)]public static bool PlaceObject(int x,int y,int type,bool mute,int style,int alternate,int random,int direction)=>PlaceTile(x,y,type,mute,false,0,style);
  [MethodImpl(MethodImplOptions.NoInlining)]public static void KillWall(int x,int y,bool fail){if(!fail){var c=WorldState.Read(x,y);c.Fields["wall"]="0";WorldState.Set(c);}}
  [MethodImpl(MethodImplOptions.NoInlining)]public static void PlaceWall(int x,int y,int type,bool mute){var c=WorldState.Read(x,y);c.Fields["wall"]=type.ToString();WorldState.Set(c);}
 }
 public static class NetMessage {public static void SendData(int type,int who=-1,int ignore=-1,object? text=null,int n=0,float n2=0,float n3=0,float n4=0,int n5=0){}}
 public static class Wiring {[MethodImpl(MethodImplOptions.NoInlining)]public static void HitWireSingle(int x,int y){var c=WorldState.Read(x,y);c.Fields["red"]=c.Get("red")=="1"?"0":"1";WorldState.Set(c);} }
}
namespace Terraria.GameContent {public static class QuickStacking {public struct SourceInventory{}[MethodImpl(MethodImplOptions.NoInlining)]public static void Transfer(SourceInventory source,List<Terraria.PositionedChest> destinations,out List<int> blocked,bool smartStack=false){blocked=new();foreach(var d in destinations){d.chest.item[0].type=1;d.chest.item[0].stack+=5;}}}}
namespace Terraria.ID { public static class ItemID {public const int Count=5;} }
namespace Terraria.Map {public record MapTile();public record Color(byte R,byte G,byte B);public static class MapHelper {public static int Calls;public static ushort skyPosition=1,dirtPosition=257,rockPosition=513,hellPosition=769;public static int CalcSkyGradient(ushort start,int count,int y)=>start+(int)(255*y/Terraria.Main.worldSurface);public static object? colorLookup;public static void Initialize()=>colorLookup=new();public static MapTile CreateMapTile(int x,int y,byte light,int backgroundOverride=0){if(backgroundOverride==0)throw new NullReferenceException("Dedicated server Main.Map is absent");Calls++;return new();}public static Color GetMapTileXnaColor(MapTile t,int x,int y)=>new(12,20,30);} }
namespace Terraria.DataStructures {public record Point16(int X,int Y);public class TileEntity {public Point16 Position=new(0,0);public static Dictionary<int,TileEntity> ByID=new();} }
namespace Terraria.ObjectData {public class TileObjectData {public Terraria.DataStructures.Point16 Origin=new(0,0);public int Width=2,Height=2;public static TileObjectData? GetTileData(int type,int style,int alternate=0)=>type==21?new():null;} }
namespace TShockAPI {
 public record Account(int ID,string Name);
 public partial class TSPlayer {public int Index;public bool Active=true;public string Name="Alice",UUID="test";public Account? Account=new(1,"Alice");}
 public static partial class TShock {public static TSPlayer?[] Players=new TSPlayer?[256];public static Logger Log=new();}
 public class Logger {public void ConsoleError(string message)=>System.Console.Error.WriteLine(message);}
}
namespace OTAPI {public static class Hooks {public static class MessageBuffer {[MethodImpl(MethodImplOptions.NoInlining)]public static bool InvokeGetData(Terraria.MessageBuffer buffer,ref byte packet,ref int offset,ref int start,ref int length,ref int messageType,int count)=>!buffer.Reject;}}}
namespace TsWebHistory {
 internal static class WorldState {
  public static Func<int,int,BlockFilter,bool>? FindBlock;
  public static bool MatchesBlock(int x,int y,BlockFilter block) => FindBlock?.Invoke(x,y,block) ?? block.Matches(Read(x,y));
  public static string World="fixture:128x64";private static readonly Dictionary<string,Cell> cells=new();public static bool FailRead;public static int ThrowWrite=-1;public static Action? AfterApply;
  public static string ChestShape(int x,int y){var c=Read(x,y);return string.Join(":",new[]{"active","type","frameX","frameY"}.Select(c.Get));}
  public static bool InWorld(int x,int y)=>x>=0&&y>=0&&x<Terraria.Main.maxTilesX&&y<Terraria.Main.maxTilesY;
  public static Cell ReadRaw(int x,int y){if(!cells.TryGetValue($"{x},{y}",out var c))c=new(x,y,new(StringComparer.Ordinal){["active"]="0",["type"]="0",["object"]=$"{x},{y},1,1",["wall"]="0"});return c.CloneCell();}
  public static Cell Read(int x,int y){if(FailRead)throw new Exception("observer read failure");if(!InWorld(x,y))throw new Exception("outside world");return ReadRaw(x,y);}
  public static Action<Cell>? Changed; public static void Set(Cell c){cells[c.Key]=c.CloneCell();Changed?.Invoke(c);}public static Box Footprint(int x,int y)=>Planning.ObjectBounds(Read(x,y));
  public static void Apply(List<Change> changes,bool compensate){foreach(var c in compensate?changes.AsEnumerable().Reverse():changes){if(ThrowWrite==c.Before.X){ThrowWrite=-1;throw new Exception("injected partial write");}var target=compensate?c.Before:c.After;Set(target);}if(!compensate&&AfterApply is {} callback){AfterApply=null;callback();}}
  public static void SyncCells(IEnumerable<Cell> cells){}public static string? ResourceCheck(List<Change> changes)=>null;
 }
}
