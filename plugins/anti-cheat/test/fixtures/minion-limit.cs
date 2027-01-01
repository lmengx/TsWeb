using System.Reflection;
using System.Numerics;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;

internal static class Program
{
    private static readonly TerrariaPlugin Plugin = new();
    private static void Check(bool condition, string message)
    {
        if (!condition) throw new Exception(message);
    }
    private static void Call(string name, params object?[] args) =>
        typeof(MinionLimit).GetMethod(name, BindingFlags.NonPublic | BindingFlags.Static)!.Invoke(null, args);
    private static TSPlayer Reset(int index = 2)
    {
        MinionLimit.Dispose(Plugin);
        for (int i = 0; i < Terraria.Main.maxPlayers; i++) Terraria.Main.player[i] = new();
        for (int i = 0; i < Terraria.Main.maxProjectiles; i++) Terraria.Main.projectile[i] = new();
        NetMessage.Sent.Clear();
        TShock.Log.Messages.Clear();
        Terraria.Main.player[0].active = true; // 在线 ID 最小的玩家。
        Terraria.Main.player[index].active = true;
        MinionLimit.Initialize(Plugin);
        return new TSPlayer { Index = index };
    }
    private static void Add(int slot, int owner, int identity, int generation = 1, int type = 1)
    {
        var p = Terraria.Main.projectile[slot];
        p.SetDefaults(type);
        p.owner = owner;
        p.key = new(owner, identity, generation);
    }
    private static GetDataHandlers.NewProjectileEventArgs Packet(TSPlayer player, int index = 0, int identity = 30, int generation = 1, int type = 1)
        => new() { Player = player, Owner = player.Index, Index = index, Identity = identity, Generation = generation, Type = type };
    private static void Receive(GetDataHandlers.NewProjectileEventArgs e) => Call("OnNewProjectile", null, e);
    public static void Main()
    {
        var player = Reset();
        for (int i = 0; i < 20; i++) Add(i, player.Index, 30 + i);
        var e = Packet(player);
        Receive(e);
        Check(!e.Handled && player.Kicks == 0, "20 槽已有弹幕同步不得重复加到 21 槽");
        e = Packet(player, Terraria.Main.maxProjectiles, 99);
        Receive(e);
        Check(e.Handled && player.Kicks == 1, "新建第 21 槽必须拦截");
        Check(TShock.Log.Messages.Any(x => x.Contains("玩家ID=2") && x.Contains("代次=1")), "审计应记录实际发送者及代次");

        player = Reset();
        for (int i = 0; i < 19; i++) Add(i, player.Index, 30 + i);
        e = Packet(player, 0, 30, type: 2); // 19 - 旧 1 + 新 2 = 20。
        Receive(e);
        Check(!e.Handled && player.Kicks == 0, "更换类型必须扣除旧槽位");
        Add(19, player.Index, 49);
        e = Packet(player, 0, 30, type: 2);
        Receive(e);
        Check(e.Handled && player.Kicks == 1, "类型替换实际超过 20 槽必须拦截");

        player = Reset();
        for (int i = 0; i < 20; i++) Add(i, player.Index, 30 + i);
        e = Packet(player, generation: 2);
        Receive(e);
        Check(e.Handled, "相同下标不同代次不能误认成已有弹幕同步");

        player = Reset();
        for (int i = 0; i < 25; i++) Add(i, 0, 30 + i);
        e = Packet(player); // 下标 0 属于另一位玩家。
        Receive(e);
        Check(!e.Handled && player.Kicks == 0, "最小 ID 玩家的召唤物不得计入其它发送者");
        Add(25, player.Index, 99);
        var lowest = new TSPlayer { Index = 0 };
        e = Packet(lowest, Terraria.Main.maxProjectiles, 99);
        Receive(e);
        Check(e.Handled && lowest.Kicks == 1 && player.Kicks == 0, "处罚必须只作用于超限包的发送者");

        player = Reset();
        for (int i = 0; i < 21; i++) Add(i, player.Index, 30 + i);
        player.TPlayer.dead = true;
        e = Packet(player, Terraria.Main.maxProjectiles, 99);
        Receive(e);
        Check(!e.Handled && player.Kicks == 0, "死亡状态不得处罚");
        Call("OnGameUpdate", EventArgs.Empty);
        player.TPlayer.dead = false;
        Add(25, 0, 88, 7);
        var key = Terraria.Main.projectile[0].key;
        Terraria.Main.projectile[0].position = new Vector2(123, 456);
        Call("OnGameUpdate", EventArgs.Empty);
        Check(Terraria.Main.projectile.Take(21).All(p => !p.active) && Terraria.Main.projectile[25].active,
            "重生清理只能移除该玩家的残留召唤物");
        Check(NetMessage.Sent.Count == 21 && NetMessage.Sent[0] == (29, (int)key, 123f, 456f),
            "销毁包必须带正确创建者、编号、代次及位置");
        MinionLimit.Dispose(Plugin);
        Console.WriteLine("minion limit checks passed");
    }
}

