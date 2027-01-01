// Test seam for the game hooks and REST envelope. Run the production queries on real SQLite.
using Microsoft.Data.Sqlite;

namespace Rests
{
    public class RestRequestArgs
    {
        public Dictionary<string,string> Parameters { get; } = new();
    }
    public class RestObject : Dictionary<string,object>
    {
        public RestObject(string status = "200") { }
    }
}

namespace TerrariaApi.Server
{
    public class TerrariaPlugin { }
    public static class ServerApi
    {
        public static class Hooks
        {
            public static class GameUpdate
            {
                private static event Action<EventArgs>? Update;
                public static void Register(TerrariaPlugin plugin, Action<EventArgs> fn) => Update += fn;
                public static void Deregister(TerrariaPlugin? plugin, Action<EventArgs> fn) => Update -= fn;
                public static void Tick(int count)
                {
                    for (var i = 0; i < count; i++) Update?.Invoke(EventArgs.Empty);
                }
            }
        }
    }
}

namespace TsWeb.Identity
{
    public static class DimensionAccountDirectory
    {
        public const string Users = "Users", Characters = "tsCharacter";
    }
}

namespace TShockAPI
{
    public record Player(string Name, bool IsLoggedIn, bool Active = true, bool FinishedHandshake = true);
    public static class TShock
    {
        public static SqliteConnection DB { get; } = new("Data Source=:memory:");
        public static Player[] Players = [];
        public static class Log
        {
            public static void ConsoleInfo(string message) { }
            public static bool ExpectWriteFailure;
            public static void ConsoleError(string message)
            {
                if (!ExpectWriteFailure || !message.Contains("blocked write")) throw new Exception(message);
                ExpectWriteFailure = false;
            }
        }
    }
}

namespace TShockAPI.DB
{
    public enum SqlType { Sqlite, Mysql }
    public static class Sql
    {
        public static SqlType GetSqlType(this SqliteConnection db) => SqlType.Sqlite;
        private static SqliteCommand Command(SqliteConnection db, string sql, object[] args)
        {
            var cmd = db.CreateCommand();
            cmd.CommandText = sql;
            for (int i = 0; i < args.Length; i++) cmd.Parameters.AddWithValue("@" + i, args[i]);
            return cmd;
        }
        public static void Query(this SqliteConnection db, string sql, params object[] args)
        {
            using var cmd = Command(db, sql, args);
            cmd.ExecuteNonQuery();
        }
        public static SqliteDataReader QueryReader(this SqliteConnection db, string sql, params object[] args)
            => Command(db, sql, args).ExecuteReader();
        public static T Get<T>(this SqliteDataReader reader, string column)
            => (T)Convert.ChangeType(reader[column], typeof(T));
    }
}

namespace Terraria
{
    public static class Main
    {
        public static bool gameMenu;
        public static object? ActiveWorldFileData;
        public static event Action? OnTickForThirdPartySoftwareOnly;
        public static void Idle() => OnTickForThirdPartySoftwareOnly?.Invoke();
        public static int Listeners => OnTickForThirdPartySoftwareOnly?.GetInvocationList().Length ?? 0;
    }
}
