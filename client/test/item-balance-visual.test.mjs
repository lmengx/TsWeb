import test from 'node:test';
import assert from 'node:assert/strict';
import { parseItemBalance, coinDisplay } from '../../plugins/anti-cheat/ui/utils/itemBalance.js';

test('balance parser preserves signs, bank slots, recipe offsets and copper units', () => {
  const data = parseItemBalance({ detail: '说明；物品：铜币；ID：71；前缀：0；净变化：+100（铜币当量）；来源：背包/装备/银行槽 0：-200；背包/装备/银行槽 99：+400；完整配方核对抵消：-100；结算：结束。' });
  assert.equal(data.value, 100);
  assert.equal(data.itemId, 71);
  assert.equal(data.unit, '铜币当量');
  assert.equal(data.slots[0].value, -200);
  assert.equal(data.slots[0].column, 1);
  assert.equal(data.slots[0].row, 1);
  assert.equal(data.otherSources.length, 2);
  assert.equal(data.otherSources[0].slot, 99);
  assert.equal(data.otherSources[1].value, -100);
  assert.equal(data.sources.reduce((n, s) => n + s.value, 0), data.value);
});

test('balance parser leaves unrecognized historical details available without inventing positions or amounts', () => {
  const data = parseItemBalance({ detail: '旧日志：物品变化待核查' });
  assert.equal(data.value, null);
  assert.equal(data.sources.length, 0);
  assert.ok(data.slots.every(s => s === null));
  const invalid = parseItemBalance({ detail: '净变化：+999999999999999999999；来源：背包/装备/银行槽 -1：+4；未知来源：+8；结算：结束' });
  assert.equal(invalid.value, null);
  assert.ok(invalid.slots.every(s => s === null));
  assert.equal(invalid.otherSources.length, 2);
});

test('coin displays preserve copper totals, denominations, signs and unmarked historical logs', () => {
  const data = parseItemBalance({ itemId: 71, detail: '净变化：+11000000；来源：背包/装备/银行槽 53：-20000；背包/装备/银行槽 99：+11020000；结算：结束' });
  assert.equal(data.value, 11000000);
  assert.equal(data.amount, '+11 铂金币');
  assert.deepEqual(data.sources.map(s => s.amount), ['−2 金币', '+11 铂金币 2 金币']);
  assert.equal(coinDisplay(71, 0).text, '0 铜币');
  assert.equal(coinDisplay(71, 99).text, '+99 铜币');
  assert.equal(coinDisplay(71, 100).text, '+1 银币');
  assert.equal(coinDisplay(71, 10000).text, '+1 金币');
  assert.equal(coinDisplay(71, -123456789).text, '−123 铂金币 45 金币 67 银币 89 铜币');
  assert.equal(coinDisplay(71, 10000000000).text, '+10000 铂金币');
  assert.equal(coinDisplay(72, 103).text, '+1 金币 3 银币');
  assert.equal(coinDisplay(74, Number.MAX_SAFE_INTEGER).text, '+9007199254740991 铂金币');
  assert.equal(coinDisplay(71, null), null);
  assert.equal(coinDisplay(9, 10000), null);
});
