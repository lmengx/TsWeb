import { before, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { JSDOM } from "jsdom";
const dom = new JSDOM("<body></body>", { url: "http://localhost/" });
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
  "history",
  "location",
])
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value: key === "window" ? dom.window : dom.window[key],
  });
globalThis.confirm = () => true;
let mount,
  flushPromises,
  reactive,
  nextTick,
  Plugins,
  Configuration,
  Gallery,
  setup,
  createRouter,
  createMemoryHistory;
before(async () => {
  const { build } = await import("vite"),
    { default: vue } = await import("@vitejs/plugin-vue");
  await build({
    configFile: false,
    plugins: [vue()],
    resolve: { alias: { "@tsweb/client": path.resolve("client/sdk.js") } },
    build: {
      outDir: "tmp/config-anything-ui-test",
      emptyOutDir: true,
      lib: {
        entry: path.resolve(
          "plugins/config-anything/test/fixtures/ui-entry.js",
        ),
        formats: ["es"],
        fileName: () => "ui.mjs",
      },
      rollupOptions: { external: ["vue", "vue-router"] },
    },
  });
  ({ mount, flushPromises } = await import("@vue/test-utils"));
  ({ reactive, nextTick } = await import("vue"));
  ({ createRouter, createMemoryHistory } = await import("vue-router"));
  ({ Plugins, Configuration, Gallery, setup } =
    await import("../../../tmp/config-anything-ui-test/ui.mjs"));
});
const binding = {
  id: "abcd",
  title: "Probe 配置",
  path: "Probe.json",
  serverId: "a",
  feature: "config-anything-abcd:config",
  pageId: "config-abcd",
  pagePath: "/s/config-anything/configs/abcd",
  revision: 1,
};
async function fixture(
  t,
  component,
  handler,
  props = {},
  location = "/s/config-anything",
) {
  const calls = [];
  const host = {
    state: reactive({ serverId: "a", token: "test", disposing: [] }),
    leaveGuards: new Set(),
    canFeature: () => true,
    refreshAccess: async () => {},
    api: async (url, options = {}) => {
      calls.push({ url, options, server: host.state.serverId });
      return handler(url, options);
    },
  };
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/:pathMatch(.*)*", component: { template: "<div />" } }],
  });
  await router.push(location);
  await router.isReady();
  const wrapper = mount(component, {
    props,
    global: {
      plugins: [router],
      provide: { [Symbol.for("tsweb.vue.host")]: host },
    },
  });
  t.after(() => wrapper.unmount());
  await flushPromises();
  return {
    host,
    router,
    calls,
    wrapper,
    button: (text) => wrapper.findAll("button").find((b) => b.text() === text),
  };
}
test("editor reuses typed JSON form and submits only text and concurrency tokens", async (t) => {
  const f = await fixture(
    t,
    Configuration,
    async (_url, options) =>
      options.method === "PUT"
        ? { version: "v2" }
        : { content: '{"count":1}', version: "v1", binding },
    { binding },
  );
  assert.ok(f.wrapper.find(".json-configurator").exists());
  await f.wrapper.find('[data-json-path="/count"] input').setValue("2");
  await f.button("保存修改").trigger("click");
  await flushPromises();
  const payload = f.calls.at(-1).options.json;
  assert.deepEqual(
    { ...payload, content: JSON.parse(payload.content) },
    { content: { count: 2 }, version: "v1", revision: 1 },
  );
  assert.match(f.wrapper.text(), /文件已保存/);
  assert.equal(f.button("保存修改").attributes("disabled"), "");
});
test("configuration offers targeted Reload, blocks unsaved apply and rereads after completion", async (t) => {
  let content = '{"count":1}', version = "v1", reloads = 0;
  const runtime = { reloadSubscribed: true, reloadHandlerCount: 1, hotReloadAvailable: true, recommendedAction: "reload" };
  const f = await fixture(t, Configuration, async (url, options) => {
    if (options.method === "PUT") { content = options.json.content; version = "v2"; return { version }; }
    if (url.endsWith("/reload")) { reloads++; return { applied: true }; }
    return { content, version, binding, runtime };
  }, { binding });
  assert.match(f.wrapper.text(), /检测到 1 个 Reload 回调/);
  await f.wrapper.find('[data-json-path="/count"] input').setValue("2");
  assert.equal(f.button("Reload（推荐）").attributes("disabled"), "");
  await f.button("保存修改").trigger("click"); await flushPromises();
  await f.button("Reload（推荐）").trigger("click"); await flushPromises();
  assert.equal(reloads, 1);
  const action = f.calls.find(call => call.url.endsWith("/reload"));
  assert.deepEqual(action.options.json, { revision: 1, version: "v2" });
  assert.match(f.wrapper.text(), /已执行目标插件的 Reload 回调/);
  assert.equal(f.wrapper.find('[data-json-path="/count"] input').element.value, "2");
});

