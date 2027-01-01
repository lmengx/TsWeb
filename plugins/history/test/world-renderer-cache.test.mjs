import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createWorldRenderer } from "../ui/world-renderer.js";
import { gzipSync } from "node:zlib";

test("visible wall textures survive a working set above the idle cache budget and evict after leaving view", async (t) => {
  const originalFetch = globalThis.fetch,
    originalImage = globalThis.Image;
  const decodes = new Map(),
    draws = [];
  globalThis.fetch = async (url) =>
    new Response(
      await readFile(
        new URL(
          "../../world-preview/assets/world-v1/" + url.split("/world-v1/")[1],
          import.meta.url,
        ),
      ),
    );
  globalThis.Image = class {
    width = 4096;
    height = 4096;
    async decode() {
      decodes.set(this.src, (decodes.get(this.src) || 0) + 1);
    }
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
    globalThis.Image = originalImage;
  });
  const context = {
    setTransform() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    drawImage(image) {
      draws.push(image.src?.split("/").pop());
    },
  };
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => context,
    ownerDocument: { createElement: () => ({ getContext: () => context }) },
  };
  let notifications = 0;
  const renderer = createWorldRenderer(
    canvas,
    { width: 100, height: 100, surface: 0 },
    () => notifications++,
    true,
  );
  t.after(() => renderer.dispose());
  const state = (wall) => [-1, wall, -1, -1, 0, 0, 0, 0, 0, 0, 0];
  // Deliberately reverse material order: client wall layers must sort by ID.
  const cells = [
    { x: 10, y: 10, before: state(2) },
    { x: 11, y: 10, before: state(1) },
  ];
  const render = () =>
    renderer.render({ x: 8, y: 8, width: 8, height: 8 }, 160, 160, cells);
  let result;
  for (let i = 0; i < 100; i++) {
    result = render();
    if (result.mode === "detail" && !result.pending) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(result.pending, 0);
  assert.deepEqual(result.errors, []);
  assert.ok(result.textureBytes > 64 * 1024 * 1024);
  const settled = notifications;
  draws.length = 0;
  for (let i = 0; i < 8; i++) {
    assert.equal(render().pending, 0);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(
    notifications,
    settled,
    "A still viewport must not start another resource redraw",
  );
  assert.ok(
    [...decodes.values()].every((n) => n === 1),
    "Visible walls must only decode once",
  );
  assert.ok(
    draws.indexOf("Wall_1.png") < draws.indexOf("Wall_2.png"),
    "Client material layer order is stable",
  );
  const empty = renderer.render(
    { x: 80, y: 80, width: 8, height: 8 },
    160,
    160,
    [],
  );
  assert.ok(
    empty.textureBytes <= 64 * 1024 * 1024,
    "Unused textures return to the idle memory budget",
  );
});

test("live detail refreshes visible chunks after five seconds while keeping the last good decoded cells", async (t) => {
  const originalFetch = globalThis.fetch, originalNow = Date.now;
  let now = originalNow(), calls = 0, release;
  Date.now = () => now;
  globalThis.fetch = async url => new Response(await readFile(new URL("../../world-preview/assets/world-v1/" + url.split("/world-v1/")[1], import.meta.url)));
  t.after(() => { globalThis.fetch = originalFetch; Date.now = originalNow; });
  const encoded = paint => {
    const bytes = Buffer.alloc(8 * 8 * 16);
    for (let i = 0; i < 64; i++) bytes[i * 16 + 11] = paint;
    return gzipSync(bytes).toString("base64");
  };
  const context = { setTransform() {}, clearRect() {}, fillRect() {}, strokeRect() {}, drawImage() {} };
  const canvas = { width: 0, height: 0, getContext: () => context, ownerDocument: { createElement: () => ({ getContext: () => context }) } };
  const renderer = createWorldRenderer(canvas, { width: 8, height: 8, surface: 0, live: true, chunks: {}, loadChunk: async () => {
    calls++; if (calls === 1) return encoded(0);
    return new Promise(resolve => { release = () => resolve(encoded(7)); });
  } }, () => {});
  t.after(() => renderer.dispose());
  const render = () => renderer.render({ x: 0, y: 0, width: 8, height: 8 }, 160, 160);
  for (let i = 0; i < 100; i++) { render(); if (renderer.inspect(0, 0).loaded) break; await new Promise(r => setTimeout(r, 2)); }
  assert.equal(calls, 1); assert.equal(renderer.inspect(0, 0).paint, 0);
  now += 5001; render(); await new Promise(r => setTimeout(r, 2));
  assert.equal(calls, 2); assert.equal(renderer.inspect(0, 0).paint, 0);
  assert.equal(render().pending, 0, "Background revalidation does not mark successfully rendered chunks as missing");
  release();
  for (let i = 0; i < 100 && renderer.inspect(0, 0).paint !== 7; i++) await new Promise(r => setTimeout(r, 2));
  assert.equal(renderer.inspect(0, 0).paint, 7);
  assert.equal(render().pending, 0); assert.equal(calls, 2);
});

