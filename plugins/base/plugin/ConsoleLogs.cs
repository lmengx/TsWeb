using System.IO;
using System.Text;
using Rests;

namespace TsWebBase;

/// <summary>Base-owned, bounded console capture. No listener, files or background threads.</summary>
internal sealed class ConsoleLogs : IDisposable
{
    private readonly object gate = new();
    private readonly Queue<LogLine> lines = new();
    private readonly string epoch = Guid.NewGuid().ToString("N");
    private long nextId;
    private bool active = true;
    private TextWriter? previousOut, previousError, installedOut, installedError;

    internal sealed record Segment(string t, string? c);
    internal sealed record LogLine(long id, long time, Segment[] segments);

    public void Start()
    {
        previousOut = Console.Out;
        previousError = Console.Error;
        Console.SetOut(new CaptureWriter(previousOut, this));
        installedOut = Console.Out; // Console.SetOut may add a synchronized wrapper.
        Console.SetError(new CaptureWriter(previousError, this));
        installedError = Console.Error;
    }

    private void Add(List<Segment> segments)
    {
        if (!active || segments.Count == 0) return;
        lines.Enqueue(new(++nextId, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), segments.ToArray()));
        while (lines.Count > 2000) lines.Dequeue();
    }

    public object Read(RestRequestArgs args) => Snapshot(args.Parameters["epoch"], args.Parameters["after"]);

    internal RestObject Snapshot(string? requestedEpoch, string? afterText)
    {
        if (!long.TryParse(afterText, out var after) || after < 0) after = 0;
        lock (gate)
        {
            var reset = requestedEpoch != epoch || after > nextId;
            var dropped = !reset && lines.Count > 0 && after < lines.Peek().id - 1;
            var page = reset ? lines.TakeLast(200).ToArray() : lines.Where(line => line.id > after).Take(500).ToArray();
            var cursor = page.Length > 0 ? page[^1].id : reset ? nextId : after;
            return new RestObject {
                { "epoch", epoch }, { "cursor", cursor }, { "logs", page },
                { "dropped", dropped }, { "hasMore", cursor < nextId }
            };
        }
    }

    public void Dispose()
    {
        lock (gate) { active = false; lines.Clear(); }
        // Never replace another plugin's subsequent writer. Old wrappers become pass-through.
        if (ReferenceEquals(Console.Out, installedOut) && previousOut != null) Console.SetOut(previousOut);
        if (ReferenceEquals(Console.Error, installedError) && previousError != null) Console.SetError(previousError);
    }

    private sealed class CaptureWriter(TextWriter original, ConsoleLogs owner) : TextWriter
    {
        private readonly List<Segment> segments = new();
        private int length;
        public override Encoding Encoding => original.Encoding;
        public override void Flush() => original.Flush();
        public override void Write(char value) => Write(value.ToString());
        public override void Write(char[] buffer, int index, int count) => Write(new string(buffer, index, count));
        public override void Write(string? value)
        {
            if (value == null) return;
            // Delegate first; an observer must not replace actual terminal output.
            original.Write(value);
            lock (owner.gate)
            {
                if (!owner.active) return;
                string? color = null;
                try { color = Console.ForegroundColor.ToString(); } catch { }
                foreach (var part in value.Split('\n').Select((text, index) => (text, index)))
                {
                    if (part.index > 0) { owner.Add(segments); segments.Clear(); length = 0; }
                    var text = part.text.Replace("\r", "");
                    // Bound partial lines too (progress writers may never send a newline).
                    while (text.Length > 0)
                    {
                        var take = Math.Min(8192 - length, text.Length);
                        var fragment = text[..take];
                        if (segments.Count > 0 && segments[^1].c == color)
                            segments[^1] = new(segments[^1].t + fragment, color);
                        else segments.Add(new(fragment, color));
                        length += take;
                        text = text[take..];
                        if (length == 8192) { owner.Add(segments); segments.Clear(); length = 0; }
                    }
                }
            }
        }
        public override void WriteLine(string? value) => Write((value ?? "") + NewLine);
        public override void WriteLine() => Write(NewLine);
    }
}
