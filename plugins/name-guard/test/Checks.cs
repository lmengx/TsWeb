using System.Text.Json;
using NameGuard;
using TsWeb.Names;
using TShockAPI;

internal static class Program
{
    private static void Check(bool ok, string reason) { if (!ok) throw new Exception(reason); }
    public static void Main(string[] args)
    {
        using var cases = JsonDocument.Parse(File.ReadAllText(args[0]));
        var plugin = new NameGuardPlugin(new Terraria.Main());
        plugin.Initialize(); plugin.Initialize();
        Check(GetDataHandlers.PlayerInfo.Count == 1, "initialize must not duplicate handlers");
        Check(GetDataHandlers.PlayerInfo.Priority == HandlerPriority.Highest && GetDataHandlers.PlayerInfo.GetHandled, "admission must see even handled packets at highest priority");
        foreach (var row in cases.RootElement.EnumerateArray())
        {
            // System.Text.Json rejects unpaired surrogate escapes on GetString;
            // exercise those malformed UTF-16 cases directly below.
            string name;
            try { name = row.GetProperty("name").GetString()!; } catch (InvalidOperationException) { continue; }
            var rejected = row.GetProperty("rejected").GetBoolean();
            var sender = new TSPlayer();
            var packet = new GetDataHandlers.PlayerInfoEventArgs { Player = sender, PlayerId = 99, Name = name };
            GetDataHandlers.PlayerInfo.Invoke(packet);
            Check(packet.Handled == rejected && sender.Kicked == rejected, "wrong admission for " + JsonSerializer.Serialize(name));
            if (rejected) Check(sender.Force && sender.Silent && sender.Reason.StartsWith("用户名被拒绝："), "kick must force denial without broadcasting unsafe name");
            var bridgePacket = new GetDataHandlers.PlayerInfoEventArgs { Player = new(), PlayerId = 99, Name = name };
            new TsWebDimensions.DimensionsBridge().CheckAdmission(bridgePacket, true);
            Check(bridgePacket.Handled == rejected && bridgePacket.Player.Kicked == rejected, "bridge direct admission must obey the same policy without center access");
            var unmanaged = new GetDataHandlers.PlayerInfoEventArgs { Player = new(), Name = name };
            new TsWebDimensions.DimensionsBridge().CheckAdmission(unmanaged, false);
            Check(!unmanaged.Handled && !unmanaged.Player.Kicked, "unmanaged bridge leaves admission to native server and standalone plugins");
        }
        Check(PlayerNamePolicy.Rejection("玩\ud800家") != null && PlayerNamePolicy.Rejection("玩\udc00家") != null, "malformed UTF-16");
        var handled = new GetDataHandlers.PlayerInfoEventArgs { Player = new(), Name = "help", Handled = true };
        GetDataHandlers.PlayerInfo.Invoke(handled); Check(handled.Player.Kicked, "already handled admission still denied");
        plugin.Dispose(); plugin.Dispose();
        Check(GetDataHandlers.PlayerInfo.Count == 0, "unload removes hook");
        var after = new GetDataHandlers.PlayerInfoEventArgs { Player = new(), Name = "help" };
        GetDataHandlers.PlayerInfo.Invoke(after); Check(!after.Handled && !after.Player.Kicked, "no stale hook after unload");
        Console.WriteLine("NameGuard admission checks passed");
    }
}

namespace TsWebDimensions
{
    public sealed partial class DimensionsBridge
    {
        private bool Managed;
        public void CheckAdmission(GetDataHandlers.PlayerInfoEventArgs packet, bool managed) { Managed = managed; AccountPlayerInfo(null, packet); }
    }
}

namespace Terraria { public sealed class Main { } }
namespace TerrariaApi.Server
{
    [AttributeUsage(AttributeTargets.Class)] public sealed class ApiVersionAttribute(int major, int minor) : Attribute { }
    public abstract class TerrariaPlugin(Terraria.Main game) : IDisposable
    {
        public virtual string Name => ""; public virtual string Author => ""; public virtual string Description => ""; public virtual Version Version => new();
        public virtual void Initialize() { } protected virtual void Dispose(bool disposing) { } public void Dispose() => Dispose(true);
    }
}
namespace TShockAPI
{
    public enum HandlerPriority { Highest = 1, Normal = 3 }
    public sealed class TSPlayer
    {
        public bool Kicked, Force, Silent; public string Reason = "";
        public bool Kick(string reason, bool force = false, bool silent = false) { Kicked = true; Force = force; Silent = silent; Reason = reason; return true; }
    }
    public static class GetDataHandlers
    {
        public sealed class PlayerInfoEventArgs : EventArgs { public TSPlayer Player = null!; public byte PlayerId; public string Name = ""; public bool Handled; }
        public static readonly Handlers PlayerInfo = new();
        public sealed class Handlers
        {
            private readonly List<EventHandler<PlayerInfoEventArgs>> handlers = new();
            public HandlerPriority Priority; public bool GetHandled; public int Count => handlers.Count;
            public void Register(EventHandler<PlayerInfoEventArgs> handler, HandlerPriority priority, bool gethandled) { handlers.Add(handler); Priority = priority; GetHandled = gethandled; }
            public void UnRegister(EventHandler<PlayerInfoEventArgs> handler) => handlers.Remove(handler);
            public void Invoke(PlayerInfoEventArgs packet) { foreach (var handler in handlers) if (!packet.Handled || GetHandled) handler(null, packet); }
        }
    }
}
