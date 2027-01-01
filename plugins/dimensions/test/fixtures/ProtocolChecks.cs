using System.Text.Json;
using TsWebDimensions;

var input = JsonDocument.Parse(File.ReadAllText(args[0])).RootElement;
var key = input.GetProperty("key").GetString()!;
var value = input.GetProperty("value").GetString()!;
var now = input.GetProperty("now").GetInt64();
var protocol = new BridgeProtocol();
var result = protocol.Accept(value, key, "hall", now);
if (result.Ip != "2001:db8::1" || result.Session != "session-123") throw new Exception("wrong identity");
void Reject(Action action) { try { action(); } catch { return; } throw new Exception("invalid signature accepted"); }
Reject(() => protocol.Accept(value, key, "hall", now)); // Replay
Reject(() => new BridgeProtocol().Accept(value, key, "other", now));
Reject(() => new BridgeProtocol().Accept(value, key, "hall", now + 30001));
Reject(() => new BridgeProtocol().Accept(value, key, "hall", now - 5001));
Reject(() => new BridgeProtocol().Accept(value + "0", key, "hall", now));
Reject(() => new BridgeProtocol().Accept(value, new string('c', 64), "hall", now));
Reject(() => new BridgeProtocol().Accept(new string('a', 4097), key, "hall", now));
var packet = BridgeProtocol.Packet(BridgeProtocol.Ack, result.Reply);
var hello = BridgeProtocol.Packet(BridgeProtocol.Hello, value);
// The actual hook points after the packet type but its length includes that type.
// A large shared read buffer or an adjacent packet must not enter this payload.
var readBuffer = new byte[hello.Length + 128];
hello.CopyTo(readBuffer, 0); readBuffer[hello.Length] = 0xEF;
if (BridgeProtocol.ReadHello(readBuffer, 3, hello.Length - 2) != value) throw new Exception("hook payload length includes MsgID");
if (BridgeProtocol.ReadHello(hello, 3, hello.Length - 2) != value) throw new Exception("exact-size hook buffer rejected");
Reject(() => BridgeProtocol.ReadHello(readBuffer, 3, hello.Length - 1)); // Real trailing junk remains invalid.
Reject(() => BridgeProtocol.ReadHello(readBuffer, 3, hello.Length - 3)); // Truncated string.
Reject(() => BridgeProtocol.ReadHello(readBuffer, -1, hello.Length - 2));
Reject(() => BridgeProtocol.ReadHello(readBuffer, int.MaxValue, int.MaxValue));
Reject(() => BridgeProtocol.ReadHello(readBuffer, 3, 2));
Reject(() => BridgeProtocol.ReadHello(packet, 3, packet.Length - 2)); // ACK is not HELLO.
using var reader = new BinaryReader(new MemoryStream(packet));
if (reader.ReadUInt16() != packet.Length || reader.ReadByte() != 67 || reader.ReadInt16() != 32701 || reader.ReadString() != result.Reply) throw new Exception("invalid packet encoding");
Console.WriteLine(JsonSerializer.Serialize(new { ack = result.Reply, fingerprint = BridgeProtocol.Hash(key), packet = Convert.ToBase64String(packet) }));
