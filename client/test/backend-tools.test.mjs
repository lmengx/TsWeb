import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { JSDOM } from "jsdom";
import { PluginManager } from "../core/plugin-manager.js";
import { collectSidebar, sidebarTree, navigationPages } from "../core/sidebar.js";
import { AccessControl } from "../../plugins/accounts/access-control.js";
import attributes from "../../plugins/account-attributes/access.js";
import automation from "../../plugins/automation/access.js";
import { Workflows } from "../../plugins/automation/workflows.js";

test("后端入口不依赖当前服，子管理员仍只能操作绑定服", () => {
  const access = new AccessControl({ canAccessServer: () => true });
  const user = { usergroup: "subadmin", serverPermissions: {
    A: ["automation.manage", "account-attributes.manage"],
    B: ["base.terminal"],
  } };
  for (const contract of [automation, attributes]) {
    const app = access.policyApp({ get() {}, post() {} }, contract);
    for (const action of contract.actions)
      app[action.method.toLowerCase()](action.path, () => {});
    for (const feature of contract.features) {
      const expected = contract !== automation || feature.id === "automation:manage";
      assert.equal(access.context(user, "B").features[feature.id], expected);
    }
    for (const action of contract.actions) {
      const rule = access.action(action.id);
      const granted = !["automation.storage", "automation.cloud"].includes(action.id);
      assert.equal(access.authorizeServer(user, rule, "A"), granted);
      assert.equal(access.authorizeServer(user, rule, "B"), false);
    }
  }
  const fake = { ctx: { auth: { access }, servers: { getRaw: id => ({ id }) } } };
  assert.equal(Workflows.prototype.allowed.call(fake, user, "A"), true);
  assert.equal(Workflows.prototype.allowed.call(fake, user, "B"), false);
});

