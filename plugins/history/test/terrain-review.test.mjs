import test from "node:test";
import assert from "node:assert/strict";
import {
  terrainGroups,
  terrainRecordGroups,
  chestsInBounds,
  terrainChange,
  terrainAction,
  terrainActivity,
  terrainAuxiliary,
  terrainFragile,
  filterTerrainGroup,
} from "../ui/terrain-review.js";

test("fragile filter uses cuttable flora, webs and pots, retaining solid replacements and important objects", () => {
  const state = (id) => [id, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const id of [3, 24, 28, 51, 52, 61, 71, 82, 184, 528, 637]) {
    assert.equal(
      terrainFragile({ beforeState: state(id), afterState: state(-1) }),
      true,
    );
    assert.equal(terrainFragile({ before: state(-1), after: state(id) }), true);
    assert.equal(terrainFragile({ before: state(id), after: state(0) }), false);
  }
  for (const id of [
    0, 2, 70, 5, 21, 231, 236, 444, 454, 484, 485, 654, 711, 9999,
  ])
    assert.equal(
      terrainFragile({ before: state(id), after: state(-1) }),
      false,
    );
  for (const field of [1, 4, 5, 6, 7, 8, 9, 10]) {
    const after = state(-1);
    after[field] = 1;
    assert.equal(terrainFragile({ before: state(51), after }), false);
  }
  assert.equal(terrainFragile({ before: null, after: state(51) }), false);
  assert.equal(terrainFragile({ before: state(-1), after: state(-1) }), false);
  assert.equal(terrainFragile({ before: state(-2), after: state(51) }), false);
});

