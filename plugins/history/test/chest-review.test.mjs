import test from "node:test";
import assert from "node:assert/strict";
import { reviewGroups, pickKey, chestClues, investigateChest } from "../ui/chest-review.js";
const item = (stack) => ({ type: stack ? 2 : 0, stack, prefix: 0 });
function row(action = "存入") {
  return {
    id: "a".repeat(64),
    groupId: "a".repeat(64),
    domain: "chest",
    player: "Alice",
    day: "2026-10-19",
    time: 10,
    eventCount: 2,
    reversible: true,
    bounds: { x: 8, y: 8, width: 1, height: 1 },
    chest: [
      {
        x: 8,
        y: 8,
        capacity: 80,
        beforeCapacity: 80,
        afterCapacity: 80,
        beforeName: "材料",
        afterName: "材料",
        slots: [0, 79].map((slot) => ({
          slot,
          before: item(0),
          after: item(5),
          history: [
            {
              id: 12,
              time: 10,
              clock: "09:00:00",
              action,
              before: item(0),
              after: item(5),
            },
          ],
        })),
        timeline: [
          {
            id: 11,
            time: 9,
            action: "打开",
            slots: [],
            beforeCapacity: 80,
            afterCapacity: 80,
          },
          {
            id: 12,
            time: 10,
            action,
            slots: [0, 79],
            beforeCapacity: 80,
            afterCapacity: 80,
          },
        ],
      },
    ],
  };
}
test("live groups retain real item IDs, extended slots, time and exact per-slot pick scope", () => {
  const [g] = reviewGroups([row()], { 2: { chinese: "土块" } });
  assert.equal(g.capacity, 80);
  assert.equal(g.name, "材料");
  assert.equal(g.slots[0].before.id, 0);
  assert.equal(g.slots[1].after.id, 2);
  assert.equal(g.slots[1].after.name, "土块");
  assert.equal(g.operations.length, 3);
  assert.equal(g.operations.filter((r) => r.canSelect).length, 2);
  assert.deepEqual(
    g.operations.filter((r) => r.canSelect).map((r) => r.slot),
    [0, 79],
  );
  assert.notEqual(g.operations[1].key, g.operations[2].key);
  assert.equal(
    pickKey({ groupId: g.id, eventId: 12, slot: 0 }),
    `${g.id}:12:0`,
  );
});
test("structural changes select a single atomic edit shared across its affected slots", () => {
  const [g] = reviewGroups([row("扩容/缩容")]);
  const selectable = g.operations.filter((r) => r.canSelect);
  assert.equal(selectable.length, 1);
  assert.equal(selectable[0].slot, null);
  assert.deepEqual(selectable[0].slots, [0, 79]);
  assert.equal(g.slots[0].history[0].key, g.slots[1].history[0].key);
});
test("reports match exact coordinates and the direction of the requested item, including swaps", () => {
  const r = row();
  r.chest[0].slots[0].history = [
    {id:12, time:10, before:item(12), after:item(6)},
    {id:13, time:12, before:item(24), after:item(18)},
    {id:14, time:13, before:item(18), after:{type:19, stack:2}},
  ];
  const [g] = reviewGroups([r], {2:{chinese:"土块"},19:{chinese:"金锭"}});
  for (const query of ["8,8 土块", "X 8 Y 8 土块", "（8，8）土块 Alice", "8 8 2"]) {
    const hit = investigateChest(g, chestClues(query), -1);
    assert.deepEqual(hit.hits.map(h => [h.eventId,h.slot]), [[12,0],[13,0],[14,0]]);
    assert.deepEqual(hit.deltas.map(i => [i.id,i.delta]), [[2,-30]]);
  }
  assert.equal(investigateChest(g, chestClues("18,8 土块"), -1), null);
  assert.equal(investigateChest(g, chestClues("金锭"), -1), null);
  assert.equal(investigateChest(g, chestClues("金锭"), 1).deltas[0].delta, 2);
  const structure = reviewGroups([row("扩容/缩容")])[0];
  assert.deepEqual(investigateChest(structure, chestClues("2"), 1).hits.map(h => h.slot), [null]);
});
test("real preview conflicts mark only their corresponding chest and slot", () => {
  const [g] = reviewGroups(
    [row()],
    {},
    [],
    [
      {
        bounds: { x: 8, y: 8 },
        expected: [{ x: 8, y: 8, fields: { "slot:79": "a" } }],
        target: [{ x: 8, y: 8, fields: { "slot:79": "b" } }],
      },
    ],
  );
  assert.equal(g.slots[0].conflict, false);
  assert.equal(g.slots[1].conflict, true);
});
test("read-only access rows never become content rollback picks", () => {
  const r = row();
  r.reversible = false;
  const [g] = reviewGroups([r]);
  assert.equal(g.operations.filter((r) => r.canSelect).length, 0);
  assert.deepEqual(reviewGroups([{ domain: "map" }]), []);
});
