namespace TsWeb.FakeDeath;

internal enum Decision { Wait, Discard, Check, Timeout, AckOnly, Recovered }

// Event correlation describes the incident. Recovery also works without a packet history.
internal sealed class Episode(long deathAt, bool sawDeath = true)
{
    long? divergentSince, sent, acknowledged;
    (float x, float y)? last;
    long lastAt;
    long? differentAt;
    bool moved;
    public bool Requested => sent.HasValue;
    public bool Suspect { get; private set; }
    public string Source { get; private set; } = "状态巡检";
    public int Frames { get; private set; }
    public string? LastNotice { get; set; }
    public long RecheckAt { get; set; }

    public void Recall(long now, int frames)
    {
        if (Requested || frames <= 0) return;
        Source = !sawDeath ? "回城（缺死亡事件）" : now - deathAt > 5000 ? "延迟回城" : "死亡与回城";
        Frames = frames;
        Suspect = true;
    }

    public void ObserveSplit(int frames)
    {
        if (!Suspect) Frames = frames;
        Suspect = true;
    }

    public void Request(long now) => sent = now;
    public void Acknowledge(long now)
    {
        if (sent is long start && now - start < 8000) acknowledged ??= now;
    }

    void ForgetMovement()
    {
        last = null;
        differentAt = null;
    }

    public void Movement(float x, float y, bool rejected, bool divergent, bool accepted, long now)
    {
        if (acknowledged.HasValue && accepted) moved = true;
        if (!Suspect || Requested || !rejected || !divergent) return;
        // Sliding window: retain the previous distinct position, not the first one in a batch.
        if (last != null && last.Value != (x,y)) differentAt = lastAt;
        last = (x,y);
        lastAt = now;
    }

    public Decision Poll(long now, bool divergent, bool healthy)
    {
        if (acknowledged is long ack)
        {
            if (healthy && moved) return Decision.Recovered;
            if (now - ack >= 8000) return healthy ? Decision.AckOnly : Decision.Timeout;
            return Decision.Wait;
        }
        if (sent is long request) return now - request >= 8000 ? Decision.Timeout : Decision.Wait;
        if (healthy || (!Suspect && now - deathAt > 5000)) return Decision.Discard;
        if (!divergent)
        {
            divergentSince = null;
            ForgetMovement();
            return now - deathAt > 120000 ? Decision.Discard : Decision.Wait;
        }
        divergentSince ??= now;
        return differentAt is long previous && now - previous <= 5000 &&
            now - divergentSince >= 3000 && now >= RecheckAt ? Decision.Check : Decision.Wait;
    }
}
