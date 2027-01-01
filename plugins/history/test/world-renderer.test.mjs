import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeChunk,
  readChunk,
  historicalCell,
  chestTint,
  chestPulse,
  wallFrame,
} from "../ui/world-renderer.js";
import {
  detailView,
  clusterActivities,
  visibleView,
  tileAt,
  worldAt,
  zoom,
  resizeView,
} from "../ui/geometry.js";

test("wheel zoom preserves the fractional cursor anchor through letterboxing and scale limits", () => {
  const world = { width: 8400, height: 2400 };
  for (const viewport of [
    { width: 1000, height: 600 },
    { width: 390, height: 800 },
  ]) {
    const rect = { left: 20, top: 30, ...viewport };
    let view = { x: 4000, y: 600, width: 70, height: 20 };
    const screen = {
      x: rect.left + viewport.width * 0.71,
      y: rect.top + viewport.height * 0.23,
    };
    const anchor = worldAt(screen.x, screen.y, rect, view);
    for (let i = 0; i < 20; i++) {
      const next = zoom(view, 0.8, anchor, world);
      const actual = worldAt(screen.x, screen.y, rect, next);
      assert.ok(Math.abs(actual.x - anchor.x) < 1e-9);
      assert.ok(Math.abs(actual.y - anchor.y) < 1e-9);
      assert.ok(Math.abs(next.width / next.height - 3.5) < 1e-9);
      assert.ok(next.width >= 8 && next.height >= 8);
      view = next;
    }
    const resized = resizeView(
      view,
      viewport,
      { width: 1200, height: 700 },
      world,
    );
    assert.ok(
      Math.abs(resized.x + resized.width / 2 - view.x - view.width / 2) < 1e-9,
    );
    assert.ok(
      Math.abs(resized.y + resized.height / 2 - view.y - view.height / 2) <
        1e-9,
    );
    assert.ok(
      Math.abs(
        Math.min(1200 / resized.width, 700 / resized.height) -
          Math.min(viewport.width / view.width, viewport.height / view.height),
      ) < 1e-9,
    );
  }
});

test("wall frames follow client large patterns, connect unlike walls and respect unknown or invisible neighbors", () => {
  const wall = { loaded: true, id: -1, wall: 1, d: 0 };
  const none = { ...wall, wall: 0 };
  const connected = () => wall;
  // Phlebas selects its fourth variant here; Lazure selects its second.
  assert.deepEqual(wallFrame(4, 4, connected, { largeFrameType: 1 }), [
    7 * 36,
    5 * 36,
  ]);
  assert.deepEqual(wallFrame(5, 6, connected, { largeFrameType: 2 }), [
    2 * 36,
    36,
  ]);
  for (let mask = 0; mask < 16; mask++) {
    const offsets = new Map([
      ["3,2", 1],
      ["2,3", 2],
      ["4,3", 4],
      ["3,4", 8],
    ]);
    const read = (x, y) =>
      mask & offsets.get(`${x},${y}`) ? { ...wall, wall: x + y } : none;
    assert.deepEqual(wallFrame(3, 3, read), wallFrame(3, 3, read));
    const uv = wallFrame(3, 3, read);
    assert.ok(uv[0] >= 0 && uv[0] < 468 && uv[1] >= 0 && uv[1] < 180);
  }
  assert.deepEqual(
    wallFrame(3, 3, () => ({ ...wall, loaded: false })),
    wallFrame(3, 3, () => none),
  );
  assert.deepEqual(
    wallFrame(3, 3, () => ({ ...wall, d: 4 })),
    wallFrame(3, 3, () => none),
  );
  assert.deepEqual(
    wallFrame(3, 3, () => ({ ...none, id: 54 })),
    wallFrame(3, 3, connected),
  );
});

