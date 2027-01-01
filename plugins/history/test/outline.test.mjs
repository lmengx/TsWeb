import test from "node:test";
import assert from "node:assert/strict";
import { outlinePath } from "../ui/outline.js";

test("adjoining tiles contribute a single border without internal edges", () => {
  const cells = Array.from({length: 6}, (_, i) => ({x:700, y:214+i}));
  assert.equal(outlinePath([]), "");
  assert.equal(outlinePath([...cells, cells[0]]), "M700 214H701V220H700Z");
  assert.equal(outlinePath([{x:0,y:0},{x:1,y:0},{x:0,y:1}]), "M0 0H2V1H1V2H0Z");
});

test("diagonal islands and enclosed gaps retain independent contours", () => {
  assert.equal(outlinePath([{x:0,y:0},{x:1,y:1}]), "M0 0H1V1H0ZM1 1H2V2H1Z");
  const tiles = Array.from({length:9}, (_, i) => ({x:i%3,y:Math.floor(i/3)}));
  tiles.splice(4, 1);
  const ring = outlinePath(tiles);
  assert.equal(ring.split("Z").length, 3);
  assert.ok(ring.startsWith("M0 0H3V3H0Z"));
});

test("dense selections use a single compact path", () => {
  const tiles = Array.from({length:65536}, (_, i) => ({x:i%256,y:i>>8}));
  assert.equal(outlinePath(tiles), "M0 0H256V256H0Z");
});
