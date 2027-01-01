using System.Net;
using System.Net.Sockets;
using Terraria;
using Terraria.Net;
using Terraria.Net.Sockets;
using TShockAPI.Sockets;

namespace TrafficForward;

// Same OTAPI listener hook as plugin-son/PortRouter. Accepted game sockets retain
// their original TcpClient, endpoint and TShock's normal I/O implementation.
public sealed class RouterSocket(RouterEngine engine) : ISocket
{
    private readonly ISocket fallback = new LinuxTcpSocket();
    private readonly object gameGate = new();
    private TcpListener? listener;
    private CancellationTokenSource? stop;
    public bool StartListening(SocketConnectionAccepted callback)
    {
        var bind = IPAddress.Any;
        if (Terraria.Program.LaunchParameters.TryGetValue("-ip", out var address) && IPAddress.TryParse(address, out var parsed)) bind = parsed;
        try
        {
            listener = new TcpListener(bind, Netplay.ListenPort);
            if (bind.AddressFamily == AddressFamily.InterNetworkV6) listener.Server.DualMode = bind.Equals(IPAddress.IPv6Any);
            listener.Start(); stop = new(); engine.GamePort = Netplay.ListenPort; engine.Listening = true;
            _ = Accept(callback, stop.Token); return true;
        }
        catch (SocketException) { engine.Listening = false; listener?.Stop(); return false; }
    }
    private async Task Accept(SocketConnectionAccepted callback, CancellationToken token)
    {
        try
        {
            while (!token.IsCancellationRequested)
            {
                var client = await listener!.AcceptTcpClientAsync(token); client.NoDelay = true;
                _ = engine.RouteAsync(client, tcp => {
                    lock (gameGate)
                    {
                        if (token.IsCancellationRequested) { tcp.Dispose(); return; }
                        callback(new LinuxTcpSocket(tcp));
                    }
                });
            }
        }
        catch (Exception ex) when (ex is OperationCanceledException or ObjectDisposedException or SocketException) { }
        finally { listener?.Stop(); engine.Listening = false; Netplay.IsListening = false; }
    }
    public void StopListening() { stop?.Cancel(); listener?.Stop(); engine.Listening = false; }
    // The listener instance is not used for client I/O; these preserve ISocket's contract.
    public void Close() => fallback.Close();
    public bool IsConnected() => fallback.IsConnected();
    public void Connect(RemoteAddress address) => fallback.Connect(address);
    public bool IsDataAvailable() => fallback.IsDataAvailable();
    public RemoteAddress GetRemoteAddress() => fallback.GetRemoteAddress();
    public void AsyncSend(byte[] data, int offset, int size, SocketSendCallback callback, object? state) => fallback.AsyncSend(data, offset, size, callback, state);
    public void AsyncReceive(byte[] data, int offset, int size, SocketReceiveCallback callback, object? state) => fallback.AsyncReceive(data, offset, size, callback, state);
}
