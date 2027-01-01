using System.Net;
using System.Reflection;

namespace Newtonsoft.Json
{
    [AttributeUsage(AttributeTargets.Property)] public sealed class JsonPropertyAttribute(string name) : Attribute;
    public enum Formatting { Indented }
    public static class JsonConvert
    {
        private static readonly System.Text.Json.JsonSerializerOptions Options = new() { PropertyNameCaseInsensitive = true, WriteIndented = true };
        public static T? DeserializeObject<T>(string json) => System.Text.Json.JsonSerializer.Deserialize<T>(json, Options);
        public static string SerializeObject(object value, Formatting formatting) => System.Text.Json.JsonSerializer.Serialize(value, Options);
    }
}
namespace MonoMod.RuntimeDetour
{
#if !REAL_HOOKS
    public sealed class Hook(MethodInfo method, Delegate callback) : IDisposable
    {
        public void Dispose() { }
    }
#endif
}
namespace Terraria.Net
{
    public abstract class RemoteAddress;
    public sealed class TcpAddress(IPAddress address, int port) : RemoteAddress
    {
        public IPAddress Address = address;
    }
}
namespace Terraria.Net.Sockets
{
    public delegate void SocketConnectionAccepted(ISocket socket);
    public interface ISocket
    {
        bool IsConnected();
        Terraria.Net.RemoteAddress? GetRemoteAddress();
        void Close();
        bool StartListening(SocketConnectionAccepted callback);
    }
}
namespace Terraria
{
    public class Main
    {
        public static int netMode = 2;
        public static int maxNetPlayers = 256;
    }
    public sealed class RemoteClient
    {
        public Terraria.Net.Sockets.ISocket? Socket;
        public int State;
        public bool PendingTermination;
        public bool PendingTerminationApproved;
    }
    public sealed class MessageBuffer
    {
        public byte[] readBuffer = new byte[131070];
        public int totalData;
        public bool checkBytes;
    }
    public static class NetMessage
    {
        public static MessageBuffer[] buffer = Enumerable.Range(0, 257).Select(_ => new MessageBuffer()).ToArray();
        [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
        public static void CheckBytes(int bufferIndex = 256)
        {
            if (bufferIndex >= 256) return;
            if (Netplay.Clients[bufferIndex].PendingTermination)
            {
                Netplay.Clients[bufferIndex].PendingTerminationApproved = true;
                return;
            }
            var value = buffer[bufferIndex];
            if (value.checkBytes && value.totalData >= 2 && (value.readBuffer[0] | value.readBuffer[1] << 8) < 3)
                throw new InvalidOperationException("Malformed frame reached original parser");
        }
    }
    public static class Netplay
    {
        public static RemoteClient[] Clients = new RemoteClient[256];
        public static Terraria.Net.Sockets.ISocket? TcpListener;
        public static bool IsListening = true;
        public static bool Disconnect;
        public static int Accepted;
        [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
        public static void OnConnectionAccepted(Terraria.Net.Sockets.ISocket socket) { Accepted++; }
    }
}
namespace TerrariaApi.Server
{
    [AttributeUsage(AttributeTargets.Class)] public sealed class ApiVersionAttribute(int major, int minor) : Attribute;
    public class TerrariaPlugin(Terraria.Main game)
    {
        public virtual string Author => "";
        public virtual string Description => "";
        public virtual string Name => "";
        public virtual Version Version => new(1, 0);
        public virtual void Initialize() { }
        protected virtual void Dispose(bool disposing) { }
    }
    public sealed class UpdateHook
    {
        public event Action<EventArgs>? Handlers;
        public void Register(TerrariaPlugin plugin, Action<EventArgs> callback) => Handlers += callback;
        public void Deregister(TerrariaPlugin plugin, Action<EventArgs> callback) => Handlers -= callback;
        public void Fire() => Handlers?.Invoke(EventArgs.Empty);
        public int Count => Handlers?.GetInvocationList().Length ?? 0;
    }
    public static class ServerApi
    {
        public static class Hooks { public static UpdateHook GameUpdate = new(); }
    }
}
namespace TShockAPI
{
    public sealed class TestLog
    {
        public Action<string>? OnMessage;
        public void ConsoleInfo(string value) => OnMessage?.Invoke(value);
        public void ConsoleWarn(string value) => OnMessage?.Invoke(value);
        public void ConsoleError(string value) => OnMessage?.Invoke(value);
    }
    public static class TShock
    {
        public static string SavePath = Path.Combine(AppContext.BaseDirectory, "test-data");
        public static TestLog Log = new();
    }
}
