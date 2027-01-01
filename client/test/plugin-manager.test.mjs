import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { PluginManager, createStyleLoader } from "../core/plugin-manager.js";
const manifest = (name = "test", version = 1) => ({
  name,
  enabled: true,
  clientApi: 2,
  client: `/${name}.js?v=${version}`,
  styles: [`/${name}.css?v=${version}`],
});
function fixture(importModule) {
  const registry = { pages: [], sections: [], columns: [], overviewPanels: [] },
    events = [],
    errors = [];
  const manager = new PluginManager({
    registry,
    importModule,
    loadStyle: async (url) => {
      events.push("load:" + url);
      return () => events.push("unload:" + url);
    },
    beforeDispose: async (name) => events.push("unmount:" + name),
    onError: (name, error) => errors.push([name, error.message]),
  });
  return { manager, registry, events, errors };
}

test('init contributions are plugin-owned, survive selected-server feature filtering and dispose on unload', async () => {
  const f = fixture(async () => ({ default: ctx => ctx.initStep({ id: 'setup', title: 'Custom setup', requires: ['test.settings'], component: {} }) }))
  f.manager.context.canFeature = () => false
  await f.manager.sync([manifest()])
  assert.equal(f.registry.initSteps[0].owner, 'test')
  assert.equal(f.registry.initSteps[0].key, 'test:setup')
  await f.manager.sync([])
  assert.equal(f.registry.initSteps.length, 0)
})

test('invalid initialization declarations roll back with their plugin', async () => {
  const f = fixture(async () => ({ default: ctx => ctx.initStep({ id: 'setup', title: 'Bad setup', requires: ['other.settings'], component: {} }) }))
  await f.manager.sync([manifest()])
  assert.equal(f.registry.initSteps.length, 0)
  assert.match(f.errors[0][1], /本插件的操作权限/)
})
test("disable removes routes, player extensions, listeners and CSS after unmount", async () => {
  let listener = true;
  const f = fixture(async () => ({
    default: (ctx) => {
      ctx.page({ id: "page", path: "/test", component: {} });
      ctx.playerSection({ id: "section", component: {} });
      ctx.playerColumn({ id: "column", component: {} });
      ctx.overviewPanel({ id: "bans", component: {} });
      ctx.onDispose(() => {
        listener = false;
      });
    },
  }));
  await f.manager.sync([manifest()]);
  assert.equal(f.registry.pages.length, 1);
  assert.equal(f.registry.overviewPanels.length, 1);
  await f.manager.sync([]);
  assert.deepEqual(f.registry, {
    pages: [],
    sections: [],
    columns: [],
    overviewPanels: [],
    initSteps: [],
    sidebar: [],
  });
  assert.equal(listener, false);
  assert.deepEqual(f.events, [
    "load:/test.css?v=1",
    "unmount:test",
    "unload:/test.css?v=1",
  ]);
});
test("same version does not load twice; update disposes old instance", async () => {
  let count = 0;
  const f = fixture(async () => ({
    default: (ctx) => {
      count++;
      ctx.page({ id: "page", path: "/test", component: {} });
    },
  }));
  await Promise.all([
    f.manager.sync([manifest()]),
    f.manager.sync([manifest()]),
  ]);
  assert.equal(count, 1);
  await f.manager.sync([manifest("test", 2)]);
  assert.equal(count, 2);
  assert.equal(f.registry.pages.length, 1);
  assert.ok(
    f.events.indexOf("unload:/test.css?v=1") <
      f.events.indexOf("load:/test.css?v=2"),
  );
});
test("failed setup rolls back partial registrations and does not block another plugin", async () => {
  const f = fixture(async (url) => ({
    default: (ctx) => {
      ctx.page({ id: "page", path: url, component: {} });
      if (url.startsWith("/bad")) throw new Error("failed");
    },
  }));
  await f.manager.sync([manifest("bad"), manifest("good")]);
  assert.equal(f.registry.pages.length, 1);
  assert.equal(f.registry.pages[0].owner, "good");
  assert.equal(f.errors[0][1], "failed");
  assert.ok(f.events.includes("unload:/bad.css?v=1"));
});
test("duplicate route is rejected without removing the first owner", async () => {
  const f = fixture(async () => ({
    default: (ctx) => ctx.page({ id: "page", path: "/same", component: {} }),
  }));
  await f.manager.sync([manifest("one"), manifest("two")]);
  assert.equal(f.registry.pages.length, 1);
  assert.equal(f.registry.pages[0].owner, "one");
  assert.match(f.errors[0][1], /重复页面/);
  await f.manager.clear();
});
test("legacy HTML plugins receive explicit incompatibility instead of executing", async () => {
  let imported = false;
  const f = fixture(async () => {
    imported = true;
  });
  await f.manager.sync([{ ...manifest(), clientApi: 1 }]);
  assert.equal(imported, false);
  assert.match(f.errors[0][1], /Vue/);
});
test("styles are shared, reference counted and removed after the last release", async () => {
  const document = new JSDOM("<head></head>").window.document;
  const load = createStyleLoader(document);
  const a = load("/shared.css"),
    b = load("/shared.css");
  assert.equal(document.querySelectorAll("link").length, 1);
  document
    .querySelector("link")
    .dispatchEvent(new document.defaultView.Event("load"));
  const releaseA = await a,
    releaseB = await b;
  releaseA();
  releaseA();
  assert.equal(document.querySelectorAll("link").length, 1);
  releaseB();
  assert.equal(document.querySelectorAll("link").length, 0);
});
test("stylesheet load failure leaves no link behind and can be retried", async () => {
  const document = new JSDOM("<head></head>").window.document;
  const load = createStyleLoader(document);
  const bad = load("/bad.css");
  document
    .querySelector("link")
    .dispatchEvent(new document.defaultView.Event("error"));
  await assert.rejects(bad, /样式加载失败/);
  assert.equal(document.querySelectorAll("link").length, 0);
  const retry = load("/bad.css");
  document
    .querySelector("link")
    .dispatchEvent(new document.defaultView.Event("load"));
  (await retry)();
  assert.equal(document.querySelectorAll("link").length, 0);
});