test("detailed world bounds fill tall and wide SVG viewports without changing tile coordinates", () => {
  const view = { x: 4000, y: 500, width: 70, height: 20 };
  const world = { width: 8400, height: 2400 };
  for (const viewport of [
    { width: 1000, height: 600 },
    { width: 1600, height: 300 },
    { width: 390, height: 800 },
    { width: 988, height: 400 },
  ]) {
    const expanded = visibleView(view, viewport);
    const scale = Math.min(
      viewport.width / view.width,
      viewport.height / view.height,
    );
    assert.ok(Math.abs(expanded.width * scale - viewport.width) < 1e-8);
    assert.ok(Math.abs(expanded.height * scale - viewport.height) < 1e-8);
    assert.equal(expanded.x + expanded.width / 2, view.x + view.width / 2);
    assert.equal(expanded.y + expanded.height / 2, view.y + view.height / 2);
    const rect = { left: 30, top: 40, ...viewport };
    for (const [x, y] of [
      [1, 1],
      [viewport.width / 2, viewport.height / 2],
      [viewport.width - 1, viewport.height - 1],
    ])
      assert.deepEqual(
        tileAt(30 + x, 40 + y, rect, view, world),
        tileAt(30 + x, 40 + y, rect, expanded, world),
      );
  }
  const edge = visibleView(
    { x: 0, y: 0, width: 70, height: 20 },
    { width: 1000, height: 600 },
  );
  assert.ok(
    edge.y < 0,
    "world edges must not shift or stretch the visible camera",
  );
  assert.deepEqual(visibleView(view, { width: 0, height: 0 }), view);
});

test("activities in SVG letterbox space remain visible and selectable", () => {
  const activities = [
    { key: "top", number: 1, x: 4030, y: 493 },
    { key: "bottom", number: 2, x: 4030, y: 527 },
  ];
  assert.equal(
    clusterActivities(
      activities,
      { x: 4000, y: 500, width: 70, height: 20 },
      { width: 1000, height: 600 },
    ).length,
    2,
  );
});

test("numbered activities cluster screen collisions across boundaries, separate with zoom, and keep identities under filters", () => {
  const activities = [
    { key: "a", number: 1, x: 100, y: 100 },
    { key: "b", number: 3, x: 143, y: 100 },
    { key: "c", number: 8, x: 186, y: 100 },
    { key: "d", number: 9, x: 900, y: 100 },
    { key: "outside", number: 10, x: 1500, y: 100 },
  ];
  const world = { x: 0, y: 0, width: 1000, height: 300 },
    viewport = { width: 1000, height: 300 };
  const clusters = clusterActivities(activities, world, viewport);
  assert.deepEqual(
    clusters.map((p) => p.items.map((a) => a.number)),
    [[1, 3, 8], [9]],
  );
  assert.equal(clusters[0].x, 143);
  assert.deepEqual(
    clusterActivities(
      activities,
      { x: 90, y: 80, width: 110, height: 40 },
      viewport,
    ).map((p) => p.items.map((a) => a.number)),
    [[1], [3], [8]],
  );
  assert.deepEqual(
    clusterActivities([activities[1], activities[3]], world, viewport).map(
      (p) => p.items.map((a) => a.number),
    ),
    [[3], [9]],
  );
  assert.deepEqual(
    clusterActivities(activities, world, { width: 0, height: 0 }),
    [],
  );
  assert.deepEqual(
    activities.map((a) => a.number),
    [1, 3, 8, 9, 10],
  );
});

test("chest highlight has a smooth repeatable pulse and a stable reduced-motion state", () => {
  assert.equal(chestPulse(0).alpha, 0.25);
  assert.equal(chestPulse(900).alpha, 0.9);
  assert.deepEqual(chestPulse(1800), chestPulse(0));
  assert.deepEqual(chestPulse(-900), chestPulse(900));
  assert.ok(chestPulse(700).sweep < chestPulse(900).sweep);
  assert.deepEqual(chestPulse(0, true), { alpha: 0.8, sweep: null });
  assert.deepEqual(chestPulse(900, true), chestPulse(0, true));
  for (let t = 0; t <= 1800; t += 10) {
    assert.ok(chestPulse(t).alpha >= 0.25 && chestPulse(t).alpha <= 0.9);
    if (t)
      assert.ok(
        Math.abs(chestPulse(t).alpha - chestPulse(t - 10).alpha) < 0.012,
      );
  }
});

