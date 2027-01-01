using System.Reflection;
namespace MonoMod.RuntimeDetour { public sealed class Hook(MethodInfo method, Delegate handler) : IDisposable { public void Dispose() {} } }
namespace Terraria.DataStructures { public class PlayerDeathReason { public int _sourcePlayerIndex = -1; } }
namespace Terraria.Localization { public class NetworkText {} }
namespace Terraria.ID { public static class PlayerItemSlotID { public const int Bank1_0=99, TrashItem=899, Loadout1_Armor_0=900, Count=1050; } }
namespace Terraria {
 public enum PlayerSpawnContext { ReviveFromDeath }
 public static class Main { public static bool gameMenu,ServerSideCharacter; public static int worldID; public static string worldName="Test"; }
 public class Item { public int type, stack; public bool IsAir => type == 0 || stack <= 0; public Item Clone() => new() {type=type,stack=stack}; }
 public class Player {
  public int whoAmI,spectating=-1,statLife=100; public byte difficulty; public bool dead,ghost,creativeGodMode;
  public Item[] inventory=Enumerable.Range(0,59).Select(_=>new Item()).ToArray();
  public Item[] armor=Enumerable.Range(0,20).Select(_=>new Item()).ToArray();
  public int Spawns; public void Spawn(PlayerSpawnContext context) {Spawns++;dead=false;}
  public void DropItems(bool gemsOnly) {}
  public void KillMe(DataStructures.PlayerDeathReason reason,double damage,int direction,bool pvp) { dead=true; }
 }
 public static class NetMessage {
  public static List<int> Packets=new();
  public static void SendData(int msgType,int remoteClient=-1,int ignoreClient=-1,Localization.NetworkText? text=null,int number=0,float number2=0,float number3=0,float number4=0,int number5=0,int number6=0,int number7=0) { Packets.Add(msgType); }
 }
}
namespace TerrariaApi.Server {
 public class TerrariaPlugin {}
 public class GreetPlayerEventArgs:EventArgs { public int Who; }
 public class LeaveEventArgs:EventArgs { public int Who; }
 public class Message { public int whoAmI; public byte[] readBuffer=new byte[128]; }
 public class GetDataEventArgs:EventArgs { public bool Handled; public Message Msg=new(); public TShockAPI.PacketTypes MsgID; public int Index,Length; }
 public class Handler<T> { public void Register(TerrariaPlugin owner,Action<T> action,int priority=0) {} public void Deregister(TerrariaPlugin owner,Action<T> action) {} }
 public static class ServerApi { public static class Hooks { public static Handler<GetDataEventArgs> NetGetData=new(); public static Handler<LeaveEventArgs> ServerLeave=new(); public static Handler<GreetPlayerEventArgs> NetGreetPlayer=new(); } }
}
namespace TShockAPI.Hooks {
 public class PlayerPostLoginEventArgs:EventArgs { public TShockAPI.TSPlayer Player=null!; }
 public class PrePlayerCommandEventArgs : EventArgs { public bool Handled; public TShockAPI.Command Command=null!; public TShockAPI.CommandArgs Arguments=null!; }
 public static class PlayerHooks {
  public static event Action<PrePlayerCommandEventArgs>? PrePlayerCommand;
  public static void Command(PrePlayerCommandEventArgs e)=>PrePlayerCommand?.Invoke(e);
  public static event Action<PlayerPostLoginEventArgs>? PlayerPostLogin; public static void Raise(TShockAPI.TSPlayer p)=>PlayerPostLogin?.Invoke(new(){Player=p});
 }
}
namespace TShockAPI {
 public enum HandlerPriority { Highest }
 public enum DisableFlags { None }
 public enum ConnectionState { ReceivingWorldData=3 }
 public enum PacketTypes { PlayerInfo=4,PlayerSlot=5,WorldInfo=7,PlayerSpawn=12,PlayerUpdate=13,PlayerHp=16,PlayerDeathV2=118 }
 public static class Permissions { public const string bypassssc="bypass", respawnother="tshock.respawn.other"; }
 public class CommandArgs { public TSPlayer Player=null!; public List<string> Parameters=new(); public bool Silent; }
 public class Command { public Action<CommandArgs> CommandDelegate=null!; public bool Allowed=true; public bool CanRun(TSPlayer p)=>Allowed; }
 public static class Commands { private static void Respawn(CommandArgs e) {} public static Command Native()=>new(){CommandDelegate=Respawn}; }
 public class Account { public int ID; }
 public class PlayerData { public int Copies; public void CopyCharacter(TSPlayer p) { Copies++; } public void RestoreCharacter(TSPlayer p) {p.TPlayer.statLife=100;} }
 public class TSPlayer {
  public bool IsDisabledForSSC,IsDisabledPendingTrashRemoval,FailSscSync; public int SscSends,WorldSends;
  private readonly Dictionary<string,object> data=new();
  public bool ContainsData(string key)=>data.ContainsKey(key); public T GetData<T>(string key)=>(T)data[key];
  public void SetData<T>(string key,T value)=>data[key]=value!; public void RemoveData(string key)=>data.Remove(key);
  public void SendData(PacketTypes type){WorldSends++;} public bool SendServerCharacter(){SscSends++;return !FailSscSync;}
  public int Index,State=10,Team,RespawnTimer; public bool RealPlayer=true,ConnectionAlive=true,ReceivedInfo=true,Active=true,FinishedHandshake=true,Dead,IsLoggedIn=true,Hostile,Bypass;
  public byte Difficulty; public string Name="player"; public Account? Account=new(){ID=1};
  public Terraria.Player TPlayer=new(); public Terraria.Item ItemInHand=new(); public PlayerData PlayerData=new(); public int Disabled;
  public void SetPvP(bool value,bool message) {Hostile=value;} public void SetTeam(int value) {Team=value;}
  public void Disable(string reason,DisableFlags flags) {Disabled++;} public void Kick(string reason,bool force,bool silent) {ConnectionAlive=false;}
  public bool HasPermission(string name)=>Bypass;
  public static List<TSPlayer> FindByNameOrID(string name)=>TShock.Players.Where(p=>p!=null&&p.Name.Contains(name,StringComparison.OrdinalIgnoreCase)).Cast<TSPlayer>().ToList();
  public List<string> Errors=new(), Successes=new(); public int SpawnRequests; public int? SentTimer; public bool ThrowSpawn;
  public void SendErrorMessage(string message)=>Errors.Add(message); public void SendSuccessMessage(string message)=>Successes.Add(message);
  public List<string> Infos=new(); public void SendInfoMessage(string message)=>Infos.Add(message);
  public void Spawn(Terraria.PlayerSpawnContext context,int? timer=null) {if(ThrowSpawn)throw new IOException("send failed");SpawnRequests++;SentTimer=timer;}
 }
 public class Characters { public bool FailRead; public PlayerData GetPlayerData(TSPlayer p,int id)=>FailRead?throw new IOException("database failed"):new(); public bool Succeed=true; public int Saves; public bool InsertPlayerData(TSPlayer p) {Saves++;return Succeed;} }
 public class Logger { public void ConsoleError(string text) {} }
 public static partial class TShock { public static TSPlayer?[] Players=new TSPlayer?[16]; public static Characters CharacterDB=new(); public static Logger Log=new(); }
 public static class GetDataHandlers {
  public class Handler<T> { public void Register(EventHandler<T> handler,HandlerPriority priority) {} public void UnRegister(EventHandler<T> handler) {} }
  public class Base:EventArgs { public TSPlayer Player=null!; public bool Handled; }
  public class TogglePvpEventArgs:Base {}
  public class PlayerTeamEventArgs:Base { public byte Team; }
  public class PlayerDamageEventArgs:Base { public byte ID; public bool PVP; public Terraria.DataStructures.PlayerDeathReason PlayerDeathReason=new(); }
  public class KillMeEventArgs:Base {}
  public class PlayerSlotEventArgs:Base {}
  public class PlayerUpdateEventArgs:Base { public MiscData MiscData1=new(); } public class MiscData { public bool IsGhosted; }
  public class PlayerHPEventArgs:Base {} public class SpawnEventArgs:Base {}
  public static Handler<PlayerUpdateEventArgs> PlayerUpdate=new(); public static Handler<PlayerHPEventArgs> PlayerHP=new(); public static Handler<SpawnEventArgs> PlayerSpawn=new();
  public static Handler<TogglePvpEventArgs> TogglePvp=new(); public static Handler<PlayerTeamEventArgs> PlayerTeam=new(); public static Handler<PlayerDamageEventArgs> PlayerDamage=new(); public static Handler<KillMeEventArgs> KillMe=new(); public static Handler<PlayerSlotEventArgs> PlayerSlot=new();
 }
}