test("server deployment status changes keep mounted frontend and CSS intact", async () => {
  let count = 0;
  const f = fixture(async () => ({
    default: () => {
      count++;
    },
  }));
  await f.manager.sync([
    { ...manifest(), status: 1, servers: { a: { status: 1 } } },
  ]);
  await f.manager.sync([
    { ...manifest(), status: 2, servers: { a: { status: 2 } } },
  ]);
  assert.equal(count, 1);
  assert.deepEqual(f.events, ["load:/test.css?v=1"]);
});

test("runtime page removal releases route and sidebar, allows re-registration and stays owner scoped", async () => {
  const contexts = {},
    removed = [];
  const f = fixture(async (url) => ({
    default: (ctx) => {
      contexts[url.split("/")[1].split(".")[0]] = ctx;
    },
  }));
  f.manager.context.addRoute = (page) => () => removed.push(page.key);
  await f.manager.sync([manifest("one"), manifest("two")]);
  const page = {
    id: "dynamic",
    title: "配置",
    path: "/dynamic",
    component: {},
  };
  contexts.one.page(page);
  assert.equal(contexts.two.removePage("one:dynamic"), false);
  assert.equal(f.registry.pages.length, 1);
  assert.equal(contexts.one.removePage("dynamic"), true);
  assert.equal(contexts.one.removePage("dynamic"), false);
  assert.equal(f.registry.sidebar.length, 0);
  contexts.one.page(page);
  await f.manager.clear();
  assert.deepEqual(removed, ["one:dynamic", "one:dynamic"]);
  assert.equal(f.registry.pages.length, 0);
  assert.throws(() => contexts.one.page(page), /已停用/);
});

test("failed page sidebar registration rolls back the page and route", async () => {
  let removed = 0;
  const f = fixture(async () => ({
    default: (ctx) =>
      ctx.page({
        id: "broken",
        path: "/broken",
        component: {},
        sidebar: { order: NaN },
      }),
  }));
  f.manager.context.addRoute = () => () => removed++;
  await f.manager.sync([manifest()]);
  assert.equal(f.errors.length, 1);
  assert.equal(f.registry.pages.length, 0);
  assert.equal(removed, 1);
});

test("plugin re-import flags its registry gap so readers can ignore the empty window", async () => {
  const state = { pluginsReconciling: false };
  const seen = [];
  let f;
  f = fixture(async () => ({
    default: (ctx) => {
      seen.push([state.pluginsReconciling, f.registry.initSteps.length]);
      ctx.initStep({
        id: "setup",
        title: "Custom setup",
        requires: ["test.settings"],
        component: {},
      });
    },
  }));
  f.manager.context.state = state;
  f.manager.context.accessSignature = () => "server-a";
  await f.manager.sync([manifest()]);
  assert.deepEqual(seen, [[true, 0]], "imports run inside the flagged window");
  assert.equal(state.pluginsReconciling, false);
  assert.equal(f.registry.initSteps.length, 1);

  const during = [];
  f.manager.beforeDispose = async () =>
    during.push([state.pluginsReconciling, f.registry.initSteps.length]);
  f.manager.context.accessSignature = () => "server-b";
  await f.manager.sync([manifest()]);
  assert.deepEqual(
    during,
    [[true, 1]],
    "switching servers unloads the old generation inside the flagged window",
  );
  assert.equal(state.pluginsReconciling, false);
  assert.equal(f.registry.initSteps.length, 1);
});