test("后端只注册账号属性和开档与备份，备份库复用主操作服并保留任务草稿", async t => {
  const dom = new JSDOM('<body><div id="tsweb-overlays"></div></body>', { url: "http://localhost/" }).window;
  for (const key of ["window","document","Document","ShadowRoot","Element","HTMLElement","SVGElement","Node","Event","history","location"])
    Object.defineProperty(globalThis, key, { configurable: true, value: dom[key] });
  t.after(() => dom.close());
  const { build } = await import("vite");
  const { default: vue } = await import("@vitejs/plugin-vue");
  const { mount, flushPromises } = await import("@vue/test-utils");
  const { reactive } = await import("vue");
  const registry = { pages: [], sidebar: [], sections: [], columns: [], overviewPanels: [] };
  const modules = {};
  for (const name of ["automation", "account-attributes"]) {
    const result = await build({
      configFile: false, logLevel: "error", plugins: [vue()],
      resolve: { alias: { "@tsweb/client": path.resolve("client/sdk.js") } },
      build: { write: false, lib: { entry: path.resolve("plugins", name, "ui/index.js"), formats: ["es"] },
        rollupOptions: { external: ["vue","vue-router"], output: { paths: id => import.meta.resolve(id) } } },
    });
    const code = (Array.isArray(result) ? result[0] : result).output.find(f => f.isEntry).code;
    modules[name] = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
  }
  const manager = new PluginManager({ registry, context: { canFeature: () => true },
    loadStyle: async () => () => {}, importModule: async url => modules[url] });
  t.after(() => manager.clear());
  await manager.sync(Object.keys(modules).map(name => ({ name, client: name, clientApi: 2, enabled: true })));
  const nodes = sidebarTree(collectSidebar(registry.pages, registry.sidebar), registry.pages);
  assert.deepEqual(nodes.map(n => [n.section, n.route.path]), [
    ["backend", "/b/account-attributes"], ["backend", "/b/automation"],
  ]);
  assert.equal(navigationPages(registry.pages).length, 0);
  const calls = [];
  const state = reactive({ serverId: "A" });
  const host = { state, api: async (url, options) => {
    const id = options.headers["x-server-id"];
    calls.push([url, id]);
    if (url.endsWith("/workspace"))
      return { servers: [{ id, name: id, online: true }], actions: [], jobs: [], presets: [], canConnect: id === "A" };
    assert.equal(url, "/api/automation/storage");
    assert.equal(options.json.action, "list");
    return { items: [], folder: "test" };
  } };
  const view = mount(nodes[1].route.component, { global: {
    provide: { [Symbol.for("tsweb.vue.host")]: host }, stubs: { WorldScene: true },
  } });
  t.after(() => view.unmount());
  await flushPromises();
  await view.findAll(".tabs button")[1].trigger("click");
  await view.find(".next").trigger("click");
  await view.find(".timing input").setValue(124);
  await view.find(".workspace-tabs .library-link").trigger("click");
  await flushPromises();
  assert.match(view.text(), /暂无备份/);
  assert.deepEqual(calls.at(-1), ["/api/automation/storage","A"]);
  await view.find(".workspace-tabs button").trigger("click");
  await flushPromises();
  assert.equal(view.find(".timing input").element.value, "124");
  await view.find(".back").trigger("click");
  assert.equal(view.findAll(".tabs button")[1].attributes("aria-pressed"), "true");
  state.serverId = "B";
  await flushPromises();
  assert.equal(view.find(".workspace-tabs").exists(), false);
  assert.equal(view.find(".library").exists(), false);
  assert.deepEqual(calls.at(-1), ["/api/automation/workspace","B"]);

  await t.test("单项授权只显示对应工作区，配置权限不读取备份库", async () => {
    for (const grant of ["cloud", "reset", "backup"]) {
      const permissions = { cloud: false, backup: false, reset: false, storage: false, [grant]: true };
      const requested = [];
      const host = { state: reactive({ serverId: "A" }), api: async (url, opts) => {
        requested.push(url);
        if (url.endsWith("/workspace")) return {
          servers: [{ id:"A", name:"测试服", online:true, permissions }], permissions,
          presets:[], actions:[], jobs:[], canConnect:false,
        };
        if (url.endsWith("/cloud") && opts.json.action === "status") return { configured:false, jobs:[] };
        throw Error(url);
      }};
      const view = mount(nodes[1].route.component, { global: {
        provide: { [Symbol.for("tsweb.vue.host")]: host }, stubs: { WorldScene:true },
      }});
      try {
        await flushPromises();
        assert.equal(view.find(".cloud").exists(), grant === "cloud");
        assert.equal(view.find(".compose").exists(), grant !== "cloud");
        assert.equal(view.find("input[type=file]").exists(), grant === "reset");
        assert.equal(view.find(".backup-note").exists(), grant === "backup");
        assert.equal(view.find(".manual,.library-link,.storage-trigger,.tabs").exists(), false);
        assert.ok(!requested.some(url => url.endsWith("/storage")));
      } finally { view.unmount(); }
    }
  });

  await t.test("分步开档只在最后确认时提交，切服后不沿用方案或预检", async () => {
    const actions = ["base.characters", "house.clear", "anti-cheat.logs", "base.logs", "base.backups"];
    const posts = [];
    const state = reactive({ serverId: "A" });
    const host = { state, api: async (url, { headers, json }) => {
      const id = headers["x-server-id"];
      const op = url.split("/").at(-1);
      if (op === "workspace") return {
        servers: [{ id, name: id, online: true }], jobs: [], presets: [],
        actions: (id === "A" ? actions : actions.slice(2)).map(id => ({ id })),
      };
      if (op === "workspace?job=review-4") return {
        job: { id:"review-4", status:"running", kind:"reset", step:"维护前广播" }, upload:null,
      };
      posts.push({ op, id, json });
      if (op === "preset") return { presets: [json] };
      if (op === "upload") return { sha: "sample" };
      if (op === "preview") return { token: "review-" + posts.length, targets: [], groups: [] };
      if (op === "submit") return { id:json.token, kind:"reset", status:"scheduled" };
      throw Error(op);
    }};
    const wizard = mount(nodes[1].route.component, { global: {
      provide: { [Symbol.for("tsweb.vue.host")]: host },
      stubs: { WorldScene: true, UiModal: { template: "<div><slot /></div>" } },
    }});
    const click = async selector => { await wizard.get(selector).trigger("click"); await flushPromises(); };
    const enter = async () => {
      await flushPromises();
      const picker = wizard.get("input[type=file]");
      Object.defineProperty(picker.element, "files", { value: [new dom.File(["x"], "sample.wld")] });
      await picker.trigger("change");
      await click(".next");
    };
    try {
      await enter();
      assert.deepEqual(wizard.findAll(".checks input:checked").map(c => c.element.value), actions.slice(0, 3));
      assert.equal(wizard.get(".timing input").element.value, "60");
      await click(".presets button:last-child");
      assert.equal(wizard.findAll(".checks input:checked").length, 0);
      assert.equal(wizard.get(".timing input").element.value, "30");
      await wizard.get(".timing input").setValue(45);
      await click(".save-preset");
      await wizard.get(".preset-editor input").setValue("周末");
      await click(".preset-editor .primary");
      assert.deepEqual(posts, [{ op:"preset", id:"A", json:{ name:"周末", remove:false, actions:[], notice:45 } }]);
      assert.equal(wizard.find(".submit").exists(), false);
      await click(".preview");
      assert.deepEqual(posts.map(p => p.op), ["preset","upload","preview"]);
      assert.match(wizard.get(".plan-review").text(), /周末/);
      await click(".back");
      assert.equal(wizard.find(".submit").exists(), false);
      await click(".presets button:first-child");
      await click(".preview");
      assert.deepEqual(posts.at(-1).json.actions, actions.slice(0, 3));
      await click(".submit");
      assert.deepEqual(posts.map(p => p.op), ["preset","upload","preview","preview","submit"]);
      assert.deepEqual(posts.at(-1).json, {token:"review-4", due:null});
      assert.match(wizard.get(".job-progress").text(), /维护前广播/);
      state.serverId = "B";
      await enter();
      assert.equal(wizard.find(".job-progress").exists(), false);
      assert.equal(wizard.find(".use-saved").exists(), false);
      assert.equal(wizard.get(".presets button:first-child").element.disabled, true);
      assert.equal(wizard.get(".presets button:last-child").attributes("aria-pressed"), "true");
    } finally { wizard.unmount(); }
  });
});
