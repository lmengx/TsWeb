import { test, before } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { JSDOM } from "jsdom";
const dom = new JSDOM(
  '<html><body><div id="tsweb-overlays"></div></body></html>',
  { url: "http://localhost/" },
).window;
for (const key of [
  "window",
  "document",
  "Document",
  "ShadowRoot",
  "Element",
  "HTMLElement",
  "SVGElement",
  "Node",
  "Event",
  "DOMException",
  "history",
  "location",
])
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value: key === "window" ? dom : dom[key],
  });
let mount,
  flushPromises,
  reactive,
  Component,
  createRouter,
  createMemoryHistory;
before(async () => {
  const { build } = await import("vite"),
    { default: vue } = await import("@vitejs/plugin-vue");
  await build({
    configFile: false,
    logLevel: "error",
    plugins: [vue()],
    resolve: { alias: { "@tsweb/client": path.resolve("client/sdk.js") } },
    build: {
      outDir: "tmp/account-attributes-ui-test",
      emptyOutDir: true,
      lib: {
        entry: path.resolve(
          "plugins/account-attributes/ui/AccountAttributes.vue",
        ),
        formats: ["es"],
        fileName: () => "view.mjs",
      },
      rollupOptions: { external: ["vue", "vue-router"] },
    },
  });
  ({ mount, flushPromises } = await import("@vue/test-utils"));
  ({ reactive } = await import("vue"));
  ({ createRouter, createMemoryHistory } = await import("vue-router"));
  Component = (await import("../../../tmp/account-attributes-ui-test/view.mjs"))
    .default;
});
const row = (id = 1) => ({
  id,
  serverId: "one",
  serverName: "一服",
  username: "name" + id,
  group: "default",
  lastAccess: "2026-09-01",
  totalMinutes: 10,
  attributes: ["alt"],
  primaryAttribute: "alt",
  relGroupSize: 2,
});
const list = (rows) => ({
  accounts: rows,
  total: rows.length,
  qqAvailable: true,
  servers: [{ id: "one", name: "一服", status: "ok", total: rows.length }],
  summary: {
    total: rows.length,
    actualPlayers: 1,
    qqBound: 0,
    altGroupCount: 1,
    highRiskGroupCount: 0,
    avgMinutesExclAlt: 60,
    byAttribute: { alt: rows.length },
    byPrimary: { alt: rows.length },
  },
  filteredSummary: {
    total: rows.length,
    byAttribute: { alt: rows.length },
    byPrimary: { alt: rows.length },
  },
});
const candidate = (rows) => ({
  candidates: rows,
  scanned: rows.length,
  total: rows.length,
  inactiveDays: 30,
  limits: { maxExecuteItems: 1 },
  excluded: {},
});
async function fixture(override = () => undefined, cleanup = true) {
  const calls = [],
    state = reactive({
      serverId: "one",
      token: "test",
      access: { revision: "1" },
    });
  const host = {
    state,
    canFeature: (feature) =>
      feature !== "base:player-detail" &&
      (feature !== "account-attributes:cleanup" || cleanup),
    api: async (url, options = {}) => {
      calls.push([url, options]);
      const result = override(url, options);
      if (result !== undefined) return await result;
      if (url.includes("/servers"))
        return { servers: [{ id: "one", name: "一服" }] };
      if (url.includes("/meta"))
        return {
          meta: {
            version: "2",
            rules: { alt: "关联账号且累计时长不超过30分钟" },
          },
        };
      if (url.includes("/purge/preview")) return candidate([row()]);
      if (url.includes("/purge/execute"))
        return {
          requested: 1,
          deletedCount: 0,
          skippedCount: 1,
          skipped: [{ ...row(), reason: "复检已保护" }],
        };
      return list([row()]);
    },
  };
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/", component: { template: "<div/>" } }],
  });
  await router.push("/");
  await router.isReady();
  const wrapper = mount(Component, {
    attachTo: document.body,
    global: {
      plugins: [router],
      provide: { [Symbol.for("tsweb.vue.host")]: host },
    },
  });
  await flushPromises();
  return { wrapper, calls, state, host };
}
test("keeps legacy statistics, charts, selection semantics, expanded row and host rules dialog", async () => {
  const { wrapper: w, calls } = await fixture();
  try {
    assert.equal(w.findAll(".stat-card").length, 4);
    assert.ok(w.find(".global-bars").exists());
    assert.ok(w.find(".pie-card").exists());
    assert.match(w.text(), /实际玩家数（估算）/);
    const button = (text) => w.findAll("button").find((b) => b.text() === text);
    await button("清空").trigger("click");
    await flushPromises();
    assert.match(calls.at(-1)[0], /attr=__none__/);
    await button("反选").trigger("click");
    await flushPromises();
    assert.ok(!calls.at(-1)[0].includes("attr="));
    await w.find(".row-main").trigger("click");
    assert.ok(w.find(".row-detail").exists());
    await button("规则说明").trigger("click");
    await flushPromises();
    assert.match(
      document.querySelector('[role="dialog"]').textContent,
      /累计时长不超过30分钟/,
    );
    document.dispatchEvent(
      new dom.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await flushPromises();
    assert.equal(document.querySelector('[role="dialog"]'), null);
  } finally {
    w.unmount();
  }
});
test("cleanup requires confirmation, changes invalidate preview, close cancels and hidden capability never fetches", async () => {
  const { wrapper: w, calls } = await fixture();
  try {
    await w.find(".purge-btn").trigger("click");
    await flushPromises();
    let dialog = document.querySelector('[role="dialog"]');
    assert.equal(dialog.querySelector(".purge-danger").disabled, true);
    const input = dialog.querySelector(".purge-confirm input");
    input.checked = true;
    input.dispatchEvent(new dom.Event("change", { bubbles: true }));
    await flushPromises();
    assert.equal(dialog.querySelector(".purge-danger").disabled, false);
    dialog.querySelector(".purge-danger").click();
    await flushPromises();
    const post = calls.find(([u]) => u.includes("/execute"));
    assert.equal(post[1].json.confirmed, true);
    assert.equal(post[1].json.items[0].username, "name1");
    assert.equal(dialog.querySelector(".purge-confirm input").checked, false);
    const days = dialog.querySelector(".purge-days-input");
    days.value = "40";
    days.dispatchEvent(new dom.Event("input", { bubbles: true }));
    await flushPromises();
    assert.equal(dialog.querySelector(".purge-danger"), null);
    dialog.querySelector('[aria-label="关闭"]').click();
    await flushPromises();
    assert.equal(document.querySelector('[role="dialog"]'), null);
  } finally {
    w.unmount();
  }
  const hidden = await fixture(() => undefined, false);
  assert.equal(hidden.wrapper.find(".purge-btn").exists(), false);
  assert.ok(!hidden.calls.some(([u]) => u.includes("/purge/")));
  hidden.wrapper.unmount();
});
test("late list and preview replies cannot repopulate data after server change, close or unmount", async () => {
  let resolveList,
    resolvePreview,
    count = 0;
  const f = await fixture((url) => {
    if (url.includes("/attributes?") && ++count === 1)
      return new Promise((r) => (resolveList = r));
    if (url.includes("/preview"))
      return new Promise((r) => (resolvePreview = r));
  });
  const { wrapper: w, state } = f;
  try {
    state.serverId = "two";
    await flushPromises();
    resolveList(list([{ ...row(), username: "stale-list" }]));
    await flushPromises();
    assert.ok(!w.text().includes("stale-list"));
    await w.find(".purge-btn").trigger("click");
    await flushPromises();
    document.querySelector('[aria-label="关闭"]').click();
    await flushPromises();
    resolvePreview(candidate([{ ...row(), username: "stale-preview" }]));
    await flushPromises();
    assert.equal(document.querySelector('[role="dialog"]'), null);
    w.unmount();
    assert.ok(
      f.calls
        .filter(([u]) => u.includes("/preview"))
        .every(([, o]) => o.signal.aborted),
    );
  } finally {
    if (w.exists()) w.unmount();
  }
});

test("unchanged permission refreshes preserve expanded rows, dialogs and cleanup confirmation", async () => {
  const { wrapper: w, calls, state } = await fixture();
  try {
    await w.find(".row-main").trigger("click");
    await w.findAll("button").find((b) => b.text() === "规则说明").trigger("click");
    await flushPromises();
    const rulesDialog = document.querySelector('[role="dialog"]');
    const initialCalls = calls.length;
    for (let i = 0; i < 3; i++) {
      state.access = { ...state.access };
      await flushPromises();
      assert.equal(calls.length, initialCalls, "identical permissions must not reload account data");
      assert.ok(w.find(".row-detail").exists());
      assert.equal(document.querySelector('[role="dialog"]'), rulesDialog);
    }
    rulesDialog.querySelector('[aria-label="关闭"]').click();
    await flushPromises();
    await w.find(".purge-btn").trigger("click");
    await flushPromises();
    const cleanupDialog = document.querySelector('[role="dialog"]');
    const confirm = cleanupDialog.querySelector(".purge-confirm input");
    confirm.checked = true;
    confirm.dispatchEvent(new dom.Event("change", { bubbles: true }));
    await flushPromises();
    const cleanupCalls = calls.length;
    state.access = { ...state.access };
    await flushPromises();
    assert.equal(calls.length, cleanupCalls);
    assert.equal(document.querySelector('[role="dialog"]'), cleanupDialog);
    assert.equal(confirm.checked, true);
    assert.equal(cleanupDialog.querySelector(".purge-danger").disabled, false);
  } finally {
    w.unmount();
  }
});

test("real permission revision and session changes still clear operation state and reload", async () => {
  const { wrapper: w, calls, state } = await fixture();
  try {
    for (const change of [
      () => { state.access = { ...state.access, revision: "2" }; },
      () => { state.token = "new-session"; },
    ]) {
      await w.find(".row-main").trigger("click");
      await w.find(".purge-btn").trigger("click");
      await flushPromises();
      const previousCalls = calls.length;
      change();
      await flushPromises();
      assert.equal(calls.length, previousCalls + 2);
      assert.equal(document.querySelector('[role="dialog"]'), null);
      assert.equal(w.find(".row-detail").exists(), false);
    }
  } finally {
    w.unmount();
  }
});

test("audit failure preserves the completed batch and stops automatic later batches", async () => {
  let executed = 0;
  const f = await fixture((url) => {
    if (url.includes("/purge/preview")) return candidate([row(1), row(2)]);
    if (url.includes("/purge/execute")) {
      executed++;
      return {
        requested: 1,
        deletedCount: 1,
        skippedCount: 0,
        deleted: [row(1)],
        skipped: [],
        auditError: "audit disk error",
      };
    }
  });
  try {
    await f.wrapper.find(".purge-btn").trigger("click");
    await flushPromises();
    const dialog = document.querySelector('[role="dialog"]');
    const confirm = dialog.querySelector(".purge-confirm input");
    confirm.checked = true;
    confirm.dispatchEvent(new dom.Event("change", { bubbles: true }));
    await flushPromises();
    dialog.querySelector(".purge-danger").click();
    await flushPromises();
    assert.equal(executed, 1);
    assert.match(dialog.textContent, /后续批次已停止/);
    assert.match(dialog.textContent, /已删除\s*1/);
    assert.match(dialog.textContent, /audit disk error/);
    assert.equal(confirm.checked, false);
  } finally {
    f.wrapper.unmount();
  }
});

test("explicit refresh fetches fresh data while filter changes reuse ordinary queries", async () => {
  const { wrapper: w, calls } = await fixture();
  try {
    const refresh = w.findAll("button").find((b) => b.text() === "刷新");
    await refresh.trigger("click");
    await flushPromises();
    assert.match(calls.at(-1)[0], /refresh=1/);
    const clear = w.findAll("button").find((b) => b.text() === "清空");
    await clear.trigger("click");
    await flushPromises();
    assert.ok(!calls.at(-1)[0].includes("refresh="));
  } finally {
    w.unmount();
  }
});
