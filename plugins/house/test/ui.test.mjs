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
  "history",
  "location",
])
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value: key === "window" ? dom : dom[key],
  });
globalThis.confirm = () => true;
globalThis.getComputedStyle = dom.getComputedStyle.bind(dom);
let mount,
  flushPromises,
  reactive,
  h,
  RouterView,
  createRouter,
  createMemoryHistory,
  House,
  TilePreview,
  registerHouse;
before(async () => {
  const { build } = await import("vite"),
    { default: vue } = await import("@vitejs/plugin-vue");
  await build({
    configFile: false,
    logLevel: "error",
    plugins: [vue()],
    resolve: { alias: { "@tsweb/client": path.resolve("client/sdk.js") } },
    build: {
      outDir: "tmp/house-ui-test",
      emptyOutDir: true,
      lib: {
        entry: path.resolve("plugins/house/test/fixtures/ui-entry.js"),
        formats: ["es"],
        fileName: () => "views.mjs",
      },
      rollupOptions: { external: ["vue", "vue-router"] },
    },
  });
  ({ mount, flushPromises } = await import("@vue/test-utils"));
  ({ reactive, h } = await import("vue"));
  ({ RouterView, createRouter, createMemoryHistory } =
    await import("vue-router"));
  ({ House, registerHouse, TilePreview } =
    await import("../../../tmp/house-ui-test/views.mjs"));
});
const house = (name) => ({
  name,
  authorName: "builder",
  author: "1",
  area: { x: 10, y: 20, width: 30, height: 15 },
  permissions: { entry: 1 },
  ownerNames: ["owner"],
  owners: ["2"],
  userNames: ["friend"],
  users: ["3"],
  tp: { x: 20, y: 25 },
  commands: [
    {
      command: "/say {player}",
      enabled: true,
      escape: true,
      asSelf: true,
      bypass: false,
    },
  ],
});
const saved = (file) => ({
  file,
  name: file,
  width: 3,
  height: 2,
  sizeBytes: 800,
  author: "builder",
});
const preview = (file) => ({
  previewId: file,
  width: 3,
  height: 2,
  meta: { author: "builder", entities: 0 },
  map: { base64: "png" },
  snapshot: {
    format: "tsweb-tiles-v1",
    width: 3,
    height: 2,
    chunkSize: 128,
    recordBytes: 16,
    chunks: {},
    lazy: true,
    live: false,
  },
});
async function setup(t, { archives = false, handler } = {}) {
  const calls = [],
    host = {
      state: reactive({ serverId: "one", disposing: [] }),
      leaveGuards: new Set(),
      canFeature: () => true,
      api: async (url, options) => {
        calls.push({ url, options });
        const custom = handler?.(url, options);
        if (custom !== undefined) return custom;
        if (url.endsWith("/config"))
          return { world: "42", enabled: true, width: 200, height: 100 };
        if (url.includes("/houses?"))
          return { items: [house("A"), house("B")], total: 2 };
        if (url.endsWith("/map"))
          return {
            state: "completed",
            result: {
              world: "42",
              width: 200,
              height: 100,
              map: { tiled: true },
              snapshot: { lazy: false },
            },
          };
        if (url.includes("/files?"))
          return { items: [saved("one.tsb"), saved("two.trb")], total: 2 };
        if (url.includes("/preview?"))
          return preview(new URL("http://test" + url).searchParams.get("file"));
        if (url.includes("/preview/chunk")) return { base64: "saved-chunk" };
        if (url.endsWith("/commands") || url.endsWith("/settings"))
          return { success: true };
        if (url.endsWith("/players"))
          return { players: [{ name: "player", tileX: 10, tileY: 15 }] };
        throw Error("unexpected " + url);
      },
    };
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/s/house", component: House },
      { path: "/s/house/buildings", component: House },
    ],
  });
  await router.push(archives ? "/s/house/buildings" : "/s/house");
  await router.isReady();
  const wrapper = mount(
    { render: () => h(RouterView) },
    {
      global: {
        plugins: [router],
        provide: { [Symbol.for("tsweb.vue.host")]: host },
        stubs: {
          TilePreview: true,
          HouseListThumbnail: true,
          ClientMapLayer: true,
          Teleport: true,
        },
      },
    },
  );
  t.after(() => wrapper.unmount());
  await flushPromises();
  return { wrapper, host, calls, router };
}
const button = (wrapper, text) => {
  const found = wrapper.findAll("button").find((b) => b.text() === text);
  assert(found, `button ${text}`);
  return found;
};
test("house split view retains original details and saves an empty command list", async (t) => {
  const { wrapper, calls } = await setup(t);
  assert.equal(wrapper.get(".detail-title h2").text(), "A");
  assert(wrapper.text().includes("owner"));
  assert(wrapper.text().includes("friend"));
  assert(wrapper.find(".position-map svg").exists());
  assert(wrapper.find("tile-preview-stub").exists());
  await button(wrapper, "清空").trigger("click");
  await button(wrapper, "保存指令").trigger("click");
  await flushPromises();
  const save = calls.find((c) => c.url.endsWith("/commands"));
  assert.deepEqual(save.options.json.commands, []);
  assert.equal(save.options.json.world, "42");
  assert(wrapper.text().includes("进入指令已保存"));
});
test("dirty house selection is guarded and a failed save releases the controls", async (t) => {
  const { wrapper } = await setup(t, {
    handler: (url) =>
      url.endsWith("/commands")
        ? Promise.reject(Error("save failed"))
        : undefined,
  });
  await wrapper.get(".command-input textarea").setValue("/changed");
  globalThis.confirm = () => false;
  t.after(() => (globalThis.confirm = () => true));
  await wrapper.findAll(".house-row")[1].trigger("click");
  assert.equal(wrapper.get(".detail-title h2").text(), "A");
  await button(wrapper, "保存指令").trigger("click");
  await flushPromises();
  assert(wrapper.text().includes("save failed"));
  assert.equal(button(wrapper, "保存指令").attributes("disabled"), undefined);
});
test("local and backend archives both bind saved tile loaders; backend works with the game offline", async (t) => {
  const { wrapper, calls } = await setup(t, {
    archives: true,
    handler: (url) =>
      url.endsWith("/config")
        ? Promise.reject(Error("server offline"))
        : undefined,
  });
  assert(wrapper.find("tile-preview-stub").exists());
  await button(wrapper, "后端存档").trigger("click");
  await flushPromises();
  const tile = wrapper.findComponent({ name: "TilePreview" });
  const data = tile.props("data");
  assert.equal(data.previewId, "one.tsb");
  assert.equal(await data.snapshot.loadChunk(0, 0), "saved-chunk");
  assert(calls.some((c) => c.url.includes("preview?source=local")));
  assert(calls.some((c) => c.url.includes("preview?source=backend")));
  assert(wrapper.text().includes("后端存档仍可独立预览"));
  assert(!calls.some((c) => c.url.endsWith("/map")));
});
test("late archive selection and server responses never replace the current preview", async (t) => {
  let resolve;
  const { wrapper, host } = await setup(t, {
    archives: true,
    handler: (url) =>
      url.includes("preview?") && url.includes("one.tsb")
        ? new Promise((r) => {
            resolve = r;
          })
        : undefined,
  });
  await wrapper.findAll(".house-row")[1].trigger("click");
  await flushPromises();
  assert.equal(
    wrapper.findComponent({ name: "TilePreview" }).props("data").previewId,
    "two.trb",
  );
  resolve(preview("stale"));
  await flushPromises();
  assert.equal(
    wrapper.findComponent({ name: "TilePreview" }).props("data").previewId,
    "two.trb",
  );
  host.state.serverId = "two";
  await flushPromises();
  assert(!wrapper.find("tile-preview-stub").exists());
});
test("failed backend import releases busy state and keeps placement for retry", async (t) => {
  const { wrapper } = await setup(t, {
    archives: true,
    handler: (url) =>
      url.endsWith("/import")
        ? Promise.reject(Error("out of bounds"))
        : undefined,
  });
  await button(wrapper, "后端存档").trigger("click");
  await flushPromises();
  await button(wrapper, "导入世界").trigger("click");
  await flushPromises();
  const modal = wrapper.get('[role="dialog"]');
  await modal.get('input[placeholder="例如 1200, 450"]').setValue("50,20");
  await modal.get('input[type="checkbox"]').setValue(true);
  await modal.get("form").trigger("submit");
  await flushPromises();
  const updated = wrapper.get('[role="dialog"]');
  assert(updated.text().includes("out of bounds"));
  assert.equal(
    button(updated, "确认覆盖并导入").attributes("disabled"),
    undefined,
  );
  assert.equal(
    updated.get('input[placeholder="例如 1200, 450"]').element.value,
    "50,20",
  );
});
test("House registration exposes two permission-aware pages without History", () => {
  const pages = [],
    links = [];
  registerHouse({
    page: (p) => pages.push(p),
    navigation: { ensureGroup: () => "more", link: (p) => links.push(p) },
  });
  assert.deepEqual(
    pages.map((p) => p.feature),
    ["house:houses", "house:buildings"],
  );
  assert.equal(links.length, 2);
  assert(pages.every((p) => p.component === House));
});

