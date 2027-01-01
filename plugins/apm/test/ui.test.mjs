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
  Browser,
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
      outDir: "tmp/apm-ui-test",
      emptyOutDir: true,
      lib: {
        entry: path.resolve("plugins/apm/test/ui-entry.js"),
        formats: ["es"],
        fileName: () => "ui.mjs",
      },
      rollupOptions: { external: ["vue", "vue-router"] },
    },
  });
  ({ mount, flushPromises } = await import("@vue/test-utils"));
  ({ reactive, nextTick } = await import("vue"));
  ({ createRouter, createMemoryHistory } = await import("vue-router"));
  ({ Browser, setup } = await import("../../../tmp/apm-ui-test/ui.mjs"));
});
const binding = {
  id: "abcd",
  pluginId: "probe",
  title: "Probe 配置",
  path: "Probe.json",
  serverId: "a",
  slot: "apm",
  feature: "config-anything-abcd:config",
  pageId: "config-abcd",
  pagePath: "/s/config-anything/configs/abcd",
  revision: 1,
};
const instance = {
  id: "probe",
  name: "Probe",
  fileName: "Probe.dll",
  reads: [
    { path: "Probe.json", order: 2 },
    { path: "cache.txt", order: 1 },
  ],
  suggestedPath: "Probe.json",
};
const plugin = {
  name: "测试插件",
  assemblyName: "Probe",
  author: "Tester",
  description: "这是用于管理服务器配置的插件",
  version: "1.2.0",
  installedVersion: "1.0.0",
  status: "update",
  managed: true,
  uninstallable: true,
  uninstallReason: "",
  uninstallPluginNames: ["测试插件"],
  hotReload: true,
  dependencies: [],
  instances: [instance],
};
const catalog = () => ({
  plugins: [
    { ...plugin },
    {
      ...plugin,
      name: "Other",
      assemblyName: "Other",
      instances: [],
      status: "available",
    },
  ],
  source: {
    repository: "UnrealMultiple/TShockPlugin",
    updatedAt: "2026-10-10T00:00:00Z",
    assetId: 123,
    sha256: "a".repeat(64),
    digestVerified: true,
    stale: false,
  },
});
async function fixture(t, handler, initial = "/s/apm?plugin=Probe") {
  let refreshed = 0,
    access = 0;
  const calls = [];
  const host = {
    state: reactive({ serverId: "a", token: "test", disposing: [] }),
    leaveGuards: new Set(),
    canFeature: () => true,
    refreshAccess: async () => access++,
    api: async (url, options = {}) => {
      calls.push({ url, options, server: host.state.serverId });
      return handler(url, options);
    },
  };
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/:pathMatch(.*)*", component: { template: "<div />" } }],
  });
  await router.push(initial);
  await router.isReady();
  const wrapper = mount(Browser, {
    props: { refreshPages: async () => refreshed++ },
    global: {
      plugins: [router],
      provide: { [Symbol.for("tsweb.vue.host")]: host },
    },
  });
  t.after(() => wrapper.unmount());
  await flushPromises();
  return {
    host,
    calls,
    wrapper,
    router,
    refreshed: () => refreshed,
    access: () => access,
    button: (text) =>
      wrapper.findAll("button").find((b) => b.text().includes(text)),
  };
}
test("browser searches, filters installed/update status, and keeps selection in route", async (t) => {
  const f = await fixture(t, async (url) =>
    url.endsWith("/catalog") ? catalog() : { pages: [] },
  );
  assert.equal(f.wrapper.findAll(".apm-plugin").length, 2);
  assert.match(f.wrapper.text(), /1.2.0/);
  await f.wrapper.find('[aria-label="搜索插件"]').setValue("Other");
  assert.equal(f.wrapper.findAll(".apm-plugin").length, 1);
  await f.wrapper.find(".apm-plugin").trigger("click");
  await flushPromises();
  assert.equal(f.router.currentRoute.value.query.plugin, "Other");
  await f.wrapper.find('[aria-label="搜索插件"]').setValue("");
  await f.button("已安装").trigger("click");
  assert.equal(f.wrapper.findAll(".apm-plugin").length, 1);
  await f.button("可更新").trigger("click");
  assert.equal(f.wrapper.findAll(".apm-plugin").length, 1);
});
test("candidate confirmation sends only chosen instance/path and registers persistent sidebar pages", async (t) => {
  let saved = false;
  const f = await fixture(t, async (url, options) => {
    if (url.endsWith("/catalog")) return catalog();
    if (options.method === "POST") {
      saved = true;
      return binding;
    }
    return { pages: saved ? [binding] : [] };
  });
  assert.equal(f.wrapper.find("input:checked").element.value, "Probe.json");
  assert.ok(f.wrapper.findAll(".cad-match").length > 0);
  await f.button("确认文件并保存配置页").trigger("click");
  await flushPromises();
  const request = f.calls.find((c) => c.options.method === "POST");
  assert.deepEqual(request.options.json, {
    assemblyName: "Probe",
    pluginId: "probe",
    path: "Probe.json",
    title: "测试插件 配置",
  });
  assert.equal(f.refreshed(), 1);
  assert.equal(f.access(), 1);
  assert.equal(
    f.wrapper.find(".apm-bound a").attributes("href"),
    "/s/apm/configs/abcd",
  );
});
test("manual configuration paths work without observed reads", async (t) => {
  const data = catalog();
  data.plugins[0].instances = [{ ...instance, reads: [], suggestedPath: "" }];
  const f = await fixture(t, async (url) =>
    url.endsWith("/catalog") ? data : { pages: [] },
  );
  assert.match(f.wrapper.text(), /尚无加载期读取记录/);
  await f.wrapper
    .find('[aria-label="配置路径"]')
    .setValue("nested/自定义.json");
  assert.equal(f.button("确认文件并保存配置页").element.disabled, false);
});
test("installation uses the displayed release identity then shows observed configuration candidates", async (t) => {
  const data = catalog();
  data.plugins[0].instances = [];
  data.plugins[0].status = "available";
  const f = await fixture(t, async (url, options) => {
    if (url.endsWith("/install")) {
      data.plugins[0] = { ...plugin };
      return { loaded: true };
    }
    return url.endsWith("/catalog") ? structuredClone(data) : { pages: [] };
  });
  await f.button("安装并加载").trigger("click");
  await flushPromises();
  const request = f.calls.find((c) => c.url.endsWith("/install"));
  assert.equal(request.options.json.assetId, 123);
  assert.equal(request.options.json.sha256, "a".repeat(64));
  assert.equal(request.options.json.replace, false);
  assert.match(f.wrapper.text(), /插件已加载/);
  assert.equal(f.wrapper.find("input:checked").element.value, "Probe.json");
});
test("server switch aborts install and ignores late completion", async (t) => {
  let complete;
  const f = await fixture(t, async (url, options) => {
    if (url.endsWith("/install"))
      return new Promise((resolve) => (complete = resolve));
    return url.endsWith("/catalog") ? catalog() : { pages: [] };
  });
  await f.button("更新并加载").trigger("click");
  const request = f.calls.find((c) => c.url.endsWith("/install"));
  f.host.state.serverId = "b";
  await nextTick();
  assert.equal(request.options.signal.aborted, true);
  complete({ loaded: true });
  await flushPromises();
  assert.ok(!f.wrapper.text().includes("插件已加载"));
  assert.equal(f.refreshed(), 0);
});
test("stale catalogs and unmanaged running plugins disable install while preserving configuration", async (t) => {
  const data = catalog();
  data.source.stale = true;
  data.source.error = "offline";
  data.plugins[0].managed = false;
  const f = await fixture(t, async (url) =>
    url.endsWith("/catalog") ? data : { pages: [] },
  );
  assert.equal(f.button("更新并加载").element.disabled, true);
  assert.match(f.wrapper.text(), /当前显示缓存/);
  assert.equal(f.button("确认文件并保存配置页").element.disabled, false);
});
test("uninstall refreshes installed state and removes corresponding sidebar pages", async (t) => {
  const data = catalog();
  let removed = false;
  const f = await fixture(t, async (url, options) => {
    if (url.endsWith("/uninstall")) {
      assert.deepEqual(options.json, { assemblyName: "Probe" });
      removed = true;
      data.plugins[0].instances = [];
      data.plugins[0].status = "available";
      return { unloaded: true, removedPages: 1, cleanupErrors: [] };
    }
    return url.endsWith("/catalog")
      ? structuredClone(data)
      : { pages: removed ? [] : [binding] };
  });
  await f.button("已安装").trigger("click");
  assert.equal(f.button("卸载插件").element.disabled, false);
  await f.button("卸载插件").trigger("click");
  await flushPromises();
  assert.equal(removed, true);
  assert.equal(f.refreshed(), 1);
  assert.equal(f.access(), 1);
  assert.equal(f.wrapper.findAll(".apm-plugin").length, 0);
});

