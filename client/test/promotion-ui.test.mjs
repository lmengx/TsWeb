import { test, before } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { JSDOM } from "jsdom";
import { PluginManager } from "../core/plugin-manager.js";
import {
  collectSidebar,
  sidebarTree,
  navigationPages,
} from "../core/sidebar.js";
import { validateSidebarConfig } from "../../plugins/web/sidebar-config.js";
import { emptyLayout } from "../../plugins/web/navigation-model.js";
const dom = new JSDOM("<html><body></body></html>", {
  url: "http://localhost/",
}).window;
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
    value: key === "window" ? dom : dom[key],
  });
let mount,
  flushPromises,
  reactive,
  h,
  createRouter,
  createMemoryHistory,
  RouterView,
  views;
before(async () => {
  const { build } = await import("vite");
  const { default: vue } = await import("@vitejs/plugin-vue");
  await build({
    configFile: false,
    plugins: [vue()],
    resolve: { alias: { "@tsweb/client": path.resolve("client/sdk.js") } },
    build: {
      outDir: "tmp/promotion-ui-test",
      emptyOutDir: true,
      lib: {
        entry: path.resolve("client/test/promotion-entry.js"),
        formats: ["es"],
        fileName: () => "views.mjs",
        cssFileName: "style",
      },
      rollupOptions: { external: ["vue", "vue-router"] },
    },
  });
  ({ mount, flushPromises } = await import("@vue/test-utils"));
  ({ reactive, h } = await import("vue"));
  ({ createRouter, createMemoryHistory, RouterView } =
    await import("vue-router"));
  views = await import("../../tmp/promotion-ui-test/views.mjs");
});
async function fixture(respond = () => ({}), options = {}) {
  const calls = [];
  let config = {
    qqBind: { enabled: false, targetGroup: "vip", mode: "auto" },
    playtimeThresholds: [
      { minutes: 1501, targetGroup: "trustedplayer", mode: "auto" },
    ],
    ignoreGroups: ["owner"],
  };
  const host = {
    state: reactive({ serverId: "alpha", disposing: [] }),
    leaveGuards: new Set(),
    selectServer(id) {
      if (![...this.leaveGuards].every((allow) => allow())) return false;
      this.state.serverId = id;
      return true;
    },
    api: async (url, opts = {}) => {
      calls.push([url, opts]);
      const serverId = opts.headers["x-server-id"];
      assert.equal(serverId, host.state.serverId);
      if (opts.method === "POST") {
        const result = await respond(url, opts);
        config = structuredClone(opts.json.config);
        return { serverId, ...result };
      }
      if (url.endsWith("/groups")) {
        if (options.groupsError) throw Error("游戏服离线");
        return { serverId, groups: ["vip", "default", "trustedplayer"] };
      }
      return {
        serverId, config: structuredClone(config),
        configError: options.configError || "",
        dependencies: { qqBind: { available: options.available !== false } },
      };
    },
  };
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: "/s/promotion",
        component: {
          setup: () => () => h(views.Promotion, { key: options.reuse ? "same" : host.state.serverId }),
        },
      },
      { path: "/s/other", component: { template: "<p>其他页面</p>" } },
    ],
  });
  await router.push("/s/promotion");
  const wrapper = mount(RouterView, {
    global: {
      plugins: [router],
      provide: { [Symbol.for("tsweb.vue.host")]: host },
    },
  });
  return { wrapper, calls, host, router };
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
test("promotion registers as an editable business page under more plugins and cleans up", async () => {
  const registry = {
    pages: [],
    sidebar: [],
    sections: [],
    columns: [],
    overviewPanels: [],
  };
  const manager = new PluginManager({
    registry,
    loadStyle: async () => () => {},
    context: { state: { user: { usergroup: "superadmin" } } },
    importModule: async () => ({ default: views.registerPromotion }),
  });
  await manager.sync([
    { name: "promotion", enabled: true, clientApi: 2, client: "promotion" },
  ]);
  assert.equal(registry.pages[0].path, "/s/promotion");
  assert.equal(registry.pages[0].section, "server");
  assert.equal(registry.pages[0].ownHeader, true);
  assert.equal(navigationPages(registry.pages).length, 1);
  const tree = sidebarTree(
    collectSidebar(registry.pages, registry.sidebar),
    registry.pages,
  );
  assert.equal(tree.length, 1);
  assert.equal(tree[0].key, "shared:more-plugins");
  assert.equal(tree[0].children[0].title, "权限提升");
  assert.doesNotThrow(() =>
    validateSidebarConfig({
      ...emptyLayout(),
      overrides: { "promotion:promotion": { parent: null, visible: true } },
    }),
  );
  await manager.clear();
  for (const usergroup of ["admin", "subadmin"]) {
    const restricted = new PluginManager({ registry, loadStyle: async () => () => {},
      context: { state: { user: { usergroup } }, canFeature: () => false },
      importModule: async () => ({ default: views.registerPromotion }),
    });
    await restricted.sync([{ name: "promotion", enabled: true, clientApi: 2, client: "promotion" }]);
    assert.equal(registry.pages.length, 0);
    await restricted.clear();
  }
  assert.equal(registry.pages.length, 0);
  assert.equal(registry.sidebar.length, 0);
});
test("promotion restores original cards, switch, dropdowns and day-hour-minute rule editor without saving on load", async () => {
  const f = await fixture();
  try {
    await flushPromises();
    assert.deepEqual(
      f.wrapper.findAll(".section-header h3").map((x) => x.text()),
      ["QQ 绑定提升", "游玩时长提升", "忽略组"],
    );
    assert.equal(f.wrapper.find(".switch input").element.checked, false);
    assert.equal(
      f.wrapper.find('[aria-label="QQ 绑定目标权限组"]').element.disabled,
      true,
    );
    assert.equal(
      f.wrapper.find('[aria-label="QQ 绑定提升模式"]').element.disabled,
      true,
    );
    assert.equal(f.wrapper.find('[aria-label="规则 1 天"]').element.value, "1");
    assert.equal(f.wrapper.find('[aria-label="规则 1 时"]').element.value, "1");
    assert.equal(f.wrapper.find('[aria-label="规则 1 分"]').element.value, "1");
    assert.equal(
      f.wrapper.find('[aria-label="规则 1 目标权限组"]').element.value,
      "trustedplayer",
    );
    assert.equal(f.wrapper.find(".ignore-tag").text(), "owner");
    await sleep(550);
    assert.equal(f.calls.filter(([, o]) => o.method === "POST").length, 0);
    await f.wrapper.find(".switch input").setValue(true);
    assert.equal(
      f.wrapper.find('[aria-label="QQ 绑定目标权限组"]').element.disabled,
      false,
    );
    await f.wrapper.find(".btn-add").trigger("click");
    assert.equal(f.wrapper.findAll(".threshold-item").length, 2);
    await f.wrapper.find('[aria-label="删除规则 2"]').trigger("click");
    assert.equal(f.wrapper.findAll(".threshold-item").length, 1);
  } finally {
    f.wrapper.unmount();
  }
});
test("promotion edits rules and ignore tags, auto saves exact configuration and displays only the current receipt", async () => {
  const f = await fixture(() => ({
    push: {
      okCount: 1,
      total: 2,
      servers: [
        { id: "beta", name: "other-server", ok: true },
        { id: "alpha", ok: false, error: "连接失败" },
      ],
    },
  }));
  try {
    await flushPromises();
    await f.wrapper.find('[aria-label="规则 1 时"]').setValue(2);
    await f.wrapper.find('[aria-label="忽略组"]').setValue("OWNER");
    await f.wrapper.find(".btn-add-ignore").trigger("click");
    assert.equal(f.wrapper.findAll(".ignore-tag").length, 1);
    await f.wrapper.find('[aria-label="忽略组"]').setValue("superadmin");
    await f.wrapper
      .find('[aria-label="忽略组"]')
      .trigger("keydown", { key: "Enter" });
    await f.wrapper.find('[aria-label="移除忽略组 owner"]').trigger("click");
    await sleep(600);
    await flushPromises();
    const posts = f.calls.filter(([, o]) => o.method === "POST");
    assert.equal(posts.length, 1);
    assert.equal(posts[0][1].json.config.playtimeThresholds[0].minutes, 1561);
    assert.deepEqual(posts[0][1].json.config.ignoreGroups, ["superadmin"]);
    assert.doesNotMatch(f.wrapper.find(".push-results").text(), /other-server|2 台/);
    assert.match(f.wrapper.find(".push-error").text(), /连接失败/);
  } finally {
    f.wrapper.unmount();
  }
});
test("promotion preserves edits during an in-flight save and retries failed saves", async () => {
  let release,
    attempts = 0;
  const f = await fixture(async () => {
    attempts++;
    if (attempts === 1)
      return new Promise((resolve) => {
        release = resolve;
      });
    if (attempts === 2) throw Error("保存连接失败");
    return {};
  });
  try {
    await flushPromises();
    await f.wrapper.find('[aria-label="规则 1 分"]').setValue(2);
    await sleep(550);
    await f.wrapper.find('[aria-label="规则 1 分"]').setValue(3);
    release({});
    await flushPromises();
    await sleep(550);
    await flushPromises();
    assert.match(f.wrapper.find(".save-error").text(), /保存连接失败/);
    assert.equal(
      f.calls.filter(([, o]) => o.method === "POST")[1][1].json.config
        .playtimeThresholds[0].minutes,
      1503,
    );
    await f.wrapper.find(".save-error button").trigger("click");
    await flushPromises();
    assert.equal(attempts, 3);
    assert.equal(f.wrapper.find(".save-error").exists(), false);
  } finally {
    f.wrapper.unmount();
  }
});
test("promotion keeps time rules usable without QQ dependency and allows typed targets when groups fail", async () => {
  const f = await fixture(() => ({}), { available: false, groupsError: true });
  try {
    await flushPromises();
    assert.equal(f.wrapper.find(".switch input").element.disabled, true);
    assert.match(f.wrapper.find(".dependency-warning").text(), /QQ 绑定插件/);
    assert.match(f.wrapper.find(".groups-warning").text(), /游戏服离线/);
    assert.equal(
      f.wrapper.find('[aria-label="规则 1 目标权限组"]').element.tagName,
      "INPUT",
    );
    await f.wrapper.find('[aria-label="规则 1 目标权限组"]').setValue("custom");
    await sleep(550);
    await flushPromises();
    assert.equal(
      f.calls.find(([, o]) => o.method === "POST")[1].json.config
        .playtimeThresholds[0].targetGroup,
      "custom",
    );
  } finally {
    f.wrapper.unmount();
  }
});
test("promotion cancels debounced saves when page is unmounted", async () => {
  const f = await fixture();
  await flushPromises();
  await f.wrapper.find('[aria-label="规则 1 分"]').setValue(2);
  f.wrapper.unmount();
  await sleep(550);
  assert.equal(f.calls.filter(([, o]) => o.method === "POST").length, 0);
});