test("a late local file list cannot replace backend results after switching source", async (t) => {
  let resolve;
  const { wrapper } = await setup(t, {
    archives: true,
    handler: (url) =>
      url.includes("/files?source=local")
        ? new Promise((r) => {
            resolve = r;
          })
        : undefined,
  });
  await button(wrapper, "后端存档").trigger("click");
  await flushPromises();
  assert.equal(wrapper.get(".detail-title h2").text(), "one.tsb");
  resolve({ items: [saved("stale-local.tsb")], total: 1 });
  await flushPromises();
  assert.equal(wrapper.get(".detail-title h2").text(), "one.tsb");
  assert(!wrapper.text().includes("stale-local.tsb"));
});

test("settings and command tabs retain independent drafts and save only changed settings", async (t) => {
  const { wrapper, calls } = await setup(t);
  const tabs = wrapper.get(".detail-tabs");
  await tabs.findAll("button")[1].trigger("click");
  assert(wrapper.get(".settings-editor").isVisible());
  assert(!wrapper.get(".command-section").isVisible());
  await wrapper.get('input[aria-label="允许打开箱子"]').setValue(true);
  await tabs.findAll("button")[2].trigger("click");
  await wrapper.get(".command-input textarea").setValue("/unsaved command");
  await tabs.findAll("button")[1].trigger("click");
  await button(wrapper, "保存参数").trigger("click");
  await flushPromises();
  const save = calls.find((c) => c.url.endsWith("/settings"));
  assert.deepEqual(save.options.json, {
    name: "A",
    world: "42",
    settings: { chest: true },
  });
  assert(wrapper.text().includes("房屋参数已保存"));
  assert.equal(
    wrapper.get(".command-input textarea").element.value,
    "/unsaved command",
  );
  assert(wrapper.find('[aria-label="指令未保存"]').exists());
  assert(!wrapper.find('[aria-label="参数未保存"]').exists());
});

