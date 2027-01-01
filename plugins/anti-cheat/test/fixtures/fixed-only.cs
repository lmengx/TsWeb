// Isolated legacy-rule tests do not load the server database. Tier dispatch has its own integration fixture.
using TShockAPI;
namespace TShockData;
internal static class Penalties {
 public static object ConfigGate=new();
 public static void ReleaseHeld(TSPlayer player,int slot,RestrictedItem[] old)=>throw new InvalidOperationException();
 public const int Generation=0;
 public static bool Tier(string? m)=>m?.StartsWith("tier:")==true;
 public static bool Valid(string? m)=>!Tier(m);
 public static int Rank(string m,int time)=>m=="ban"?2:m=="kick"?1:0;
 public static bool Projectiles(TSPlayer p,int type,List<string> methods,int rank,bool damage=false){
    if(methods.Count>0)throw new InvalidOperationException();
    return false;
 }
 public static bool Items(TSPlayer? player,int id,List<CheatResult> results,bool global,bool scan,Action<List<CheatResult>>? action,string reason=""){
    if(results.Any(r=>Tier(r.Method)))throw new InvalidOperationException();
    if(global&&results.Count>0)action?.Invoke(results);
    return global&&results.Count>0;
 }
}
