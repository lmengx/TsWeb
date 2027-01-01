import test from "node:test";
import assert from "node:assert/strict";
import { matchingItems } from "../ui/items.js";
const wood = { id: 9, chinese: "木材", english: "Wood", internal: "Wood" };
const sword = {
  id: 24,
  chinese: "木剑",
  english: "Wooden Sword",
  internal: "WoodenSword",
};
const items = [wood, sword];

test("item picker supports browsing, localized names, English words, and exact IDs", () => {
  assert.deepEqual(matchingItems(items, " "), items);
  assert.deepEqual(matchingItems(items, "木"), items);
  for (const term of ["#24", "24", "Sword WooD", "woodenSword", "木剑"])
    assert.deepEqual(matchingItems(items, term), [sword]);
  assert.deepEqual(matchingItems(items, "4"), []);
  assert.deepEqual(matchingItems([wood], "24"), []);
});
test("numeric fallback while the dictionary is unavailable is bounded", () => {
  assert.deepEqual(matchingItems([], "#9", true), [{ id: 9 }]);
  for (const term of ["0", "1.5", "-1", "32768", "3e2"])
    assert.deepEqual(matchingItems([], term, true), []);
});