test("failed settings save retains its draft, releases controls and guards house switching", async (t) => {
  const { wrapper } = await setup(t, {
    handler: (url) =>
      url.endsWith("/settings")
        ? Promise.reject(Error("settings failed"))
        : undefined,
  });
  await wrapper.get('input[aria-label="允许进入"]').setValue(false);
  await button(wrapper, "保存参数").trigger("click");
  await flushPromises();
  assert(wrapper.text().includes("settings failed"));
  assert.equal(
    wrapper.get('input[aria-label="允许进入"]').element.checked,
    false,
  );
  assert.equal(button(wrapper, "保存参数").attributes("disabled"), undefined);
  globalThis.confirm = () => false;
  t.after(() => (globalThis.confirm = () => true));
  await wrapper.findAll(".house-row")[1].trigger("click");
  assert.equal(wrapper.get(".detail-title h2").text(), "A");
  await button(wrapper.get(".settings-editor"), "撤销修改").trigger("click");
  assert.equal(
    wrapper.get('input[aria-label="允许进入"]').element.checked,
    true,
  );
});

test("command editor inserts at caret, duplicates, changes identity and saves with keyboard", async (t) => {
  const { wrapper, calls } = await setup(t);
  await wrapper.get(".detail-tabs").findAll("button")[2].trigger("click");
  const text = wrapper.get(".command-input textarea");
  await text.setValue("/say hi");
  text.element.setSelectionRange(5, 7);
  await button(wrapper.get(".command-row"), "{house}").trigger("click");
  await flushPromises();
  assert.equal(text.element.value, "/say {house}");
  await button(wrapper.get(".command-row"), "复制").trigger("click");
  await flushPromises();
  assert.equal(wrapper.findAll(".command-row").length, 2);
  await wrapper.findAll(".command-row")[1].get("select").setValue("false");
  await wrapper
    .findAll(".command-row")[1]
    .get("textarea")
    .trigger("keydown", { key: "Enter", ctrlKey: true });
  await flushPromises();
  const payload = calls.find((c) => c.url.endsWith("/commands")).options.json;
  assert.equal(payload.commands[1].asSelf, false);
  assert.equal(payload.commands[1].bypass, false);
  assert.equal(payload.commands[0].command, "/say {house}");
  assert.equal(wrapper.find('[aria-label="指令未保存"]').exists(), false);
});

test("house bounds have four corner marks, coordinates and a thumbnail outline", async (t) => {
  globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  globalThis.cancelAnimationFrame = clearTimeout;
  const wrapper = mount(TilePreview, {
    props: {
      data: { width: 200, height: 100 },
      bounds: { x: 10, y: 20, width: 30, height: 15 },
      boundaryLabel: "房屋边界",
    },
    global: { stubs: { ClientMapLayer: true } },
  });
  t.after(() => wrapper.unmount());
  await flushPromises();
  assert.equal(wrapper.findAll(".boundary-corner").length, 4);
  assert(wrapper.get(".boundary-label").text().includes("房屋边界"));
  assert(wrapper.get(".boundary-coordinates").text().includes("右下 39, 34"));
  await wrapper.setProps({ thumbnail: true });
  assert(wrapper.find(".preview-boundary").exists());
  assert(!wrapper.find(".boundary-coordinates").exists());
});