test("configuration recommends hot reload without subscribers and ignores stale action completion", async (t) => {
  let finish;
  const f = await fixture(t, Configuration, async (url, options) => {
    if (options.method === "POST") return new Promise(resolve => { finish = resolve; });
    return { content: "{}", version: "v1", binding, runtime: { reloadSubscribed: false, reloadHandlerCount: 0, hotReloadAvailable: true } };
  }, { binding });
  assert.equal(f.button("Reload").attributes("disabled"), "");
  globalThis.confirm = () => false;
  await f.button("热重载插件（推荐）").trigger("click");
  assert.equal(f.calls.filter(call => call.options.method === "POST").length, 0);
  globalThis.confirm = () => true;
  await f.button("热重载插件（推荐）").trigger("click"); await flushPromises();
  const action = f.calls.find(call => call.options.method === "POST");
  f.host.state.serverId = "b"; await nextTick();
  assert.equal(action.options.signal.aborted, true);
  finish({ applied: true }); await flushPromises();
  assert.doesNotMatch(f.wrapper.text(), /目标插件已热重载/);
});

test("conflict preserves draft; invalid typed input blocks saving and raw switching", async (t) => {
  const f = await fixture(
    t,
    Configuration,
    async (_url, options) => {
      if (options.method === "PUT") throw Error("文件已变化");
      return { content: '{"count":1}', version: "v1", binding };
    },
    { binding },
  );
  await f.wrapper.find('[data-json-path="/count"] input').setValue("-");
  assert.equal(f.button("保存修改").attributes("disabled"), "");
  await f.button("原始 JSON").trigger("click");
  assert.ok(f.wrapper.find(".json-configurator").exists());
  await f.wrapper.find('[data-json-path="/count"] input').setValue("3");
  await f.button("保存修改").trigger("click");
  await flushPromises();
  assert.match(f.wrapper.text(), /文件已变化/);
  assert.equal(
    f.wrapper.find('[data-json-path="/count"] input').element.value,
    "3",
  );
  assert.equal([...f.host.leaveGuards][0](), true);
});
test("server changes cancel old reads and prevent displaying or writing another server text", async (t) => {
  let resolve;
  const f = await fixture(
    t,
    Configuration,
    () =>
      new Promise((done) => {
        resolve = done;
      }),
    { binding },
  );
  const signal = f.calls[0].options.signal;
  f.host.state.serverId = "b";
  await nextTick();
  assert.equal(signal.aborted, true);
  resolve({ content: '{"secret":"old server"}', version: "v1", binding });
  await flushPromises();
  assert.ok(!f.wrapper.text().includes("old server"));
  assert.ok(!f.wrapper.find(".json-configurator").exists());
  assert.equal(f.calls.length, 1);
});
test("manual selection lists non-JSON reads, highlights names and registers a confirmed path", async (t) => {
  const plugin = {
    id: "probe",
    name: "Probe",
    fileName: "Probe.dll",
    version: "1",
    state: "loaded",
    suggestedPath: "Probe.json",
    configurations: [],
    reads: [{ path: "Probe.json" }, { path: "缓存.bin" }],
  };
  let refreshed = 0;
  const f = await fixture(
    t,
    Plugins,
    async (url) =>
      url.endsWith("/plugins")
        ? { plugins: [plugin] }
        : url.includes("/configs/")
          ? { content: '{"count":1}', version: "v1", binding }
          : binding,
    { refreshPages: async () => refreshed++ },
  );
  await f.wrapper.find(".cad-plugin-item").trigger("click");
  await f.button("全部读取记录").trigger("click");
  assert.match(
    f.wrapper.find('[aria-label="配置候选文件"]').text(),
    /缓存.bin/,
  );
  assert.ok(
    f.wrapper.findAll(".cad-match").some((span) => span.text() === "Probe"),
  );
  await f.button("没有找到？手动指定").trigger("click");
  await f.wrapper
    .find('[aria-label="配置路径"]')
    .setValue("manual/settings.txt");
  await f.wrapper.find(".ca-binding-form").trigger("submit");
  await flushPromises();
  const call = f.calls.find((row) => row.options.method === "POST");
  assert.deepEqual(call.options.json, {
    pluginId: "probe",
    path: "manual/settings.txt",
    title: "Probe 配置",
  });
  assert.equal(refreshed, 1);
});
test("runtime registration restores pages and removes old server pages without late registration after disposal", async (t) => {
  const state = reactive({ serverId: "a", token: "test" }),
    pages = new Map(),
    cleanup = [];
  let requests = 0,
    resolve;
  const ctx = {
    state,
    canFeature: () => true,
    accessSignature: () => state.serverId,
    api: async () => {
      requests++;
      if (state.serverId === "a") return { bindings: [binding] };
      return new Promise((done) => {
        resolve = done;
      });
    },
    page: (row) => pages.set(row.id, row),
    removePage: (id) => pages.delete(id),
    onDispose: (fn) => cleanup.push(fn),
  };
  await setup(ctx);
  assert.ok(pages.has(binding.pageId));
  state.serverId = "b";
  await nextTick();
  assert.ok(!pages.has(binding.pageId));
  for (const fn of cleanup) fn();
  t.after(() => {
    for (const fn of cleanup) fn();
  });
  resolve({ bindings: [binding] });
  await flushPromises();
  assert.ok(!pages.has(binding.pageId));
  assert.ok(requests >= 2);
});

