namespace TsWebShopUI;

public static partial class ShopUICore
{
    /// <summary>按配置构建商品列表：过滤未解锁（条件求值）与无效格（slot 越界/控件格），价格/数量钳制合法范围</summary>
    private static List<(int slot, int itemId, int stack, int price)> BuildGoods(int shopIndex)
    {
        var list = new List<(int, int, int, int)>();
        var config = ShopUIConfigManager.Current;
        if (!config.IsVisible(shopIndex)) return list;
        var controlSlots = new HashSet<int>();
        foreach (var sc in config.statueControls)
            if (sc.slot >= 0 && sc.slot < 40) controlSlots.Add(sc.slot);

        foreach (var it in config.shops[shopIndex].items)
        {
            if (!ShopUIConfigManager.EvalCondition(it.condition)) continue; // 未解锁 → 不上架
            if (it.slot < 0 || it.slot >= 40 || controlSlots.Contains(it.slot)) continue; // 无效格 → 不上架
            long price = Math.Max(0, Math.Min(int.MaxValue, it.price));
            int stack = Math.Max(1, it.stack);
            list.Add((it.slot, it.itemId, stack, (int)price));
        }
        return list;
    }

    /// <summary>当前商店随进度变化，分类仅在预留格内补位。</summary>
    private static void ApplyShop(int who)
    {
        var config = ShopUIConfigManager.Current;
        int shopIndex = config.ResolveShop(_currentShop.GetValueOrDefault(who));
        if (shopIndex < 0)
        {
            RemoveMerchant(who, closeChat: true);
            return;
        }
        _currentShop[who] = shopIndex;
        var goods = BuildGoods(shopIndex);
        var controlSlots = new HashSet<int>();
        foreach (var (slot, itemId) in config.VisibleControls())
        {
            controlSlots.Add(slot);
            SyncShopSlot(who, (byte)slot, (short)itemId, 1, 0, 0, true);
        }

        // 商品按各自 slot 放置（支持中间留空格，不强制紧凑排序）；非法/重复 slot 已在 BuildGoods 过滤
        var placed = new HashSet<int>();
        foreach (var (slot, itemId, stack, price) in goods)
        {
            if (controlSlots.Contains(slot) || !placed.Add(slot)) continue;
            SyncShopSlot(who, (byte)slot, (short)itemId, (short)stack, 0, price, false);
        }

        // 其余格子置空
        for (int slot = 0; slot < 40; slot++)
        {
            if (controlSlots.Contains(slot) || placed.Contains(slot)) continue;
            SyncShopSlot(who, (byte)slot, 0, 0, 0, 0, false);
        }
    }
}
