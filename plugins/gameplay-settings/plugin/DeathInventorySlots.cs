namespace TsWebGameplay;

internal static class DeathInventorySlots
{
    /// <summary>
    /// 从原版网络常量选取随身物品、垃圾桶及三套装备；不触碰个人储物及其预留槽。
    /// 1.4.5.8 的储物各预留 200 槽，SSC 内部索引与网络索引并不相同。
    /// </summary>
    public static IEnumerable<int> Enumerate(int bankStart, int trashSlot, int loadoutStart, int slotCount)
    {
        for (int slot = 0; slot < bankStart; slot++)
            yield return slot;
        yield return trashSlot;
        for (int slot = loadoutStart; slot < slotCount; slot++)
            yield return slot;
    }
}