test("chest tint follows all four sprite quadrants and rejects neighbors, air and unknown cells", () => {
  const mark = { x: 4188, y: 511, color: "#ffd353" };
  for (const id of [21, 467])
    for (let dy = 0; dy < 2; dy++)
      for (let dx = 0; dx < 2; dx++) {
        const tile = { loaded: true, id, fx: 1692 + 18 * dx, fy: 18 * dy };
        assert.equal(
          chestTint(tile, mark.x + dx, mark.y + dy, mark),
          mark.color,
        );
        assert.equal(chestTint(tile, mark.x + dx + 2, mark.y + dy, mark), null);
        assert.equal(
          chestTint({ ...tile, loaded: false }, mark.x + dx, mark.y + dy, mark),
          null,
        );
        assert.equal(
          chestTint({ ...tile, id: -1 }, mark.x + dx, mark.y + dy, mark),
          null,
        );
        assert.equal(
          chestTint({ ...tile, id: 1 }, mark.x + dx, mark.y + dy, mark),
          null,
        );
        assert.equal(
          chestTint({ ...tile, fx: -1 }, mark.x + dx, mark.y + dy, mark),
          null,
        );
      }
  assert.equal(
    chestTint({ loaded: true, id: 21, fx: 18, fy: 0 }, mark.x, mark.y, mark),
    null,
  );
  assert.equal(
    chestTint({ loaded: true, id: 21, fx: 0, fy: 0 }, mark.x, mark.y, null),
    null,
  );
});

test("record camera uses readable sprite scale, first recorded cell and world edge clamps", () => {
  const world = { width: 8400, height: 2400 },
    viewport = { width: 1000, height: 400 };
  const view = detailView(
    { x: 4100, y: 500, width: 200, height: 200, cells: [{ x: 4188, y: 511 }] },
    world,
    viewport,
  );
  assert.equal(viewport.width / view.width, 20);
  assert.equal(viewport.height / view.height, 20);
  assert.equal(view.x + view.width / 2, 4188.5);
  assert.equal(view.y + view.height / 2, 511.5);
  assert.deepEqual(
    detailView({ x: 0, y: 0, width: 2, height: 2 }, world, viewport),
    { x: 0, y: 0, width: 50, height: 20 },
  );
  assert.deepEqual(
    detailView({ x: 8399, y: 2399, width: 1, height: 1 }, world, viewport),
    { x: 8350, y: 2380, width: 50, height: 20 },
  );
});

test("snapshot binary format retains edge width, frames, shape, wires and shimmer", () => {
  const bytes = new ArrayBuffer(2 * 3 * 16),
    d = new DataView(bytes),
    p = 5 * 16;
  d.setUint16(p, 22, true);
  d.setUint16(p + 2, 4, true);
  d.setInt16(p + 4, 18, true);
  d.setInt16(p + 6, -1, true);
  [58, 34, 12, 3, 5, 127, 4].forEach((v, i) => d.setUint8(p + 8 + i, v));
  const cell = readChunk(decodeChunk(bytes, 2, 3), 1, 2);
  assert.deepEqual(cell, {
    loaded: true,
    id: 21,
    wall: 4,
    fx: 18,
    fy: -1,
    b: 58,
    c: 34,
    d: 12,
    paint: 3,
    wp: 5,
    liquid: 127,
    lt: 4,
  });
  assert.equal(readChunk(decodeChunk(bytes, 2, 3), 0, 0).id, -1);
  assert.throws(() => decodeChunk(bytes, 128, 128), /长度/);
  assert.equal(readChunk(null, 0, 0).loaded, false);
});

test("historical states use the backend visual-only field order and preserve unknown versus air", () => {
  const a = [21, 4, 18, -1, 58, 34, 12, 3, 5, 127, 4];
  assert.deepEqual(historicalCell(a), {
    loaded: true,
    id: 21,
    wall: 4,
    fx: 18,
    fy: -1,
    b: 58,
    c: 34,
    d: 12,
    paint: 3,
    wp: 5,
    liquid: 127,
    lt: 4,
  });
  assert.equal(historicalCell(null).loaded, false);
  assert.equal(historicalCell([1]).loaded, false);
  assert.equal(historicalCell(["21", ...a.slice(1)]).loaded, false);
  assert.equal(
    historicalCell([-1, 0, -1, -1, 0, 0, 0, 0, 0, 0, 0]).loaded,
    true,
  );
});
