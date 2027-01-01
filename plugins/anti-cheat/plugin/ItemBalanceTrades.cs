using Terraria;
using Terraria.GameContent;

namespace TShockData;

// An NPC conversation is not a receipt. Require a matching debit from accepted
// player slots in this conversation, still unspent after recipes and containers.
internal sealed class ItemBalanceTrades(Player player)
{
    private int quests = player.anglerQuestsFinished;
    private readonly Dictionary<BalanceItem, long> slots = new();
    private readonly Dictionary<BalanceItem, int> saleValues = new();
    internal string LastReview { get; private set; } = "";
    private NPC? vendor;
    private int vendorType;
    private int questFish;
    private bool mixed;
    private float priceFactor;
    private bool discount;

    internal bool CaptureConversation()
    {
        int index = player.talkNPC;
        if (index < 0 || index >= Main.npc.Length || Main.npc[index] is not { active: true } npc) return false;
        if (npc.type != 369 && !ItemBalanceShops.IsVendor(npc.type)) return false;
        var a = player.Center;
        var b = npc.Center;
        if (!(MathF.Abs(a.X - b.X) <= 192 && MathF.Abs(a.Y - b.Y) <= 160)) return false;
        if (vendor == null)
        {
            vendor = npc;
            vendorType = npc.type;
            discount = player.discountAvailable;
            if (npc.type == 369 && (uint)Main.anglerQuest < Main.anglerQuestItemNetIDs.Length)
                questFish = Main.anglerQuestItemNetIDs[Main.anglerQuest];
            // Use an independent helper: the shared shop and the player's actual
            // shopping settings must not be changed by an observation.
            if (npc.type != 369)
            {
                try { priceFactor = new ShopHelper().GetShoppingSettings(player, npc).PriceAdjustment; }
                catch { priceFactor = 0; } // no reliable quote, keep the anomaly
            }
        }
        if (vendor != npc || vendorType != npc.type) mixed = true;
        return !mixed;
    }

    internal void Observe(int type, int prefix, int amount, int? saleValue)
    {
        var key = ItemBalanceLedger.Normalize(type, prefix, amount, out long quantity);
        slots[key] = slots.GetValueOrDefault(key) + quantity;
        if (quantity < 0 && key.Type != 71 && saleValue is int value)
        {
            // The server-side stack already includes the prefix value multiplier.
            if (saleValues.TryGetValue(key, out int previous) && previous != value) value = 0;
            saleValues[key] = value;
        }
    }

