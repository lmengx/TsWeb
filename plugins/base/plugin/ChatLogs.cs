using Rests;
using TShockAPI;
using TShockAPI.Hooks;

namespace TsWebBase;

// TShock dispatches PlayerChat after command, permission and mute checks.
// Never derive this feed from stdout, which also contains private server data.
internal sealed class ChatLogs
{
    private readonly Queue<(PlayerChatEventArgs args, string name, long time)> pending = new();
    private readonly Queue<Message> messages = new();
    private readonly string epoch = Guid.NewGuid().ToString("N");
    private long lastId;
    internal sealed record Message(long id, long time, string text);

    public void Capture(PlayerChatEventArgs args)
    {
        if (args.Handled) return;
        lock (pending)
        {
            if (pending.Count >= 500) pending.Dequeue();
            pending.Enqueue((args, args.Player.Name, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()));
        }
    }

    // Read final Handled and formatted text on the game thread, after later
    // chat subscribers have had a chance to cancel or moderate the message.
    public void Flush()
    {
        lock (pending)
        {
            while (pending.TryDequeue(out var entry))
            {
                var text = entry.args.TShockFormattedText;
                if (entry.args.Handled || string.IsNullOrWhiteSpace(text)) continue;
                if (TShock.Config.Settings.EnableChatAboveHeads) text = $"<{entry.name}> {text}";
                if (text.Length > 4096) text = text[..4096];
                messages.Enqueue(new(++lastId, entry.time, text));
                if (messages.Count > 500) messages.Dequeue();
            }
        }
    }

    public object Read(RestRequestArgs args)
    {
        long.TryParse(args.Parameters["after"], out var after);
        lock (pending)
        {
            var reset = args.Parameters["epoch"] != epoch || after < 0 || after > lastId;
            var page = reset ? messages.TakeLast(200) : messages.Where(m => m.id > after);
            return new RestObject {
                { "epoch", epoch }, { "cursor", lastId }, { "messages", page.ToArray() }
            };
        }
    }
}
