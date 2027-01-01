using System.Runtime.CompilerServices;
using Newtonsoft.Json.Linq;
using Rests;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.DB;
using TShockAPI.Hooks;
[assembly: InternalsVisibleTo("Dimensions.Core")]
namespace TsWebDimensions;

// These DTOs belong to the loader. Do not put a delegate, a Core type or a
// serializer contract into the handover image. Player references stay local.
internal sealed class BridgeBusy(string stage) : InvalidOperationException(stage);
internal record Login(JObject Grant, TSPlayer? Player, bool Ready, string Mode, string Proof);
internal record BridgeImage(
    string Settings, Dictionary<string, long> Nonces,
    Dictionary<int, (string Id, long Fence)> Sessions, int[] Connections, int[] Modern,
    Dictionary<string, Login> Tickets, Dictionary<int, Login> Players,
    TSPlayer[] Challenges, long NextSnapshot);

internal interface ICore : IDisposable
{
    void Bind(DimensionIdentities identities, BridgeImage? image);
    BridgeImage Capture();
    bool Managed { get; }
    int Unconfirmed { get; }
    bool Shared { get; }
    string Session(int slot);
    object Request(string path, RestRequestArgs args);
    void Tick(EventArgs args);
    void Join(JoinEventArgs args);
    void Leave(LeaveEventArgs args);
    void Data(GetDataEventArgs args);
    void Collision(NameCollisionEventArgs args);
    void Chat(ServerChatEventArgs args);
    void PreLogin(PlayerPreLoginEventArgs args);
    void Info(object? sender, GetDataHandlers.PlayerInfoEventArgs args);
    byte[]? Translate(byte[] data, int remote);
    PlayerData Read(Func<CharacterManager, TSPlayer, int, PlayerData> orig, CharacterManager manager, TSPlayer player, int id);
    bool Save(Func<CharacterManager, TSPlayer, bool, bool> orig, CharacterManager manager, TSPlayer player, bool command);
    bool SaveSpecific(Func<CharacterManager, TSPlayer, PlayerData, bool> orig, CharacterManager manager, TSPlayer player, PlayerData data);
}