test("fragile projection preserves session identity and evidence IDs while rebuilding bounds and counts", () => {
  const state = (id) => [id, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const row = (id, cells) => ({
    id,
    time: id * 1000,
    account: "1",
    player: "A",
    domain: "map",
    cells,
  });
  const c = (x, id) => ({
    x,
    y: 10,
    beforeState: state(id),
    afterState: state(-1),
  });
  const rows = [row(1, [c(10, 51)]), row(2, [c(11, 0), c(12, 71)])];
  const original = JSON.stringify(rows),
    group = terrainRecordGroups(rows)[0];
  const projected = filterTerrainGroup(group, (c) => !terrainFragile(c));
  assert.equal(projected.key, group.key);
  assert.deepEqual(
    projected.records.map((r) => r.id),
    [2],
  );
  assert.deepEqual(projected.bounds, { x: 11, y: 10, width: 1, height: 1 });
  assert.equal(terrainActivity(projected).cellCount, 1);
  assert.equal(projected.records[0].action, "破坏 1 格");
  assert.equal(projected.records[0].count, 1);
  assert.equal(JSON.stringify(rows), original);
  assert.equal(
    filterTerrainGroup(group, () => false),
    null,
  );
});

test("activity cards keep framing in evidence while highlighting real edits and restored outcomes", () => {
  const state = (id, fx = 0, wire = 0) => [
    id,
    0,
    fx,
    0,
    wire,
    0,
    0,
    0,
    0,
    0,
    0,
  ];
  const frame = {
    x: 10,
    y: 10,
    beforeState: state(0),
    afterState: state(0, 18),
  };
  assert.equal(terrainAuxiliary(frame), true);
  assert.equal(
    terrainAuxiliary({ ...frame, afterState: state(0, 18, 2) }),
    false,
  );
  const rows = [
    {
      id: 1,
      time: 1,
      account: 1,
      cells: [
        frame,
        { x: 11, y: 10, beforeState: state(0), afterState: state(-1) },
      ],
    },
  ];
  const [group] = terrainRecordGroups(rows);
  assert.equal(terrainActivity(group).title, "破坏 1 格");
  assert.equal(terrainActivity(group).auxiliaryCount, 1);
  assert.equal(group.records[0].cells.length, 2);
  const [framing] = terrainRecordGroups([{ ...rows[0], cells: [frame] }]);
  assert.equal(terrainActivity(framing).auxiliaryOnly, true);
  const [restored] = terrainRecordGroups([
    {
      id: 1,
      time: 1,
      account: 1,
      cells: [{ x: 1, y: 1, beforeState: state(-1), afterState: state(0) }],
    },
    {
      id: 2,
      time: 2,
      account: 1,
      cells: [{ x: 1, y: 1, beforeState: state(0), afterState: state(-1) }],
    },
  ]);
  assert.equal(terrainActivity(restored).title, "操作后恢复原状");
  assert.equal(terrainActivity(restored).auxiliaryOnly, false);
  assert.equal(terrainActivity(restored).cellCount, 1);
  assert.deepEqual(
    new Set(terrainActivity(restored).kinds),
    new Set(["placed", "removed"]),
  );
});

test("actions come from actual states: dirt zero is solid, -1 is air, legacy and missing data remain distinct", () => {
  const cell = (before, after) => ({ beforeState: before, afterState: after });
  assert.equal(terrainChange(cell([0], [-1])), "removed");
  assert.equal(terrainChange(cell([-1], [0])), "placed");
  assert.equal(terrainChange(cell([0], [1])), "replaced");
  assert.equal(terrainChange(cell([0, 0], [0, 2])), "adjusted");
  assert.equal(terrainChange(cell([-1], [-1])), "unchanged");
  assert.equal(terrainChange(cell([], [])), "unknown");
  assert.equal(terrainChange({ before: 0, after: -1 }), "removed");
  assert.equal(terrainChange({ before: -1, after: 0 }), "placed");
  assert.equal(
    terrainAction([cell([0], [-1]), cell([-1], [0])]),
    "放置 1 格 · 破坏 1 格",
  );
});

test("operation batches split long pauses, distant edits and long sessions within one actor/chunk", () => {
  const row = (id, time, x = 10) => ({
    id,
    time,
    account: 1,
    cells: [{ x, y: 10, beforeState: [0], afterState: [-1] }],
  });
  const groups = terrainRecordGroups([
    row(1, 0),
    row(2, 1000, 11),
    row(3, 2000, 100),
    row(4, 200001, 100),
    ...Array.from({ length: 8 }, (_, i) =>
      row(5 + i, 200002 + i * 100000, 100),
    ),
    row(20, 86400000),
  ]);
  assert.equal(groups.length, 5);
  const first = groups.find((g) => g.records.some((r) => r.id === 1));
  assert.deepEqual(
    first.records.map((r) => r.id),
    [2, 1],
  );
  assert.deepEqual(first.bounds, { x: 10, y: 10, width: 2, height: 1 });
  for (const group of groups) {
    assert.ok(group.last - group.first <= 600000);
    for (let i = 1; i < group.rows.length; i++)
      assert.ok(group.rows[i].time - group.rows[i - 1].time <= 120000);
  }
});

test("place then destroy has no net batch change but retains both actual operation records", () => {
  const rows = [
    {
      id: 1,
      time: 1,
      account: 1,
      cells: [{ x: 1, y: 1, beforeState: [-1], afterState: [0] }],
    },
    {
      id: 2,
      time: 2,
      account: 1,
      cells: [{ x: 1, y: 1, beforeState: [0], afterState: [-1] }],
    },
  ];
  const [group] = terrainRecordGroups(rows);
  assert.equal(terrainAction(group.cells), "无净变化");
  assert.deepEqual(
    group.records.map((r) => r.action),
    ["破坏 1 格", "放置 1 格"],
  );
});

test("record groups retain actual event identities and split record footprints by actor/chunk", () => {
  const rows = [
    {
      id: 19,
      time: 10,
      account: "6",
      player: "A",
      cells: [
        { x: 127, y: 9, beforeState: [0], afterState: [1] },
        { x: 128, y: 9, beforeState: [0], afterState: [1] },
      ],
    },
    {
      id: 20,
      time: 20,
      account: "6",
      player: "A",
      cells: [{ x: 129, y: 9, beforeState: [0], afterState: [1] }],
    },
    {
      id: 21,
      time: 20,
      account: "7",
      player: "B",
      cells: [{ x: 129, y: 9, beforeState: [0], afterState: [1] }],
    },
  ];
  const groups = terrainRecordGroups(rows);
  assert.equal(groups.length, 3);
  const right = groups.find((g) => g.account === "6" && g.cx === 1);
  assert.deepEqual(
    right.records.map((r) => r.id),
    [20, 19],
  );
  assert.deepEqual(right.records[1].bounds, {
    x: 128,
    y: 9,
    width: 1,
    height: 1,
  });
  assert.equal(right.records[1].count, 1);
  assert.equal(right.records[1].cells[0].x, 128);
  assert.equal(
    groups.find((g) => g.account === "6" && g.cx === 0).records[0].id,
    19,
  );
});

test("terrain groups split crossing events by chunk and preserve actor identity", () => {
  const cells = [
    { x: 127, y: 2, beforeState: [0], afterState: [1] },
    { x: 128, y: 2, beforeState: [0], afterState: [1] },
  ];
  const groups = terrainGroups([
    { id: 2, time: 2, account: 1, player: "A", cells },
    { id: 3, time: 3, account: 2, player: "B", cells },
    { id: 4, time: 4, account: 0, player: "System", source: "world", cells },
    { id: 5, time: 5, account: 0, player: "Unknown", source: "unknown", cells },
  ]);
  assert.equal(groups.length, 8);
  for (const g of groups) {
    assert.equal(g.cells.length, 1);
    assert.equal(g.rows.length, 1);
  }
});
test("comparison uses sequence order, earliest before and latest after with interruption warnings", () => {
  const row = (id, time, before, after) => ({
    id,
    time,
    account: 1,
    player: "A",
    cells: [{ x: 9, y: 9, beforeState: before, afterState: after }],
  });
  const [g] = terrainGroups([
    row(4, 4000, [9], [10]),
    row(1, 1000, [0], [1]),
    row(2, 2000, [1], [2]),
  ]);
  assert.deepEqual(g.cells[0].before, [0]);
  assert.deepEqual(g.cells[0].after, [10]);
  assert.deepEqual(g.cells[0].eventIds, [1, 2, 4]);
  assert.equal(g.interrupted, true);
  assert.equal(g.incomplete, false);
});
test("legacy records are explicitly incomplete rather than reconstructed from a current screenshot", () => {
  const [g] = terrainGroups([
    {
      id: 1,
      time: 0,
      account: 1,
      cells: [{ x: 0, y: 0, before: 1, after: -1 }],
    },
  ]);
  assert.equal(g.incomplete, true);
  assert.equal(g.cells[0].before, null);
});
test("chest selection uses the complete 2x2 footprint and retains distinct generations", () => {
  const rows = [
    { id: "old", x: 10, y: 10 },
    { id: "new", x: 10, y: 10 },
    { id: "other", x: 12, y: 10 },
  ];
  assert.deepEqual(
    chestsInBounds(rows, { x: 11, y: 11, width: 1, height: 1 }).map(
      (r) => r.id,
    ),
    ["old", "new"],
  );
});