test("uninstall refusal retains installed state and pages", async (t) => {
  const f = await fixture(t, async (url) => {
    if (url.endsWith("/uninstall"))
      throw new Error("Dependency 被 Consumer 使用");
    return url.endsWith("/catalog") ? catalog() : { pages: [binding] };
  });
  await f.button("卸载插件").trigger("click");
  await flushPromises();
  assert.match(f.wrapper.text(), /Consumer/);
  assert.equal(f.refreshed(), 0);
  assert.equal(f.wrapper.find(".apm-bound a").exists(), true);
});

test("server switch aborts uninstall and ignores late completion", async (t) => {
  let complete;
  const f = await fixture(t, async (url) => {
    if (url.endsWith("/uninstall")) return new Promise((r) => (complete = r));
    return url.endsWith("/catalog") ? catalog() : { pages: [] };
  });
  await f.button("卸载插件").trigger("click");
  const request = f.calls.find((c) => c.url.endsWith("/uninstall"));
  f.host.state.serverId = "b";
  await nextTick();
  assert.equal(request.options.signal.aborted, true);
  complete({ unloaded: true, removedPages: 1, cleanupErrors: [] });
  await flushPromises();
  assert.equal(f.refreshed(), 0);
  assert.equal(f.access(), 0);
});

test("docs follow the selected dependency, discard late responses and allow full text search", async (t) => {
  const data = catalog();
  data.plugins[0].dependencies = ["Other"];
  let finish;
  const f = await fixture(t, async (url) => {
    if (url.endsWith("/catalog")) return data;
    if (url.endsWith("/Probe"))
      return new Promise((resolve) => (finish = resolve));
    if (url.endsWith("/Other"))
      return {
        assemblyName: "Other",
        markdown: "# Other\n## 配置\n死亡不掉落",
        url: "https://github.com/",
      };
    return { pages: [] };
  });
  await f.button("依赖").trigger("click");
  await f.wrapper.find(".apm-dep").trigger("click");
  await flushPromises();
  finish({ assemblyName: "Probe", markdown: "# Old" });
  await flushPromises();
  assert.equal(f.wrapper.find(".apm-prose h1").text(), "Other");
  assert.equal(f.wrapper.findAll(".apm-toc button").length, 2);
  assert.equal(
    f.calls.find((c) => c.url.endsWith("/Probe")).options.signal.aborted,
    true,
  );
  await f.wrapper.find('[aria-label="搜索插件"]').setValue("死亡不掉落");
  assert.equal(f.wrapper.findAll(".apm-plugin").length, 0);
  await f.wrapper.find(".apm-result input").setValue(true);
  await flushPromises();
  assert.match(f.wrapper.find(".apm-plugin").text(), /Other/);
  await f.wrapper.find(".apm-result input").setValue(false);
  finish({ assemblyName: "Probe", markdown: "# Old" });
});
test("refresh follows a replaced instance and restores docs when it disappears", async (t) => {
  const data = catalog();
  const f = await fixture(t, async (url) => {
    if (url.endsWith("/catalog") || url.endsWith("/refresh"))
      return structuredClone(data);
    if (url.endsWith("/docs/Probe"))
      return { assemblyName: "Probe", markdown: "# Probe" };
    return { pages: [] };
  });
  await f.button("配置管理").trigger("click");
  data.plugins[0].instances = [
    {
      ...instance,
      id: "new",
      suggestedPath: "new.json",
      reads: [{ path: "new.json", order: 1 }],
    },
  ];
  await f.button("刷新列表").trigger("click");
  await flushPromises();
  assert.equal(f.wrapper.find("input:checked").element.value, "new.json");
  data.plugins[0].instances = [];
  data.plugins[0].status = "available";
  await f.button("刷新列表").trigger("click");
  await flushPromises();
  assert.equal(f.wrapper.find(".apm-prose h1").text(), "Probe");
  assert.equal(f.wrapper.find(".apm-config").exists(), false);
});
test("a missing document does not change the selected installation target", async (t) => {
  const f = await fixture(t, async (url) =>
    url.endsWith("/catalog")
      ? catalog()
      : url.includes("/docs/")
        ? { assemblyName: "Probe", unavailable: "404" }
        : { pages: [] },
  );
  assert.match(f.wrapper.text(), /404/);
  assert.equal(f.button("更新并加载").element.disabled, false);
  assert.equal(f.router.currentRoute.value.query.plugin, "Probe");
});
test("APM pages restore under a stable group, follow permissions and clean up on server switch", async () => {
  const cleanups = [],
    definitions = new Map(),
    removed = [];
  let rows = [binding];
  const permissions = reactive({ allowed: true });
  const ctx = {
    state: reactive({ serverId: "a", token: "test" }),
    canFeature: () => permissions.allowed,
    accessSignature: () => String(permissions.allowed),
    api: async () => ({ pages: rows }),
    page: (row) => definitions.set(row.id, row),
    removePage: (id) => {
      removed.push(id);
      definitions.delete(id);
    },
    navigation: {
      group: (row) => {
        assert.equal(row.title, "APM");
        return "apm:apm";
      },
    },
    onDispose: (fn) => cleanups.push(fn),
  };
  try {
    await setup(ctx);
    assert.equal(definitions.get("config-abcd").sidebar.parent, "apm:apm");
    assert.equal(definitions.get("config-abcd").feature, binding.feature);
    assert.equal(definitions.get("config-abcd").path, "/s/apm/configs/abcd");
    permissions.allowed = false;
    await flushPromises();
    assert.ok(!definitions.has("config-abcd"));
    permissions.allowed = true;
    await flushPromises();
    assert.ok(definitions.has("config-abcd"));
    rows = [];
    ctx.state.serverId = "b";
    await flushPromises();
    assert.ok(removed.includes("config-abcd"));
    assert.ok(!definitions.has("config-abcd"));
    rows = [binding];
    ctx.state.serverId = "a";
    await flushPromises();
    assert.ok(definitions.has("config-abcd"));
  } finally {
    cleanups.forEach((fn) => fn());
  }
});

test("guide opens and closes without native dialog support", async t => {
  const target = document.createElement("div");
  target.id = "tsweb-overlays";
  document.body.append(target);
  const f = await fixture(t, async url => url.endsWith("/catalog") ? catalog() : { pages: [] });
  t.after(() => target.remove());
  await f.wrapper.get(".apm-guide-btn").trigger("click");
  await flushPromises();
  const dialog = target.querySelector('[role="dialog"][aria-label="APM 入门指南"]');
  assert.ok(dialog);
  dialog.querySelector('[aria-label="关闭"]').click();
  await flushPromises();
  assert.equal(target.querySelector('[role="dialog"]'), null);
});