async function demoFixture(t) {
  const overlay = document.createElement("div");
  overlay.id = "tsweb-overlays";
  document.body.append(overlay);
  t.after(() => overlay.remove());
  return fixture(t, Gallery, async () => ({ plugins: [] }));
}
test("demos provide three distinct layouts and clear hidden filters on switching", async (t) => {
  const f = await demoFixture(t);
  assert.ok(f.wrapper.find(".cad-workspace").exists());
  await f.wrapper.find('[aria-label="搜索插件"]').setValue("nothing");
  await f.wrapper.find("#cad-tab-b").trigger("click");
  assert.equal(f.wrapper.findAll("tbody tr").length, 8);
  await f.wrapper.find("#cad-tab-c").trigger("click");
  assert.equal(f.wrapper.findAll(".cad-choice").length, 8);
  await f.button("下一步：选择文件").trigger("click");
  assert.ok(f.wrapper.find(".cad-candidates").exists());
  assert.ok(f.calls.every((row) => !row.options.method));
});
test("candidate picker exposes all reads and immediately opens manual entry without records", async (t) => {
  const f = await demoFixture(t);
  assert.equal(f.wrapper.findAll(".cad-file").length, 4);
  await f.button("全部读取记录").trigger("click");
  assert.equal(f.wrapper.findAll(".cad-file").length, 5);
  await f.wrapper
    .findAll(".cad-plugin-item")
    .find((el) => el.text().includes("在线统计"))
    .trigger("click");
  const input = f.wrapper.find('[aria-label="配置路径"]');
  assert.ok(input.exists());
  await input.setValue("config.json");
  assert.match(f.wrapper.find('[role="alert"]').text(), /不能关联/);
  assert.equal(f.button("创建配置页").attributes("disabled"), "");
  await input.setValue("Stats/config.json");
  await f.button("创建配置页").trigger("click");
  assert.ok(f.wrapper.find(".json-configurator").exists());
  await f.wrapper
    .find('[data-json-path="/最大同时挑战数"] input')
    .setValue("8");
  await f.button("保存修改").trigger("click");
  assert.match(f.wrapper.text(), /预览修改已保存，未写入服务器/);
  assert.ok(f.calls.every((row) => !row.options.method));
});
test("drawer preview restores file selection and simulated load adds a temporary plugin", async (t) => {
  const f = await demoFixture(t);
  await f.wrapper.find("#cad-tab-b").trigger("click");
  await f.wrapper.findAll("tbody tr")[0].find("button").trigger("click");
  await nextTick();
  assert.ok(document.querySelector('[role="dialog"]'));
  document
    .querySelector('[role="dialog"]')
    .dispatchEvent(
      new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  await nextTick();
  assert.equal(document.querySelector('[role="dialog"]'), null);
  await f.button("加载插件").trigger("click");
  const input = document.querySelector('[aria-label="插件 DLL"]');
  input.value = "NewPlugin.dll";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  document
    .querySelector(".cad-load-form")
    .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await nextTick();
  assert.equal(f.wrapper.findAll("tbody tr").length, 9);
  assert.match(f.wrapper.text(), /NewPlugin.dll/);
  assert.ok(f.calls.every((row) => !row.options.method));
});

test("management cancels pending mutations on server switches and avoids stale page refresh", async (t) => {
  let complete,
    refreshed = 0;
  const plugin = {
    id: "probe",
    name: "Probe",
    fileName: "Probe.dll",
    configurations: [],
    reads: [],
    suggestedPath: "Probe.json",
  };
  const f = await fixture(
    t,
    Plugins,
    async (url, options) =>
      options.method === "POST"
        ? new Promise((resolve) => (complete = resolve))
        : { plugins: [plugin] },
    { refreshPages: async () => refreshed++ },
  );
  await f.wrapper.find(".cad-plugin-item").trigger("click");
  await f.wrapper.find('[aria-label="配置路径"]').setValue("Probe.json");
  await f.wrapper.find(".ca-binding-form").trigger("submit");
  const request = f.calls.find((row) => row.options.method === "POST");
  f.host.state.serverId = "b";
  await nextTick();
  assert.equal(request.options.signal.aborted, true);
  complete(binding);
  await flushPromises();
  assert.equal(refreshed, 0);
  assert.ok(!f.wrapper.text().includes("已注册配置子页"));
});

test("workbench ranks plugins and candidates by match, with first-read order breaking ties", async (t) => {
  const base = { version: "1", configurations: [], state: "loaded" };
  const rows = [
    {
      ...base,
      id: "manual",
      name: "Manual",
      fileName: "Manual.dll",
      reads: [],
    },
    {
      ...base,
      id: "partial",
      name: "Partial",
      fileName: "Partial.dll",
      reads: [{ path: "ExtraPartial.json", order: 1 }],
    },
    {
      ...base,
      id: "exact",
      name: "Exact",
      fileName: "Exact.dll",
      reads: [
        { path: "fallback.txt", order: 1 },
        { path: "later/Exact.json", order: 8 },
        { path: "first/Exact.json", order: 3 },
        { path: "Exact-config.json", order: 2 },
        { path: "config.json", order: 0 },
      ],
    },
  ];
  const f = await fixture(t, Plugins, async () => ({ plugins: rows }));
  assert.deepEqual(
    f.wrapper.findAll(".cad-plugin-item strong").map((el) => el.text()),
    ["Exact", "Partial", "Manual"],
  );
  await f.wrapper.find(".cad-plugin-item").trigger("click");
  assert.deepEqual(
    f.wrapper
      .findAll(".cad-file-directory")
      .slice(0, 2)
      .map((el) => el.text()),
    ["first", "later"],
  );
  assert.equal(
    f.wrapper.find(".cad-file input:checked").element.value,
    "first/Exact.json",
  );
  assert.equal(f.wrapper.findAll(".cad-file").length, 4);
  await f.button("没有找到？手动指定").trigger("click");
  await f.button("全部读取记录").trigger("click");
  assert.ok(f.calls.every((call) => !call.options.method));
});
test("embedded configuration saves through the real API and protects unsaved drafts on plugin switches", async (t) => {
  const plugin = {
    id: "probe",
    name: "Probe",
    fileName: "Probe.dll",
    version: "1",
    reads: [{ path: "Probe.json", order: 1 }],
    configurations: [binding],
  };
  const other = {
    id: "other",
    name: "Other",
    fileName: "Other.dll",
    version: "1",
    reads: [],
    configurations: [],
  };
  const f = await fixture(t, Plugins, async (url, options) =>
    url.endsWith("/plugins")
      ? { plugins: [other, plugin] }
      : options.method === "PUT"
        ? { version: "v2" }
        : { content: '{"count":1}', version: "v1", binding },
  );
  await f.wrapper.find(".cad-plugin-item").trigger("click");
  await f.button("编辑配置").trigger("click");
  await flushPromises();
  await f.wrapper.find('[data-json-path="/count"] input').setValue("9");
  const savedConfirm = globalThis.confirm;
  globalThis.confirm = () => false;
  try {
    await f.wrapper.findAll(".cad-plugin-item")[1].trigger("click");
    assert.ok(f.wrapper.find(".json-configurator").exists());
    assert.equal(
      f.wrapper.find('[data-json-path="/count"] input').element.value,
      "9",
    );
  } finally {
    globalThis.confirm = savedConfirm;
  }
  await f.button("保存修改").trigger("click");
  await flushPromises();
  const saved = f.calls.find((call) => call.options.method === "PUT");
  assert.equal(JSON.parse(saved.options.json.content).count, 9);
  assert.equal(saved.url, "/api/config-anything/configs/abcd");
  await f.wrapper.findAll(".cad-plugin-item")[1].trigger("click");
  assert.ok(!f.wrapper.find(".json-configurator").exists());
});

test("configuration reads synchronize rebound path, title, type and version together", async (t) => {
  const current = {
    ...binding,
    path: "New.txt",
    title: "New 配置",
    revision: 2,
  };
  const f = await fixture(
    t,
    Configuration,
    async (_url, options) =>
      options.method === "PUT"
        ? { version: "v3" }
        : { content: '{"count":1}', version: "v2", binding: current },
    { binding },
  );
  assert.equal(f.wrapper.find(".cad-editor-heading code").text(), "New.txt");
  assert.equal(f.wrapper.find("h2").text(), "New 配置");
  assert.match(f.wrapper.text(), /配置关联已变更/);
  assert.ok(!f.wrapper.find(".json-configurator").exists());
  await f.wrapper.find(".text-editor textarea").setValue("updated text");
  await f.button("保存修改").trigger("click");
  await flushPromises();
  assert.deepEqual(
    f.calls.find((call) => call.options.method === "PUT").options.json,
    { content: "updated text", version: "v2", revision: 2 },
  );
});
test("reload keeps an unsaved draft when declined and updates metadata when confirmed", async (t) => {
  const current = {
    ...binding,
    path: "Moved.json",
    title: "Moved 配置",
    revision: 2,
  };
  let reads = 0;
  const f = await fixture(
    t,
    Configuration,
    async (_url, options) =>
      options.method === "PUT"
        ? { version: "v3" }
        : {
            content: ++reads === 1 ? '{"count":1}' : '{"count":3}',
            version: reads === 1 ? "v1" : "v2",
            binding: reads === 1 ? binding : current,
          },
    { binding },
  );
  await f.wrapper.find('[data-json-path="/count"] input').setValue("2");
  const previous = globalThis.confirm;
  try {
    globalThis.confirm = () => false;
    await f.button("重新读取").trigger("click");
    await flushPromises();
    assert.equal(reads, 1);
    assert.equal(
      f.wrapper.find('[data-json-path="/count"] input').element.value,
      "2",
    );
    assert.equal(
      f.wrapper.find(".cad-editor-heading code").text(),
      "Probe.json",
    );
    globalThis.confirm = () => true;
    await f.button("重新读取").trigger("click");
    await flushPromises();
    assert.equal(reads, 2);
    assert.equal(
      f.wrapper.find(".cad-editor-heading code").text(),
      "Moved.json",
    );
    assert.equal(
      f.wrapper.find('[data-json-path="/count"] input').element.value,
      "3",
    );
  } finally {
    globalThis.confirm = previous;
  }
});
test("configuration rejects a read response for a different binding or server", async (t) => {
  for (const other of [
    { ...binding, id: "other" },
    { ...binding, serverId: "b" },
    { ...binding, feature: "other:config" },
  ]) {
    const f = await fixture(
      t,
      Configuration,
      async () => ({
        content: '{"secret":"different target"}',
        version: "v1",
        binding: other,
      }),
      { binding },
    );
    assert.match(
      f.wrapper.find('[role="alert"]').text(),
      /配置关联信息与当前页面不一致/,
    );
    assert.ok(!f.wrapper.find(".json-configurator").exists());
    assert.ok(!f.wrapper.find(".text-editor").exists());
    assert.equal(f.button("保存修改").attributes("disabled"), "");
    assert.ok(!f.wrapper.text().includes("different target"));
  }
});
test("registration restores the selected editor when an access revision remounts the workbench", async (t) => {
  const { h, inject } = await import("vue");
  const confirmed = { ...binding, pluginId: "probe", slot: "main" };
  let created = false,
    verified = false;
  const Harness = {
    setup() {
      const host = inject(Symbol.for("tsweb.vue.host"));
      return () =>
        h(Plugins, {
          key: host.state.access?.revision || "before",
          refreshPages: async () => {},
        });
    },
  };
  const plugin = {
    id: "probe",
    name: "Probe",
    fileName: "Probe.dll",
    version: "1",
    reads: [{ path: "Probe.json", order: 1 }],
  };
  const f = await fixture(t, Harness, async (url, options) => {
    if (options.method === "POST") {
      created = true;
      return confirmed;
    }
    if (url.endsWith("/plugins"))
      return {
        plugins: [{ ...plugin, configurations: created ? [confirmed] : [] }],
      };
    return { content: '{"count":1}', version: "v1", binding: confirmed };
  });
  f.host.canFeature = (feature) => feature !== binding.feature || verified;
  f.host.refreshAccess = async () => {
    assert.deepEqual(
      { ...f.router.currentRoute.value.query },
      { plugin: "probe", configServer: "a", config: "abcd" },
    );
    verified = true;
    f.host.state.access = { revision: "after" };
    await nextTick();
  };
  await f.wrapper.find(".cad-plugin-item").trigger("click");
  await flushPromises();
  await f.wrapper.find(".ca-binding-form").trigger("submit");
  await flushPromises();
  assert.equal(created, true);
  assert.equal(f.host.state.access.revision, "after");
  assert.equal(f.wrapper.findAll(".cad-plugin-item.active").length, 1);
  assert.ok(f.wrapper.find(".json-configurator").exists());
  assert.equal(f.wrapper.find(".cad-editor-heading code").text(), "Probe.json");
  assert.equal(
    f.calls.filter((call) => call.options.method === "POST").length,
    1,
  );
  await f.wrapper.find('[aria-label="返回文件选择"]').trigger("click");
  await flushPromises();
  assert.ok(!f.wrapper.find(".json-configurator").exists());
  assert.equal(f.router.currentRoute.value.query.config, undefined);
});
test("workbench resume ignores another server and never reopens a removed binding", async (t) => {
  const plugin = {
    id: "probe",
    name: "Probe",
    fileName: "Probe.dll",
    version: "1",
    reads: [],
    configurations: [],
  };
  for (const server of ["a", "b"]) {
    const f = await fixture(
      t,
      Plugins,
      async () => ({ plugins: [plugin] }),
      {},
      `/s/config-anything?plugin=probe&config=removed&configServer=${server}`,
    );
    assert.equal(
      f.wrapper.findAll(".cad-plugin-item.active").length,
      server === "a" ? 1 : 0,
    );
    assert.ok(!f.wrapper.find(".cad-editor").exists());
    assert.ok(f.calls.every((call) => call.url.endsWith("/plugins")));
  }
});
