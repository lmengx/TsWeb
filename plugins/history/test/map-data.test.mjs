import test from "node:test";
import assert from "node:assert/strict";
import { attachMapChunks } from "../ui/map-data.js";
const data = { mapId: "map", world: "world", width: 8400, height: 2400, snapshot: { lazy: true, format: "tsweb-tiles-v1", chunks: {} } };
test("live sessions coalesce pending work but always recapture completed map and detail tiles", async () => {
  let captures = 0;
  const jobs = new Map();
  const live = attachMapChunks({ ...data, map: { tiled: true }, snapshot: { ...data.snapshot, live: true } }, async path => {
    const q = new URLSearchParams(path.split("?")[1]);
    if (!path.startsWith("map-task?")) {
      const taskId = String(++captures);
      jobs.set(taskId, { mapId: data.mapId, world: data.world, cx: +q.get("cx"), cy: +q.get("cy"), lod: +q.get("lod"), base64: taskId });
      return { taskId };
    }
    return { state: "completed", result: jobs.get(q.get("taskId")) };
  }, new AbortController().signal);
  assert.equal(captures, 0);
  const a = live.map.loadTile(0, 0, 8), b = live.map.loadTile(0, 0, 8);
  assert.equal(a, b);
  assert.equal((await a).base64, "1");
  assert.equal((await live.map.loadTile(0, 0, 8)).base64, "2");
  assert.equal(await live.snapshot.loadChunk(0, 0), "3");
  assert.equal(await live.snapshot.loadChunk(0, 0), "4");
});
test("obsolete queued map views are skipped before contacting the game server", async () => {
  const controller = new AbortController(); controller.abort();
  let calls = 0;
  const live = attachMapChunks({ ...data, map: { tiled: true }, snapshot: { ...data.snapshot, live: true } }, async () => { calls++; }, new AbortController().signal);
  await assert.rejects(live.map.loadTile(0, 0, 8, controller.signal), { name: "AbortError" });
  assert.equal(calls, 0);
});

test("canceling a detail view drops its queued requests and immediately frees slots for the current view", async () => {
  const oldView = new AbortController(), captures = [], releases = [], jobs = new Map();
  const map = attachMapChunks(data, async (path, options) => {
    const q = new URLSearchParams(path.split("?")[1]);
    if (path.startsWith("map-chunk?")) {
      const cx = +q.get("cx"); captures.push(cx);
      jobs.set(String(cx), { mapId: data.mapId, world: data.world, cx, cy: 0, base64: String(cx) });
      if (cx < 4) await new Promise(resolve => releases.push({ resolve, signal: options.signal }));
      return { taskId: String(cx) };
    }
    return { state: "completed", result: jobs.get(q.get("taskId")) };
  }, new AbortController().signal);
  const obsolete = Promise.allSettled(Array.from({ length: 12 }, (_, cx) => map.snapshot.loadChunk(cx, 0, oldView.signal)));
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(captures, [0, 1, 2, 3]);
  oldView.abort();
  assert.equal(await map.snapshot.loadChunk(20, 0), "20");
  assert.deepEqual(captures, [0, 1, 2, 3, 20]);
  assert.ok(releases.every(job => job.signal.aborted));
  assert.ok((await obsolete).every(job => job.status === "rejected" && job.reason.name === "AbortError"));
  for (const job of releases) job.resolve();
});

test("canceling one subscriber does not abort another view sharing the same chunk", async () => {
  const a = new AbortController(), b = new AbortController();
  let release, captures = 0, networkSignal;
  const map = attachMapChunks(data, async (path, options) => {
    if (path.startsWith("map-chunk?")) {
      captures++; networkSignal = options.signal;
      await new Promise(resolve => { release = resolve; });
      return { taskId: "shared" };
    }
    return { state: "completed", result: { mapId: data.mapId, world: data.world, cx: 0, cy: 0, base64: "shared" } };
  }, new AbortController().signal);
  const first = map.snapshot.loadChunk(0, 0, a.signal), second = map.snapshot.loadChunk(0, 0, b.signal);
  await new Promise(resolve => setTimeout(resolve, 5));
  a.abort(); await assert.rejects(first, { name: "AbortError" });
  assert.equal(networkSignal.aborted, false);
  release(); assert.equal(await second, "shared"); assert.equal(captures, 1);
});
test("lazy detail starts no requests on entry, deduplicates visible chunks and bounds parallel requests", async () => {
  const controller = new AbortController(), calls = [], jobs = new Map();
  let active = 0, peak = 0;
  const request = async (path) => {
    calls.push(path); active++; peak = Math.max(peak, active);
    await new Promise(r => setTimeout(r, 2)); active--;
    const query = new URLSearchParams(path.split("?")[1]);
    if (path.startsWith("map-chunk?")) {
      const taskId = `${query.get("cx")}-${query.get("cy")}`;
      jobs.set(taskId, { ...data, cx: Number(query.get("cx")), cy: Number(query.get("cy")), base64: "compressed-" + taskId });
      return { taskId };
    }
    return { state: "completed", result: jobs.get(query.get("taskId")) };
  };
  const hydrated = attachMapChunks(data, request, controller.signal);
  assert.equal(calls.length, 0);
  assert.equal(data.snapshot.loadChunk, undefined);
  const a = hydrated.snapshot.loadChunk(0, 0), b = hydrated.snapshot.loadChunk(0, 0);
  assert.equal(a, b);
  assert.equal(await a, "compressed-0-0");
  const previous = calls.length;
  assert.equal(await hydrated.snapshot.loadChunk(0, 0), "compressed-0-0");
  assert.equal(calls.length, previous);
  await Promise.all(Array.from({length:12}, (_, i) => hydrated.snapshot.loadChunk(i + 1, 0)));
  assert.ok(peak <= 4);
  controller.abort();
  await assert.rejects(hydrated.snapshot.loadChunk(0, 1), { name: "AbortError" });
});
test("lazy chunks reject mismatched world/map data and failed chunks can retry", async () => {
  let wrong = true;
  const hydrated = attachMapChunks(data, async path => path.startsWith("map-chunk?")
    ? { taskId: "chunk" }
    : { state: "completed", result: { mapId: "map", world: wrong ? "other" : "world", cx: 0, cy: 0, base64: "ok" } }, new AbortController().signal);
  await assert.rejects(hydrated.snapshot.loadChunk(0, 0), /不属于当前地图/);
  wrong = false;
  assert.equal(await hydrated.snapshot.loadChunk(0, 0), "ok");
  const legacy = { snapshot: { chunks: { "0-0": "existing" } } };
  assert.equal(attachMapChunks(legacy), legacy);
});
