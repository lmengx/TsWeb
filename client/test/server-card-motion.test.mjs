import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServerColourRegistry } from '../core/server-card-colours.js';
import { createStepFeedbackPicker, STEP_FEEDBACKS } from '../core/server-card-feedback.js';

function memoryStorage() {
  const values = new Map();
  return { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
}
const keyOf = style => JSON.stringify(style);

test('new colours avoid every occupied palette and survive refresh, reorder and browser reload', () => {
  const storage = memoryStorage(), registry = createServerColourRegistry(storage, () => .4);
  const servers = [{ id: 'alpha' }, { id: 'beta' }, { id: 'gamma' }];
  const original = registry.sync(servers);
  while (servers.length < 12) {
    const chosen = registry.choose(servers);
    assert.ok(![...registry.sync(servers).values()].some(style => keyOf(style) === keyOf(chosen)));
    const server = { id: `added-${servers.length}` };
    registry.reserve(server.id, chosen); servers.push(server);
    assert.deepEqual(registry.sync(servers).get(server.id), chosen);
  }
  const restored = createServerColourRegistry(storage);
  const reordered = restored.sync([...servers].reverse());
  assert.equal(new Set([...reordered.values()].map(keyOf)).size, 12);
  for (const [id, colour] of original) assert.deepEqual(reordered.get(id), colour);
  const next = registry.choose(servers); registry.reserve('thirteenth', next); servers.push({ id: 'thirteenth' });
  const after = registry.sync(servers);
  assert.equal(new Set([...after.values()].map(keyOf)).size, 12, 'exhausted palettes are reused without changing existing identities');
});

test('invalid or unavailable preference storage cannot block colour allocation', () => {
  for (const storage of [undefined, { getItem() { return '{broken'; }, setItem() { throw new Error('blocked'); } }]) {
    const registry = createServerColourRegistry(storage);
    assert.equal(registry.sync([{ id: '__proto__' }, { id: 'constructor' }]).size, 2);
    assert.equal(Object.keys(registry.choose([{ id: '__proto__' }])).length, 3);
  }
});

test('the fan reserves distinct unused previews without assigning them to existing servers', () => {
  const registry = createServerColourRegistry(memoryStorage(), () => .4);
  const servers = Array.from({ length: 8 }, (_, i) => ({ id: `world-${i}` }));
  const before = registry.sync(servers);
  const previews = registry.chooseMany(servers);
  assert.equal(new Set(previews.map(keyOf)).size, 4);
  for (const colour of previews)
    assert.ok(![...before.values()].some(occupied => keyOf(occupied) === keyOf(colour)));
  assert.deepEqual(registry.sync(servers), before);
  registry.reserve('new-world', previews[0]);
  assert.deepEqual(registry.sync([...servers, { id: 'new-world' }]).get('new-world'), previews[0]);
  const crowded = registry.chooseMany([...servers, { id: 'new-world' }]);
  assert.ok(![...registry.sync([...servers, { id: 'new-world' }]).values()].some(occupied => keyOf(occupied) === keyOf(crowded[0])));
});

test('random step feedback covers all types and never repeats across shuffle boundaries', () => {
  for (const random of [() => 0, () => .99999, Math.random]) {
    const pick = createStepFeedbackPicker(random), result = Array.from({ length: 120 }, pick);
    assert.ok(result.every((type, i) => !i || type !== result[i - 1]));
    for (let i = 0; i < result.length; i += STEP_FEEDBACKS.length)
      assert.deepEqual(new Set(result.slice(i, i + STEP_FEEDBACKS.length)), new Set(STEP_FEEDBACKS));
  }
});
