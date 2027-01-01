namespace TsWebEmoteCommand;

/// <summary>保留旧版冷却语义：未匹配的表情也消耗本玩家的共享冷却。</summary>
public sealed class EmoteRunner<T>(Func<EmoteConfig> config, Action<T, string, bool> execute,
    Action<Exception> onError, Func<long>? clock = null)
{
    private readonly Dictionary<int, long> last = new();
    private readonly object gate = new();
    public void Forget(int slot) { lock (gate) last.Remove(slot); }
    public void Clear() { lock (gate) last.Clear(); }
    public void Trigger(int slot, T player, string playerName, int emojiId)
    {
        var snapshot = config();
        if (snapshot.CooldownMs > 0)
        {
            var now = clock?.Invoke() ?? Environment.TickCount64;
            lock (gate)
            {
                if (last.TryGetValue(slot, out var previous) && now - previous < snapshot.CooldownMs) return;
                last[slot] = now;
            }
        }
        foreach (var rule in snapshot.Emotes)
        {
            if (!rule.Enabled || rule.EmojiId != emojiId) continue;
            foreach (var text in rule.Commands)
            {
                var cmd = text.Replace("{player}", playerName, StringComparison.Ordinal).Trim();
                if (cmd.Length == 0) continue;
                if (cmd[0] is not ('/' or '.')) cmd = "/" + cmd;
                try { execute(player, cmd, rule.IgnorePermission); }
                catch (Exception ex) { onError(ex); } // 一条失败仍继续后续指令，与旧版一致。
            }
        }
    }
}
