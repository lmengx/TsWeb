import test from "node:test";
import assert from "node:assert/strict";
import { editStatistics } from "../ui/edit-statistics.js";
import { worldEdit } from "../ui/terrain-review.js";

test("edit charts count repeated edits while excluding unchanged cells and frame updates", () => {
  const state = (tile, frame = 0) => [tile, 0, frame, 0, 0, 0, 0, 0, 0, 0, 0];
  const cell = (before, after) => ({
    x: 10,
    y: 20,
    beforeState: before,
    afterState: after,
  });
  const stats = editStatistics([
    {
      id: 1,
      account: "guest:a",
      player: "A",
      time: 1000,
      cells: [
        cell(state(-1), state(0)),
        cell(state(0), state(0)),
        cell(state(0), state(0, 18)),
      ],
    },
    {
      id: 2,
      account: "guest:a",
      player: "A",
      time: 61000,
      cells: [cell(state(0), state(-1))],
    },
    {
      id: 3,
      account: "guest:b",
      player: "B",
      time: 3600000,
      cells: [cell(state(0), state(1))],
    },
  ]);
  assert.equal(stats.total, 3);
  assert.equal(stats.unique, 1);
  assert.equal(stats.records, 3);
  assert.deepEqual(
    stats.players.map((p) => p.total),
    [2, 1],
  );
  assert.deepEqual(stats.counts, {
    placed: 1,
    removed: 1,
    replaced: 1,
    adjusted: 0,
    unknown: 0,
  });
  assert.equal(
    stats.buckets.reduce((n, b) => n + b.total, 0),
    stats.total,
  );
  assert.ok(stats.buckets.some((b) => b.total === 0));
  for (const b of stats.buckets)
    assert.equal(
      b.players.reduce((n, p) => n + p.count, 0),
      b.total,
    );
  assert.equal(editStatistics([]).total, 0);
});

test("world filtering keeps guests and uses source as authority", () => {
  assert.equal(worldEdit({ source: "world", player: "世界变化" }), true);
  assert.equal(
    worldEdit({ source: "player", account: "guest:a", player: "Guest" }),
    false,
  );
  assert.equal(
    worldEdit({ source: "player", account: "", player: "世界变化" }),
    false,
  );
  assert.equal(worldEdit({ player: "世界变化", account: "" }), true);
});