test("promotion protects unsaved changes on server switches, navigation and browser reload until saved", async () => {
  const f = await fixture();
  const previousConfirm = globalThis.confirm;
  let prompts = 0;
  globalThis.confirm = () => {
    prompts++;
    return false;
  };
  try {
    await flushPromises();
    assert.equal(f.host.leaveGuards.size, 1);
    await f.wrapper.find('[aria-label="规则 1 分"]').setValue(7);
    assert.equal(f.host.selectServer("beta"), false);
    assert.equal(f.host.state.serverId, "alpha");
    await f.router.push("/s/other");
    assert.equal(f.router.currentRoute.value.path, "/s/promotion");
    const reload = new window.Event("beforeunload", { cancelable: true });
    window.dispatchEvent(reload);
    assert.equal(reload.defaultPrevented, true);
    assert.equal(f.wrapper.find('[aria-label="规则 1 分"]').element.value, "7");
    await sleep(600);
    await flushPromises();
    assert.equal(
      f.calls.filter(([, opts]) => opts.method === "POST").length,
      1,
    );
    assert.equal(
      f.calls.find(([, opts]) => opts.method === "POST")[1].json.config
        .playtimeThresholds[0].minutes,
      1507,
    );
    const savedReload = new window.Event("beforeunload", { cancelable: true });
    window.dispatchEvent(savedReload);
    assert.equal(savedReload.defaultPrevented, false);
    assert.equal(f.host.selectServer("beta"), true);
    await flushPromises();
    assert.equal(f.wrapper.find('[aria-label="规则 1 分"]').element.value, "7");
    await f.router.push("/s/other");
    assert.equal(f.router.currentRoute.value.path, "/s/other");
    assert.equal(prompts, 2);
    assert.equal(f.host.leaveGuards.size, 0);
  } finally {
    f.wrapper.unmount();
    globalThis.confirm = previousConfirm;
  }
});

