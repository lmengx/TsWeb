using System.Text.Json;
using Terraria;

internal static class Program
{
    private static void Main(string[] args) => TsWebShopUI.ShopUICore.RunMerchantChecks(args[0]);
}

namespace TsWebShopUI
{
    public static partial class ShopUICore
    {
        private const int TravelingMerchantType = 368;
        private static readonly Dictionary<int, int> _active = new();
        private static int count;
        private static void Check(bool ok, string message) { if (!ok) throw new Exception(message); }
        private static NPC Spawn(int who = 7, int slot = 12, byte generation = 1)
        {
            var npc = Main.npc[slot] = new() { whoAmI = slot, generation = generation, type = 368, active = true };
            npc.position = new(100, 200);
            _active[who] = slot;
            TrackMerchant(who, npc);
            return npc;
        }
        private static byte[] NpcPacket(int slot = 12, byte generation = 1)
        {
            var data = new byte[29]; data[0] = (byte)data.Length; data[2] = 23;
            data[3] = (byte)slot; data[4] = generation;
            return data;
        }
        private static byte[] TalkPacket(int index) => [6, 0, 40, 7, (byte)index, (byte)(index >> 8)];
        private static void Scenario(string name, Action action)
        {
            MerchantStates.Clear(); _active.Clear(); NetMessage.Sent.Clear();
            Main.npc = Enumerable.Range(0, Main.maxNPCs).Select(_ => new NPC()).ToArray();
            action(); count++; Console.WriteLine("PASS " + name);
        }
        internal static void RunMerchantChecks(string file)
        {
            Scenario("native packets isolate every slot/generation without mutating frames", () => {
                using var fixtures = JsonDocument.Parse(File.ReadAllText(file));
                foreach (var entry in fixtures.RootElement.EnumerateArray())
                {
                    int slot = entry.GetProperty("slot").GetInt32();
                    byte generation = entry.GetProperty("generation").GetByte();
                    Spawn(slot: slot, generation: generation);
                    byte[] wire = Convert.FromHexString(entry.GetProperty("wire").GetString()!), before = (byte[])wire.Clone();
                    Check(HideMerchantPacket(wire, 0, 9), $"leaked slot={slot} generation={generation}");
                    Check(!HideMerchantPacket(wire, 0, 7), "owner's NPC hidden");
                    Check(wire.SequenceEqual(before), "forwarded bytes modified");
                }
            });
            Scenario("old Int16 interpretation reproduces the reported leak", () => {
                Spawn(); var wire = NpcPacket();
                Check((wire[3] | (wire[4] << 8)) == 268, "native fixture did not expose defect");
                Check(HideMerchantPacket(wire, 0, 8), "nonzero generation still leaked");
            });
            Scenario("each owner sees only their merchant", () => {
                Spawn(); Spawn(9, 13, 128);
                Check(!HideMerchantPacket(NpcPacket(), 0, 7) && HideMerchantPacket(NpcPacket(), 0, 9), "first ownership wrong");
                Check(!HideMerchantPacket(NpcPacket(13, 128), 0, 9) && HideMerchantPacket(NpcPacket(13, 128), 0, 7), "second ownership wrong");
            });
            Scenario("ordinary NPCs and other generations remain visible", () => {
                Spawn();
                Check(!HideMerchantPacket(NpcPacket(13), 0, 9), "ordinary NPC hidden");
                Check(!HideMerchantPacket(NpcPacket(12, 2), 0, 9), "different generation hidden");
            });
            Scenario("dialogue ownership retains signed Int16 close semantics", () => {
                Spawn();
                Check(HideMerchantPacket(TalkPacket(12), 0, 9) && !HideMerchantPacket(TalkPacket(12), 0, 7), "dialogue leaked/owner hidden");
                Check(!HideMerchantPacket(TalkPacket(-1), 0, 9), "close dialogue hidden");
                Check(!HideMerchantPacket(TalkPacket(268), 0, 9), "TalkNPC decoded as slot/generation");
            });
            Scenario("nonzero buffer offsets and trailing buffer capacity", () => {
                Spawn(); var data = new byte[70]; var packet = NpcPacket(); packet.CopyTo(data, 5);
                Check(HideMerchantPacket(data, 5, 9), "offset frame leaked");
            });
            Scenario("malformed headers and truncated frames do not read outside bounds", () => {
                Spawn();
                foreach (var bytes in new byte[][] { [], [3], [3, 0], [2, 0, 23], [29, 0, 23, 12, 1], [4, 0, 23, 12], [5, 0, 40, 7, 12] })
                    Check(!HideMerchantPacket(bytes, 0, 9), "malformed frame intercepted");
                Check(!HideMerchantPacket(NpcPacket(), -1, 9) && !HideMerchantPacket(NpcPacket(), int.MaxValue, 9), "invalid offset accepted");
            });
            Scenario("slot reuse by another merchant is not hidden or frozen", () => {
                Spawn(); var replacement = Main.npc[12] = new() { whoAmI = 12, generation = 2, type = 368, active = true, aiStyle = 7 };
                replacement.position.X = 321; replacement.velocity.X = 2;
                for (int i = 0; i < 60; i++) UpdateMerchantSync();
                Check(!TryMerchant(7, 12, out _) && !HideMerchantPacket(NpcPacket(12, 2), 0, 9), "replacement owned by old player");
                Check(replacement.position.X == 321 && replacement.velocity.X == 2 && replacement.aiStyle == 7 && NetMessage.Sent.Count == 0, "replacement touched");
            });
            Scenario("instance identity protects against wrapped generations", () => {
                Spawn(); Main.npc[12] = new() { whoAmI = 12, generation = 1, type = 368, active = true };
                Check(!TryMerchant(7, 12, out _) && !HideMerchantPacket(NpcPacket(), 0, 9), "reused instance hidden");
            });
            Scenario("changed generation on the same instance is not owned", () => {
                var npc = Spawn(); npc.generation = 2;
                Check(!TryMerchant(7, 12, out _) && !HideMerchantPacket(NpcPacket(12, 2), 0, 9), "new generation remains owned");
            });
            Scenario("entity ownership rejects stale mappings and different references", () => {
                var npc = Spawn();
                Check(TryMerchant(npc, out _), "tracked entity not found");
                var replacement = Main.npc[12] = new() { whoAmI = 12, generation = 1, type = 368, active = true };
                Check(!TryMerchant(npc, out _) && !TryMerchant(replacement, out _), "replacement inherited ownership");
                _active.Remove(7);
                Check(!TryMerchant(npc, out _), "unregistered entity still owned");
            });
            Scenario("vanilla lifecycle hides only owned merchants and restores their state", () => {
                var npc = Spawn(); var second = Spawn(9, 13, 2);
                var real = Main.npc[14] = new() { whoAmI = 14, generation = 1, type = 368, active = true };
                WithHiddenMerchants(() => {
                    Check(!npc.active && !second.active && real.active, "wrong entities hidden");
                    Check(HideMerchantPacket(NpcPacket(), 0, 9), "temporarily hidden merchant leaked");
                    real.active = false;
                });
                Check(npc.active && second.active && !real.active, "real merchant revived or personal merchant lost");
            });
            Scenario("vanilla lifecycle restoration also runs when original logic throws", () => {
                var npc = Spawn();
                try { WithHiddenMerchants(() => throw new InvalidOperationException("original")); }
                catch (InvalidOperationException ex) when (ex.Message == "original") { }
                Check(npc.active, "exception left personal NPC inactive");
            });
            Scenario("vanilla lifecycle never revives a reused slot with wrapped generation", () => {
                var original = Spawn(); NPC replacement = null!;
                WithHiddenMerchants(() => {
                    replacement = Main.npc[12] = new() { whoAmI = 12, generation = 1, type = 368, active = false, aiStyle = 7 };
                });
                Check(!replacement.active && replacement.aiStyle == 7 && !original.active, "reused slot revived");
                Check(!TryMerchant(replacement, out _), "replacement treated as personal merchant");
            });
            Scenario("vanilla lifecycle ignores stale generations before and after original logic", () => {
                var npc = Spawn(); npc.generation = 2;
                WithHiddenMerchants(() => Check(npc.active, "stale merchant hidden"));
                Spawn(); npc = Main.npc[12];
                WithHiddenMerchants(() => { npc.generation = 2; });
                Check(!npc.active, "changed generation revived");
            });
            Scenario("stationary state is transmitted in AI and horizontal position is anchored", () => {
                var npc = Spawn(); npc.position = new(150, 220); npc.velocity = new(3, 4); npc.aiStyle = 7; npc.ai = [1, 2, 3, 4];
                UpdateMerchantSync();
                Check(npc.position.X == 100 && npc.velocity.X == 0 && npc.aiStyle == -1, "server still walks");
                Check(npc.position.Y == 220 && npc.velocity.Y == 4, "gravity/falling was disabled");
                Check(npc.ai[0] == 8 && npc.ai[1] == 3600 && npc.ai[2] == 0 && npc.ai[3] == 0 && npc.immortal, "client idle state absent");
            });
            Scenario("owner corrections are bounded and include stationary AI", () => {
                Spawn();
                for (int i = 0; i < 60; i++) UpdateMerchantSync();
                Check(NetMessage.Sent.Count == 4, "unexpected correction rate");
                Check(NetMessage.Sent.All(p => p.Type == 23 && p.Recipient == 7 && p.Index == 12 && p.Ai0 == 8 && p.Ai1 == 3600), "correction broadcast or moving AI");
            });
            Scenario("repeated correction re-arms timeout after client prediction", () => {
                var npc = Spawn();
                for (int i = 0; i < 1000; i++) { npc.ai[0] = 1; npc.ai[1] = 0; npc.position.X += 1; npc.velocity.X = 2; UpdateMerchantSync(); }
                Check(npc.position.X == 100 && npc.ai[0] == 8 && npc.ai[1] == 3600 && NetMessage.Sent.Count == 66, "idle state expired or traffic unbounded");
            });
            Scenario("pull-back can change the anchor without following the player", () => {
                var npc = Spawn(); npc.position.X = 450; MerchantStates[7].AnchorX = npc.position.X;
                npc.position.X = 999; UpdateMerchantSync();
                Check(npc.position.X == 450, "anchor not updated");
            });
            Scenario("inactive or unregistered merchants receive no corrections", () => {
                var npc = Spawn(); npc.active = false;
                for (int i = 0; i < 60; i++) UpdateMerchantSync();
                npc.active = true; _active.Remove(7);
                for (int i = 0; i < 60; i++) UpdateMerchantSync();
                Check(NetMessage.Sent.Count == 0, "removed merchant still synced");
            });
            Console.WriteLine($"shopui merchant sync checks passed: {count} scenarios");
        }
    }
}

namespace Microsoft.Xna.Framework
{
    public struct Vector2(float x, float y) { public float X = x, Y = y; }
}
namespace Terraria
{
    public sealed class NPC
    {
        public int whoAmI, type, aiStyle;
        public byte generation;
        public bool active, immortal;
        public Microsoft.Xna.Framework.Vector2 position, velocity;
        public float[] ai = new float[4];
    }
    public static class Main { public const int maxNPCs = 200; public static NPC[] npc = []; }
    public static class NetMessage
    {
        public readonly record struct SentPacket(int Type, int Recipient, int Index, float Ai0, float Ai1);
        public static readonly List<SentPacket> Sent = new();
        public static void SendData(int type, int recipient, int ignore, object? text, int index)
        { var npc = Main.npc[index]; Sent.Add(new(type, recipient, index, npc.ai[0], npc.ai[1])); }
    }
}
