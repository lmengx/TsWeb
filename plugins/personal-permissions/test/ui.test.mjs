import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
const root = fileURLToPath(new URL("../../../", import.meta.url));
let dom, Component, mount, flushPromises, reactive, nextTick, DOMWrapper;
before(async () => {
  dom = new JSDOM(
    '<!doctype html><html><body><div id="tsweb-overlays"></div></body></html>',
    { url: "http://localhost/" },
  );
  for (const key of [
    "window",
    "document",
    "navigator",
    "HTMLElement",
    "Element",
    "SVGElement",
    "Node",
    "Event",
    "CustomEvent",
  ])
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: key === "window" ? dom.window : dom.window[key],
    });
  ({ mount, flushPromises, DOMWrapper } = await import("@vue/test-utils"));
  ({ reactive, nextTick } = await import("vue"));
  const { build } = await import("vite");
  const { default: vuePlugin } = await import("@vitejs/plugin-vue");
  const dir = await fs.mkdtemp(path.join(root, "tmp/personal-permissions-ui-"));
  await build({
    configFile: false,
    logLevel: "silent",
    plugins: [vuePlugin()],
    resolve: { alias: { "@tsweb/client": path.join(root, "client/sdk.js") } },
    build: {
      outDir: dir,
      lib: {
        entry: path.join(
          root,
          "plugins/personal-permissions/ui/PersonalPermissions.vue",
        ),
        formats: ["es"],
        fileName: () => "ui.mjs",
      },
      rollupOptions: { external: ["vue", "vue-router"] },
    },
  });
  Component = (await import(pathToFileURL(path.join(dir, "ui.mjs")).href))
    .default;
});
after(() => dom.window.close());
const initial = () => [
  {
    id: 1,
    userId: 1,
    player: "甲",
    permission: "test.a",
    grantedBy: "admin",
    note: "备注",
    createdAt: "2026-01-01T00:00:00Z",
    expireAt: "",
  },
  {
    id: 2,
    userId: 1,
    player: "甲",
    permission: "test.b",
    grantedBy: "admin",
    note: "",
    createdAt: "2026-01-01T00:00:00Z",
    expireAt: "",
  },
  {
    id: 3,
    userId: 2,
    player: "乙",
    permission: "test.a",
    grantedBy: "admin",
    note: "",
    createdAt: "2026-01-01T00:00:00Z",
    expireAt: "",
  },
  {
    id: 4,
    userId: 2,
    player: "乙",
    permission: "test.b",
    grantedBy: "admin",
    note: "",
    createdAt: "2026-01-01T00:00:00Z",
    expireAt: "2000-01-01T00:00:00Z",
  },
];
async function setup(t, rows = initial()) {
  const calls = [],
    host = {
      state: reactive({ serverId: "a" }),
      async api(url, options = {}) {
        calls.push({ url, ...options });
        if (options.method === "POST")
          return { response: "操作完成", success: 1, failed: 0 };
        if (url.endsWith("/list")) return { items: rows };
        if (url.endsWith("/users"))
          return { users: [{ name: "甲" }, { name: "乙" }] };
        if (url.endsWith("/audit")) return { items: [] };
        return { players: [], permissions: [] };
      },
    };
  const wrapper = mount(Component, {
    attachTo: document.body,
    global: { provide: { [Symbol.for("tsweb.vue.host")]: host } },
  });
  t.after(() => wrapper.unmount());
  await flushPromises();
  return { wrapper, host, calls };
}
function button(wrapper, label) {
  const found = wrapper.findAll("button").find((b) => b.text() === label);
  assert.ok(found, "button " + label);
  return found;
}
function dialog() {
  const node = document.querySelector('[role="dialog"]');
  assert.ok(node);
  return new DOMWrapper(node);
}

test("filtering, pagination and exact row selection never expands revoke matrix", async (t) => {
  const { wrapper, calls } = await setup(t);
  const checks = wrapper.findAll('tbody input[type="checkbox"]');
  await checks[0].setValue(true);
  await checks[3].setValue(true);
  await button(wrapper, "回收选中").trigger("click");
  await button(dialog(), "确认").trigger("click");
  await flushPromises();
  const request = calls.find((c) => c.url.endsWith("/revoke-batch"));
  assert.deepEqual(request.json.items, [
    { userId: 1, permission: "test.a" },
    { userId: 2, permission: "test.b" },
  ]);
  await wrapper.get('[aria-label="搜索玩家、权限或备注"]').setValue("备注");
  assert.equal(wrapper.findAll("tbody tr").length, 1);
  await wrapper.get('[aria-label="搜索玩家、权限或备注"]').setValue("");
  await wrapper.get('[aria-label="授权状态"]').setValue("expired");
  assert.equal(wrapper.findAll("tbody tr").length, 1);
  assert.match(wrapper.text(), /已过期/);
});

