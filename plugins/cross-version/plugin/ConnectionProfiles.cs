namespace Compat146;

internal sealed class ConnectionProfiles
{
    internal sealed record Profile(object Socket, bool Compatible);
    private readonly Profile?[] _players = new Profile?[255];

    internal void Set(int player, object socket, bool compatible)
    {
        if ((uint)player >= _players.Length) throw new ArgumentOutOfRangeException(nameof(player));
        Volatile.Write(ref _players[player], new Profile(socket, compatible));
    }

    internal bool IsCompatible(int player, object? socket) => (uint)player < _players.Length &&
        Volatile.Read(ref _players[player]) is { Compatible: true } profile && ReferenceEquals(profile.Socket, socket);

    internal void Clear(int player)
    {
        if ((uint)player < _players.Length) Volatile.Write(ref _players[player], null);
    }

    internal void ClearAll() => Array.Clear(_players);
}
