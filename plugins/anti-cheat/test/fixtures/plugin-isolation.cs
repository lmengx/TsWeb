using TShockAPI;

internal static class Program
{
    private static void Check(bool condition, string message)
    {
        if (!condition) throw new Exception(message);
    }

    public static void Main(string[] args)
    {
        // 同 URL 甚至 Equals 相等，也不能把别的插件/实例的路由删除。
        var owner = new RouteOwner();
        var own = new Rests.RestCommand("/same");
        var foreign = new Rests.RestCommand("/same");
        owner.Register(own);
        TShock.RestApi.Register(foreign);
        owner.Unload();
        Check(TShock.RestApi.Commands.Count == 1 && ReferenceEquals(TShock.RestApi.Commands[0], foreign),
            "Unload must remove only the owned command object");

        var stale = new RouteOwner();
        var replaced = new Rests.RestCommand("/reloaded");
        stale.Register(replaced);
        TShock.RestApi.RemoveExact(replaced);
        var next = new RouteOwner();
        var current = new Rests.RestCommand("/reloaded");
        next.Register(current);
        stale.Unload();
        Check(TShock.RestApi.Commands.Any(command => ReferenceEquals(command, current)),
            "Unloading an old instance must not remove its replacement");
        next.Unload();
        next.Unload();
        Check(TShock.RestApi.Commands.Count == 1 && ReferenceEquals(TShock.RestApi.Commands[0], foreign),
            "Repeated cleanup must preserve unrelated commands");
        Console.WriteLine("isolation checks passed");
    }
}

namespace TShockAPI
{
    public static class TShock
    {
        public static string SavePath = "";
        public static Rests.Rest RestApi = new();
        public static FakeLog Log = new();
    }

    public class FakeLog
    {
        public void ConsoleInfo(string text) { }
        public void ConsoleError(string text) => throw new Exception(text);
    }
}

namespace Rests
{
    public class Rest
    {
        private readonly List<RestCommand> commands = new();
        public IReadOnlyList<RestCommand> Commands => commands;
        public void Register(RestCommand command) => commands.Add(command);
        public void RemoveExact(RestCommand command) => commands.RemoveAll(item => ReferenceEquals(item, command));
    }

    public class RestCommand(string uri)
    {
        public string UriTemplate => uri;
        public override bool Equals(object? other) => other is RestCommand command && command.UriTemplate == uri;
        public override int GetHashCode() => uri.GetHashCode();
    }
}
