using System.Text.RegularExpressions;
namespace TShockAPI;
public partial class TSPlayer
{
    public int TileX = 20, TileY = 8;
    public HashSet<string> Permissions = new();
    public List<string> Messages = new();
    public bool HasPermission(string p) => Permissions.Contains("*") || Permissions.Contains(p);
    public void SendErrorMessage(string text) => Messages.Add("ERROR " + text);
    public void SendInfoMessage(string text) => Messages.Add(text);
    public void SendSuccessMessage(string text) => Messages.Add(text);
    public void SendTileSquareCentered(int x, int y, int size) { }
}
public delegate void CommandDelegate(CommandArgs args);
public class CommandArgs(TSPlayer player, params string[] args)
{
    public TSPlayer Player = player;
    public List<string> Parameters = args.ToList();
}
public class Command(List<string> permissions, CommandDelegate handler, params string[] names)
{
    public List<string> Names = names.ToList();
    public List<string> Permissions = permissions;
    public CommandDelegate CommandDelegate = handler;
    public string HelpText = "";
    public bool CanRun(TSPlayer p) => Permissions.Any(p.HasPermission);
}
public static class Commands { public static List<Command> ChatCommands = new(); }
public static class GetDataHandlers
{
    public class TileEditEventArgs(TSPlayer player, int x, int y) : EventArgs { public TSPlayer Player = player; public int X = x, Y = y; public bool Handled; }
    public class HandlerList<T> where T : EventArgs
    {
        public event EventHandler<T>? Event;
        public void Register(EventHandler<T> handler) => Event += handler;
        public void UnRegister(EventHandler<T> handler) => Event -= handler;
        public void Invoke(T args) => Event?.Invoke(null, args);
    }
    public static HandlerList<TileEditEventArgs> TileEdit = new();
}
public static partial class TShock
{
    public static Utilities Utils = new();
    public static Accounts UserAccounts = new();
    public class Accounts { public Account? GetUserAccountByName(string name) => name == "Alice" ? new(1, "Alice") : name == "Bob" ? new(2, "Bob") : null; }
    public class Utilities
    {
        public bool TryParseTime(string text, out int seconds)
        {
            seconds = 0; var m = Regex.Match(text, "^([0-9]+)([smhd])$");
            if (!m.Success || !int.TryParse(m.Groups[1].Value, out var n)) return false;
            try { seconds = checked(n * (m.Groups[2].Value switch { "m" => 60, "h" => 3600, "d" => 86400, _ => 1 })); return true; } catch { return false; }
        }
    }
}