test("promotion keeps the leave guard active throughout saving and after a failed save", async () => {
  let rejectSave;
  const f = await fixture(
    () =>
      new Promise((_resolve, reject) => {
        rejectSave = reject;
      }),
  );
  const previousConfirm = globalThis.confirm;
  globalThis.confirm = () => false;
  try {
    await flushPromises();
    await f.wrapper.find('[aria-label="规则 1 分"]').setValue(7);
    await sleep(550);
    assert.equal(f.host.selectServer("beta"), false);
    rejectSave(new Error("保存失败"));
    await flushPromises();
    assert.match(f.wrapper.find(".save-error").text(), /保存失败/);
    assert.equal(f.host.selectServer("beta"), false);
    await f.router.push("/s/other");
    assert.equal(f.router.currentRoute.value.path, "/s/promotion");
  } finally {
    f.wrapper.unmount();
    globalThis.confirm = previousConfirm;
  }
});

test("promotion allows explicitly discarding pending edits and cleans up its guard", async () => {
  const f = await fixture();
  const previousConfirm = globalThis.confirm;
  globalThis.confirm = () => true;
  try {
    await flushPromises();
    await f.wrapper.find('[aria-label="规则 1 分"]').setValue(7);
    assert.equal(f.host.selectServer("beta"), true);
    await flushPromises();
    assert.equal(f.wrapper.find('[aria-label="规则 1 分"]').element.value, "1");
    await sleep(550);
    assert.equal(
      f.calls.filter(([, opts]) => opts.method === "POST").length,
      0,
    );
    f.wrapper.unmount();
    assert.equal(f.host.leaveGuards.size, 0);
    const reload = new window.Event("beforeunload", { cancelable: true });
    window.dispatchEvent(reload);
    assert.equal(reload.defaultPrevented, false);
  } finally {
    if (f.wrapper.exists()) f.wrapper.unmount();
    globalThis.confirm = previousConfirm;
  }
});