    internal void Match(List<BalanceDifference> residual, Dictionary<BalanceItem, long> unused)
    {
        LastReview = "";
        int completed = player.anglerQuestsFinished - quests;
        quests = player.anglerQuestsFinished;
        try
        {
            if (vendor == null || mixed || vendor.type != vendorType || residual.Count == 0) return;
            bool Received(BalanceDifference r)
            {
                if (r.Quantity <= 0 || slots.GetValueOrDefault(r.Item) != r.Quantity) return false;
                // A fully paired server delivery in this window must not invalidate
                // independent NPC purchases. Never ignore outstanding delivery excess.
                long shop = 0, give = 0, quiver = 0;
                foreach (var (source, amount) in r.Sources)
                {
                    if (amount == 0 || source.StartsWith("背包/装备/银行槽 ", StringComparison.Ordinal)) continue;
                    if (source.StartsWith("ShopUI ", StringComparison.Ordinal)) shop += amount;
                    else if (source.StartsWith("挑战者 箭袋", StringComparison.Ordinal)) quiver += amount;
                    else if (source is "TShock /give 实际入包" or "TShock /give 发放抵消"
                        or "TShock /item 实际入包" or "TShock /item 发放抵消") give += amount;
                    else return false;
                }
                return shop == 0 && give == 0 && quiver == 0;
            }
            bool Paid(BalanceItem item, long n) => n > 0 && unused.GetValueOrDefault(item) == n
                && slots.GetValueOrDefault(item) == -n;
            var gains = residual.Where(Received).ToList();
            var coins = new BalanceItem(71, 0);
            if (vendor.type == 369)
            {
                var fish = new BalanceItem(questFish, 0);
                if (completed != 1 || questFish <= 0 || !Paid(fish, 1)) return;
                var main = gains.Where(r => MainReward(r.Item.Type, r.Quantity)).ToArray();
                if (main.Length != 1) return;
                unused.Remove(fish);
                residual.Remove(main[0]);
                RemoveOne(r => r.Item.Type is >= 2674 and <= 2676 && r.Quantity <= 7);
                RemoveOne(r => r.Item.Type is 2442 or 2443 or 2444 or 2445 or 2446 or 2447 or 2448 or 2449
                    or 2490 or 2495 or 2496 or 2497 or 5235 or 5252 or 5256 or 5259 or 5263 or 5264 or 5265 && r.Quantity == 1);
                RemoveOne(r => r.Item == coins && (r.Quantity <= 9900 && r.Quantity % 100 == 0
                    || r.Quantity <= 100000 && r.Quantity % 10000 == 0));
                return;
            }
            void RemoveOne(Func<BalanceDifference, bool> test)
            {
                var candidates = gains.Where(test).ToArray();
                if (candidates.Length == 1) residual.Remove(candidates[0]);
            }

            if (vendor.type == 207)
            {
                var plants = unused.Where(p => p.Key.Type is >= 3385 and <= 3388 && Paid(p.Key, p.Value)).ToArray();
                var dyes = gains.Where(r => IsDye(r.Item.Type) && r.Item.Prefix == 0 && r.Quantity % 6 == 0).ToArray();
                if (plants.Length > 0 && plants.Sum(p => p.Value) == dyes.Sum(r => r.Quantity / 6))
                {
                    foreach (var p in plants) unused.Remove(p.Key);
                    foreach (var dye in dyes) residual.Remove(dye);
                    return;
                }
            }
            if (vendor.type == 550)
            {
                var medals = new BalanceItem(3817, 0);
                var goods = gains.Where(r => ItemBalanceShops.MedalPrice(r.Item.Type) > 0).ToArray();
                if (Paid(medals, goods.Sum(r => ItemBalanceShops.MedalPrice(r.Item.Type) * r.Quantity)))
                {
                    unused.Remove(medals);
                    foreach (var good in goods) residual.Remove(good);
                }
            }
            if (!(priceFactor >= 0.75f && priceFactor <= 1.5f)) return;
            var purchases = gains.Where(r => r.Item.Prefix == 0 && r.Item.Type != 71
                && ItemBalanceShops.Sells(vendor.type, r.Item.Type)).ToArray();
            long cost = 0;
            foreach (var r in purchases)
            {
                // Chest.SetupShop uses a custom progress price for the Eternia Crystal.
                var item = new Item();
                item.netDefaults(r.Item.Type);
                int value = vendor.type == 550 && r.Item.Type == 3828
                    ? Main.hardMode && NPC.downedGolemBoss ? 40000 : Main.hardMode && NPC.downedMechBossAny ? 10000 : 2500
                    : item.GetStoreValue();
                int price = discount ? (int)(value * 0.8f) : value;
                long unit = (long)Math.Round(price * priceFactor);
                if (unit <= 0 || r.Quantity > (long.MaxValue - cost) / unit) return;
                cost += unit * r.Quantity;
            }
            // First try a pure purchase: other losses may just be concurrent use.
            if (Paid(coins, cost))
            {
                unused.Remove(coins);
                foreach (var purchase in purchases) residual.Remove(purchase);
                return;
            }

            // Player.SellItem rounds the adjusted value before dividing by five.
            // Reconcile all remaining sale stacks as one exact net transaction.
            // No subset search, tolerance or credit for losses used by crafting.
            var sold = unused.Where(p => p.Key.Type != 71 && Paid(p.Key, p.Value)
                && saleValues.GetValueOrDefault(p.Key) > 0).ToArray();
            long income = 0;
            foreach (var (item, count) in sold)
            {
                long unit = Math.Max(1L, (long)Math.Round(saleValues[item] / priceFactor) / 5);
                if (count > (long.MaxValue - income) / unit) return;
                income += count * unit;
            }
            long net = income - cost;
            var gain = gains.FirstOrDefault(r => r.Item == coins);
            bool balanced = net > 0 ? gain?.Quantity == net
                : net < 0 ? Paid(coins, -net)
                : slots.GetValueOrDefault(coins) == 0 && !unused.ContainsKey(coins)
                    && !residual.Any(r => r.Item == coins);
            if (income == 0 || !balanced)
            {
                if (cost > 0 || income > 0 || gain != null)
                    LastReview = $"；NPC {vendorType} 对话期估算（铜币当量，未核实）：购入 {cost}，售出 {income}，钱币净变 {slots.GetValueOrDefault(coins)}";
                return;
            }
            foreach (var sale in sold) unused.Remove(sale.Key);
            foreach (var purchase in purchases) residual.Remove(purchase);
            if (net > 0) residual.Remove(gain!);
            if (net < 0) unused.Remove(coins);
        }
        finally
        {
            vendor = null;
            priceFactor = 0;
            questFish = 0;
            mixed = false;
            slots.Clear();
            saleValues.Clear();
        }
    }

    private static bool MainReward(int type, long count) => type switch
    {
        2354 or 2355 or 2356 => count is >= 2 and <= 5,
        2428 or 2367 or 2368 or 2369 or 3031 or 2294 or 5303 or 5302 or 2422 or 2494 or 3032
            or 3183 or 2360 or 4067 or 2417 or 2498 or 2373 or 2374 or 2375 or 3120 or 3037 or 3096 or 5139 => count == 1,
        _ => false
    };

    private static bool IsDye(int type) => type switch
    {
        3560 or 3028 or 3041 or 3040 or 3025 or 3190 or 3027 or 3026 or 3554 or 3553 or 3555 or 2872 or 3534 or 2871 => true,
        3039 or 3038 or 3598 or 3597 or 3600 or 3042 or 3533 or 3561 => Main.hardMode,
        2883 or 2869 or 2873 or 2870 => Main.hardMode && NPC.downedMechBossAny,
        2878 or 2879 or 2884 or 2885 => Main.hardMode && NPC.downedPlantBoss,
        2864 or 3556 => Main.hardMode && NPC.downedMartians,
        3024 => Main.hardMode && NPC.downedMoonlord,
        _ => false
    };
}