namespace Terraria
{
    public readonly record struct ProjectileKey(int Spawner, int Index, int Generation)
    {
        public static implicit operator int(ProjectileKey key) => key.Spawner | key.Index << 8 | key.Generation << 18;
    }
    public class Player { public bool active, dead, ghost; }
    public class Projectile
    {
        public bool active, minion, sentry;
        public int owner, type;
        public float minionSlots;
        public ProjectileKey key;
        public Vector2 position;
        public void SetDefaults(int value) { type = value; active = true; minion = value > 0; minionSlots = value; }
        public void Kill() { active = false; key = default; position = default; }
    }
    public static class Main
    {
        public const int maxPlayers = 5, maxProjectiles = 100;
        public static Player[] player = new Player[maxPlayers];
        public static Projectile[] projectile = new Projectile[maxProjectiles];
    }
    public static class NetMessage
    {
        public static List<(int, int, float, float)> Sent = new();
        public static void SendData(int type, int remote, int ignore, string? text, int number, float x = 0, float y = 0)
            => Sent.Add((type, number, x, y));
    }
}
namespace Terraria.ID { public static class ProjectileID { public const int Count = 10; } }
namespace TerrariaApi.Server
{
    public class TerrariaPlugin { }
    public class Hook
    {
        public void Register(TerrariaPlugin plugin, Action<EventArgs> handler) { }
        public void Deregister(TerrariaPlugin plugin, Action<EventArgs> handler) { }
    }
    public static class ServerApi { public static class Hooks { public static Hook GameUpdate = new(); } }
}
namespace TShockAPI
{
    public enum PacketTypes { ProjectileDestroy = 29 }
    public class TSPlayer
    {
        public int Index, Kicks;
        public bool Active => Terraria.Main.player[Index].active;
        public bool IsLoggedIn = true;
        public Player TPlayer => Terraria.Main.player[Index];
        public string Name => $"player{Index}";
        public string IP => "test";
        public Account? Account => null;
        public void Kick(string reason, bool force) => Kicks++;
    }
    public class Account { public string Name = "test"; }
    public class Log
    {
        public List<string> Messages = new();
        public void ConsoleInfo(string text) => Messages.Add(text);
        public void ConsoleDebug(string text) { }
        public void ConsoleError(string text) => throw new Exception(text);
    }
    public static class TShock { public static Log Log = new(); }
    public static class GetDataHandlers
    {
        public class NewProjectileEventArgs : EventArgs
        {
            public bool Handled;
            public TSPlayer Player = null!;
            public int Index, Identity, Generation, Owner, Type;
        }
        public class Handler
        {
            public void Register(Action<object?, NewProjectileEventArgs> handler) { }
            public void UnRegister(Action<object?, NewProjectileEventArgs> handler) { }
        }
        public static Handler NewProjectile = new();
    }
}
