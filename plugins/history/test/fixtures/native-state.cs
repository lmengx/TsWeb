// Isolated API fixture for exercising production WorldState; this is not a game server.
using TsWebHistory;
using Terraria.DataStructures;
namespace Terraria {
public class NativeTile {
 public ushort type,wall;public short frameX,frameY;public byte liquid;
 private bool _active;public bool active()=>_active;public void active(bool value)=>_active=value;
private byte _slope;public byte slope()=>_slope;public void slope(byte value)=>_slope=value;
private bool _halfBrick;public bool halfBrick()=>_halfBrick;public void halfBrick(bool value)=>_halfBrick=value;
private byte _color;public byte color()=>_color;public void color(byte value)=>_color=value;
private byte _wallColor;public byte wallColor()=>_wallColor;public void wallColor(byte value)=>_wallColor=value;
private bool _wire;public bool wire()=>_wire;public void wire(bool value)=>_wire=value;
private bool _wire2;public bool wire2()=>_wire2;public void wire2(bool value)=>_wire2=value;
private bool _wire3;public bool wire3()=>_wire3;public void wire3(bool value)=>_wire3=value;
private bool _wire4;public bool wire4()=>_wire4;public void wire4(bool value)=>_wire4=value;
private bool _actuator;public bool actuator()=>_actuator;public void actuator(bool value)=>_actuator=value;
private bool _inActive;public bool inActive()=>_inActive;public void inActive(bool value)=>_inActive=value;
private byte _liquidType;public byte liquidType()=>_liquidType;public void liquidType(byte value)=>_liquidType=value;
private bool _invisibleBlock;public bool invisibleBlock()=>_invisibleBlock;public void invisibleBlock(bool value)=>_invisibleBlock=value;
private bool _invisibleWall;public bool invisibleWall()=>_invisibleWall;public void invisibleWall(bool value)=>_invisibleWall=value;
private bool _fullbrightBlock;public bool fullbrightBlock()=>_fullbrightBlock;public void fullbrightBlock(bool value)=>_fullbrightBlock=value;
private bool _fullbrightWall;public bool fullbrightWall()=>_fullbrightWall;public void fullbrightWall(bool value)=>_fullbrightWall=value;
}
public record WorldFile(Guid UniqueId);
public static class Main {public const int curRelease=326;public static int maxTilesX=64,maxTilesY=64;public static WorldFile ActiveWorldFileData=new(Guid.NewGuid());public static NativeTile[,] tile=Init();static NativeTile[,] Init(){var a=new NativeTile[64,64];for(var x=0;x<64;x++)for(var y=0;y<64;y++)a[x,y]=new();return a;}public static bool[] tileFrameImportant=new bool[1000],tileContainer=Enumerable.Range(0,1000).Select(i=>i==21).ToArray(),tileSign=Enumerable.Range(0,1000).Select(i=>i==55).ToArray();public static Chest?[] chest=new Chest?[8000];public static Sign?[] sign=new Sign?[32000];public static Player[] player=Enumerable.Range(0,256).Select(_=>new Player()).ToArray();}
public class Player{public bool active;public int chest=-1;}
public class Item {public int type,stack,prefix,createTile=-1,placeStyle,createWall;public string Name="fixture";public void SetDefaults(int i){type=i;}public void Serialize(BinaryWriter w,bool favorite){w.Write(type);w.Write(stack);w.Write(prefix);}public void DeserializeFrom(BinaryReader r,bool favorite){type=r.ReadInt32();stack=r.ReadInt32();prefix=r.ReadInt32();}}
public class Chest {public readonly int x,y,index;public bool bankChest;public int maxItems;public string name="";public Item[] item;public bool _itemsGotSet;private static Dictionary<Point16,Chest> lookup=new();public Chest(int index=0,int x=0,int y=0,bool bank=false,int maxItems=40){this.index=index;this.x=x;this.y=y;this.maxItems=maxItems;item=Enumerable.Range(0,maxItems).Select(_=>new Item()).ToArray();}public void Resize(int size){Array.Resize(ref item,size);for(var i=0;i<size;i++)item[i]??=new Item();maxItems=size;}public static void Assign(Chest c){Main.chest[c.index]=c;lookup[new(c.x,c.y)]=c;}public static int FindChest(int x,int y)=>lookup.TryGetValue(new(x,y),out var c)?c.index:-1;public static void RemoveChest(int id){var c=Main.chest[id]!;lookup.Remove(new(c.x,c.y));Main.chest[id]=null;}}
public class Sign{public int x,y;public string text="";}
public static class NetMessage {public static List<int> Packets=new();public static void SendData(int type,int who=-1,int ignore=-1,object? text=null,int n=0,float n2=0,float n3=0,float n4=0,int n5=0)=>Packets.Add(type);public static void SendTileSquare(int who,int x,int y,int w,int h)=>Packets.Add(20);}
}
namespace Terraria.ID {public static class ItemID{public const int Count=4;}}
namespace Terraria.DataStructures {public record Point16(int X,int Y);public class TileEntity {public int ID;public Point16 Position=new(0,0);public Terraria.Item item=new();public static Dictionary<int,TileEntity> ByID=new();public static Dictionary<Point16,TileEntity> ByPosition=new();public static HashSet<TileEntity> UpdateEntities=new();private static int next;public static int AssignNewID()=>++next;public static void Add(TileEntity e){ByID[e.ID]=e;ByPosition[e.Position]=e;UpdateEntities.Add(e);}public static void Remove(TileEntity e){ByID.Remove(e.ID);ByPosition.Remove(e.Position);UpdateEntities.Remove(e);}public void OnPlaced(){}public static void Write(BinaryWriter w,TileEntity e,bool net){w.Write(e.Position.X);w.Write(e.Position.Y);e.item.Serialize(w,true);}public static TileEntity Read(BinaryReader r,int version,bool net){var e=new TileEntity{Position=new(r.ReadInt32(),r.ReadInt32())};e.item.DeserializeFrom(r,true);return e;}}}
namespace Terraria.ObjectData {public record Rect(int X,int Y,int Width,int Height);public class TileObjectData {public int CoordinateFullWidth=36,CoordinateFullHeight=36,StyleWrapLimit=1,StyleMultiplier=1,StyleLineSkip=1;public bool StyleHorizontal=true;public static TileObjectData? GetTileData(Terraria.NativeTile t)=>t.active()&&(t.type==21||t.type==55)?new():null;public static TileObjectData? GetTileData(int type,int style)=>type==21||type==55?new():null;public static bool TryGetTileBounds(int x,int y,out Rect b){var t=Terraria.Main.tile[x,y];b=GetTileData(t)!=null?new(x-t.frameX/18%2,y-t.frameY/18%2,2,2):new(x,y,1,1);return t.active();}}}
namespace TShockAPI {public static class Placeholder{}}
