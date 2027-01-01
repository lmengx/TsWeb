import test from "node:test";
import assert from "node:assert/strict";
import {
  mapLimits,
  mapCamera,
  mapCenter,
  mapScale,
  fitClientMap,
  focusClientMap,
  zoomClientMap,
  panClientMap,
  resizeClientMap,
} from "../ui/client-map.js";
const world = { width: 8400, height: 2400 },
  viewport = { width: 1000, height: 500 };

test("M-map scale follows client bounds and keeps a viewport-shaped world rectangle", () => {
  assert.deepEqual(mapLimits(world, viewport), {
    min: (1000 / 8400) * 0.599,
    max: 31.18,
  });
  const view = mapCamera({ x: 4200, y: 600 }, 2.5, world, viewport);
  assert.deepEqual(view, { x: 4000, y: 500, width: 400, height: 200 });
  assert.deepEqual(mapCenter(view), { x: 4200, y: 600 });
  assert.ok(
    Math.abs(
      mapScale(
        mapCamera({ x: 4200, y: 600 }, 1000, world, viewport),
        viewport,
      ) - 31.18,
    ) < 1e-10,
  );
  assert.ok(
    Math.abs(
      mapScale(
        mapCamera({ x: 4200, y: 600 }, 0.0001, world, viewport),
        viewport,
      ) - mapLimits(world, viewport).min,
    ) < 1e-10,
  );
});

test("M-map clamps the center, allowing world edges to move inside the screen", () => {
  const view = mapCamera({ x: -100, y: 9999 }, 2.5, world, viewport);
  assert.deepEqual(mapCenter(view), { x: 10, y: 2381 });
  assert.ok(view.x < 0);
  assert.ok(view.y + view.height > world.height);
  assert.deepEqual(
    mapCenter(panClientMap(view, 10000, -10000, world, viewport)),
    { x: 10, y: 2381 },
  );
});

test("M-map zoom, pan and viewport resizing retain independent center and scale", () => {
  let view = focusClientMap(
    { x: 4188, y: 511, width: 2, height: 2 },
    world,
    viewport,
  );
  const focus = mapCenter(view);
  for (let i = 0; i < 12; i++) {
    view = zoomClientMap(view, 0.8, world, viewport);
    assert.deepEqual(mapCenter(view), focus);
  }
  assert.ok(Math.abs(mapScale(view, viewport) - 31.18) < 1e-10);
  const moved = panClientMap(view, 100, -60, world, viewport);
  assert.ok(Math.abs(mapCenter(moved).x - focus.x + 100 / 31.18) < 1e-9);
  assert.ok(Math.abs(mapCenter(moved).y - focus.y - 60 / 31.18) < 1e-9);
  const resized = resizeClientMap(
    moved,
    viewport,
    { width: 390, height: 800 },
    world,
  );
  assert.deepEqual(mapCenter(resized), mapCenter(moved));
  assert.ok(
    Math.abs(mapScale(resized, { width: 390, height: 800 }) - 31.18) < 1e-10,
  );
  assert.equal(resized.width / resized.height, 390 / 800);
});

test("world overview retains the whole map and native color pixel coordinates", () => {
  const view = fitClientMap(world, viewport);
  assert.deepEqual(mapCenter(view), { x: 4200, y: 1200 });
  assert.ok(view.x <= 0 && view.y <= 0);
  assert.ok(
    view.x + view.width >= world.width && view.y + view.height >= world.height,
  );
  assert.equal(view.width / view.height, viewport.width / viewport.height);
});
