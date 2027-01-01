using Microsoft.Data.Sqlite;
namespace Terraria { public class Main {} }
namespace TerrariaApi.Server {
 [AttributeUsage(AttributeTargets.Class)] public class ApiVersionAttribute(int major, int minor):Attribute {}
 public class TerrariaPlugin(Terraria.Main game):IDisposable {
  public virtual string Name=>"test"; public virtual string Author=>"test"; public virtual string Description=>"test";
  public virtual Version Version=>new(1,0); public virtual void Initialize() {} protected virtual void Dispose(bool disposing){} public void Dispose()=>Dispose(true);
 }
 public class Container { public TerrariaPlugin Plugin=null!; }
 public static class ServerApi { public static List<Container> Plugins=new(); }
}
namespace Rests {
 public class RestRequestArgs { public Dictionary<string,string> Parameters=new(); }
 public class RestObject:Dictionary<string,object> { public RestObject(string status="200"){this["status"]=status;} }
 public class RestCommand { public string UriTemplate=""; public Func<RestRequestArgs,object> Callback=null!; public string Permission=""; }
 public class SecureRestCommand:RestCommand { public SecureRestCommand(string uri,Func<RestRequestArgs,object> callback,string permission){UriTemplate=uri;Callback=callback;Permission=permission;} }
 public class Rest {
  private List<RestCommand> commands=new(); public IReadOnlyList<RestCommand> Commands=>commands; public int FailAt=-1;
  public void Register(RestCommand command){if(commands.Count==FailAt)throw new Exception("registration failure");commands.Add(command);}
 }
}
namespace TShockAPI.DB {
 public enum SqlType { Sqlite, Mysql }
 public class UserAccount { public int ID; public string Name=""; }
 public static class Extensions {
  public static SqlType GetSqlType(this SqliteConnection db)=>SqlType.Sqlite;
  public static int Query(this SqliteConnection db,string sql,params object?[] values){using var c=Command(db,sql,values);return c.ExecuteNonQuery();}
  public static Reader QueryReader(this SqliteConnection db,string sql,params object?[] values)=>new(Command(db,sql,values));
  static SqliteCommand Command(SqliteConnection db,string sql,object?[] values){if(db.State!=System.Data.ConnectionState.Open)db.Open();var c=db.CreateCommand();c.CommandText=sql;for(int i=0;i<values.Length;i++)c.Parameters.AddWithValue("@"+i,values[i]??DBNull.Value);return c;}
 }
 public sealed class Reader:IDisposable { SqliteCommand c; SqliteDataReader r; public Reader(SqliteCommand c){this.c=c;r=c.ExecuteReader();} public bool Read()=>r.Read();public T Get<T>(string name){var v=r[name];return v is DBNull ? default! : (T)Convert.ChangeType(v,typeof(T));}public void Dispose(){r.Dispose();c.Dispose();} }
}
namespace TShockAPI {
 public class Group { public string Name="default";public List<string> TotalPermissions=new(); }
 public class TSPlayer { public bool RealPlayer=true;public DB.UserAccount? Account;public Group Group=new(); }
 public class UserAccounts {
  public List<DB.UserAccount> Items=new();public List<DB.UserAccount> GetUserAccounts()=>Items;
  public DB.UserAccount? GetUserAccountByName(string name)=>Items.Find(a=>a.Name==name);
 }
 public class Log {public void ConsoleInfo(string s){}public void ConsoleError(string s){} }
 public static class TShock {public static SqliteConnection DB=null!;public static Rests.Rest RestApi=new();public static UserAccounts UserAccounts=new();public static Log Log=new();}
}
namespace TShockAPI.Hooks {
 public enum PermissionHookResult { Unhandled, Granted, Denied }
 public class PlayerPermissionEventArgs { public TShockAPI.TSPlayer Player=null!;public string Permission="";public PermissionHookResult Result; }
 public class PlayerPostLoginEventArgs { public TShockAPI.TSPlayer Player=null!; }
 public class ReloadEventArgs {}
 public static class PlayerHooks {
  public static event Action<PlayerPermissionEventArgs>? PlayerPermission;
  public static event Action<PlayerPostLoginEventArgs>? PlayerPostLogin;
  public static int PermissionCount=>PlayerPermission?.GetInvocationList().Length??0;
  public static int LoginCount=>PlayerPostLogin?.GetInvocationList().Length??0;
  public static PermissionHookResult Check(TShockAPI.TSPlayer player,string permission){var e=new PlayerPermissionEventArgs{Player=player,Permission=permission};PlayerPermission?.Invoke(e);return e.Result;}
  public static void Login(TShockAPI.TSPlayer player)=>PlayerPostLogin?.Invoke(new(){Player=player});
 }
 public static class GeneralHooks { public static event Action<ReloadEventArgs>? ReloadEvent;public static int Count=>ReloadEvent?.GetInvocationList().Length??0;public static void Reload()=>ReloadEvent?.Invoke(new()); }
}
