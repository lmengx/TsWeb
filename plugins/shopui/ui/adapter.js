import { randomId } from '../../../client/core/ids.js';
const clone = value => JSON.parse(JSON.stringify(value));
export function fromGame(c, catalog) {
  const names = new Map(catalog.map(i => [i.itemId, i.name]));
  const shops = c.shops.map((s, index) => ({ key: s.key || `legacy-${index}`, name: s.name, ...(s.visibilityCondition ? { visibilityCondition: clone(s.visibilityCondition) } : {}), icon: c.statueControls.find(x => x.targetShopIndex === index)?.statueItemId || 463,
    items: s.items.map(i => ({ ...clone(i), key: randomId(), name: names.get(i.itemId) || `物品 ${i.itemId}` })) }));
  return { enabled: c.enabled, summonItemId: c.summonItemId, unlockCondition: clone(c.unlockCondition), shops,
    controls: c.statueControls.map(s => ({ key: randomId(), slot: s.slot, itemId: s.statueItemId, target: shops[s.targetShopIndex]?.key, name: s.name })) };
}
export function toGame(c) {
  const controls = c.controls.map(s => {
    const targetShopIndex = c.shops.findIndex(shop => shop.key === s.target);
    if (targetShopIndex < 0) throw new Error('分类控件指向已删除的商店，请重新选择目标');
    return { slot: s.slot, statueItemId: s.itemId, targetShopIndex, name: s.name };
  });
  return { enabled: c.enabled, summonItemId: c.summonItemId, unlockCondition: clone(c.unlockCondition),
    shops: c.shops.map(s => ({ key: s.key, name: s.name, ...(s.visibilityCondition ? { visibilityCondition: clone(s.visibilityCondition) } : {}), items: s.items.map(i => ({ slot: i.slot, itemId: i.itemId, price: i.price, stack: i.stack, condition: clone(i.condition) })) })), statueControls: controls };
}
