using Microsoft.Data.Sqlite;
using TsWeb.Identity;

public class RestRequestArgs : Dictionary<string, string> { }
public class RestObject : Dictionary<string, object?>
{
    public RestObject(string status = "200") { this["status"] = status; }
}
public static partial class QqEndpoints
{
    static string Param(RestRequestArgs args, string name) => args.GetValueOrDefault(name, "");
    static string FormatLocalTime(string value) => value;
}
public record Account(int ID, string Name);
public static class UserAccountHelper
{
    public static Account? FindUserAccountByName(string name) => name == "Hero" ? new(7, name) : null;
}
public static class TShock { public static Database DB = new(); }
public sealed class Database
{
    readonly SqliteConnection connection = new("Data Source=:memory:");
    public Database() { connection.Open(); }
    public void Run(string sql) { using var cmd = connection.CreateCommand(); cmd.CommandText = sql; cmd.ExecuteNonQuery(); }
    public Reader QueryReader(string sql, params object[] parameters)
    {
        var cmd = connection.CreateCommand(); cmd.CommandText = sql;
        for (var i = 0; i < parameters.Length; i++) cmd.Parameters.AddWithValue("@" + i, parameters[i]);
        return new(cmd, cmd.ExecuteReader());
    }
}
public sealed class Reader(SqliteCommand command, SqliteDataReader reader) : IDisposable
{
    public bool Read() => reader.Read();
    public T Get<T>(string name) => (T)Convert.ChangeType(reader[name], typeof(T));
    public void Dispose() { reader.Dispose(); command.Dispose(); }
}
public static class Checks
{
    static RestObject Read(string name = "Hero") => (RestObject)QqEndpoints.PlayerData(new() { ["name"] = name });
    static void Assert(bool value) { if (!value) throw new Exception("profile SQL assertion failed"); }
    public static void Main()
    {
        var db = TShock.DB;
        db.Run("CREATE TABLE Users(ID INTEGER,Username TEXT,Usergroup TEXT,Registered TEXT); INSERT INTO Users VALUES(7,'Hero','local','2020-01-01'); CREATE TABLE tsCharacter(Account INTEGER,deathsPVE INTEGER,questsCompleted INTEGER); INSERT INTO tsCharacter VALUES(7,12,8); CREATE TABLE DimensionIdentities(ID INTEGER,Username TEXT,Usergroup TEXT,Registered TEXT); INSERT INTO DimensionIdentities VALUES(7,'Hero','vip','2019-01-01'); CREATE TABLE DimensionCharacterStats(Account INTEGER,deathsPVE INTEGER,questsCompleted INTEGER); INSERT INTO DimensionCharacterStats VALUES(7,0,19)");
        var legacy = Read(); Assert((string)legacy["status"]! == "200" && (string)legacy["group"]! == "local" && (int)legacy["deaths"]! == 12);
        Assert((bool)Read("Missing")["found"]! == false);
        var shared = false;
        using (DimensionAccountDirectory.Publish(field => field == "managed" ? "1" : field == "shared" ? shared ? "1" : "0" : field == "users" ? "DimensionIdentities" : ""))
        {
            db.Run("DELETE FROM Users");
            var local = Read(); Assert((string)local["group"]! == "vip" && (string)local["registered"]! == "2019-01-01" && (int)local["deaths"]! == 12 && (int)local["fishing_quests"]! == 8);
            shared = true;
            var center = Read(); Assert((int)center["deaths"]! == 0 && (int)center["fishing_quests"]! == 19);
            db.Run("DELETE FROM DimensionCharacterStats");
            var unknown = Read(); Assert((bool)unknown["found"]! && unknown["deaths"] == null && unknown["fishing_quests"] == null);
        }
        db.Run("INSERT INTO Users VALUES(7,'Hero','local','2020-01-01')");
        Assert((int)Read()["deaths"]! == 12 && (string)Read()["group"]! == "local");
        Console.WriteLine("profile SQL checks passed: 6");
    }
}
