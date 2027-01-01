using TsWebBase;
using System.Collections.Generic;

class Program
{
    static void Check(bool value, string message) { if (!value) throw new Exception(message); }
    static ConsoleLogs.LogLine[] Lines(Rests.RestObject result) => (ConsoleLogs.LogLine[])result["logs"];
    static void Main()
    {
        var originalOut = Console.Out; var originalError = Console.Error;
        using var terminal = new StringWriter();
        Console.SetOut(terminal); Console.SetError(terminal);
        var before = Console.Out; var beforeError = Console.Error;
        var logs = new ConsoleLogs(); logs.Start();
        Console.Write("split "); Console.WriteLine("中文"); Console.Error.WriteLine("error");
        var chat = new ChatLogs();
        var request = new Rests.RestRequestArgs();
        Rests.RestObject ReadChat() => (Rests.RestObject)chat.Read(request);
        ChatLogs.Message[] Messages() => (ChatLogs.Message[])ReadChat()["messages"];
        var blocked = new TShockAPI.Hooks.PlayerChatEventArgs { TShockFormattedText = "private" };
        var allowed = new TShockAPI.Hooks.PlayerChatEventArgs { TShockFormattedText = "before moderation" };
        chat.Capture(blocked); chat.Capture(allowed);
        blocked.Handled = true;
        allowed.TShockFormattedText = "<A> 你好";
        Check(Messages().Length == 0, "no stdout or unconfirmed player text in chat");
        chat.Flush();
        Check(Messages().Single().text == "<A> 你好", "chat respects cancellation and final formatted text");
        request.Parameters["epoch"] = (string)ReadChat()["epoch"];
        request.Parameters["after"] = "1";
        Check(Messages().Length == 0, "chat cursor does not repeat messages");
        for (var i = 0; i < 520; i++) { chat.Capture(allowed); chat.Flush(); }
        Check(Messages().Length == 500, "chat has independent bounded history");
        request.Parameters["epoch"] = "old";
        Check(Messages().Length == 200, "chat restarts with limited replay");
        var first = logs.Snapshot(null, null); var epoch = (string)first["epoch"];
        Check(Lines(first).Length == 2, "stdout and stderr");
        Check(string.Join("", Lines(first)[0].segments.Select(s => s.t)) == "split 中文", "partial writes");
        Check(terminal.ToString().Contains("error"), "terminal passthrough");
        var cursor = (long)first["cursor"];
        Check(Lines(logs.Snapshot(epoch, cursor.ToString())).Length == 0, "no duplicate lines");
        for (var i = 0; i < 2600; i++) Console.WriteLine("line " + i);
        var overflow = logs.Snapshot(epoch, cursor.ToString());
        Check((bool)overflow["dropped"] && Lines(overflow).Length == 500 && (bool)overflow["hasMore"], "bounded buffer and paged catch-up");
        Check(Lines(logs.Snapshot(null, null)).Length == 200, "initial replay bounded");
        Check(Lines(logs.Snapshot("old", "99999")).Length == 200, "restart epoch resets cursor");
        Console.Write(new string('x', 20000)); Console.WriteLine();
        var recent = Lines(logs.Snapshot(null, null));
        Check(recent.TakeLast(3).All(l => l.segments.Sum(s => s.t.Length) <= 8192), "partial line length bounded");
        logs.Dispose();
        Check(ReferenceEquals(before, Console.Out) && ReferenceEquals(beforeError, Console.Error), "restore writers");
        var next = new ConsoleLogs(); next.Start();
        var installed = Console.Out;
        var wrapper = new ForwardWriter(installed); Console.SetOut(wrapper); var other = Console.Out;
        next.Dispose(); Check(ReferenceEquals(Console.Out, other), "do not detach later writer");
        Console.WriteLine("still writes"); Check(terminal.ToString().Contains("still writes"), "disposed wrapper passthrough");
        Console.SetOut(originalOut); Console.SetError(originalError);
        Console.WriteLine("ConsoleLogs checks passed");
    }
    sealed class ForwardWriter(TextWriter inner) : TextWriter {
        public override System.Text.Encoding Encoding => inner.Encoding;
        public override void Write(string? value) => inner.Write(value);
    }
}
namespace Rests {
    public class RestObject : Dictionary<string, object> { }
    public class RestRequestArgs { public System.Collections.Specialized.NameValueCollection Parameters { get; } = new(); }
}
namespace TShockAPI {
    public static class TShock {
        public static class Config {
            public static class Settings { public static bool EnableChatAboveHeads { get; set; } }
        }
    }
}
namespace TShockAPI.Hooks {
    public class PlayerChatEventArgs {
        public bool Handled { get; set; }
        public string TShockFormattedText { get; set; } = "";
        public Player Player { get; } = new();
    }
    public class Player { public string Name => "A"; }
}
