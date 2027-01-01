using Terraria;

namespace TsWeb.GameInfo;

public enum WorldComparison { NotReady, FirstSeen, Unchanged, Changed }
public sealed record WorldSnapshot(bool Ready, string? WorldId, string WorldName);

/// <summary>Pure comparison; each consumer commits its own durable checkpoint.</summary>
public static class WorldIdentity
{
    public static WorldSnapshot ReadReadySnapshot() => new(!Main.gameMenu,
        Main.gameMenu ? null : Main.worldID.ToString(System.Globalization.CultureInfo.InvariantCulture), Main.worldName ?? "");

    public static WorldComparison Compare(string? previousWorldId, WorldSnapshot current)
    {
        if (!current.Ready || string.IsNullOrEmpty(current.WorldId)) return WorldComparison.NotReady;
        if (string.IsNullOrEmpty(previousWorldId)) return WorldComparison.FirstSeen;
        return previousWorldId == current.WorldId ? WorldComparison.Unchanged : WorldComparison.Changed;
    }
}
