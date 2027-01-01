using TerrariaApi.Server;
using TShockAPI;

internal static class Program { private static void Main() { TsWebDimensions.DimensionsBridge.CheckNames(); Console.WriteLine("Dimension name admission checks passed"); } }

namespace TsWebDimensions
{
    // The production admission/handoff methods run unchanged against these small
    // API boundaries. The full plugin is also built against the real TShock DLL.
    public sealed partial class DimensionsBridge
    {
        private bool Managed = true;
        private sealed class Policy { public bool AllowDirect, BackupUsers; public string ArchiveGroupId = ""; }
        private sealed class Settings { public Policy Policy = new(); }
        private sealed class Grant { public string Name = "历史玩家"; public int LocalId = 12; }
        private sealed class Directory { public object? FindName(string name) => name == "历史玩家" ? new object() : null; }
        private readonly Settings settings = new();
        private readonly Directory identities = new();
        private readonly HashSet<int> connections = new();
        private readonly Dictionary<int, Grant> authenticated = new();
        private readonly HashSet<TSPlayer> pendingDirect = new(), challengedDirect = new();
        private static void Check(bool ok, string message) { if (!ok) throw new Exception(message); }
        internal static void CheckNames()
        {
            var bridge = new DimensionsBridge();
            var old = new TSPlayer { Index = 0, Name = "历史玩家", IsLoggedIn = true, Account = new() { ID = 12 } };
            var next = new TSPlayer { Index = 1, Name = "历史玩家" };
            var other = new TSPlayer { Index = 2, Name = "其他玩家", IsLoggedIn = true, Account = new() { ID = 20 } };
            TShock.Players = [old, next, other];
            NameCollisionEventArgs Collision(string name = "历史玩家") => new() { Who = next.Index, Name = name };
            var collision = Collision(); bridge.AccountNameCollision(collision);
            Check(!collision.Handled, "disabled direct admission preserves native collision rejection");
            bridge.settings.Policy.AllowDirect = true;
            collision = Collision(); bridge.AccountNameCollision(collision);
            Check(!collision.Handled, "direct admission also requires credential backup");
            bridge.settings.Policy.BackupUsers = true;
            collision = Collision("未知玩家"); bridge.AccountNameCollision(collision);
            Check(!collision.Handled, "unknown local identity cannot skip native collision policy");
            bridge.Managed = false; collision = Collision(); bridge.AccountNameCollision(collision);
            Check(!collision.Handled, "unmanaged servers retain native behavior");
            bridge.Managed = true; collision = Collision(); bridge.AccountNameCollision(collision);
            Check(collision.Handled && old.IsLoggedIn && !old.Kicked && old.Events.Count == 0, "pre-auth collision never saves or kicks the old login");
            bridge.settings.Policy.AllowDirect = false; bridge.connections.Add(next.Index);
            collision = Collision(); bridge.AccountNameCollision(collision);
            Check(collision.Handled, "signed proxy admission can finish a verified handoff without native IP-based eviction");

            var grant = new Grant(); bridge.authenticated.Add(old.Index, grant); bridge.pendingDirect.Add(old); bridge.challengedDirect.Add(old);
            old.SaveSucceeds = false;
            try { bridge.ReleaseLocalName(next, grant); throw new Exception("failed old SSC save was accepted"); } catch (InvalidOperationException) { }
            Check(old.IsLoggedIn && !old.Kicked && bridge.authenticated.ContainsKey(old.Index), "failed save preserves the old writer and rejects takeover");
            old.Events.Clear(); old.SaveSucceeds = true;
            bridge.ReleaseLocalName(next, grant);
            Check(old.Events.SequenceEqual(new[] { "save:logged-in", "kick:logged-out" }), "local SSC is saved before logout and kick");
            Check(!old.IsLoggedIn && old.Kicked && !bridge.authenticated.ContainsKey(old.Index), "old native and bridge writers are revoked");
            Check(!bridge.pendingDirect.Contains(old) && !bridge.challengedDirect.Contains(old), "late direct callbacks cannot complete a displaced login");
            Check(other.IsLoggedIn && !other.Kicked && other.Events.Count == 0, "unrelated account remains untouched");

            old.IsLoggedIn = true; old.Kicked = false; old.Events.Clear(); bridge.authenticated.Add(old.Index, grant);
            bridge.settings.Policy.ArchiveGroupId = "shared";
            bridge.ReleaseLocalName(next, grant);
            Check(old.Events.SequenceEqual(new[] { "kick:logged-out" }), "shared SSC is already centrally flushed and is never written locally on takeover");
            foreach (var pair in new[] { new[] { "QAQ", "qaq" }, new[] { "?", "？" }, new[] { "我是萌新³", "我是萌新3" } })
            {
                old = new TSPlayer { Index = 0, Name = pair[0], IsLoggedIn = true, Account = new() { ID = 30 } };
                next = new TSPlayer { Index = 1, Name = pair[1] };
                TShock.Players = [old, next];
                bridge.ReleaseLocalName(next, new Grant { Name = pair[1], LocalId = 31 });
                Check(old.IsLoggedIn && !old.Kicked && old.Events.Count == 0, "nearby original names cannot evict each other: " + pair[0]);
                bridge.ReleaseLocalName(next, new Grant { Name = pair[0], LocalId = 30 });
                Check(old.Kicked && !old.IsLoggedIn, "the exact original account still replaces its old session: " + pair[0]);
            }
        }
    }
}

namespace Terraria { public static class Main { public static bool ServerSideCharacter = true; } }
namespace TerrariaApi.Server { public sealed class NameCollisionEventArgs { public int Who; public string Name = ""; public bool Handled; } }
namespace TShockAPI
{
    public static class TShock { public static TSPlayer?[] Players = []; }
    public sealed class Account { public int ID; }
    public sealed class TSPlayer
    {
        public int Index;
        public string Name = "";
        public bool IsLoggedIn, Kicked, SaveSucceeds = true;
        public Account? Account;
        public bool ConnectionAlive => !Kicked;
        public readonly List<string> Events = [];
        public bool SaveServerCharacter() { Events.Add(IsLoggedIn ? "save:logged-in" : "save:logged-out"); return SaveSucceeds; }
        public bool Kick(string reason, bool force, bool silent) { Events.Add(IsLoggedIn ? "kick:logged-in" : "kick:logged-out"); Kicked = true; return true; }
    }
}
