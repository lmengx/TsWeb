import { test } from "node:test";
import assert from "node:assert/strict";
import { gunzipSync, gzipSync } from "node:zlib";
import { readFile } from "node:fs/promises";
import {
  decodeBuilding,
  buildingChunk,
  buildingOverview,
} from "../building-preview.js";
import { decodeChunk, readChunk } from "../ui/world/world-renderer.js";
import { buildingFile } from "./fixtures/building.mjs";
const chunk = (b, x, y, w, h) => {
  const raw = gunzipSync(Buffer.from(buildingChunk(b, x, y), "base64"));
  return decodeChunk(
    raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length),
    w,
    h,
  );
};
test("saved raw14 column order becomes Base row order, including narrow edge chunks", () => {
  const b = decodeBuilding(buildingFile(129, 3).bytes);
  const first = chunk(b, 0, 0, 128, 3),
    edge = chunk(b, 1, 0, 1, 3);
  assert.equal(readChunk(first, 3, 2).id, 23);
  assert.equal(readChunk(edge, 0, 1).id, 138);
  assert.equal(readChunk(edge, 0, 2).id, 148);
  assert.throws(() => buildingChunk(b, 2, 0), /坐标无效/);
  assert.throws(() => buildingChunk(b, 0, -1), /坐标无效/);
});
test("saved air, tile zero, frames, paint, liquids, wires and coatings match Base protocol", () => {
  const file = buildingFile(3, 2, (r, i, x, y) => {
    if (x === 0 && y === 0) {
      r.writeUInt16LE(0, i);
      r.writeUInt16LE(0x20, i + 5);
    }
    if (x === 1 && y === 0) r.writeUInt16LE(0, i + 5);
    if (x === 2 && y === 1) {
      r.writeUInt16LE(21, i);
      r.writeUInt16LE(4, i + 2);
      r[i + 4] = 123;
      r.writeUInt16LE(
        0x20 | 7 | 0x40 | 0x80 | 0x100 | 0x200 | 0x800 | 0x4000 | 0x8000,
        i + 5,
      );
      r[i + 7] = 11 | 0x60 | 0x80;
      r[i + 9] = 0xe0;
      r.writeInt16LE(36, i + 10);
      r.writeInt16LE(18, i + 12);
    }
  });
  const b = decodeBuilding(file.bytes),
    c = chunk(b, 0, 0, 3, 2);
  assert.equal(readChunk(c, 0, 0).id, 0);
  assert.equal(readChunk(c, 1, 0).id, -1);
  assert.deepEqual(readChunk(c, 2, 1), {
    loaded: true,
    id: 21,
    wall: 4,
    fx: 36,
    fy: 18,
    b: 94,
    c: 38,
    d: 30,
    paint: 7,
    wp: 11,
    liquid: 123,
    lt: 4,
  });
  assert.equal(b.meta.entities, 1);
  assert(!JSON.stringify(b.meta).includes("secret"));
});
test("saved decoder rejects corrupted hashes, dimensions, shapes and decompression beyond declared size", () => {
  const { doc } = buildingFile();
  const decode = () => decodeBuilding(Buffer.from(JSON.stringify(doc)));
  doc.tile.checksum = "a".repeat(64);
  assert.throws(decode, /校验失败/);
  doc.size.width = 4097;
  assert.throws(decode, /尺寸无效/);
  doc.size.width = 3;
  doc.tile.data = gzipSync(Buffer.alloc(100000)).toString("base64");
  assert.throws(decode, /解压失败/);
  assert.throws(
    () =>
      decodeBuilding(
        buildingFile(1, 1, (r, i) => r.writeUInt16LE(0x7020, i + 5)).bytes,
      ),
    /斜坡/,
  );
  assert.throws(
    () =>
      decodeBuilding(
        buildingFile(1, 1, (r, i) => r.writeUInt16LE(65535, i)).bytes,
      ),
    /ID/,
  );
  assert.deepEqual(
    decodeBuilding(buildingFile(2, 4, () => {}, "none").bytes).raw,
    buildingFile(2, 4, () => {}, "none").raw,
  );
});

test('legacy Hero json-prefixed TRB sections decode the original tiles and metadata without trusting embedded thumbnails', async () => {
  const file = buildingFile(6, 4), legacy = structuredClone(file.doc);
  for (const key of ['size', 'tile', 'meta', 'entities']) {
    legacy['json' + key[0].toUpperCase() + key.slice(1)] = legacy[key];
    delete legacy[key];
  }
  legacy.jsonCompat = { maxTileId: 747, maxWallId: 366 };
  legacy.thumb = 'data:image/png;base64,not-a-real-thumbnail';
  const decoded = decodeBuilding(Buffer.from('\uFEFF' + JSON.stringify(legacy)));
  assert.deepEqual(decoded.raw, file.raw);
  assert.equal(decoded.width, 6); assert.equal(decoded.height, 4);
  assert.equal(decoded.meta.name, file.doc.meta.name);
  assert.equal(decoded.meta.source, file.doc.meta.source.world);
  assert.equal(decoded.meta.entities, 1);
  assert.ok(!JSON.stringify(decoded.meta).includes('secret'));
  const image = Buffer.from(await buildingOverview(decoded), 'base64');
  assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  legacy.jsonTile.checksum = '0'.repeat(64);
  assert.throws(() => decodeBuilding(Buffer.from(JSON.stringify(legacy))), /SHA-256.*不一致/);
  legacy.size = { width: 0, height: 4 };
  assert.throws(() => decodeBuilding(Buffer.from(JSON.stringify(legacy))), /尺寸无效/);
});
test("saved overview is a real PNG produced without current world data", async () => {
  const { createRequire } = await import("node:module");
  const sharp = createRequire(import.meta.url)("sharp");
  const b = decodeBuilding(buildingFile(3, 2).bytes);
  const png = Buffer.from(await buildingOverview(b), "base64");
  const meta = await sharp(png).metadata();
  assert.equal(meta.format, "png");
  assert.equal(meta.width, 3);
  assert.equal(meta.height, 2);
});
test("generic renderer and assets are owned by world-preview without a History dependency", async () => {
  for (const file of [
    "world-renderer.js",
    "TilePreview.vue",
    "WorldSnapshotLayer.vue",
    "ClientMapLayer.vue",
    "map-data.js",
  ]) {
    const code = await readFile(
      new URL("../ui/world/" + file, import.meta.url),
      "utf8",
    );
    assert.doesNotMatch(code, /from\s*['"][^'"]*history|\/plugins\/history\//i);
  }
  assert.match(
    await readFile(
      new URL("../ui/world/world-renderer.js", import.meta.url),
      "utf8",
    ),
    /\/plugins\/world-preview\/assets\/world-v1\//,
  );
});