test("members page paginates, searches and persists only the requested role while retaining drafts", async (t) => {
  const fixture = {
    ...house("A"),
    users: Array.from({ length: 10 }, (_, i) => String(i + 10)),
    userNames: Array.from({ length: 10 }, (_, i) => "member" + i),
  };
  const { wrapper, calls } = await setup(t, {
    handler: (url, options) => {
      if (url.includes("/houses?"))
        return { items: [fixture, house("B")], total: 2 };
      if (url.endsWith("/members")) {
        assert.equal(options.json.action, "add");
        return {
          success: true,
          house: {
            ...fixture,
            users: [...fixture.users, "22"],
            userNames: [...fixture.userNames, "new member"],
          },
        };
      }
    },
  });
  assert.equal(wrapper.find(".house-content .house-facts").exists(), false);
  assert.equal(wrapper.find(".permission-list").exists(), false);
  assert.deepEqual(
    wrapper.findComponent({ name: "TilePreview" }).props("markers"),
    [{ id: "teleport", label: "传送点", x: 20, y: 25 }],
  );
  await wrapper.get(".command-input textarea").setValue("/keep draft");
  await button(wrapper.get(".detail-tabs"), "成员管理").trigger("click");
  const editor = wrapper.get(".members-editor");
  assert.equal(editor.findAll(".member-rows li").length, 8);
  await button(editor, "下一页").trigger("click");
  assert.equal(editor.findAll(".member-rows li").length, 3);
  await editor.get('input[aria-label="查找成员"]').setValue("member9");
  assert.equal(editor.findAll(".member-rows li").length, 1);
  await editor.get(".member-add input").setValue("new member");
  await editor.get(".member-add").trigger("submit");
  await flushPromises();
  assert.deepEqual(calls.find((c) => c.url.endsWith("/members")).options.json, {
    name: "A",
    world: "42",
    role: "user",
    action: "add",
    accountName: "new member",
  });
  assert.equal(editor.get(".member-add input").element.value, "");
  assert.equal(
    wrapper.get(".command-input textarea").element.value,
    "/keep draft",
  );
  assert(wrapper.find('[aria-label="指令未保存"]').exists());
});

test("member errors retain input, removal uses account IDs and ownership transfer needs confirmation", async (t) => {
  const { wrapper, calls } = await setup(t, {
    handler: (url) =>
      url.endsWith("/members")
        ? Promise.reject(Error("member save failed"))
        : undefined,
  });
  const editor = wrapper.get(".members-editor");
  await editor.get(".member-add input").setValue("unknown");
  await editor.get(".member-add").trigger("submit");
  await flushPromises();
  assert(wrapper.text().includes("member save failed"));
  assert.equal(editor.get(".member-add input").element.value, "unknown");
  assert.equal(button(editor, "添加").attributes("disabled"), undefined);
  await editor.get(".member-rows button").trigger("click");
  await flushPromises();
  assert.deepEqual(
    calls.filter((c) => c.url.endsWith("/members"))[1].options.json,
    { name: "A", world: "42", role: "owner", action: "remove", accountId: "2" },
  );
  await button(editor, "更换房主").trigger("click");
  await editor.get(".author-transfer input").setValue("next owner");
  globalThis.confirm = () => false;
  t.after(() => (globalThis.confirm = () => true));
  await editor.get(".author-transfer").trigger("submit");
  assert.equal(calls.filter((c) => c.url.endsWith("/members")).length, 2);
  globalThis.confirm = () => true;
  await editor.get(".author-transfer").trigger("submit");
  await flushPromises();
  assert.equal(
    calls.filter((c) => c.url.endsWith("/members"))[2].options.json.action,
    "transfer",
  );
});

test("teleport markers follow pan and zoom projection and hidden markers do not overflow the canvas", async (t) => {
  const wrapper = mount(TilePreview, {
    props: {
      data: { width: 200, height: 100 },
      bounds: { x: 10, y: 20, width: 30, height: 15 },
      markers: [
        { id: "tp", label: "传送点", x: 20, y: 25 },
        { id: "outside", label: "图外", x: 199, y: 99 },
      ],
      showStatus: false,
    },
    global: { stubs: { ClientMapLayer: true } },
  });
  t.after(() => wrapper.unmount());
  await flushPromises();
  assert.equal(wrapper.findAll(".preview-point").length, 1);
  const marker = wrapper.get(".preview-point");
  assert.equal(marker.attributes("aria-label"), "传送点 20, 25");
  const old = marker.element.style.left;
  await button(wrapper, "＋").trigger("click");
  assert.notEqual(marker.element.style.left, old);
  assert(!wrapper.find(".preview-status").exists());
});
