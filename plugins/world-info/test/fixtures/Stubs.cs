using System;using System.Collections.Generic;
namespace Terraria {public class Main {
public static bool bloodMoon;
public static bool dayTime;
public static bool dontStarveWorld;
public static bool drunkWorld;
public static bool dualDungeonsSeed;
public static bool eclipse;
public static bool fastForwardTimeToDawn;
public static bool fastForwardTimeToDusk;
public static bool gameMenu;
public static bool getGoodWorld;
public static bool halloween;
public static bool hardMode;
public static bool infectedSeed;
public static bool noTrapsWorld;
public static bool notTheBeesWorld;
public static bool raining;
public static bool remixWorld;
public static bool skyblockWorld;
public static bool slimeRain;
public static bool teamBasedSpawnsSeed;
public static bool tenthAnniversaryWorld;
public static bool vampireSeed;
public static bool xMas;
public static bool zenithWorld;
public static string worldName="测试世界";public static int GameMode,moonPhase,moonType,sundialCooldown,moondialCooldown,numClouds,worldID=123;
public static double worldSurface=100,rockLayer=200,time;public static float maxRaining,windSpeedCurrent,windSpeedTarget;
public static bool IsItStorming=>maxRaining>=1;public static bool IsItAHappyWindyDay=>Math.Abs(windSpeedCurrent)>=.35;
public static WorldData ActiveWorldFileData=new();public static Bestiary BestiaryTracker=new();
public static void StopRain(){raining=false;}public static void StartRain(){raining=true;}public static void StopSlimeRain(){slimeRain=false;}}
public class WorldData {public string SeedText="seed";public int WorldId=123;public Guid UniqueId=Guid.Parse("bf748dc4-f5af-496e-a55a-e974074d9dd5");public void SetSeed(string s){SeedText=s;}}
public class Bestiary {public KillTracker Kills=new();} public class KillTracker {public int GetKillCount(string id)=>id=="Mothron"?3:0;}
public static class NPC {
public static bool boughtBunny;
public static bool boughtCat;
public static bool boughtDog;
public static bool downedAncientCultist;
public static bool downedBoss1;
public static bool downedBoss2;
public static bool downedBoss3;
public static bool downedChristmasIceQueen;
public static bool downedChristmasSantank;
public static bool downedChristmasTree;
public static bool downedDeerclops;
public static bool downedEmpressOfLight;
public static bool downedFishron;
public static bool downedGoblins;
public static bool downedGolemBoss;
public static bool downedHalloweenKing;
public static bool downedHalloweenTree;
public static bool downedMartians;
public static bool downedMechBoss1;
public static bool downedMechBoss2;
public static bool downedMechBoss3;
public static bool downedMoonlord;
public static bool downedPirates;
public static bool downedPlantBoss;
public static bool downedQueenBee;
public static bool downedQueenSlime;
public static bool downedSlimeKing;
public static bool downedTowerNebula;
public static bool downedTowerSolar;
public static bool downedTowerStardust;
public static bool downedTowerVortex;
public static bool savedAngler;
public static bool savedBartender;
public static bool savedGoblin;
public static bool savedGolfer;
public static bool savedMech;
public static bool savedStylist;
public static bool savedTaxCollector;
public static bool savedWizard;
public static bool unlockedSlimeBlueSpawn;
public static bool unlockedSlimeCopperSpawn;
public static bool unlockedSlimeGreenSpawn;
public static bool unlockedSlimeOldSpawn;
public static bool unlockedSlimePurpleSpawn;
public static bool unlockedSlimeRainbowSpawn;
public static bool unlockedSlimeRedSpawn;
public static bool unlockedSlimeYellowSpawn;
}public static class WorldGen {public static bool spawnMeteor;public static int Starts;public static void StartHardmode(){Starts++;Main.hardMode=true;}}}
namespace Terraria.GameContent.Events {public static class DD2Event{public static bool DownedInvasionT1,DownedInvasionT2,DownedInvasionT3;}public static class Sandstorm {public static bool Happening;public static void StartSandstorm(){Happening=true;}public static void StopSandstorm(){Happening=false;}}}
namespace Terraria.ID {public static class NPCID {
public const int BrainofCthulhu=266;
public const int CultistBoss=439;
public const int Deerclops=668;
public const int DukeFishron=370;
public const int EaterofWorldsHead=13;
public const int EyeofCthulhu=4;
public const int Golem=245;
public const int HallowBoss=636;
public const int KingSlime=50;
public const int MoonLordCore=398;
public const int Mothron=477;
public const int Plantera=262;
public const int QueenBee=222;
public const int QueenSlimeBoss=657;
public const int Retinazer=125;
public const int SkeletronHead=35;
public const int SkeletronPrime=127;
public const int TheDestroyer=134;
public const int WallofFlesh=113;
}public static class ContentSamples {public static Dictionary<int,string> NpcBestiaryCreditIdsByNpcNetIds=new(){
{NPCID.BrainofCthulhu,"BrainofCthulhu"},
{NPCID.CultistBoss,"CultistBoss"},
{NPCID.Deerclops,"Deerclops"},
{NPCID.DukeFishron,"DukeFishron"},
{NPCID.EaterofWorldsHead,"EaterofWorldsHead"},
{NPCID.EyeofCthulhu,"EyeofCthulhu"},
{NPCID.Golem,"Golem"},
{NPCID.HallowBoss,"HallowBoss"},
{NPCID.KingSlime,"KingSlime"},
{NPCID.MoonLordCore,"MoonLordCore"},
{NPCID.Mothron,"Mothron"},
{NPCID.Plantera,"Plantera"},
{NPCID.QueenBee,"QueenBee"},
{NPCID.QueenSlimeBoss,"QueenSlimeBoss"},
{NPCID.Retinazer,"Retinazer"},
{NPCID.SkeletronHead,"SkeletronHead"},
{NPCID.SkeletronPrime,"SkeletronPrime"},
{NPCID.TheDestroyer,"TheDestroyer"},
{NPCID.WallofFlesh,"WallofFlesh"}
};}}
namespace TShockAPI {public enum PacketTypes{WorldInfo} public static class TShock {public static ConfigType Config=new();public static LogType Log=new();}public class ConfigType{public SettingsType Settings=new();}public class SettingsType{public bool DisableHardmode;}public class LogType{public void ConsoleInfo(string s){}public void ConsoleError(string s){}}
public class TSPlayer {public static TSPlayer Server=new(),All=new();public static int Broadcasts;public void SendData(PacketTypes p){Broadcasts++;}public void SetBloodMoon(bool v){Terraria.Main.bloodMoon=v;}public void SetEclipse(bool v){Terraria.Main.eclipse=v;}}}
namespace Rests {public class RestRequestArgs {public Dictionary<string,string> Parameters=new();public HttpServer.Request Request;}public class RestObject:Dictionary<string,object> {public RestObject(string status="200"){Add("status",status);}}}

namespace HttpServer {public class ContentType {public string Value;}public class Request {public string Method;public ContentType ContentType;public System.Collections.Specialized.NameValueCollection Form;public System.IO.Stream Body;}}
