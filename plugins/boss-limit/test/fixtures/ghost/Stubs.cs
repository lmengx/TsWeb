namespace Microsoft.Xna.Framework
{
    public struct Color { public static Color OrangeRed, LightGreen, Orange; }
}
namespace Terraria.ID
{
    public enum PlayerSpawnContext { SpawningIntoWorld, ReviveFromDeath }
    public static class BuffID { public const int Webbed = 1, Stoned = 2; }
}
namespace Terraria
{
    public sealed class Player
    {
        public bool ghost, dead, active = true;
        public byte difficulty;
        public int respawnTimer, statLife, statMana, statLifeMax2 = 400, statManaMax2 = 200;
        public int[] buffType = new int[4], buffTime = new int[4];
        public float headPosition = 40, bodyPosition = 60, legPosition = 80;
        public int SpawnCalls;
        public void Spawn(ID.PlayerSpawnContext context)
        {
            SpawnCalls++;
            dead = false;
            active = true;
            headPosition = bodyPosition = legPosition = 0;
        }
    }
}
namespace TerrariaApi.Server
{
    public sealed class TerrariaPlugin { }
    public sealed class UpdateHook
    {
        public void Register(TerrariaPlugin plugin, Action<EventArgs> callback) { }
        public void Deregister(TerrariaPlugin plugin, Action<EventArgs> callback) { }
    }
    public static class ServerApi
    {
        public static class Hooks { public static UpdateHook GameUpdate = new(); }
    }
}
namespace TShockAPI
{
    public enum HandlerPriority { Highest = 1, Normal = 3 }
    public enum PacketTypes { PlayerUpdate, PlayerSpawn, PlayerHp, PlayerMana, PlayerBuff }
    public sealed class TSPlayer
    {
        public Terraria.Player TPlayer = new();
        public bool RealPlayer = true, ConnectionAlive = true, FinishedHandshake = true, Dead;
        public int State = 10, Index;
        public byte Difficulty;
        public string Name = "tester";
        public bool Active => TPlayer.active;
        private int _respawn;
        public int RespawnTimer { get => _respawn; set { _respawn = value; TPlayer.respawnTimer = value * 60; } }
        public static TSPlayer All = new();
        public static List<(PacketTypes Type, int Index, float Context)> Packets = new();
        public void SendData(PacketTypes type, string text, int index, float context = 0) => Packets.Add((type, index, context));
        public void SendMessage(string text, Microsoft.Xna.Framework.Color color) { }
    }
    public sealed class Logger
    {
        public void ConsoleInfo(string text) { }
        public void ConsoleWarn(string text) { }
    }
    public static class TShock
    {
        public static TSPlayer?[] Players = new TSPlayer?[4];
        public static Logger Log = new();
        public static class ServerSideCharacterConfig
        {
            public static class Settings { public static bool Enabled = true; }
        }
    }
    public static class GetDataHandlers
    {
        public sealed class KillMeEventArgs : EventArgs { public bool Handled; public TSPlayer Player = null!; }
        public sealed class SpawnEventArgs : EventArgs { public bool Handled; public TSPlayer Player = null!; public byte PlayerId; }
        public sealed class PlayerDamageEventArgs : EventArgs { public bool Handled; public TSPlayer Player = null!; public byte ID; }
        public sealed class PlayerHPEventArgs : EventArgs { public bool Handled; public TSPlayer Player = null!; public byte PlayerId; public short Current; }
        public struct MiscDataSet1 { public bool IsGhosted; }
        public sealed class PlayerUpdateEventArgs : EventArgs { public bool Handled; public TSPlayer Player = null!; public MiscDataSet1 MiscData1; }
        public sealed class HandlerList<T>
        {
            public void Register(EventHandler<T> handler, HandlerPriority priority = HandlerPriority.Normal) { }
            public void UnRegister(EventHandler<T> handler) { }
        }
        public static HandlerList<KillMeEventArgs> KillMe = new();
        public static HandlerList<SpawnEventArgs> PlayerSpawn = new();
        public static HandlerList<PlayerDamageEventArgs> PlayerDamage = new();
        public static HandlerList<PlayerHPEventArgs> PlayerHP = new();
        public static HandlerList<PlayerUpdateEventArgs> PlayerUpdate = new();
    }
}
namespace TsWebBossLimit
{
    public static class BossConfigManager
    {
        public sealed class Settings { public bool QuitLimitEnabled = true; public int GhostRespawnSeconds = 60; }
        public static Settings Config = new();
    }
    public static class BossLimitQuit
    {
        public static string? GetLiveBossNameNear(TShockAPI.TSPlayer player) => "test boss";
        public static bool HasDamagedAnyBoss(string name) => true;
    }
}
