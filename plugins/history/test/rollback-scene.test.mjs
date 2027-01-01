import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import {
  difference, rollbackRows,
  regions,
  surroundings,
  visualState,
} from "../ui/rollback-scene.js";
const fields = Object.fromEntries(
  "active type wall frameX frameY slope half paint wallPaint liquid liquidType red blue green yellow actuator inactive invisible wallInvisible bright wallBright"
    .split(" ")
    .map((k) => [k, "0"]),
);
test("preview follows VisualState for dirt, air, coatings, wires, liquids and missing data", () => {
  assert.deepEqual(
    visualState({
      ...fields,
      active: "1",
      slope: "2",
      red: "1",
      blue: "1",
      green: "1",
      yellow: "1",
      actuator: "1",
      inactive: "1",
      invisible: "1",
      wallInvisible: "1",
      bright: "1",
      wallBright: "1",
      liquid: "64",
      liquidType: "2",
    }),
    [0, 0, 0, 0, 62, 38, 30, 0, 0, 64, 3],
  );
  assert.equal(visualState(fields)[0], -1);
  assert.equal(visualState({ active: "1" }), null);
});
test("a skipped conflict is unchanged, forcing only projects the backend delta onto observed fields", () => {
  const cell = (extra) => ({ x: 12, y: 20, fields: { ...fields, ...extra } });
  const plan = {
    units: [
      {
        conflictId: "c",
        observed: [cell({ wall: "55", red: "1" })],
        changes: [
          {
            before: cell({}),
            after: cell({ active: "1", type: "42" }),
            fields: ["active", "type"],
          },
        ],
      },
    ],
  };
  const [skip] = rollbackRows(plan, {});
  assert.equal(skip.skipped, true);
  assert.equal(skip.current, skip.target);
  assert.equal(skip.proposed.fields.type, "42");
  assert.equal(skip.proposed.fields.wall, "55");
  assert.equal(skip.current.fields.type, "0");
  const [force] = rollbackRows(plan, { c: "version" });
  assert.equal(force.skipped, false);
  assert.equal(force.target.fields.wall, "55");
  assert.equal(force.target.fields.red, "1");
  assert.equal(force.target.fields.type, "42");
  assert.equal(force.current.fields.type, "0");
});
test("padded landmark searches show the entire building in one preview", () => {
  const rows=[{x:1286,y:240},{x:1326,y:224},{x:1367,y:256}];
  const pages=regions(rows,{x:1286,y:206,width:146,height:95});
  assert.equal(pages.length,1);
  const [view]=pages;
  assert.ok(view.overview && rows.every(c => c.x>=view.x && c.x<view.x+view.width && c.y>=view.y && c.y<view.y+view.height));
});

test("preview bounds keep nearby changes together and separate distant edits", () => {
  const rows = [
    { x: 30, y: 20 },
    { x: 68, y: 40 },
    { x: 2345, y: 139 },
  ];
  const pages = regions(rows);
  assert.equal(pages.length, 2);
  assert.ok(
    rows.every((c) =>
      pages.some(
        (p) =>
          c.x >= p.x &&
          c.x < p.x + p.width &&
          c.y >= p.y &&
          c.y < p.y + p.height,
      ),
    ),
  );
  assert.ok(pages.every((p) => p.width < 100 && p.height < 60));
});
test("background uses actual neighboring chunks including narrow world edges and leaves missing data unknown", async () => {
  const bytes = Buffer.alloc(16 * 2 * 2);
  bytes.writeUInt16LE(5, 0);
  const map = {
    width: 130,
    height: 2,
    snapshot: { chunks: { "1-0": gzipSync(bytes).toString("base64") } },
  };
  const scene = await surroundings(
    map,
    { x: 126, y: 0, width: 5, height: 2 },
    new AbortController().signal,
  );
  assert.equal(scene.incomplete, true);
  assert.equal(scene.cells.length, 4);
  assert.equal(scene.cells[0].before[0], 4);
  assert.equal(scene.cells[0].before, scene.cells[0].after);
  await assert.rejects(
    surroundings(
      map,
      { x: 126, y: 0, width: 5, height: 2 },
      AbortSignal.abort(),
    ),
    { name: "AbortError" },
  );
});

test("a six-block dirt tower removal is distinct from frame updates on empty cells", () => {
  const air = visualState({ ...fields, frameX:"-1", frameY:"-1" });
  const oldAir = visualState(fields);
  const soil = visualState({ ...fields, active:"1", frameX:"90", frameY:"18" });
  assert.equal(difference(soil,oldAir),"移除方块");
  assert.equal(difference(air,oldAir),"空格帧同步");
  assert.equal(difference(air,soil),"恢复方块");
  assert.equal(difference(air,air),"外观相同");
  assert.equal(difference(null,air),"缺少贴图数据");
});