test("large detail viewport settles and retains more than 64 visible decoded chunks", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => new Response(await readFile(new URL("../../world-preview/assets/world-v1/" + url.split("/world-v1/")[1], import.meta.url)));
  t.after(() => { globalThis.fetch = originalFetch; });
  const context = { setTransform() {}, clearRect() {}, fillRect() {}, strokeRect() {}, drawImage() {} };
  const canvas = { width: 0, height: 0, getContext: () => context, ownerDocument: { createElement: () => ({ getContext: () => context }) } };
  const bytes = Buffer.alloc(128 * 128 * 16), encoded = gzipSync(bytes).toString("base64");
  const requests = [];
  const renderer = createWorldRenderer(canvas, { width: 2048, height: 2048, loadChunk: async (cx, cy) => { requests.push(`${cx}-${cy}`); return encoded; } }, () => {});
  t.after(() => renderer.dispose());
  const view = { x: 120, y: 120, width: 960, height: 960 };
  const render = () => renderer.render(view, 3840, 3840);
  let result;
  for (let i = 0; i < 100; i++) {
    result = render();
    if (result.mode === "detail" && !result.pending) break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(result.pending, 0);
  assert.deepEqual(result.errors, []);
  assert.ok(requests.length > 64);
  assert.equal(new Set(requests).size, requests.length, "Visible chunks are fetched only once");
  assert.equal(render().pending, 0);
  assert.equal(renderer.inspect(120, 120).loaded, true);
  assert.equal(renderer.inspect(1079, 1079).loaded, true);
});

test("selection detail can opt in on a small screen without changing the overview default", (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Promise(() => {});
  t.after(() => { globalThis.fetch = originalFetch; });
  const context = { setTransform() {}, clearRect() {} };
  const canvas = {
    getContext: () => context,
    ownerDocument: { createElement: () => ({ getContext: () => context }) },
  };
  const renderer = createWorldRenderer(canvas, { width: 8400, height: 2400 }, () => {});
  t.after(() => renderer.dispose());
  const view = { x: 20, y: 40, width: 200, height: 160 };
  assert.equal(renderer.render(view, 300, 240).mode, "overview");
  assert.equal(renderer.render(view, 300, 240, [], "before", [], 1.5).mode, "detail");
  assert.equal(renderer.render(view, 280, 224, [], "before", [], 1.5).mode, "overview");
});

test("large screen detail uses CSS scale despite the canvas resolution cap", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => new Response(await readFile(new URL("../../world-preview/assets/world-v1/" + url.split("/world-v1/")[1], import.meta.url)));
  t.after(() => { globalThis.fetch = originalFetch; });
  const context = { setTransform() {}, clearRect() {}, fillRect() {}, strokeRect() {}, drawImage() {} };
  const canvas = { width: 0, height: 0, getContext: () => context, ownerDocument: { createElement: () => ({ getContext: () => context }) } };
  const requests = [];
  const renderer = createWorldRenderer(canvas, { width: 8400, height: 2400, loadChunk: async (cx, cy, signal) => {
    requests.push({ cx, cy, signal }); return new Promise(() => {});
  } }, () => {});
  t.after(() => renderer.dispose());
  const view = { x: 0, y: 0, width: 640, height: 360 };
  for (let i = 0; i < 100 && !requests.length; i++) {
    assert.equal(renderer.render(view, 2560, 1440).mode, "detail");
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  assert.equal(canvas.width, 2048); assert.ok(requests.length > 0);
  const first = requests.slice();
  renderer.render({ ...view, x: 3000 }, 2560, 1440);
  assert.ok(first.every(request => request.signal.aborted));
  await new Promise(resolve => setTimeout(resolve, 2));
  const latest = requests.filter(request => !request.signal.aborted);
  assert.ok(latest.length > 0);
  renderer.dispose(); assert.ok(latest.every(request => request.signal.aborted));
});
