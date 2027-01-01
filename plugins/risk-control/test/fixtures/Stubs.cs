using System.Collections.Specialized;
using System.Data;
namespace Rests {
  public class RestObject : Dictionary<string, object> { public RestObject(string status = "200") { this["status"] = status; } }
  public class Request { public string Method = "POST"; }
  public class RestRequestArgs { public NameValueCollection Parameters = new(); public Request Request = new(); }
  public class RestCommand(string uri, Func<RestRequestArgs, object> action) { public string UriTemplate = uri; public Func<RestRequestArgs, object> Callback = action; }
  public class SecureRestCommand(string uri, Func<RestRequestArgs, object> action, string permission) : RestCommand(uri, action) { public string Permission = permission; }
  public class Rest { private readonly List<RestCommand> commands = []; public void Register(RestCommand c) => commands.Add(c); public RestCommand Find(string suffix) => commands.Single(c => c.UriTemplate.EndsWith(suffix)); public int Count => commands.Count; }
}
namespace Terraria { public class Main { public static event Action? OnTickForThirdPartySoftwareOnly; public static void Tick() => OnTickForThirdPartySoftwareOnly?.Invoke(); } }
namespace TerrariaApi.Server {
  [AttributeUsage(AttributeTargets.Class)] public class ApiVersionAttribute(int a, int b) : Attribute;
  public class TerrariaPlugin(Terraria.Main game) : IDisposable { public virtual string Name => ""; public virtual string Author => ""; public virtual string Description => ""; public virtual Version Version => new(); public virtual void Initialize() {} protected virtual void Dispose(bool disposing) {} public void Dispose() => Dispose(true); }
  public class Container(TerrariaPlugin p) { public TerrariaPlugin Plugin = p; }
  public class Hook<T> { public readonly List<Action<T>> Items = []; public void Register(TerrariaPlugin p, Action<T> a, int priority = 0) => Items.Add(a); public void Deregister(TerrariaPlugin p, Action<T> a) => Items.Remove(a); public void Invoke(T a) { foreach(var f in Items.ToArray()) f(a); } }
  public class Hooks {
    public Hook<EventArgs> GameUpdate = new(); public Hook<JoinEventArgs> ServerJoin = new(); public Hook<LeaveEventArgs> ServerLeave = new(); public Hook<ServerChatEventArgs> ServerChat = new();
  }
  public static class ServerApi { public static Hooks Hooks = new(); public static List<Container> Plugins = []; }
  public class JoinEventArgs { public bool Handled; public int Who; }
  public class LeaveEventArgs { public int Who; }
  public class ServerChatEventArgs { public bool Handled; public int Who; public string Text = ""; }
}
namespace TShockAPI {
  public static class TShock { public static string SavePath = ""; public static TSPlayer[] Players = new TSPlayer[16]; public static Rests.Rest RestApi = new(); public static Logger Log = new(); public static FakeDatabase DB = new(); public static ConfigObj Config = new(); }
  public class Logger { public void ConsoleInfo(string s) {} public void ConsoleError(string s) {} }
  public class ConfigObj { public SettingsObj Settings = new(); } public class SettingsObj { public string CommandSpecifier = "/"; public string CommandSilentSpecifier = "."; }
  public class Account { public string Name = "Alice"; public string Registered = DateTime.UtcNow.AddMinutes(-10).ToString("O"); }
  public class Group { public string Name = "default"; }
  public class TSPlayer { public int Index; public bool Active = true, ConnectionAlive = true, IsLoggedIn = true; public string IP = "127.0.0.1", Name = "Alice"; public Account? Account = new(); public Group Group = new(); public int Kicks; public bool KickSucceeds = true; public bool Kick(string reason, bool force) { if (KickSucceeds) { Kicks++; Active = false; } return KickSucceeds; } }
  public class FakeDatabase { public bool Fail; public long Minutes = 5; public string LastName = ""; }
}
namespace TShockAPI.DB {
  public class FakeReader(long minutes) : IDisposable { public bool Read() => true; public T Get<T>(string field) => (T)Convert.ChangeType(minutes, typeof(T)); public void Dispose() {} }
  public static class Queries { public static FakeReader QueryReader(this TShockAPI.FakeDatabase db, string sql, string name) { db.LastName = name; if (db.Fail) throw new Exception("missing table"); return new(db.Minutes); } }
}
namespace TShockAPI.Hooks {
  public class PlayerPostLoginEventArgs { public TShockAPI.TSPlayer Player = null!; }
  public static class PlayerHooks { public static event Action<PlayerPostLoginEventArgs>? PlayerPostLogin; public static void Login(TShockAPI.TSPlayer p) => PlayerPostLogin?.Invoke(new() { Player = p }); }
}
namespace TsWebQqBind {
  public class FakeQqPlugin(Terraria.Main game) : TerrariaApi.Server.TerrariaPlugin(game) { public override string Name => "QqBind"; }
  public static class QqSnapshot { public static HashSet<string> Bound = []; public static bool IsBound(string name) => Bound.Contains(name); }
}