test("calendar filters use local midnight boundaries across timezones and DST", async (t) => {
  const previous = process.env.TZ;
  try {
    for (const zone of ["Asia/Shanghai", "America/New_York"]) {
      process.env.TZ = zone;
      const start = new Date(2026, 2, 8),
        end = new Date(2026, 2, 9);
      assert.equal(start.getHours(), 0);
      if (zone === "America/New_York") assert.equal(end - start, 23 * 3600000);
      const times = [
        start.getTime() - 1,
        start.getTime(),
        end.getTime() - 1,
        end.getTime(),
      ];
      const rows = times.map((time, i) => ({
        ...initial()[0],
        id: i + 1,
        permission: `test.boundary${i}`,
        createdAt: new Date(time).toISOString(),
      }));
      const { wrapper } = await setup(t, rows);
      await wrapper.get('[aria-label="签发开始日期"]').setValue("2026-03-08");
      await wrapper.get('[aria-label="签发结束日期"]').setValue("2026-03-08");
      assert.equal(wrapper.findAll('tbody input[type="checkbox"]').length, 2);
      const detail = wrapper.get("tbody").text();
      assert.match(detail, /test.boundary1/);
      assert.match(detail, /test.boundary2/);
      assert.doesNotMatch(detail, /test.boundary0/);
      assert.doesNotMatch(detail, /test.boundary3/);
      wrapper.unmount();
    }
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test("pager uses host pager contract and handles changed page sizes", async (t) => {
  const rows = Array.from({ length: 25 }, (_, i) => ({
    ...initial()[0],
    id: i + 1,
    userId: i + 1,
    player: "玩家" + i,
  }));
  const { wrapper } = await setup(t, rows);
  assert.equal(wrapper.findAll("tbody tr").length, 20);
  await button(wrapper, "下一页").trigger("click");
  assert.equal(wrapper.findAll("tbody tr").length, 5);
  assert.match(wrapper.text(), /第 2 页/);
  await wrapper.get('[aria-label="搜索玩家、权限或备注"]').setValue("玩家24");
  assert.equal(wrapper.findAll("tbody tr").length, 1);
  assert.match(wrapper.text(), /第 1 页/);
});

test("quick grant, positive duration, batch matrix and renewal overwrite", async (t) => {
  const { wrapper, calls } = await setup(t);
  await button(wrapper, "快速签发").trigger("click");
  let d = dialog();
  await d.get('input[list="pp-users"]').setValue("甲");
  await d.get('input[list="pp-permissions"]').setValue("tshock.tp.self");
  await d.get("select").setValue("duration");
  await d.get("form").trigger("submit");
  assert.match(d.text(), /有效时长须大于零/);
  assert.equal(calls.filter((c) => c.method === "POST").length, 0);
  await d.findAll('input[type="number"]')[2].setValue(5);
  await d.get("form").trigger("submit");
  await flushPromises();
  assert.equal(calls.find((c) => c.url.endsWith("/grant")).json.expiresIn, 300);
  await button(wrapper, "批量签发").trigger("click");
  d = dialog();
  const textareas = d.findAll("textarea");
  await textareas[0].setValue("甲\n乙");
  await textareas[1].setValue("test.a\ntest.b");
  assert.match(d.text(), /2 位玩家 × 2 项权限 = 4 条/);
  await d.get("form").trigger("submit");
  await flushPromises();
  const batch = calls.find((c) => c.url.endsWith("/grant-batch"));
  assert.deepEqual(batch.json.players, ["甲", "乙"]);
  assert.deepEqual(batch.json.permissions, ["test.a", "test.b"]);
  await button(wrapper, "续期／改期").trigger("click");
  d = dialog();
  assert.equal(d.get('input[list="pp-users"]').attributes("disabled"), "");
  await d.get("form").trigger("submit");
  await flushPromises();
  assert.equal(calls.filter((c) => c.url.endsWith("/grant")).length, 2);
});

test("server switch aborts in-flight mutation and discards stale success", async (t) => {
  const { wrapper, host } = await setup(t);
  await button(wrapper, "快速签发").trigger("click");
  let d = dialog();
  await d.get('input[list="pp-users"]').setValue("甲");
  await d.get('input[list="pp-permissions"]').setValue("test.a");
  const original = host.api;
  let resolve, signal;
  host.api = (url, options) =>
    options?.method === "POST"
      ? ((signal = options.signal),
        new Promise((done) => {
          resolve = done;
        }))
      : original(url, options);
  await d.get("form").trigger("submit");
  host.state.serverId = "b";
  await nextTick();
  assert.equal(signal.aborted, true);
  assert.equal(document.querySelector('[role="dialog"]'), null);
  resolve({ response: "旧服务器成功" });
  await flushPromises();
  assert.doesNotMatch(wrapper.text(), /旧服务器成功/);
});
