import test from "node:test";
import assert from "node:assert/strict";
import { reactive, watch } from "vue";
import { createServerListSync } from "../core/server-list-sync.js";

test("equal verification and backend order changes perform zero reactive writes", () => {
  const state = reactive({
    servers: [
      { id: "a", name: "A", metadata: { tags: ["one"] } },
      { id: "b", name: "B" },
    ],
  });
  const sync = createServerListSync(state),
    list = state.servers,
    first = list[0],
    nested = first.metadata;
  let writes = 0;
  const stop = watch(state, () => writes++, { deep: true, flush: "sync" });
  sync.reconcile([
    { name: "B", id: "b" },
    { metadata: { tags: ["one"] }, name: "A", id: "a" },
  ]);
  assert.equal(writes, 0);
  assert.equal(state.servers, list);
  assert.equal(list[0], first);
  assert.equal(first.metadata, nested);
  stop();
});

test("optimistic writes retain unrelated records and verification patches only actual differences", () => {
  const state = reactive({
    servers: [
      { id: "a", name: "A", connected: true },
      { id: "b", name: "B" },
    ],
  });
  const sync = createServerListSync(state),
    list = state.servers,
    first = list[0];
  sync.upsert({ id: "c", name: "C", host: "new.test" });
  const added = list[2];
  sync.remove("b");
  sync.reconcile([
    { id: "a", name: "A", connected: true },
    { id: "c", name: "C", host: "new.test", status: "connected" },
  ]);
  assert.equal(state.servers, list);
  assert.equal(list[0], first);
  assert.equal(list[1], added);
  assert.equal(added.status, "connected");
  sync.reconcile([
    { id: "c", name: "Corrected", host: "new.test", status: "connected" },
    { id: "d", name: "Other client" },
  ]);
  assert.equal(list[0], added);
  assert.equal(added.name, "Corrected");
  assert.deepEqual(
    list.map((s) => s.id),
    ["c", "d"],
  );
});

test("animation leases and local mutations invalidate pending snapshots across overlapping operations", () => {
  const state = { servers: [] },
    sync = createServerListSync(state);
  const stale = sync.begin(),
    releaseAdd = sync.defer(),
    releaseDelete = sync.defer();
  assert.equal(sync.current(stale), false);
  assert.equal(sync.begin(), null);
  sync.upsert({ id: "new" });
  releaseAdd();
  releaseAdd();
  assert.equal(sync.begin(), null);
  releaseDelete();
  const snapshot = sync.begin();
  assert.equal(sync.current(snapshot), true);
  sync.remove("new");
  assert.equal(sync.current(snapshot), false);
  const latest = sync.begin();
  assert.equal(sync.current(latest), true);
});
