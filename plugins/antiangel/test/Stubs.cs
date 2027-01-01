using System.Reflection;

#if !REAL_HOOKS
namespace MonoMod.RuntimeDetour
{
    public sealed class Hook : IDisposable
    {
        public static bool Fail;
        public static List<Hook> Created = new();
        public bool Disposed;
        public Hook(MethodInfo method, Delegate callback)
        { if (Fail) throw new InvalidOperationException("Injected failure"); Created.Add(this); }
        public void Dispose() => Disposed = true;
    }
}
#endif
namespace Microsoft.Xna.Framework { public struct Color { public static Color Red => new(); } }
namespace Terraria.Net.Sockets
{
    public interface ISocket { bool IsConnected(); }
    public sealed class FakeSocket : ISocket { public bool Connected = true; public bool IsConnected() => Connected; }
}
namespace Terraria
{
    public sealed class Main { public static int netMode = 2; }
    public sealed class RemoteClient
    { public int State = 10; public bool PendingTermination; public Net.Sockets.ISocket Socket = new Net.Sockets.FakeSocket(); }
    public static class Netplay { public static RemoteClient[] Clients = Enumerable.Range(0, 256).Select(_ => new RemoteClient()).ToArray(); }
    public sealed class MessageBuffer
    {
        public int whoAmI = 1;
        public byte[] readBuffer = new byte[131070];
        public static int OriginalCalls;
        [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
#if TWO_PARAMETER_HOST
        public void GetData(int start, int length) { OriginalCalls++; }
#else
        public void GetData(int start, int length, out int type) { OriginalCalls++; type = readBuffer[start]; }
#endif
    }
}
namespace TerrariaApi.Server
{
    [AttributeUsage(AttributeTargets.Class)] public sealed class ApiVersionAttribute(int major, int minor) : Attribute;
    public abstract class TerrariaPlugin(Terraria.Main game) : IDisposable
    {
        public abstract string Author { get; } public abstract string Description { get; }
        public abstract string Name { get; } public abstract Version Version { get; }
        public abstract void Initialize(); protected virtual void Dispose(bool disposing) { }
        public void Dispose() => Dispose(true);
    }
}
namespace TShockAPI
{
    public sealed class TSPlayer
    {
        public bool Active = true, KickResult = true; public int Kicks;
        public string Name = "test";
        public bool Kick(string text, bool force) { Kicks++; return KickResult; }
        public void SendErrorMessage(string text) { } public void SendSuccessMessage(string text) { }
        public void SendInfoMessage(string text) { }
    }
    public sealed class Command(string permission, Action<CommandArgs> handler, params string[] names)
    { public string HelpText = ""; public string[] Names = names; public Action<CommandArgs> Handler = handler; }
    public sealed class CommandArgs { public TSPlayer Player = new(); public List<string> Parameters = new(); }
    public static class Commands { public static List<Command> ChatCommands = new(); }
    public static class TShock
    {
        public static string SavePath = Path.Combine(AppContext.BaseDirectory, "test-data");
        public static TSPlayer?[] Players = Enumerable.Range(0, 256).Select(_ => new TSPlayer()).ToArray();
        public static Logger Log = new(); public static Utilities Utils = new();
        public sealed class Logger
        {
            public int Warnings; public void ConsoleInfo(string text) { } public void ConsoleError(string text) { }
            public void ConsoleWarn(string text) { Warnings++; }
        }
        public sealed class Utilities { public int Broadcasts; public void Broadcast(string text, Microsoft.Xna.Framework.Color color) { Broadcasts++; } }
    }
}
