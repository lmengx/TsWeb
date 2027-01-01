import test from "node:test";
import assert from "node:assert/strict";
import { moveItem, setItem } from "../ui/slots.js";

const first = { id: 3, stack: 5, prefix: 0, slot: 1 };
const last = { id: 3, stack: 10, prefix: 0, slot: 39 };
const source = [first, last];

test("moving and swapping identical items keeps their own stack and leaves holes", () => {
  const next = moveItem(source, 1, 39);
  assert.deepEqual(next, [
    { ...last, slot: 1 },
    { ...first, slot: 39 },
  ]);
  assert.deepEqual(moveItem(next, 39, 18), [
    { ...last, slot: 1 },
    { ...first, slot: 18 },
  ]);
  assert.deepEqual(moveItem(source, 18, 39), source);
  assert.deepEqual(
    source.map((i) => i.slot),
    [1, 39],
  );
});
test("adding, replacing and clearing one slot never shifts other stacks", () => {
  assert.deepEqual(setItem(source, 39, 3), source);
  const next = setItem(source, 20, 9);
  assert.deepEqual(next, [
    first,
    { id: 9, stack: 1, prefix: 0, slot: 20 },
    last,
  ]);
  assert.deepEqual(setItem(next, 20), source);
  assert.deepEqual(setItem(source, 1, 6), [
    { id: 6, stack: 1, prefix: 0, slot: 1 },
    last,
  ]);
  assert.deepEqual(setItem(source, 1), [last]);
});