test("promotion explicitly saves fallback configuration after a corrupt-file read, retries failures and then becomes clean", async () => {
  let attempts = 0;
  const f = await fixture(
    () => {
      if (++attempts === 1) throw Error("磁盘写入失败");
      return {};
    },
    { configError: "配置文件不是合法 JSON；已按默认配置运行" },
  );
  const previousConfirm = globalThis.confirm;
  globalThis.confirm = () => false;
  try {
    await flushPromises();
    assert.match(f.wrapper.find(".save-error").text(), /不是合法 JSON/);
    assert.equal(f.host.selectServer("beta"), false);
    await sleep(550);
    assert.equal(attempts, 0);
    await f.wrapper.find(".save-error button").trigger("click");
    await flushPromises();
    assert.equal(attempts, 1);
    assert.match(f.wrapper.find(".save-error").text(), /磁盘写入失败/);
    assert.equal(f.host.selectServer("beta"), false);
    await f.wrapper.find(".save-error button").trigger("click");
    await flushPromises();
    assert.equal(attempts, 2);
    assert.equal(f.wrapper.find(".save-error").exists(), false);
    await f.router.push("/s/other");
    assert.equal(f.router.currentRoute.value.path, "/s/other");
    assert.equal(f.host.leaveGuards.size, 0);
  } finally {
    f.wrapper.unmount();
    globalThis.confirm = previousConfirm;
  }
});

test("切服后旧请求迟到，原编辑器复用时不能向新服重提或显示旧服回执", async () => {
  let resolveSave;
  const f = await fixture(() => new Promise(resolve => { resolveSave = resolve; }), { reuse: true });
  const previous = globalThis.confirm;
  globalThis.confirm = () => true;
  try {
    await flushPromises();
    await f.wrapper.find('[aria-label="规则 1 分"]').setValue(19);
    await sleep(560);
    const posts = () => f.calls.filter(([, opts]) => opts.method === "POST");
    assert.equal(posts()[0][1].headers["x-server-id"], "alpha");
    assert.equal(f.host.selectServer("beta"), true);
    await flushPromises();
    assert.equal(posts()[0][1].signal.aborted, true);
    resolveSave({ push: { servers: [{ id: "alpha", ok: false, error: "旧服写入失败" }] } });
    await flushPromises();
    assert.equal(f.wrapper.find(".push-results").exists(), false);
    assert.equal(f.wrapper.find('[aria-label="规则 1 分"]').element.value, "1");
    await sleep(550);
    assert.equal(posts().length, 1);
  } finally {
    globalThis.confirm = previous;
    f.wrapper.unmount();
  }
});
