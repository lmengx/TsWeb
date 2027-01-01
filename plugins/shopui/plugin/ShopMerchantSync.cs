using Microsoft.Xna.Framework;
using Terraria;

namespace TsWebShopUI;

public static partial class ShopUICore
{
    // Town AI state 8 is stationary. Unlike aiStyle, ai[] is carried by SyncNPC.
    // Re-arm its timeout and periodically correct the owner's client, including at night.
    private const float MerchantIdleState = 8f;
    private const float MerchantIdleDuration = 3600f;
    private const int MerchantSyncInterval = 15;
    private sealed class MerchantState(NPC npc)
    {
        internal readonly NPC Npc = npc;
        internal readonly byte Generation = npc.generation;
        internal float AnchorX = npc.position.X;
        internal int SyncTicks;
    }
    private static readonly Dictionary<int, MerchantState> MerchantStates = new();

    private static void TrackMerchant(int who, NPC npc)
    {
        var state = new MerchantState(npc);
        MerchantStates[who] = state;
        HoldMerchant(state);
    }

    private static bool TryMerchant(int who, int index, out MerchantState state)
    {
        if (MerchantStates.TryGetValue(who, out state!) && index >= 0 && index < Main.maxNPCs
            && _active.TryGetValue(who, out var expected) && expected == index
            && ReferenceEquals(Main.npc[index], state.Npc) && state.Npc.generation == state.Generation
            && state.Npc.type == TravelingMerchantType) return true;
        state = null!;
        return false;
    }

    private static bool TryMerchant(NPC npc, out MerchantState state)
    {
        if (npc.type == TravelingMerchantType)
            foreach (int who in MerchantStates.Keys)
                if (TryMerchant(who, npc.whoAmI, out state) && ReferenceEquals(state.Npc, npc)) return true;
        state = null!;
        return false;
    }

    private static void WithHiddenMerchants(Action action)
    {
        var hidden = new List<(int Owner, int Index, MerchantState State)>();
        foreach (var (who, index) in _active)
        {
            if (!TryMerchant(who, index, out var state) || !state.Npc.active) continue;
            hidden.Add((who, index, state));
            state.Npc.active = false;
        }
        try { action(); }
        finally
        {
            // Vanilla spawning can reuse an inactive slot. Never revive its replacement.
            foreach (var (who, index, state) in hidden)
                if (TryMerchant(who, index, out var current) && ReferenceEquals(current, state)) state.Npc.active = true;
        }
    }

    private static void HoldMerchant(MerchantState state)
    {
        var npc = state.Npc;
        npc.aiStyle = -1;
        npc.position.X = state.AnchorX;
        // Keep normal gravity/collision so a merchant summoned in the air lands normally.
        npc.velocity.X = 0f;
        npc.immortal = true;
        npc.ai[0] = MerchantIdleState;
        npc.ai[1] = MerchantIdleDuration;
        npc.ai[2] = npc.ai[3] = 0f;
    }

    private static void UpdateMerchantSync()
    {
        foreach (var (who, state) in MerchantStates)
        {
            if (!TryMerchant(who, state.Npc.whoAmI, out _) || !state.Npc.active) continue;
            HoldMerchant(state);
            if (++state.SyncTicks < MerchantSyncInterval) continue;
            state.SyncTicks = 0;
            NetMessage.SendData(23, who, -1, null, state.Npc.whoAmI);
        }
    }

    private static bool HideMerchantPacket(byte[] data, int offset, int recipient)
    {
        if (offset < 0 || offset > data.Length - 3) return false;
        int length = data[offset] | (data[offset + 1] << 8);
        if (length < 3 || length > data.Length - offset) return false;
        int type = data[offset + 2];
        if (type == 23 && length >= 5)
        {
            // Terraria 1.4.5.8: byte slot + byte generation, NOT an Int16 slot.
            int index = data[offset + 3];
            byte generation = data[offset + 4];
            foreach (var (who, state) in MerchantStates)
                if (who != recipient && state.Npc.whoAmI == index && state.Generation == generation
                    && TryMerchant(who, index, out _)) return true;
        }
        else if (type == 40 && length >= 6)
        {
            // TalkNPC remains a signed Int16; -1 means the dialogue was closed.
            int index = (short)(data[offset + 4] | (data[offset + 5] << 8));
            foreach (var (who, state) in MerchantStates)
                if (who != recipient && state.Npc.whoAmI == index && TryMerchant(who, index, out _)) return true;
        }
        return false;
    }
}
