using System.Reflection;
namespace Microsoft.Xna.Framework
{
    public struct Vector2(float x, float y)
    {
        public float X=x, Y=y; public static Vector2 Zero => new(0,0);
        public static Vector2 operator -(Vector2 a, Vector2 b) => new(a.X-b.X,a.Y-b.Y);
        public static Vector2 operator *(Vector2 a, Vector2 b) => new(a.X*b.X,a.Y*b.Y);
        public static bool operator ==(Vector2 a,Vector2 b) => a.X==b.X && a.Y==b.Y;
        public static bool operator !=(Vector2 a,Vector2 b) => !(a==b);
        public override bool Equals(object? other) => other is Vector2 v && this==v;
        public override int GetHashCode() => HashCode.Combine(X,Y);
    }
}
namespace MonoMod.RuntimeDetour
{
    public class Hook : IDisposable
    {
        public static string? FailFor; public static List<Hook> Created=new(); public bool Disposed;
        public Hook(MethodInfo method, Delegate handler)
        { if(method.Name==FailFor) throw new Exception("injected hook failure"); Created.Add(this); }
        public void Dispose() => Disposed=true;
    }
}
namespace Terraria.Net.Sockets { public interface ISocket { } public class FakeSocket : ISocket { } }
namespace Terraria
{
    public class Main
    {
        public const int curRelease=326;
        public static string versionNumber="test"; public static int netMode=2;
        public static bool[] projHostile=new bool[2000]; public static NPC[] npc=Enumerable.Range(0,200).Select(_=>new NPC()).ToArray();
    }
    public class RemoteClient
    { public Terraria.Net.Sockets.ISocket Socket=new Terraria.Net.Sockets.FakeSocket(); public int State=10; public bool PendingTermination; public int TimeOutTimer; }
    public static class Netplay { public static RemoteClient[] Clients=Enumerable.Range(0,256).Select(_=>new RemoteClient()).ToArray(); }
    public class MessageBuffer { public byte[] readBuffer=new byte[131070]; public int whoAmI; public void GetData(int start,int length,out int type) => type=readBuffer[start]; }
    public class NPC
    { public const int maxAI=4; public Microsoft.Xna.Framework.Vector2 Size=new(10,10); public byte generation=3; }
    public class Projectile
    {
        public static int Created, Killed; public static Projectile? Last;
        public int owner, type, damage, originalDamage, bannerIdToRespondTo, whoAmI;
        public bool active=true; public float knockBack; public float[] ai=new float[3];
        public Microsoft.Xna.Framework.Vector2 position, velocity;
        public static Projectile NewProjectileSetup(Terraria.DataStructures.ProjectileKey key)
        { Created++; return Last=new Projectile { owner=key.Spawner }; }
        public void SetDefaults(int value) => type=value;
        public void FinalizeProjectile() { }
        public void Kill() { active=false; Killed++; }
    }
    public static class NetMessage
    {
        public static int Sent;
        public static void SendPacket(byte[] data,int client) { }
        public static bool TrySendData(int type,int remote=-1,int ignore=-1,object? text=null,int number=0,float x=0,float y=0)
        { Sent++; return true; }
    }
}
namespace Terraria.DataStructures
{
    public readonly struct ProjectileKey(int spawner,int index,int generation)
    {
        public int Spawner => spawner;
        public bool TryGet(out Terraria.Projectile? projectile)
        { projectile=Terraria.Projectile.Last; return projectile != null && projectile.owner==spawner && generation!=0; }
    }
}
namespace Terraria.ID
{
    public static class NPCID { public static class Sets { public static Microsoft.Xna.Framework.Vector2[] SyncAnchor=new Microsoft.Xna.Framework.Vector2[2000]; } }
    public static class MessageID
    { public const byte Hello=1, NetModules=82, DamageNPC=28, SyncProjectile=27, KillProjectile=29, TileManipulation=17, ItemOwner=22; public const int Count=163; }
}
namespace Terraria.Localization { }
namespace Terraria.Net
{
    public class TestBuffer
    {
        public byte[] Data; public BinaryWriter Writer; public int Recycles;
        public TestBuffer(int size) { Data=new byte[size]; Writer=new BinaryWriter(new MemoryStream(Data)); }
    }
    public struct NetPacket
    {
        public readonly ushort Id; public readonly TestBuffer Buffer; public int Length { get; set; }
        public BinaryWriter Writer=>Buffer.Writer;
        public NetPacket(ushort id,int size)
        { Id=id; Length=size+5; Buffer=new(Length); Writer.Write((ushort)Length); Writer.Write((byte)82); Writer.Write(id); }
        public void Recycle() => Buffer.Recycles++;
    }
    public class NetManager { private void SendData(Sockets.ISocket socket,NetPacket packet) { } }
}
namespace TerrariaApi.Server
{
    [AttributeUsage(AttributeTargets.Class)] public class ApiVersionAttribute(int major,int minor) : Attribute { }
    public abstract class TerrariaPlugin(Terraria.Main main) : IDisposable
    {
        public abstract string Author { get; } public abstract string Description { get; } public abstract string Name { get; }
        public abstract Version Version { get; } public abstract void Initialize();
        protected virtual void Dispose(bool value) { } public void Dispose()=>Dispose(true);
    }
    public class LeaveEventArgs : EventArgs { public int Who; }
    public static class ServerApi
    {
        public static HookSet Hooks=new(); public class HookSet { public LeaveHook ServerLeave=new(); }
        public class LeaveHook
        { public void Register(TerrariaPlugin plugin,Action<LeaveEventArgs> callback) { } public void Deregister(TerrariaPlugin plugin,Action<LeaveEventArgs> callback) { } }
    }
}
namespace TShockAPI
{
    public enum PacketTypes : byte { ItemDrop=21, NpcUpdate=23 }
    public static class TShock
    {
        public static Logger Log=new(); public class Logger
        { public void ConsoleInfo(string value) { } public void ConsoleError(string value) { } public void ConsoleDebug(string value) { } public void ConsoleWarn(string value) { } }
    }
}
namespace OTAPI
{
    public static class Hooks
    {
        public static class MessageBuffer
        {
            public static bool Allow=true; public static int Calls;
            public static bool InvokeGetData(Terraria.MessageBuffer self,ref byte type,ref int offset,ref int start,ref int length,ref int message,int count)
            { Calls++; return Allow; }
        }
    }
}
