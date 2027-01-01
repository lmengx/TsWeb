import { test, before, after } from "node:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import path from "node:path";
import { JSDOM } from "jsdom";
import { outlinePath } from "../ui/outline.js";
const dom = new JSDOM('<html><body><div id="tsweb-overlays" class="tsweb-ui"></div></body></html>', {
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
])
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value: key === "window" ? dom : dom[key],
  });
let mount,
  flushPromises,
  reactive,
  History,
  RollbackPreview,
  RollbackComparison,
  registerHistory,
  ChestReview,
  ChestMap,
  HistoryMap,
  WorldEditDemo;
const oldFetch = globalThis.fetch;
let outDir;
after(async () => {
  if (outDir) await rm(outDir, { recursive: true, force: true });
});
before(async () => {
  const { build } = await import("vite"),
    { default: vue } = await import("@vitejs/plugin-vue");
  await mkdir(path.resolve("tmp"), { recursive: true });
  outDir = await mkdtemp(path.resolve("tmp/history-ui-test-"));
  await build({
    configFile: false,
    logLevel: "error",
    plugins: [vue()],
    resolve: { alias: { "@tsweb/client": path.resolve("client/sdk.js") } },
    build: {
      outDir,
      emptyOutDir: true,
      lib: {
        entry: path.resolve("plugins/history/test/fixtures/ui-entry.js"),
        formats: ["es"],
        fileName: () => "views.mjs",
      },
      rollupOptions: { external: ["vue", "vue-router"] },
    },
  });
  ({ mount, flushPromises } = await import("@vue/test-utils"));
  ({ reactive } = await import("vue"));
  ({
    History,
    RollbackPreview,
    RollbackComparison,
    registerHistory,
    ChestReview,
    ChestMap,
    HistoryMap,
    WorldEditDemo,
  } = await import(pathToFileURL(path.join(outDir, "views.mjs")).href));
});

test("rollback compares unobstructed snapshots, with optional joined outlines on both sides", async t => {
  const fields = Object.fromEntries(
    "active type wall frameX frameY slope half paint wallPaint liquid liquidType red blue green yellow actuator inactive invisible wallInvisible bright wallBright"
      .split(" ").map(key => [key, "0"]),
  );
  const rows = [0,1,2].map(i => ({
    x: 20, y: i + 20,
    current: { fields: { ...fields, active: i < 2 ? "1" : "0", frameX: "18" } },
    target: { fields },
  }));
  const wrapper = mount(RollbackComparison, {
    props: { rows, map: { width:100, height:100, snapshot:{} } },
    global: { stubs: { WorldSnapshotLayer:true } },
  });
  t.after(() => wrapper.unmount());
  const toggle = wrapper.get('[role="switch"]');
  assert.equal(toggle.attributes("aria-checked"), "false");
  assert.equal(wrapper.find(".scene-pair path, .scene-pair rect").exists(), false);
  for (const layer of wrapper.findAllComponents({ name:"WorldSnapshotLayer" })) {
    assert.equal(layer.props("snapshot").showGrid, false);
  }
  await toggle.trigger("click");
  const outlines = wrapper.findAll(".scene-pair path");
  assert.equal(outlines.length, 2);
  for (const outline of outlines) {
    assert.equal(outline.attributes("d"), "M20 20H21V22H20Z");
    assert.equal(outline.attributes("fill"), "none");
  }
  await toggle.trigger("click");
  assert.equal(wrapper.find(".scene-pair path").exists(), false);
});

test("a conflict at the far edge does not hijack the initial rollback camera or the counts", async t => {
  const selection = { x:1599, y:223, width:72, height:47 };
  const conflict = { id:"outside", reason:"跨选区" };
  const fields = Object.fromEntries(
    "active type wall frameX frameY slope half paint wallPaint liquid liquidType red blue green yellow actuator inactive invisible wallInvisible bright wallBright"
      .split(" ").map(key => [key, "0"]),
  );
  const current = {fields:{...fields,active:"1"}}, target = {fields};
  const rows = [
    {x:1599,y:236,current,target},
    {x:1600,y:254,current,target},
    {x:1669,y:260,current,target},
    ...[1670,1671].map(x => ({x,y:260,current,target:current,proposed:target,skipped:true,conflictId:"outside"})),
  ];
  const wrapper = mount(RollbackComparison, {
    props: {rows, selection, conflict, map:{width:1750,height:1000,snapshot:{}}},
    global: {stubs:{WorldSnapshotLayer:true}},
  });
  t.after(()=>wrapper.unmount());
  const menu = wrapper.get('[aria-label="预览区域"]');
  assert.equal(menu.element.value,"0");
  assert.match(wrapper.get(".scene-title").text(),/移除方块 3 格/);
  assert.match(wrapper.get(".scene-warning").text(),/1 格在选区外/);
  const camera = () => wrapper.findComponent({name:"WorldSnapshotLayer"}).props("view");
  const initial = camera();
  assert.ok(initial.x <= 1599 && initial.x+initial.width >= 1672);
  assert.ok(initial.y <= 223 && initial.y+initial.height >= 270);
  await menu.setValue("2");
  assert.match(wrapper.get(".scene-title").text(),/局部 · 移除方块 1 格/);
  assert.match(wrapper.get(".scene-warning").text(), /1 格在选区外/);
  wrapper.vm.locateConflict(conflict);
  await flushPromises();
  assert.match(wrapper.get(".scene-title").text(),/冲突位置/);
  await wrapper.get(".target-toggle").trigger("click");
  assert.deepEqual(camera(),initial);
});

test("rollback modal uses a native dialog, blocks dismissal during execution and restores focus and scrolling", async (t) => {
  const proto = dom.HTMLDialogElement.prototype, previousShow = proto.showModal;
  let opened = 0;
  proto.showModal = function () { opened++; this.setAttribute("open", ""); };
  const opener = document.createElement("button");
  document.body.append(opener); opener.focus();
  const previousOverflow = document.body.style.overflow;
  document.body.style.overflow = "auto";
  let wrapper;
  t.after(() => { wrapper?.unmount(); opener.remove(); document.body.style.overflow = previousOverflow; if (previousShow) proto.showModal = previousShow; else delete proto.showModal; });
  wrapper = mount(RollbackPreview, {
    props: { modal: true, running: false }, attachTo: document.body,
    slots: { default: '<p>审查内容</p>', actions: '<button>确认执行</button>' },
  });
  await flushPromises();
  const dialog = document.body.querySelector("dialog.rollback-modal");
  assert.equal(opened, 1);
  assert.equal(dialog.parentElement, document.getElementById("tsweb-overlays"));
  assert.equal(document.body.style.overflow, "hidden");
  assert.equal(document.activeElement, dialog.querySelector("[data-preview-close]"));
  assert.match(dialog.querySelector(".rollback-footer").textContent, /确认执行/);
  const cancel = new dom.Event("cancel", { cancelable: true });
  dialog.dispatchEvent(cancel);
  assert.equal(cancel.defaultPrevented, true);
  assert.equal(wrapper.emitted("close").length, 1);
  await wrapper.setProps({ running: true });
  dialog.dispatchEvent(new dom.Event("cancel", { cancelable: true }));
  assert.equal(wrapper.emitted("close").length, 1);
  assert.equal(dialog.querySelector("[data-preview-close]").disabled, true);
  wrapper.unmount(); wrapper = null;
  assert.equal(document.body.style.overflow, "auto");
  assert.equal(document.activeElement, opener);
  assert.equal(document.querySelector("#tsweb-overlays dialog"), null);
});

test("rollback preview stays inline outside modal mode and in standalone pages without the overlay", async (t) => {
  const target = document.getElementById("tsweb-overlays");
  const host = document.createElement("main");
  document.body.append(host);
  let wrapper;
  t.after(() => { wrapper?.unmount(); host.remove(); document.body.append(target); });
  wrapper = mount(RollbackPreview, { props: { modal: false }, attachTo: host });
  assert.ok(host.querySelector("section.rollback-inline"));
  assert.equal(target.querySelector(".rollback-preview-root"), null);
  wrapper.unmount();
  target.remove();
  wrapper = mount(RollbackPreview, { props: { modal: true }, attachTo: host });
  await flushPromises();
  assert.ok(host.querySelector("dialog.rollback-modal[open]"));
});

test("zoomed map distinguishes repeated edits and never assigns bin totals to a tile", async (t) => {
  const focus = { x: 30, y: 30, width: 1, height: 1 };
  const query = {
    width: 200, height: 100, map: { base64: "test", started: 1 }, markSize: 1,
    marks: [{ x: 30, y: 30, count: 3 }, { x: 31, y: 30, count: 1 }],
  };
  const wrapper = mount(HistoryMap, {
    props: { query, focus, bounds: focus, compact: true, activities: [], allowSelection: true, selectionMode: "pan" },
  });
  t.after(() => wrapper.unmount());
  const svg = wrapper.get("svg.map");
  svg.element.getBoundingClientRect = () => ({ left: 0, top: 0, width: 500, height: 310 });
  svg.element.setPointerCapture = () => {};
  const at = async (dx, type = "pointermove") => {
    const scale = 500 / Number(svg.attributes("viewBox").split(" ")[2]);
    svg.element.dispatchEvent(new dom.MouseEvent(type, {
      bubbles: true, clientX: 250 + dx * scale, clientY: 155, button: 0,
    }));
    await flushPromises();
  };
  assert.equal(wrapper.get(".edit-tiles path").attributes("fill"), "none", "outlines do not cover the underlying sprite");
  assert.equal(wrapper.find(".tile-dot").exists(), false);
  await wrapper.get(".marker-toggle").trigger("click");
  assert.ok(wrapper.find(".tile-dot").exists());
  assert.match(wrapper.get(".edit-tiles path").attributes("fill"), /^url\(/);
  await wrapper.get(".marker-toggle").trigger("click");
  assert.equal(wrapper.get(".edit-tiles path").attributes("fill"), "none");
  assert.equal(wrapper.get(".repeated-edits").attributes("d"), outlinePath([focus]));
  await at(0);
  assert.match(wrapper.get(".tile-hint").text(), /X 30.*Y 30.*变动 3 次/);
  await at(1);
  assert.match(wrapper.get(".tile-hint").text(), /X 31.*变动 1 次/);
  await at(2);
  assert.equal(wrapper.find(".tile-highlight").exists(), false);
  await wrapper.get('[aria-label="放大地图"]').trigger("click");
  const zoomed = svg.attributes("viewBox");
  await at(0, "pointerdown");
  await at(0, "pointerup");
  assert.deepEqual(wrapper.emitted("select").at(-1)[0], focus);
  await wrapper.setProps({ focus: { ...focus } });
  assert.equal(svg.attributes("viewBox"), zoomed, "selecting a single tile preserves close zoom");

  const bits = Buffer.alloc(512);
  bits[30 * 8 + 3] = 1 << 6;
  await wrapper.setProps({ query: {
    ...query, markSize: 8, marks: [{ x: 24, y: 24, count: 987 }],
    occupied: { 0: bits.toString("base64") },
  } });
  assert.equal(wrapper.find(".repeated-edits").exists(), false);
  assert.equal(wrapper.get(".edit-tiles path").attributes("d"), outlinePath([focus]));
  await at(0);
  assert.match(wrapper.get(".tile-hint").text(), /点击查记录/);
  assert.doesNotMatch(wrapper.get(".tile-hint").text(), /987/);
  await at(1);
  assert.equal(wrapper.find(".tile-hint").exists(), false);
  await wrapper.get('[aria-label="地图图层"]').setValue("base");
  assert.equal(wrapper.find(".edit-tiles").exists(), false);
});

test("resizing after record focus keeps a manually panned and zoomed world camera", async (t) => {
  const oldObserver = globalThis.ResizeObserver;
  let resize;
  globalThis.ResizeObserver = class {
    constructor(callback) {
      resize = callback;
    }
    observe() {}
    disconnect() {}
  };
  t.after(() => {
    globalThis.ResizeObserver = oldObserver;
  });
  const wrapper = mount(HistoryMap, {
    props: {
      query: { width: 8400, height: 2400, map: { base64: "test", started: 1 } },
      focus: { x: 4188, y: 511, width: 2, height: 2 },
    },
    global: { stubs: { WorldSnapshotLayer: true } },
  });
  t.after(() => wrapper.unmount());
  const svg = wrapper.get("svg.map");
  svg.element.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    width: 500,
    height: 310,
  });
  const camera = () => svg.attributes("viewBox").split(" ").map(Number);
  const focused = camera();
  svg.element.dispatchEvent(
    new dom.WheelEvent("wheel", {
      deltaY: -1,
      clientX: 400.25,
      clientY: 100.75,
      bubbles: true,
      cancelable: true,
    }),
  );
  await flushPromises();
  const manual = camera();
  assert.notDeepEqual(manual, focused);
  resize([{ contentRect: { width: 800, height: 400 } }]);
  await flushPromises();
  const after = camera();
  assert.ok(
    Math.abs(after[0] + after[2] / 2 - manual[0] - manual[2] / 2) < 1e-8,
  );
  assert.ok(
    Math.abs(after[1] + after[3] / 2 - manual[1] - manual[3] / 2) < 1e-8,
  );
  assert.ok(
    Math.abs(
      Math.min(800 / after[2], 400 / after[3]) -
        Math.min(500 / manual[2], 310 / manual[3]),
    ) < 1e-8,
  );
});

test("record focus automatically enables sprites and the toggle preserves the camera", async (t) => {
  const wrapper = mount(HistoryMap, {
    props: {
      query: {
        width: 8400,
        height: 2400,
        map: { base64: "native-map", started: 1, width: 8400, height: 2400 },
        snapshot: { format: "tsweb-tiles-v1" },
      },
      focus: { x: 4188, y: 511, width: 2, height: 2 },
    },
    global: { stubs: { WorldSnapshotLayer: true } },
  });
  t.after(() => wrapper.unmount());
  const sprites = () =>
    wrapper.findComponent({ name: "WorldSnapshotLayer" }).exists();
  assert.equal(sprites(), true);
  for (let i = 0; i < 12; i++)
    await wrapper.get('[aria-label="放大地图"]').trigger("click");
  assert.equal(sprites(), true);
  assert.match(
    wrapper.get("svg image").attributes("style"),
    /image-rendering: pixelated/,
  );
  const camera = wrapper.get("svg").attributes("viewBox");
  await wrapper
    .findAll("button")
    .find((b) => b.text() === "实景贴图")
    .trigger("click");
  assert.equal(sprites(), false);
  assert.equal(wrapper.get("svg").attributes("viewBox"), camera);
  await wrapper
    .findAll("button")
    .find((b) => b.text() === "色块地图")
    .trigger("click");
  assert.equal(sprites(), true);
  assert.equal(wrapper.get("svg").attributes("viewBox"), camera);
});

test("chest M-map zoom keeps its center even with an off-center cursor or selected chest", async (t) => {
  const wrapper = mount(ChestMap, {
    props: {
      rows: [],
      current: { id: "selected", x: 2000, y: 400 },
      selected: [],
      mapData: {
        width: 8400,
        height: 2400,
        map: { base64: "test", started: 1 },
      },
    },
    global: { stubs: { WorldSnapshotLayer: true } },
  });
  t.after(() => wrapper.unmount());
  const svg = wrapper.get("svg");
  svg.element.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    width: 960,
    height: 320,
  });
  const camera = () => svg.attributes("viewBox").split(" ").map(Number);
  await wrapper.get('[aria-label="放大地图"]').trigger("click");
  const view = camera();
  assert.equal(view[0] + view[2] / 2, 4200);
  assert.equal(view[1] + view[3] / 2, 1200);
  const before = camera();
  svg.element.dispatchEvent(
    new dom.WheelEvent("wheel", {
      deltaY: -1,
      clientX: 650.25,
      clientY: 110.75,
      bubbles: true,
      cancelable: true,
    }),
  );
  await flushPromises();
  const after = camera();
  assert.ok(after[2] < before[2]);
  assert.equal(after[0] + after[2] / 2, before[0] + before[2] / 2);
  assert.equal(after[1] + after[3] / 2, before[1] + before[3] / 2);
});

test("chest rectangle filters loaded groups without selecting rollback slots", async (t) => {
  const row = (id, x) => ({
    id,
    domain: "chest",
    time: 1,
    account: "1",
    player: "Alice",
    action: "存入",
    bounds: { x, y: 10, width: 2, height: 2 },
    chest: [{ x, y: 10, slots: [], beforeCapacity: 40, afterCapacity: 40 }],
  });
  const wrapper = mount(ChestReview, {
    props: {
      rows: [row(1, 10), row(2, 10), row(3, 30)],
      selected: [],
      dictionary: {},
      catalog: [],
      total: 3,
      next: 100,
      mapData: {
        world: "one",
        width: 100,
        height: 50,
        map: { base64: "test", started: 1 },
      },
    },
  });
  t.after(() => wrapper.unmount());
  assert.equal(wrapper.findAll(".cd-group-card").length, 3);
  wrapper
    .getComponent(ChestMap)
    .vm.$emit("browse", { x: 11, y: 11, width: 1, height: 1 });
  await flushPromises();
  assert.equal(wrapper.findAll(".cd-group-card").length, 2);
  assert.match(wrapper.get('[role="status"]').text(), /已加载 2 组.*更多记录/);
  assert.equal(wrapper.emitted("selection"), undefined);
  wrapper.getComponent(ChestMap).vm.$emit("browse", null);
  await flushPromises();
  assert.equal(wrapper.findAll(".cd-group-card").length, 3);
});
test("record clicks enter chest texture zoom from overview, including the current record", async (t) => {
  const row = (id, x) => ({
    id,
    groupId: `day-${id}`,
    domain: "chest",
    time: 1,
    account: "1",
    player: "Alice",
    action: "存入",
    bounds: { x, y: 511, width: 2, height: 2 },
    chest: [{ x, y: 511, slots: [], beforeCapacity: 40, afterCapacity: 40 }],
  });
  const rows = [row(1, 4188), row(2, 4190)];
  const wrapper = mount(ChestReview, {
    props: {
      rows,
      current: rows[0],
      selected: [],
      dictionary: {},
      catalog: [],
      total: 2,
      next: null,
      mapData: {
        width: 8400,
        height: 2400,
        map: { base64: "test", started: 1 },
        snapshot: { format: "tsweb-tiles-v1" },
      },
    },
    global: { stubs: { WorldSnapshotLayer: true } },
  });
  t.after(() => wrapper.unmount());
  const map = wrapper.getComponent(ChestMap);
  assert.equal(map.find('[aria-label="箱子地图显示范围"]').exists(), false);
  assert.equal(map.get('[aria-label="箱子地图操作"]').element.selectedIndex, 0);
  const button = (name) => map.findAll("button").find((b) => b.text() === name);
  const camera = () =>
    map.get("svg").attributes("viewBox").split(" ").map(Number);
  assert.equal(
    map.findComponent({ name: "WorldSnapshotLayer" }).exists(),
    false,
  );
  for (const index of [0, 1, 1]) {
    await button("全图").trigger("click");
    assert.equal(camera()[2], 8400);
    await wrapper.findAll(".cd-group-card")[index].trigger("click");
    await wrapper.setProps({ current: rows[index] });
    await flushPromises();
    const [x, y, width, height] = camera();
    assert.ok(Math.min(960 / width, 320 / height) >= 19.9);
    assert.ok(x <= rows[index].bounds.x && rows[index].bounds.x < x + width);
    assert.ok(y <= 511 && 511 < y + height);
    assert.equal(map.findAll(".cr-pin-dot").length, 0);
    for (const hit of map.findAll(".cr-chest-hit-target")) {
      assert.equal(hit.element.style.stroke, "none");
      assert.equal(hit.element.style.fill, "transparent");
    }
    assert.equal(map.props("current").id, rows[index].groupId);
    const highlights = map
      .findComponent({ name: "WorldSnapshotLayer" })
      .props("highlights");
    assert.deepEqual(highlights, [
      { x: rows[index].bounds.x, y: 511, animated: true, color: "#ffd353" },
    ]);
  }
  await wrapper.setProps({
    selected: [{ groupId: "day-1", eventId: 1, slot: null }],
  });
  assert.equal(map.get('[aria-label="箱子地图显示范围"]').element.selectedIndex, 0);
  assert.deepEqual(
    map.findComponent({ name: "WorldSnapshotLayer" }).props("highlights"),
    [
      { x: 4188, y: 511, animated: false, color: "#ac89ff" },
      { x: 4190, y: 511, animated: true, color: "#ffd353" },
    ],
  );
  assert.equal(wrapper.emitted("selection"), undefined);
});

test("world editing demo shows textured comparisons and focuses records without legacy bounds", async (t) => {
  const rows = [
    {
      id: 1,
      domain: "map",
      account: "1",
      player: "演示玩家",
      time: 1,
      cells: [
        {
          x: 128,
          y: 51,
          beforeState: [1, 0, -1, -1, 0, 0, 0, 0, 0, 0, 0],
          afterState: [-1, 0, -1, -1, 0, 0, 0, 0, 0, 0, 0],
        },
      ],
    },
  ];
  const wrapper = mount(WorldEditDemo, {
    props: {
      rows,
      mapData: {
        width: 8400,
        height: 2400,
        map: { base64: "test", started: 1 },
      },
    },
    global: { stubs: { WorldSnapshotLayer: true } },
  });
  t.after(() => wrapper.unmount());
  assert.match(wrapper.text(), /合成数据 · 只读演示/);
  assert.equal(wrapper.findAll(".terrain-pair figure").length, 0);
  assert.equal(wrapper.find(".we-current").exists(), false);
  assert.equal(
    wrapper
      .findComponent({ name: "HistoryMap" })
      .get("svg.map")
      .attributes("viewBox"),
    "0 -1404 8400 5208",
  );
  await wrapper.get(".we-session").trigger("click");
  assert.equal(wrapper.findAll(".terrain-pair figure").length, 2);
  const map = wrapper.findComponent({ name: "HistoryMap" });
  assert.deepEqual(map.props("query").marks, [{ x: 128, y: 48, count: 1 }]);
  for (let i = 0; i < 2; i++) {
    await map
      .findAll("button")
      .find((b) => b.text() === "全图")
      .trigger("click");
    await wrapper.get(".we-scope").setValue("batch");
    await wrapper.get(".we-scope").setValue(String(rows[0].id));
    await flushPromises();
    assert.deepEqual(map.props("focus").cells, rows[0].cells);
    assert.equal(map.findAll(".history-pin").length, 0);
    assert.equal(
      Number(map.get("svg.map").attributes("viewBox").split(" ")[2]),
      25,
    );
  }
  assert.equal(
    wrapper.findComponent({ name: "TerrainReview" }).props("current").id,
    1,
  );
});

test("world comparison follows individual records, distinguishes net batch results, and resets on repeated record clicks", async (t) => {
  const state = (id) => [id, 0, -1, -1, 0, 0, 0, 0, 0, 0, 0];
  const row = (id, before, after) => ({
    id,
    domain: "map",
    account: "1",
    player: "A",
    time: id,
    action: "更新",
    cells: [
      { x: 10, y: 10, beforeState: state(before), afterState: state(after) },
    ],
  });
  const rows = [row(1, -1, 0), row(2, 0, -1)];
  const wrapper = mount(WorldEditDemo, {
    props: { rows, mapData: { width: 100, height: 100 } },
    global: { stubs: { WorldSnapshotLayer: true } },
  });
  t.after(() => wrapper.unmount());
  assert.equal(wrapper.find(".we-current").exists(), false);
  await wrapper.get(".we-session").trigger("click");
  const scope = () => wrapper.get(".we-scope").element.value;
  assert.equal(scope(), "batch");
  assert.match(wrapper.get(".we-current").text(), /操作后恢复原状/);
  assert.equal(wrapper.findAll(".we-session").length, 1);
  assert.equal(wrapper.findAll(".we-records .we-record").length, 0);
  assert.equal(wrapper.find(".terrain-tools").exists(), false);
  assert.deepEqual(
    wrapper
      .findAll(".we-record")
      .map((r) => Number(r.attributes("data-event"))),
    [1, 2],
  );

  await wrapper.get(".we-scope").setValue("2");
  assert.match(wrapper.get(".we-current").text(), /破坏 1 格/);
  const review = wrapper.findComponent({ name: "TerrainReview" });
  const layer = review.findComponent({ name: "WorldSnapshotLayer" });
  const [cell] = layer.props("cells");
  assert.equal(layer.props("snapshot").showGrid, false);
  assert.deepEqual([cell.before[0], cell.after[0]], [0, -1]);
  assert.equal(review.find(".terrain-change-list").exists(), false);
  const toggle = review.get('[role="switch"]');
  assert.equal(toggle.attributes("aria-checked"), "false");
  assert.equal(review.find(".terrain-diff-overlay").exists(), false);
  await toggle.trigger("click");
  assert.equal(toggle.attributes("aria-checked"), "true");
  assert.equal(review.findAll("path.terrain-diff-overlay").length, 2);
  await toggle.trigger("click");
  assert.equal(review.find(".terrain-diff-overlay").exists(), false);
  await wrapper.get(".we-scope").setValue("batch");
  assert.match(wrapper.get(".we-current").text(), /操作后恢复原状/);
  await wrapper.get(".we-scope").setValue("2");
  await flushPromises();
  assert.equal(scope(), "2");
  assert.equal(
    wrapper.findComponent({ name: "TerrainReview" }).props("current").id,
    2,
  );
  await wrapper.get(".we-scope").setValue("1");
  await flushPromises();
  assert.equal(scope(), "1");
  assert.equal(
    wrapper.findComponent({ name: "TerrainReview" }).props("current").id,
    1,
  );
  assert.match(wrapper.get(".we-current").text(), /放置 1 格/);
  const layers = wrapper.findAllComponents({ name: "WorldSnapshotLayer" });
  assert.equal(layers[0].props("cells")[0].before[0], -1);
  assert.equal(layers[1].props("cells")[0].after[0], 0);
  assert.equal(
    wrapper.findAll(".terrain-review svg")[0].attributes("viewBox"),
    wrapper.findAll(".terrain-review svg")[1].attributes("viewBox"),
  );
  assert.equal(wrapper.text().includes("更新"), false);
});

test("world workspace filters chart selections and chooses only the active operation in overlapping areas", async (t) => {
  const state = (tile) => [tile, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const row = (id, player, time, source = "player") => ({
    id,
    account: `guest:${player}`,
    player,
    time,
    source,
    domain: "map",
    cells: [{ x: 10, y: 10, beforeState: state(-1), afterState: state(0) }],
  });
  const wrapper = mount(WorldEditDemo, {
    props: {
      rows: [
        row(1, "A", 1000),
        row(2, "B", 61000),
        row(3, "世界变化", 121000, "world"),
      ],
      mapData: { width: 100, height: 100, map: { base64: "test", started: 1 } },
    },
    global: { stubs: { WorldSnapshotLayer: true } },
  });
  t.after(() => wrapper.unmount());
  assert.equal(wrapper.findAll(".we-session").length, 2);
  await wrapper.findAll(".we-session")[0].trigger("click");
  const active = wrapper.get(".we-current").text();
  assert.equal(wrapper.get(".we-primary").element.disabled, false);
  const review = wrapper.findComponent({ name: "WorldEditReview" });
  const selection = review.emitted("selection").at(-1)[0];
  assert.equal(selection.eventIds.length, 1);
  assert.deepEqual(selection.eventIds, [active.includes("B") ? 2 : 1]);
  await wrapper.get(".we-selection-bar .we-primary").trigger("click");
  assert.equal(wrapper.get('[role="dialog"]').findAll("tbody tr").length, 1);
  await wrapper
    .findAll("button")
    .find((b) => b.text() === "确认演示回退")
    .trigger("click");
  assert.match(wrapper.get(".demo-completed").text(), /游戏世界未改动/);
  await wrapper.get('[aria-label="忽略世界自身变动"]').setValue(false);
  assert.equal(wrapper.findAll(".we-session").length, 3);
  await wrapper.get('[aria-label="忽略世界自身变动"]').setValue(true);
  await wrapper
    .get(".we-player-bars")
    .findAll("button")
    .find((b) => b.text().includes("A"))
    .trigger("click");
  assert.equal(wrapper.findAll(".we-session").length, 1);
  assert.match(wrapper.get(".we-session").text(), /A/);
  await wrapper.get(".we-reset").trigger("click");
  await wrapper
    .findAll(".we-time-bucket")
    .find((b) => !b.attributes("disabled") && b.attributes("disabled") !== "")
    .trigger("click");
  assert.equal(wrapper.findAll(".we-session").length, 1);
  assert.equal(
    wrapper.findComponent({ name: "HistoryMap" }).props("activities").length,
    1,
  );
});

test("activity timeline filters players and real actions, and can reveal auxiliary records without stale selection", async (t) => {
  const state = (id, fx = 0, paint = 0) => [
    id,
    0,
    fx,
    0,
    0,
    0,
    0,
    paint,
    0,
    0,
    0,
  ];
  const row = (id, time, account, player, x, before, after) => ({
    id,
    time,
    account,
    player,
    domain: "map",
    cells: [{ x, y: 10, beforeState: before, afterState: after }],
  });
  const rows = [
    row(1, 1, "1", "A", 10, state(-1), state(0)),
    row(2, 300001, "1", "A", 20, state(0), state(-1)),
    row(3, 600001, "2", "B", 30, state(0), state(0, 18)),
    row(4, 900001, "2", "B", 40, state(0), state(0, 0, 2)),
  ];
  const wrapper = mount(WorldEditDemo, {
    props: { rows, mapData: { width: 1000, height: 1000 } },
    global: { stubs: { WorldSnapshotLayer: true } },
  });
  t.after(() => wrapper.unmount());
  assert.equal(wrapper.findAll(".we-session").length, 3);
  assert.equal(
    wrapper.get('[aria-label="筛选日期"]').findAll("button").length,
    2,
  );
  await wrapper
    .get('[aria-label="筛选玩家"]')
    .findAll("button")
    .find((b) => b.text() === "B")
    .trigger("click");
  assert.equal(wrapper.findAll(".we-session").length, 1);
  assert.equal(wrapper.find(".we-current").exists(), false);
  await wrapper.get(".we-session").trigger("click");
  assert.match(wrapper.get(".we-current").text(), /调整 1 格/);
  const action = (name) =>
    wrapper
      .get('nav[aria-label="筛选操作类型"]')
      .findAll("button")
      .find((b) => b.text() === name);
  await action("破坏").trigger("click");
  assert.equal(wrapper.findAll(".we-session").length, 0);
  assert.equal(wrapper.find(".we-current").exists(), false);
  await action("全部").trigger("click");
  await wrapper.get('[aria-label="显示贴图同步"]').setValue(true);
  assert.equal(wrapper.findAll(".we-session").length, 2);
  await wrapper.get('input[aria-label="搜索编辑记录"]').setValue("30, 10");
  assert.equal(wrapper.findAll(".we-session").length, 1);
  await wrapper.get(".we-session").trigger("click");
  assert.match(wrapper.get(".we-current").text(), /贴图同步/);
  assert.equal(rows[2].cells[0].afterState[2], 18);
});

test("world entry is an overview; overlapping numbers expand evidence and both map/list selections focus detail", async (t) => {
  const state = (id) => [id, 0, -1, -1, 0, 0, 0, 0, 0, 0, 0];
  const row = (id, time, x, before, after) => ({
    id,
    time,
    domain: "map",
    account: "1",
    player: "Alice",
    cells: [{ x, y: 51, beforeState: state(before), afterState: state(after) }],
  });
  const wrapper = mount(WorldEditDemo, {
    props: {
      rows: [
        row(1, 1, 128, 0, -1),
        row(2, 200001, 129, -1, 0),
        row(3, 400001, 6000, -1, 0),
      ],
      mapData: {
        width: 8400,
        height: 2400,
        map: { base64: "test", started: 1 },
      },
    },
    global: { stubs: { WorldSnapshotLayer: true } },
  });
  t.after(() => wrapper.unmount());
  const map = wrapper.findComponent({ name: "HistoryMap" });
  assert.equal(map.get("svg.map").attributes("viewBox"), "0 -1404 8400 5208");
  assert.equal(wrapper.find(".we-current").exists(), false);
  assert.equal(map.findAll(".activity-map-pin").length, 2);
  await map
    .get('.activity-map-pin[aria-expanded="false"]')
    .trigger("keydown", { key: "Enter" });
  assert.equal(map.findAll(".activity-popover-row").length, 2);
  assert.match(map.get(".activity-popover").text(), /Alice.*1 格.*1 条记录/s);
  assert.equal(map.get("svg.map").attributes("viewBox"), "0 -1404 8400 5208");
  const selected = map
    .findAll(".activity-popover-row")[0]
    .attributes("data-number");
  await map.findAll(".activity-popover-row")[0].trigger("click");
  assert.equal(map.find(".activity-popover").exists(), false);
  assert.equal(
    wrapper.get('.we-session[aria-pressed="true"]').attributes("data-number"),
    selected,
  );
  assert.ok(Number(map.get("svg.map").attributes("viewBox").split(" ")[2]) < 80);
  assert.equal(
    map.findAll(".activity-map-pin").length,
    0,
    "detail markers must not cover edited tiles",
  );
  assert.equal(map.get(".activity-focus-number").text(), selected);
  const change = map.get(".focus-cell-overlay g[data-kind]");
  assert.equal(change.attributes("data-kind"), "placed");
  const outline = map.get(".focus-cell-overlay .focus-outline");
  assert.equal(outline.attributes("fill"), "none");
  assert.equal(change.findAll("rect").length, 0);
  assert.equal(outline.attributes("stroke"), "#4ee0a0");
  assert.equal(map.findAll(".focus-cell-overlay text").length, 0);
  assert.equal(outline.attributes("stroke-width"), "2");
  const layer = map.get("select.activity-layer-select");
  assert.match(map.get(".activity-key").text(), /放置 1 格/);
  const camera = map.get("svg.map").attributes("viewBox");
  await layer.setValue("pins");
  assert.ok(map.findAll(".activity-map-pin").length > 0);
  assert.equal(map.find(".focus-cell-overlay").exists(), false);
  await layer.setValue("base");
  assert.equal(map.findAll(".activity-map-pin").length, 0);
  assert.equal(map.find(".focus-cell-overlay").exists(), false);
  assert.equal(map.get("svg.map").attributes("viewBox"), camera);
  await layer.setValue("changes");
  assert.equal(map.find(".focus-cell-overlay").exists(), true);
  assert.equal(layer.element.value, "changes");
  const previous = wrapper.get(".we-browse span").text();
  await wrapper.get('[aria-label="下一次操作"]').trigger("click");
  assert.equal(wrapper.get(".we-browse span").text(), "3 / 3");
  assert.equal(wrapper.get('[aria-label="下一次操作"]').element.disabled, true);
  await wrapper.get('[aria-label="上一次操作"]').trigger("click");
  assert.equal(wrapper.get(".we-browse span").text(), previous);
  const original = wrapper
    .findAll(".we-session")
    .map((r) => r.attributes("data-number"));
  await wrapper
    .get('nav[aria-label="筛选操作类型"]')
    .findAll("button")
    .find((b) => b.text() === "放置")
    .trigger("click");
  assert.equal(wrapper.findAll(".we-session").length, 2);
  for (const result of wrapper.findAll(".we-session"))
    assert.ok(original.includes(result.attributes("data-number")));
  await wrapper.findAll(".we-session")[0].trigger("click");
  assert.equal(map.props("activities").length, 2);
  assert.ok(Number(map.get("svg.map").attributes("viewBox").split(" ")[2]) < 80);
  await map
    .findAll("button")
    .find((b) => b.text() === "全图")
    .trigger("click");
  assert.equal(map.get("svg.map").attributes("viewBox"), "0 -1404 8400 5208");
  assert.equal(layer.element.value, "pins");
  await map.findAll(".activity-map-pin")[0].trigger("click");
  assert.ok(Number(map.get("svg.map").attributes("viewBox").split(" ")[2]) < 80);
});

test("operation framing fits all edited cells and never reuses a different operation's selection", async t => {
  const state = (id) => [id, 0, -1, -1, 0, 0, 0, 0, 0, 0, 0];
  const rows = ["A", "B"].map((player, i) => ({
    id: i + 1, account: i + 1, player, time: 1000, domain: "map",
    cells: [10, 90].map(x => ({ x, y: 40, beforeState: state(1), afterState: state(-1) })),
  }));
  const wrapper = mount(WorldEditDemo, {
    props: { rows, mapData: { width: 4200, height: 1200, map: { base64: "test" } } },
    global: { stubs: { WorldSnapshotLayer: true } },
  });
  t.after(() => wrapper.unmount());
  await wrapper.get(".we-session").trigger("click");
  const map = wrapper.findComponent({ name: "HistoryMap" });
  const [x, , width] = map.get("svg.map").attributes("viewBox").split(" ").map(Number);
  assert.ok(x <= 10 && x + width >= 91);
  const review = wrapper.findComponent({name:"WorldEditReview"});
  const initial = review.emitted("selection").at(-1)[0];
  assert.match(wrapper.get(".we-selection-bar").text(), /2 格 · 1 条记录/);
  await wrapper.get('[aria-label="下一次操作"]').trigger("click");
  assert.notDeepEqual(review.emitted("selection").at(-1)[0].eventIds, initial.eventIds);
  await wrapper.get('[aria-label="地图操作"]').setValue("select");
  assert.equal(wrapper.find(".we-primary").exists(), false);
  assert.equal(review.emitted("selection").at(-1)[0], null);
  await wrapper.get('[aria-label="地图操作"]').setValue("pan");
  assert.equal(wrapper.get(".we-primary").element.disabled, false);
});

test("map facet tags combine date and distinct tile volume without automatically selecting a result", async (t) => {
  const state = (id) => [id, 0, -1, -1, 0, 0, 0, 0, 0, 0, 0];
  const row = (id, time, n, before, after) => ({
    id,
    time,
    account: "1",
    player: "A",
    domain: "map",
    cells: Array.from({ length: n }, (_, i) => ({
      x: id * 100 + i,
      y: 10,
      beforeState: state(before),
      afterState: state(after),
    })),
  });
  const wrapper = mount(WorldEditDemo, {
    props: {
      rows: [
        row(1, 1000, 3, -1, 0),
        row(2, 86401000, 8, 0, -1),
        row(3, 172801000, 25, 0, 1),
      ],
      mapData: {
        width: 1000,
        height: 1000,
        map: { base64: "test", started: 1 },
      },
    },
    global: { stubs: { WorldSnapshotLayer: true } },
  });
  t.after(() => wrapper.unmount());
  const map = wrapper.findComponent({ name: "HistoryMap" });
  const original = map.props("activities").map((a) => a.number);
  await wrapper
    .get('[aria-label="筛选方块量"]')
    .findAll("button")
    .find((b) => b.text() === "6–20 格")
    .trigger("click");
  assert.equal(map.props("activities").length, 1);
  assert.equal(map.props("activities")[0].cellCount, 8);
  assert.ok(original.includes(map.props("activities")[0].number));
  assert.equal(
    map.get("svg.map").attributes("viewBox"),
    "-306.45161290322585 0 1612.9032258064517 1000",
  );
  await wrapper.get(".we-session").trigger("click");
  assert.match(wrapper.get(".we-current").text(), /破坏 8 格/);
  await wrapper
    .get('[aria-label="筛选日期"]')
    .findAll("button")[1]
    .trigger("click");
  assert.equal(map.props("activities").length, 0);
  assert.equal(wrapper.find(".we-current").exists(), false);
  assert.equal(
    map.get("svg.map").attributes("viewBox"),
    "-306.45161290322585 0 1612.9032258064517 1000",
  );
  await wrapper.get(".we-reset").trigger("click");
  assert.equal(map.props("activities").length, 3);
  assert.equal(wrapper.find(".we-current").exists(), false);
});

test("a standalone rollback module owns a usable page and follows permission changes", async (t) => {
  const grants = reactive({ browse: false, rollback: true }),
    pages = new Map(),
    cleanups = [];
  registerHistory({
    canFeature: (id) =>
      id === "history:browse" ? grants.browse : grants.rollback,
    page: (p) => pages.set(p.id, p),
    removePage: (id) => pages.delete(id),
    onDispose: (fn) => cleanups.push(fn),
    navigation: { ensureGroup: () => "more", link() {} },
  });
  t.after(() => cleanups.forEach((fn) => fn()));
  assert.equal(pages.get("history").feature, "history:rollback");
  grants.browse = true;
  await flushPromises();
  assert.equal(pages.get("history").feature, "history:browse");
  assert.equal(pages.get("history-demos").feature, "history:browse");
  assert.equal(pages.size, 2);
});
async function fixture(t, custom, stubs = {}) {
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ dict: { 1: { chinese: "土块" } } }),
  });
  t.after(() => {
    globalThis.fetch = oldFetch;
  });
  const calls = [],
    jobs = new Map(),
    state = reactive({
      serverId: "one",
      token: "token",
      read: true,
      write: true,
    });
  let sequence = 0;
  const task = (result) => {
    const taskId = "task" + ++sequence;
    jobs.set(taskId, { state: "completed", result });
    return { taskId };
  };
  const host = {
    state,
    canFeature: (name) =>
      name === "history:browse" ? state.read : state.write,
    api: async (url, options = {}) => {
      calls.push([url, options]);
      const suffix = url.replace("/api/history/", "");
      const customized = await custom?.(suffix, options, task);
      if (customized !== undefined) return customized;
      if (suffix === "status")
        return {
          healthy: true,
          chestSlotSelection: true,
          chestSlotProxy: true,
        };
      if (suffix === "players")
        return task([{ account: "1", player: "Alice" }]);
      if (suffix === "catalog")
        return task({
          rows: [{ item: 1, tile: 0, style: 0, wall: 0, name: "Dirt" }],
        });
      if (suffix.startsWith("task?") || suffix.startsWith("map-task?"))
        return jobs.get(
          new URLSearchParams(suffix.split("?")[1]).get("taskId"),
        );
      if (suffix === "map")
        return task({
          mapId: state.serverId,
          world: state.serverId,
          width: 100,
          height: 50,
          map: { base64: state.serverId, started: Date.now() },
        });
      if (suffix === "query")
        return task({
          queryId: "query",
          world: state.serverId,
          total: 1,
          width: 100,
          height: 50,
          marks: [{ x: 8, y: 8, count: 1 }],
          events: {
            rows: [
              {
                id: 1,
                time: 1,
                player: "Alice",
                source: "player",
                bounds: { x: 8, y: 8, width: 1, height: 1 },
                count: 1,
                action: "放置",
                cells: [
                  {
                    x: 8,
                    y: 8,
                    before: -1,
                    after: 0,
                    afterStyle: 0,
                    fields: ["active", "type"],
                  },
                ],
              },
            ],
            next: null,
          },
        });
      if (suffix === "preview")
        return task({
          id: "plan",
          units: [{ id: "unit", conflictId: "conflict" }],
          conflicts: [
            {
              id: "conflict",
              version: "V".repeat(64),
              bounds: { x: 8, y: 8, width: 1, height: 1 },
              current: [{ x: 8, y: 8, fields: { active: "1", type: "7" } }],
              target: [{ x: 8, y: 8, fields: { active: "1", type: "0" } }],
              later: [],
              canForce: true,
              reason: "后续编辑",
            },
          ],
        });
      if (suffix === "execute") return task({ applied: 1, canUndo: true });
      throw Error("Unexpected " + suffix);
    },
  };
  const wrapper = mount(History, {
    global: { provide: { [Symbol.for("tsweb.vue.host")]: host }, stubs },
  });
  t.after(() => wrapper.unmount());
  await flushPromises();
  return { wrapper, calls, host, state };
}

test("stream map metadata mounts immediately without polling a full world PNG", async (t) => {
  const { wrapper, calls } = await fixture(
    t,
    (suffix) => {
      if (suffix === "map")
        return {
          state: "completed",
          taskId: "fresh-session",
          result: {
            mapId: "fresh-session",
            world: "one",
            width: 8400,
            height: 2400,
            map: { tiled: true, tileSize: 256, started: 1 },
            snapshot: {
              format: "tsweb-tiles-v1",
              lazy: true,
              live: true,
              chunks: {},
            },
          },
        };
    },
    { ClientMapLayer: true, WorldSnapshotLayer: true },
  );
  assert.equal(wrapper.find("image").exists(), false);
  assert.equal(
    wrapper.findComponent({ name: "ClientMapLayer" }).exists(),
    true,
  );
  assert.equal(
    calls.some(([url]) => url.startsWith("/api/history/map-task?")),
    false,
  );
  assert.equal(
    calls.some(([url]) => url.startsWith("/api/history/map-chunk?")),
    false,
  );
});

test("expired map sessions renew once for concurrent consumers and preserve the camera", async (t) => {
  let generation = 0;
  const { wrapper, calls } = await fixture(
    t,
    (suffix) => {
      if (suffix === "map" || suffix === "map?refresh=1")
        return {
          state: "completed",
          result: {
            mapId: "session-" + ++generation,
            world: "one",
            width: 8400,
            height: 2400,
            map: { tiled: true, tileSize: 256, started: 1 },
            snapshot: {
              format: "tsweb-tiles-v1",
              lazy: true,
              live: true,
              chunks: {},
            },
          },
        };
      if (suffix.startsWith("map-tile?"))
        throw Object.assign(Error("地图已过期，请刷新地图"), { status: 404 });
    },
    { ClientMapLayer: true, WorldSnapshotLayer: true },
  );
  await wrapper.get('[aria-label="放大地图"]').trigger("click");
  const view = wrapper.get(".hd-map-svg").attributes("viewBox");
  const oldData = wrapper
    .findComponent({ name: "ClientMapLayer" })
    .props("mapData");
  const results = await Promise.allSettled([
    oldData.map.loadTile(0, 0, 8),
    oldData.map.loadTile(1, 0, 8),
  ]);
  await flushPromises();
  assert.ok(
    results.every(
      (result) =>
        result.status === "rejected" && result.reason.name === "AbortError",
    ),
  );
  assert.equal(
    calls.filter(([url]) => url === "/api/history/map?refresh=1").length,
    1,
  );
  assert.equal(
    wrapper.findComponent({ name: "ClientMapLayer" }).props("mapData").mapId,
    "session-2",
  );
  assert.equal(wrapper.get(".hd-map-svg").attributes("viewBox"), view);
});

test("permission failures do not trigger a map session renewal", async (t) => {
  const { wrapper, calls } = await fixture(
    t,
    (suffix) => {
      if (suffix === "map")
        return {
          state: "completed",
          result: {
            mapId: "session",
            world: "one",
            width: 8400,
            height: 2400,
            map: { tiled: true, started: 1 },
            snapshot: {
              format: "tsweb-tiles-v1",
              lazy: true,
              live: true,
              chunks: {},
            },
          },
        };
      if (suffix.startsWith("map-tile?"))
        throw Object.assign(Error("无权访问地图"), { status: 403 });
    },
    { ClientMapLayer: true, WorldSnapshotLayer: true },
  );
  const map = wrapper
    .findComponent({ name: "ClientMapLayer" })
    .props("mapData");
  await assert.rejects(map.map.loadTile(0, 0, 8), /无权访问/);
  assert.equal(
    calls.filter(([url]) => url === "/api/history/map?refresh=1").length,
    0,
  );
});

test("daily chest groups use real slots and exact group rollback selection across pages", async (t) => {
  const item = (stack) => ({
    type: stack ? 1 : 0,
    stack,
    prefix: 0,
    data: "d",
  });
  const group = (id, x, eventIds) => ({
    id,
    groupId: id,
    domain: "chest",
    day: "2026-10-19",
    firstClock: "09:00:00",
    lastClock: "15:00:00",
    time: 1000,
    firstTime: 1,
    player: "Alice",
    account: "1",
    source: "player",
    action: "当日记录",
    eventCount: eventIds.length,
    eventIds,
    count: 1,
    reversible: true,
    bounds: { x, y: 8, width: 1, height: 1 },
    cells: [{ x, y: 8 }],
    chest: [
      {
        x,
        y: 8,
        beforeName: "材料",
        afterName: "材料",
        capacity: 80,
        beforeCapacity: 80,
        afterCapacity: 80,
        slots: [
          {
            slot: 0,
            before: item(1),
            after: item(9),
            interrupted: true,
            history: [
              {
                id: 11,
                time: 1,
                clock: "09:00:00",
                action: "存入",
                before: item(1),
                after: item(3),
              },
              {
                id: 12,
                time: 2,
                clock: "15:00:00",
                action: "存入",
                before: item(7),
                after: item(9),
              },
            ],
          },
          {
            slot: 79,
            before: item(0),
            after: item(1),
            history: [
              {
                id: 12,
                time: 2,
                action: "存入",
                before: item(0),
                after: item(1),
              },
            ],
          },
        ],
        timeline: [
          {
            id: 11,
            time: 1,
            clock: "09:00:00",
            action: "存入",
            slots: [0],
            beforeName: "材料",
            afterName: "材料",
            beforeCapacity: 80,
            afterCapacity: 80,
          },
        ],
      },
    ],
  });
  const id1 = "a".repeat(64),
    id2 = "b".repeat(64);
  const { wrapper, calls } = await fixture(t, (suffix, options, task) => {
    if (suffix === "query" && options.json.domain === "chest")
      return task({
        queryId: "daily",
        world: "one",
        total: 2,
        editTotal: 121,
        dayZone: "Asia/Shanghai",
        marks: [],
        events: {
          rows: [
            group(
              id1,
              8,
              Array.from({ length: 120 }, (_, i) => i + 1),
            ),
          ],
          next: 100,
        },
      });
    if (suffix.startsWith("events?"))
      return { rows: [group(id2, 18, [12])], next: null };
    if (suffix === "preview")
      return task({
        id: "daily-plan",
        domain: "chest",
        units: [],
        conflicts: [],
      });
  });
  await wrapper
    .get('[aria-label="日志类型"] button:nth-child(2)')
    .trigger("click");
  await new Promise((r) => setTimeout(r, 240));
  await flushPromises();
  await wrapper.get(".finder-foot button").trigger("click");
  await flushPromises();
  assert.equal(wrapper.findAll(".cd-group-card").length, 1);
  const chestQueryCount = calls.filter(
    ([url]) => url === "/api/history/query",
  ).length;
  await wrapper
    .get('[aria-label="日志类型"] button:nth-child(2)')
    .trigger("click");
  await settleAuto();
  assert.equal(
    wrapper.findAll(".cd-group-card").length,
    1,
    "clicking the active chest tab preserves daily groups",
  );
  assert.equal(
    calls.filter(([url]) => url === "/api/history/query").length,
    chestQueryCount,
  );
  assert.match(wrapper.text(), /120 次操作/);
  assert.match(wrapper.text(), /09:00:00–15:00:00/);
  assert.equal(wrapper.findAll(".cd-slot").length, 80);
  assert.equal(wrapper.findAll(".cd-slot")[1].attributes("disabled"), "");
  const grid = wrapper.get(".cd-paint-grid").element;
  grid.setPointerCapture = () => {};
  grid.hasPointerCapture = () => false;
  await wrapper.findAll(".cd-slot")[0].trigger("pointerdown", {
    button: 0,
    pointerId: 1,
    pointerType: "mouse",
    clientX: 10,
    clientY: 10,
  });
  await flushPromises();
  assert.match(
    wrapper.get(".cr-selection-count").text(),
    /已选 2 次操作/,
    "parent redraw keeps an active slot brush instead of cancelling it",
  );
  await wrapper.get(".cd-paint-grid").trigger("pointerup", { pointerId: 1 });
  assert.match(wrapper.get(".cr-edits").text(), /第 1 格/);
  assert.equal(wrapper.findAll(".cr-edit-row").length, 2);
  await wrapper
    .findAll("button")
    .find((b) => b.text() === "预览回退")
    .trigger("click");
  await flushPromises();
  let payload = calls
    .filter(([u]) => u === "/api/history/preview")
    .at(-1)[1].json;
  assert.deepEqual(payload.chestEdits, [
    { groupId: id1, eventId: 11, slot: 0 },
    { groupId: id1, eventId: 12, slot: 0 },
  ]);
  assert.equal(payload.groupIds, undefined);
  assert.equal(payload.eventIds, undefined);
  const previewDialog = document.body.querySelector("dialog.chest-plan");
  assert.ok(previewDialog?.hasAttribute("open"));
  previewDialog.querySelector("[data-preview-close]").click();
  await flushPromises();
  assert.equal(document.body.querySelector("dialog.chest-plan"), null);
  assert.equal(wrapper.findAll(".rollback-picked").length, 2, "closing preview keeps the selected slot on both boards");
  await wrapper.get(".hc-load-more").trigger("click");
  await flushPromises();
  assert.equal(wrapper.findAll(".cd-group-card").length, 2);
  await wrapper
    .findAll("button")
    .find((b) => b.text() === "全选已加载记录")
    .trigger("click");
  await wrapper
    .findAll("button")
    .find((b) => b.text() === "预览回退")
    .trigger("click");
  await flushPromises();
  payload = calls.filter(([u]) => u === "/api/history/preview").at(-1)[1].json;
  assert.deepEqual(
    [...new Set(payload.chestEdits.map((p) => p.groupId))],
    [id1, id2],
  );
  await wrapper.findAll(".cd-pages button")[1].trigger("click");
  assert.match(
    wrapper.findAll(".cd-slot")[39].attributes("aria-label"),
    /槽 80/,
  );
  assert.equal(calls.filter(([url]) => url === "/api/history/map").length, 1);
});

test("live chest exact selection is invalidated by filters and hidden when rollback permission is revoked", async (t) => {
  const id = "c".repeat(64),
    item = (n) => ({ type: n ? 1 : 0, stack: n, prefix: 0 });
  const { wrapper, calls, state } = await fixture(
    t,
    (suffix, options, task) => {
      if (suffix === "query" && options.json.domain === "chest")
        return task({
          queryId: "daily",
          world: "one",
          total: 1,
          marks: [],
          events: {
            rows: [
              {
                id,
                groupId: id,
                domain: "chest",
                day: "2026-10-19",
                player: "Alice",
                time: 1,
                reversible: true,
                eventCount: 1,
                bounds: { x: 8, y: 8, width: 1, height: 1 },
                chest: [
                  {
                    x: 8,
                    y: 8,
                    capacity: 40,
                    slots: [
                      {
                        slot: 0,
                        before: item(0),
                        after: item(9),
                        history: [
                          {
                            id: 7,
                            time: 1,
                            action: "存入",
                            before: item(0),
                            after: item(9),
                          },
                        ],
                      },
                    ],
                    timeline: [{ id: 7, time: 1, action: "存入", slots: [0] }],
                  },
                ],
              },
            ],
            next: null,
          },
        });
      if (suffix === "preview")
        return task({ id: "p", domain: "chest", units: [], conflicts: [] });
    },
  );
  await wrapper
    .get('[aria-label="日志类型"] button:nth-child(2)')
    .trigger("click");
  await new Promise((r) => setTimeout(r, 240));
  await flushPromises();
  const image = wrapper.get(".cr-map image").element;
  await wrapper.get(".finder-foot button").trigger("click");
  await flushPromises();
  await wrapper.findAll(".cd-slot")[0].trigger("click");
  await flushPromises();
  assert.equal(wrapper.findAll(".rollback-picked").length, 2);
  await wrapper
    .findAll("button")
    .find((b) => b.text() === "预览回退")
    .trigger("click");
  await flushPromises();
  assert.deepEqual(
    calls.filter(([u]) => u === "/api/history/preview").at(-1)[1].json
      .chestEdits,
    [{ groupId: id, eventId: 7, slot: 0 }],
  );
  await wrapper
    .findAll("button")
    .find((b) => b.text() === "清除选择")
    .trigger("click");
  await flushPromises();
  assert.equal(wrapper.find(".preview").exists(), false);
  await wrapper.findAll(".cd-slot")[0].trigger("click");
  state.write = false;
  await flushPromises();
  assert.equal(wrapper.find(".cr-selection-count").exists(), false);
  assert.equal(
    wrapper.find('.cr-workspace input[type="checkbox"]').exists(),
    false,
  );
  assert.equal(calls.filter(([u]) => u === "/api/history/execute").length, 0);
  await wrapper
    .get('[data-facet="blocks"] button:nth-child(2)')
    .trigger("click");
  await new Promise((r) => setTimeout(r, 240));
  await flushPromises();
  assert.equal(wrapper.get(".cr-map image").element, image);
  assert.equal(calls.filter(([u]) => u === "/api/history/map").length, 1);
});

test("chest mode reuses the entry map, auto-filters item tags and requires explicit item impact confirmation", async (t) => {
  const raw = JSON.stringify({ Type: 1, Stack: 10, Prefix: 0, Data: "test" });
  const cell = (item) => ({
    x: 8,
    y: 8,
    fields: {
      container: "instance",
      exists: "1",
      capacity: "40",
      shape: "21",
      object: "8,8,1,1",
      "slot:0": item,
    },
  });
  const { wrapper, calls } = await fixture(t, (suffix, options, task) => {
    if (suffix === "query" && options.json.domain === "chest")
      return task({
        queryId: "chest-query",
        world: "one",
        total: 1,
        marks: [{ x: 8, y: 8, count: 1 }],
        events: {
          rows: [
            {
              id: 5,
              domain: "chest",
              time: 1,
              player: "Alice",
              source: "player",
              action: "存入",
              count: 1,
              reversible: true,
              bounds: { x: 8, y: 8, width: 1, height: 1 },
              cells: [{ x: 8, y: 8 }],
              chest: [
                {
                  x: 8,
                  y: 8,
                  beforeName: "材料",
                  afterName: "材料",
                  beforeCapacity: 40,
                  afterCapacity: 40,
                  slots: [
                    {
                      slot: 0,
                      before: { type: 0, stack: 0, prefix: 0 },
                      after: { type: 1, stack: 10, prefix: 0 },
                    },
                  ],
                },
              ],
            },
          ],
          next: null,
        },
      });
    if (suffix === "preview")
      return task({
        id: "chest-plan",
        domain: "chest",
        units: [
          {
            id: "unit",
            observed: [cell(raw)],
            changes: [{ before: cell(raw), after: cell("0") }],
          },
        ],
        conflicts: [],
      });
  });
  const entry = wrapper.find("image").element;
  await wrapper
    .get('[aria-label="日志类型"] button:nth-child(2)')
    .trigger("click");
  await new Promise((resolve) => setTimeout(resolve, 240));
  await flushPromises();
  assert.match(wrapper.text(), /箱子操作历史/);
  assert.match(wrapper.text(), /土块 × 10/);
  assert.match(wrapper.text(), /槽 1/);
  assert.equal(
    wrapper.find("image").attributes("href"),
    entry.getAttribute("href"),
  );
  assert.equal(calls.filter(([url]) => url === "/api/history/map").length, 1);
  await wrapper
    .get('[data-facet="blocks"] button:nth-child(2)')
    .trigger("click");
  await new Promise((resolve) => setTimeout(resolve, 240));
  await flushPromises();
  const query = calls
    .filter(([url]) => url === "/api/history/query")
    .at(-1)[1].json;
  assert.deepEqual(query.items, [1]);
  assert.deepEqual(query.blocks, []);
  assert.equal(query.domain, "chest");
  await wrapper
    .findAll("button")
    .find((b) => b.text() === "预览此条回退")
    .trigger("click");
  await flushPromises();
  const execute = () =>
    wrapper.findAll("button").find((b) => b.text().startsWith("确认执行"));
  assert.equal(execute().attributes("disabled"), "");
  assert.match(wrapper.text(), /删除：/);
  assert.match(wrapper.text(), /不追改玩家背包/);
  await wrapper.get('.preview .message input[type="checkbox"]').setValue(true);
  assert.equal(execute().attributes("disabled"), undefined);
  await execute().trigger("click");
  await flushPromises();
  assert.equal(
    calls.find(([url]) => url === "/api/history/execute")[1].json.confirmItems,
    true,
  );
  await wrapper
    .get('[aria-label="日志类型"] button:nth-child(1)')
    .trigger("click");
  await new Promise((resolve) => setTimeout(resolve, 240));
  await flushPromises();
  assert.equal(
    calls.filter(([url]) => url === "/api/history/query").at(-1)[1].json.domain,
    "map",
  );
  assert.equal(calls.filter(([url]) => url === "/api/history/map").length, 1);
});
test("production world workspace defaults both exclusions and integrates rectangle rollback", async (t) => {
  const { wrapper, calls } = await fixture(
    t,
    (suffix, options, task) => {
      if (suffix === "map")
        return task({
          world: "one",
          width: 100,
          height: 50,
          map: { base64: "one", started: 1 },
          snapshot: {
            format: "tsweb-tiles-v1",
            chunks: [],
            width: 100,
            height: 50,
          },
        });
    },
    { WorldSnapshotLayer: true },
  );
  assert.equal(
    wrapper.findComponent({ name: "WorldEditReview" }).exists(),
    true,
  );
  assert.equal(
    wrapper.get('[aria-label="过滤易碎方块"]').element.checked,
    true,
  );
  await wrapper.get('[aria-label="过滤易碎方块"]').setValue(false);
  await wrapper.get(".we-reset").trigger("click");
  assert.equal(
    wrapper.get('[aria-label="过滤易碎方块"]').element.checked,
    true,
  );
  assert.equal(
    wrapper.get('[aria-label="忽略世界自身变动"]').element.checked,
    true,
  );
  assert.equal(
    wrapper.findAll("button").some((b) => b.text() === "回退工具"),
    false,
  );
  await wrapper.find("form").trigger("submit");
  await flushPromises();
  assert.equal(
    calls.filter(([url]) => url === "/api/history/query").at(-1)[1].json
      .ignoreWorld,
    true,
  );
  const map = wrapper.findComponent({ name: "HistoryMap" });
  assert.equal(map.props("allowSelection"), true);
  map.vm.$emit("select", { x: 8, y: 8, width: 1, height: 1 });
  await flushPromises();
  assert.match(wrapper.get(".we-selection-bar").text(), /1 格 · 1 条记录/);
  await wrapper.get(".we-selection-bar .we-primary").trigger("click");
  await flushPromises();
  const preview = calls.find(([url]) => url === "/api/history/preview")[1].json;
  assert.deepEqual(preview.eventIds, [1]);
  assert.deepEqual(preview.bounds, { x: 8, y: 8, width: 1, height: 1 });
  assert.ok(document.body.querySelector("dialog.rollback-modal")?.hasAttribute("open"));
  document.body.querySelector("dialog [data-preview-close]").click();
  await flushPromises();
  assert.ok(calls.find(([url]) => url === "/api/history/cancel")?.[1].json.taskId);
  assert.equal(document.body.querySelector("dialog.rollback-modal"), null);
  await wrapper.get(".we-selection-bar .we-primary").trigger("click");
  await flushPromises();
  assert.ok(document.body.querySelector("dialog.rollback-modal")?.hasAttribute("open"));
  await wrapper.get('[aria-label="忽略世界自身变动"]').setValue(false);
  await new Promise((resolve) => setTimeout(resolve, 240));
  await flushPromises();
  assert.equal(
    calls.filter(([url]) => url === "/api/history/query").at(-1)[1].json
      .ignoreWorld,
    false,
  );
  assert.equal(document.body.querySelector("dialog.rollback-modal"), null);
  assert.equal(calls.filter(([url]) => url === "/api/history/map").length, 1);
});

test("entry generates one map; query, zoom, selection, force and rollback keep the image", async (t) => {
  const { wrapper, calls } = await fixture(t);
  assert.equal(calls.filter(([url]) => url === "/api/history/map").length, 1);
  assert.equal(calls.filter(([url]) => url === "/api/history/query").length, 0);
  assert.equal(wrapper.find("svg.map").exists(), true);
  const entryImage = wrapper.find("image").element;
  await wrapper
    .find('[data-facet="players"] button:nth-child(2)')
    .trigger("click");
  await wrapper.find("form").trigger("submit");
  await flushPromises();
  assert.equal(calls.filter(([url]) => url === "/api/history/query").length, 1);
  const image = wrapper.find("image").attributes("href");
  assert.equal(wrapper.find("image").element, entryImage);
  await wrapper.get('[aria-label="放大地图"]').trigger("click");
  const map = wrapper.find("svg.map");
  map.element.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    width: 400,
    height: 200,
  });
  map.element.setPointerCapture = () => {};
  await map.trigger("pointerdown", {
    button: 0,
    pointerId: 1,
    clientX: 50,
    clientY: 50,
  });
  await map.trigger("pointerup", { pointerId: 1 });
  await wrapper.findAll(".selection-bar button").at(-1).trigger("click");
  await flushPromises();
  assert.match(wrapper.text(), /冲突图格/);
  await wrapper.find(".history-conflict-pin").trigger("click");
  assert.equal(wrapper.find(".execute").exists(), true);
  assert.equal(wrapper.find(".execute button").attributes("disabled"), "");
  const force = wrapper.find(".conflicts input");
  await force.setValue(true);
  await wrapper.find(".execute button").trigger("click");
  await flushPromises();
  const execute = calls.find(([url]) => url === "/api/history/execute");
  assert.deepEqual(execute[1].json.force, { conflict: "V".repeat(64) });
  assert.equal(wrapper.find("image").attributes("href"), image);
  assert.equal(calls.filter(([url]) => url === "/api/history/query").length, 1);
  assert.match(wrapper.text(), /预览撤销本次回退/);
  assert.equal(calls.filter(([url]) => url === "/api/history/map").length, 1);
});
test("read-only grants hide rollback controls and never call write APIs", async (t) => {
  const { wrapper, state, calls } = await fixture(t);
  state.write = false;
  await flushPromises();
  await wrapper
    .find('[data-facet="players"] button:nth-child(2)')
    .trigger("click");
  await wrapper.find("form").trigger("submit");
  await flushPromises();
  assert.equal(wrapper.find(".selection-bar").exists(), false);
  assert.equal(
    calls.some(([url]) => /preview|execute|undo/.test(url)),
    false,
  );
});
test("record tags use runtime mapping and group previews pass exact event IDs", async (t) => {
  const { wrapper, calls } = await fixture(t);
  await wrapper
    .find('[data-facet="players"] button:nth-child(2)')
    .trigger("click");
  await wrapper
    .find('[data-facet="blocks"] button:nth-child(2)')
    .trigger("click");
  await wrapper.get('[aria-label="方块筛选方式"]').setValue("exclude");
  await wrapper.find("form").trigger("submit");
  await flushPromises();
  const query = calls.find(([url]) => url === "/api/history/query")[1].json;
  assert.deepEqual(query.accounts, ["1"]);
  assert.deepEqual(query.blocks, [{ tile: 0, style: 0 }]);
  assert.equal(query.blockMode, "exclude");
  assert.match(wrapper.find(".hd-detail").text(), /土块/);
  assert.ok(
    wrapper.find(".hd-detail img").attributes("src").endsWith("/Item_1.png"),
  );
  await wrapper.findAll(".hd-session-actions button").at(-1).trigger("click");
  await flushPromises();
  assert.deepEqual(
    calls.find(([url]) => url === "/api/history/preview")[1].json.eventIds,
    [1],
  );
  await wrapper.get('[aria-label="操作筛选方式"]').setValue("exclude");
  assert.equal(wrapper.find(".execute").exists(), false);
});

test("rollback conflict selection reflects none, mixed and all forceable choices", async (t) => {
  const { wrapper } = await fixture(t, (suffix, options, task) => {
    if (suffix !== "preview") return;
    const conflicts = [true, true, false].map((canForce, i) => ({
      id: `conflict-${i}`, version: `version-${i}`, canForce,
      bounds: { x: 8 + i, y: 8, width: 1, height: 1 },
      current: [], target: [], later: [], reason: "后续编辑",
    }));
    return task({ id: "plan", units: conflicts.map(c => ({ id: c.id, conflictId: c.id })), conflicts });
  });
  await wrapper.find('form').trigger('submit');
  await flushPromises();
  await wrapper.findAll('.hd-session-actions button').at(-1).trigger('click');
  await flushPromises();
  const all = wrapper.get('.rollback-conflict-toolbar input');
  const choices = wrapper.findAll('.conflicts input');
  assert.equal(all.element.checked, false);
  assert.equal(all.element.indeterminate, false);
  assert.equal(choices[2].element.disabled, true);
  await choices[0].setValue(true);
  assert.equal(all.element.checked, false);
  assert.equal(all.element.indeterminate, true);
  await all.setValue(true);
  assert.equal(all.element.checked, true);
  assert.equal(all.element.indeterminate, false);
  assert.equal(choices[1].element.checked, true);
  assert.equal(choices[2].element.checked, false);
  await all.setValue(false);
  assert.equal(choices[0].element.checked, false);
  assert.equal(choices[1].element.checked, false);
  assert.match(wrapper.get('.execute').text(), /将执行 0 组，跳过 3 组/);
});

test("a preview arriving after the selection is cleared cannot be executed", async (t) => {
  let resolvePreview, complete;
  const { wrapper } = await fixture(t, (suffix, options, task) => {
    if (suffix === "preview") {
      complete = () =>
        task({ id: "stale", units: [{ id: "one" }], conflicts: [] });
      return new Promise((r) => (resolvePreview = r));
    }
  });
  await wrapper.find("form").trigger("submit");
  await flushPromises();
  await wrapper.findAll(".hd-session-actions button").at(-1).trigger("click");
  await flushPromises();
  await wrapper.find(".selection-bar button").trigger("click");
  resolvePreview(complete());
  await flushPromises();
  assert.equal(wrapper.find(".execute").exists(), false);
});
test("a late query response from the old server cannot replace the new page", async (t) => {
  let resolve;
  const { wrapper, state } = await fixture(t, (suffix) =>
    suffix === "query"
      ? new Promise((r) => {
          resolve = r;
        })
      : undefined,
  );
  await wrapper
    .find('[data-facet="players"] button:nth-child(2)')
    .trigger("click");
  await wrapper.find("form").trigger("submit");
  await flushPromises();
  state.serverId = "two";
  await flushPromises();
  resolve({ taskId: "old" });
  await flushPromises();
  assert.equal(wrapper.find("svg.map").exists(), true);
  assert.ok(wrapper.find("image").attributes("href").endsWith(",two"));
  assert.match(wrapper.text(), /点击玩家或方块标签/);
});

test("repeated filters and metadata refresh preserve the entry image and map viewport", async (t) => {
  const { wrapper, calls } = await fixture(t);
  const image = wrapper.get("image").element;
  await wrapper.get('[aria-label="放大地图"]').trigger("click");
  const viewport = wrapper.get("svg.map").attributes("viewBox");
  await wrapper.find("form").trigger("submit");
  await flushPromises();
  await wrapper
    .find('[data-facet="players"] button:nth-child(2)')
    .trigger("click");
  await wrapper.find("form").trigger("submit");
  await flushPromises();
  await wrapper.findAll(".hc-header-actions button").at(-1).trigger("click");
  await flushPromises();
  assert.equal(calls.filter(([url]) => url === "/api/history/query").length, 2);
  assert.equal(calls.filter(([url]) => url === "/api/history/map").length, 1);
  assert.equal(wrapper.get("image").element, image);
  assert.equal(wrapper.get("svg.map").attributes("viewBox"), viewport);
});
test("map failure allows explicit retry; queries do not retry or require the map", async (t) => {
  let maps = 0;
  const { wrapper, calls } = await fixture(t, (suffix) => {
    if (suffix === "map" && ++maps === 1) throw Error("map unavailable");
  });
  assert.match(wrapper.text(), /地图获取失败/);
  await wrapper.find("form").trigger("submit");
  await flushPromises();
  assert.equal(wrapper.find(".ha-record-table tbody tr").exists(), true);
  assert.equal(maps, 1);
  await wrapper.get(".hc-map-state button").trigger("click");
  await flushPromises();
  assert.equal(wrapper.find("svg.map").exists(), true);
  assert.equal(calls.filter(([url]) => url === "/api/history/map").length, 2);
});
test("late map responses cannot replace another server's entry map", async (t) => {
  let release,
    complete,
    maps = 0;
  const { wrapper, state, calls } = await fixture(
    t,
    (suffix, options, task) => {
      if (suffix === "map" && ++maps === 1) {
        complete = () =>
          task({
            mapId: "old",
            world: "one",
            width: 100,
            height: 50,
            map: { base64: "old" },
          });
        return new Promise((resolve) => {
          release = resolve;
        });
      }
    },
  );
  state.serverId = "two";
  await flushPromises();
  const current = wrapper.get("image").attributes("href");
  release(complete());
  await flushPromises();
  assert.equal(wrapper.get("image").attributes("href"), current);
  assert.ok(current.endsWith(",two"));
  assert.equal(calls.filter(([url]) => url === "/api/history/map").length, 2);
});

test("explicit map refresh retains the displayed image until the new map is ready", async (t) => {
  let release;
  const { wrapper, calls } = await fixture(t, (suffix, options, task) => {
    if (suffix === "map?refresh=1")
      return new Promise((resolve) => {
        release = () =>
          resolve(
            task({
              mapId: "fresh",
              world: "one",
              width: 100,
              height: 50,
              map: { base64: "fresh", started: 2 },
            }),
          );
      });
  });
  const image = wrapper.get("image").attributes("href");
  await wrapper.get('[aria-label="放大地图"]').trigger("click");
  const view = wrapper.get(".hd-map-svg").attributes("viewBox");
  await wrapper
    .findAll("button")
    .find((b) => b.text() === "刷新地图")
    .trigger("click");
  await flushPromises();
  assert.equal(wrapper.get("image").attributes("href"), image);
  assert.ok(wrapper.text().includes("地图加载中…"));
  release();
  await flushPromises();
  assert.ok(wrapper.get("image").attributes("href").endsWith(",fresh"));
  assert.equal(wrapper.get(".hd-map-svg").attributes("viewBox"), view);
  assert.equal(
    calls.filter(([url]) => url === "/api/history/map?refresh=1").length,
    1,
  );
});

const settleAuto = async () => {
  await new Promise((resolve) => setTimeout(resolve, 230));
  await flushPromises();
};

test("clicking the active map tab preserves records, filters, selection and preview", async (t) => {
  const { wrapper, calls } = await fixture(t);
  await settleAuto();
  await wrapper
    .get('[data-facet="players"] button:nth-child(2)')
    .trigger("click");
  await settleAuto();
  await wrapper.get(".ha-record-table tbody input").setValue(true);
  const preview = wrapper
    .findAll("button")
    .find((b) => b.text() === "预览回退");
  await preview.trigger("click");
  await flushPromises();
  const count = calls.filter(([url]) => url === "/api/history/query").length;
  const resultBar = wrapper.get(".hd-result-bar").element;
  const image = wrapper.get("image").element;
  await wrapper
    .get('[aria-label="日志类型"] button:first-child')
    .trigger("click");
  await settleAuto();
  assert.equal(wrapper.findAll(".ha-record-table tbody tr").length, 1);
  assert.equal(wrapper.get(".hd-result-bar").element, resultBar);
  assert.equal(wrapper.get("image").element, image);
  assert.equal(
    wrapper.get(".ha-record-table tbody input").element.checked,
    true,
  );
  assert.equal(wrapper.find(".preview").exists(), true);
  assert.match(wrapper.get(".hd-active-tags").text(), /Alice/);
  assert.equal(
    calls.filter(([url]) => url === "/api/history/query").length,
    count,
  );
});
test("tag clicks, removal and reset query automatically while label search only filters choices", async (t) => {
  const { wrapper, calls } = await fixture(t);
  const image = wrapper.get("image").element;
  const queries = () => calls.filter(([url]) => url === "/api/history/query");
  await settleAuto();
  assert.equal(
    queries().length,
    1,
    "entry automatically queries without clicking filters",
  );
  const initial = queries()[0][1].json;
  assert.ok(Math.abs(initial.to - initial.from - 3600000) < 1000);
  calls.splice(
    0,
    calls.length,
    ...calls.filter(([url]) => url !== "/api/history/query"),
  );
  await wrapper.get('[aria-label="搜索玩家或方块"]').setValue("土");
  await settleAuto();
  assert.equal(queries().length, 0);
  await wrapper
    .find('[data-facet="blocks"] button:nth-child(2)')
    .trigger("click");
  await settleAuto();
  assert.equal(queries().length, 1);
  assert.deepEqual(queries().at(-1)[1].json.blocks, [{ tile: 0, style: 0 }]);
  await wrapper.get('[aria-label="搜索玩家或方块"]').setValue("");
  await wrapper
    .find('[data-facet="players"] button:nth-child(2)')
    .trigger("click");
  await wrapper
    .find('[data-facet="actions"] button:nth-child(2)')
    .trigger("click");
  await wrapper.get('[aria-label="玩家筛选方式"]').setValue("exclude");
  await settleAuto();
  assert.equal(queries().length, 2);
  assert.deepEqual(queries().at(-1)[1].json.accounts, ["1"]);
  assert.deepEqual(queries().at(-1)[1].json.actions, ["放置"]);
  assert.equal(queries().at(-1)[1].json.accountMode, "exclude");
  await wrapper.find(".hd-active-tags button").trigger("click");
  await settleAuto();
  assert.deepEqual(queries().at(-1)[1].json.accounts, []);
  await wrapper.find(".hd-active-tags .hd-text-button").trigger("click");
  await settleAuto();
  assert.deepEqual(queries().at(-1)[1].json.blocks, []);
  assert.deepEqual(queries().at(-1)[1].json.actions, []);
  assert.equal(wrapper.get("image").element, image);
  assert.equal(calls.filter(([url]) => url === "/api/history/map").length, 1);
});
test("filters changed during an active query ignore stale records and apply the latest tags", async (t) => {
  let release,
    complete,
    queries = 0;
  const { wrapper, calls } = await fixture(t, (suffix, options, task) => {
    if (suffix === "query" && ++queries === 1) {
      complete = () =>
        task({
          queryId: "stale",
          world: "one",
          total: 999,
          marks: [],
          events: { rows: [], next: null },
        });
      return new Promise((resolve) => {
        release = resolve;
      });
    }
  });
  await wrapper
    .find('[data-facet="players"] button:nth-child(2)')
    .trigger("click");
  await settleAuto();
  await wrapper
    .find('[data-facet="actions"] button:nth-child(2)')
    .trigger("click");
  release(complete());
  await flushPromises();
  assert.equal(wrapper.find(".hd-result-bar").exists(), false);
  await settleAuto();
  assert.equal(queries, 2);
  assert.deepEqual(
    calls.filter(([url]) => url === "/api/history/query").at(-1)[1].json
      .actions,
    ["放置"],
  );
  assert.match(wrapper.find(".hd-result-bar").text(), /1次编辑/);
  assert.equal(calls.filter(([url]) => url === "/api/history/map").length, 1);
});
test("switching servers cancels old filters and automatically queries the new server", async (t) => {
  const { wrapper, calls, state } = await fixture(t);
  await wrapper
    .find('[data-facet="players"] button:nth-child(2)')
    .trigger("click");
  state.serverId = "two";
  await settleAuto();
  const queries = calls.filter(([url]) => url === "/api/history/query");
  assert.equal(queries.length, 1);
  assert.deepEqual(queries[0][1].json.accounts, []);
});

test("record checkboxes preserve exact IDs across pages and invalidate a stale preview", async (t) => {
  const row = (id, x) => ({
    id,
    account: "1",
    player: "Alice",
    source: "player",
    time: id,
    action: "放置",
    count: 1,
    bounds: { x, y: 8, width: 1, height: 1 },
    cells: [{ x, y: 8, before: -1, after: 0, afterStyle: 0 }],
  });
  const { wrapper, calls } = await fixture(t, (suffix, options, task) => {
    if (suffix === "query")
      return task({
        queryId: "paged",
        world: "one",
        total: 3,
        marks: [],
        events: { rows: [row(1, 8), row(2, 18)], next: 2 },
      });
    if (suffix.startsWith("events?")) return { rows: [row(3, 28)], next: null };
  });
  await wrapper.find("form").trigger("submit");
  await flushPromises();
  await wrapper.get('[aria-label="选择编辑 1"]').setValue(true);
  await wrapper.get(".hc-load-more").trigger("click");
  await flushPromises();
  await wrapper.get('[aria-label="选择编辑 3"]').setValue(true);
  await wrapper.get('[aria-label="定位编辑 2"]').trigger("click");
  assert.equal(wrapper.get('[aria-label="选择编辑 2"]').element.checked, false);
  await wrapper.findAll(".selection-bar button").at(-1).trigger("click");
  await flushPromises();
  const preview = calls.find(([url]) => url === "/api/history/preview")[1].json;
  assert.deepEqual(preview.eventIds, [1, 3]);
  assert.deepEqual(preview.bounds, { x: 8, y: 8, width: 21, height: 1 });
  assert.equal(wrapper.find(".execute").exists(), true);
  await wrapper.get('[aria-label="选择编辑 1"]').setValue(false);
  assert.equal(wrapper.find(".execute").exists(), false);
  await wrapper.get('[aria-label="选择全部已加载记录"]').setValue(true);
  for (const id of [1, 2, 3])
    assert.equal(
      wrapper.get(`[aria-label="选择编辑 ${id}"]`).element.checked,
      true,
    );
  await wrapper.get('[aria-label="选择全部已加载记录"]').setValue(false);
  assert.equal(wrapper.findAll(".selection-bar button").length, 1);
  assert.equal(
    wrapper.findAll(".selection-bar button")[0].attributes("disabled"),
    "",
  );
  assert.equal(calls.filter(([url]) => url === "/api/history/map").length, 1);
});

async function selectionFixture(t) {
  const row = (id, x) => ({
    id,
    account: "1",
    player: "Alice",
    source: "player",
    time: id,
    action: "放置",
    count: 1,
    bounds: { x, y: 8, width: 1, height: 1 },
    cells: [{ x, y: 8, before: -1, after: 0 }],
  });
  return fixture(t, (suffix, options, task) => {
    if (suffix === "query")
      return task({
        queryId: "selection",
        world: "one",
        total: 3,
        marks: [{ x: 24, y: 8, count: 1 }],
        events: { rows: [row(1, 8), row(2, 18), row(3, 28)], next: null },
      });
  });
}

test("box filtering survives record selection, select-all and deselection", async (t) => {
  const { wrapper, calls } = await selectionFixture(t);
  await wrapper.find("form").trigger("submit");
  await flushPromises();
  const area = { x: 7, y: 7, width: 14, height: 3 };
  const map = wrapper.findComponent({ name: "HistoryMap" });
  map.vm.$emit("select", area);
  await flushPromises();
  assert.equal(wrapper.findAll(".ha-record-table tbody tr").length, 2);
  await wrapper.get('[aria-label="选择编辑 1"]').setValue(true);
  assert.equal(wrapper.findAll(".ha-record-table tbody tr").length, 2);
  assert.deepEqual(map.props("bounds"), area);
  await wrapper.get('[aria-label="选择全部已加载记录"]').setValue(true);
  await wrapper.findAll(".selection-bar button").at(-1).trigger("click");
  await flushPromises();
  let body = calls
    .filter(([url]) => url === "/api/history/preview")
    .at(-1)[1].json;
  assert.deepEqual(body.eventIds, [1, 2]);
  assert.deepEqual(body.bounds, area);
  await wrapper.get('[aria-label="选择全部已加载记录"]').setValue(false);
  assert.equal(wrapper.findAll(".ha-record-table tbody tr").length, 2);
  assert.deepEqual(map.props("bounds"), area);
  assert.equal(wrapper.find(".execute").exists(), false);
  await wrapper.findAll(".selection-bar button").at(-1).trigger("click");
  await flushPromises();
  body = calls.filter(([url]) => url === "/api/history/preview").at(-1)[1].json;
  assert.equal("eventIds" in body, false);
  assert.deepEqual(body.bounds, area);
  await wrapper.find(".selection-bar button").trigger("click");
  assert.equal(wrapper.findAll(".ha-record-table tbody tr").length, 3);
  assert.equal(map.props("bounds"), null);
  assert.equal(calls.filter(([url]) => url === "/api/history/map").length, 1);
});

test("map pin location preserves selected records and an existing preview", async (t) => {
  const { wrapper, calls } = await selectionFixture(t);
  await wrapper.find("form").trigger("submit");
  await flushPromises();
  await wrapper.get('[aria-label="选择编辑 1"]').setValue(true);
  await wrapper.get('[aria-label="选择编辑 2"]').setValue(true);
  await wrapper.findAll(".selection-bar button").at(-1).trigger("click");
  await flushPromises();
  const map = wrapper.findComponent({ name: "HistoryMap" });
  const originalBounds = { ...map.props("bounds") };
  // Exercise the actual rendered map-pin click handler.
  await wrapper.get(".history-pin").trigger("click");
  await flushPromises();
  assert.equal(wrapper.get('[aria-label="选择编辑 1"]').element.checked, true);
  assert.equal(wrapper.get('[aria-label="选择编辑 2"]').element.checked, true);
  assert.equal(wrapper.get('[aria-label="选择编辑 3"]').element.checked, false);
  assert.match(wrapper.get(".hd-detail").text(), /#3/);
  assert.equal(wrapper.find(".execute").exists(), true);
  assert.deepEqual(map.props("bounds"), originalBounds);
  await wrapper.findAll(".selection-bar button").at(-1).trigger("click");
  await flushPromises();
  const body = calls
    .filter(([url]) => url === "/api/history/preview")
    .at(-1)[1].json;
  assert.deepEqual(body.eventIds, [1, 2]);
  assert.deepEqual(body.bounds, originalBounds);
  assert.equal(calls.filter(([url]) => url === "/api/history/map").length, 1);
});

test("single-record and group previews keep the original box boundary", async (t) => {
  const { wrapper, calls } = await selectionFixture(t);
  await wrapper.find("form").trigger("submit");
  await flushPromises();
  const area = { x: 7, y: 7, width: 14, height: 3 };
  const map = wrapper.findComponent({ name: "HistoryMap" });
  map.vm.$emit("select", area);
  await flushPromises();
  await wrapper.get('[aria-label="定位编辑 1"]').trigger("click");
  await wrapper.get(".ha-quick-change button").trigger("click");
  await flushPromises();
  let body = calls
    .filter(([url]) => url === "/api/history/preview")
    .at(-1)[1].json;
  assert.deepEqual(body.eventIds, [1]);
  assert.deepEqual(body.bounds, area);
  await wrapper.get(".hd-session-actions button").trigger("click");
  await flushPromises();
  body = calls.filter(([url]) => url === "/api/history/preview").at(-1)[1].json;
  assert.deepEqual(body.eventIds, [1, 2]);
  assert.deepEqual(body.bounds, area);
  assert.equal(wrapper.findAll(".ha-record-table tbody tr").length, 2);
  assert.deepEqual(map.props("bounds"), area);
});

test("fragile tag filters cells, record steps and comparison together without renumbering sessions", async (t) => {
  const state = (id) => [id, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const cell = (x, id) => ({
    x,
    y: 10,
    beforeState: state(id),
    afterState: state(-1),
  });
  const row = (id, time, cells) => ({
    id,
    time,
    account: "1",
    player: "A",
    domain: "map",
    cells,
  });
  const rows = [
    row(1, 1000, [cell(10, 3)]),
    row(2, 2000, [cell(11, 0), cell(12, 71)]),
    row(3, 300001, [cell(200, 51)]),
  ];
  const original = JSON.stringify(rows);
  const wrapper = mount(WorldEditDemo, {
    props: {
      rows,
      mapData: {
        width: 8400,
        height: 2400,
        map: { base64: "test", started: 1 },
      },
    },
    global: { stubs: { WorldSnapshotLayer: true } },
  });
  t.after(() => wrapper.unmount());
  const checkbox = wrapper.get('[aria-label="过滤易碎方块"]');
  assert.equal(checkbox.element.checked, true);
  assert.equal(wrapper.findAll(".we-session").length, 1);
  await checkbox.setValue(false);
  assert.equal(wrapper.findAll(".we-session").length, 2);
  const mixed = wrapper
    .findAll(".we-session")
    .find((b) => b.text().includes("3 格"));
  const number = mixed.attributes("data-number");
  await mixed.trigger("click");
  await wrapper.get(".we-scope").setValue("1");
  await checkbox.setValue(true);
  assert.equal(wrapper.findAll(".we-session").length, 1);
  assert.equal(wrapper.get(".we-session").attributes("data-number"), number);
  assert.match(wrapper.get(".we-session").text(), /破坏 1 格/);
  assert.equal(wrapper.findAll(".we-record").length, 1);
  assert.equal(wrapper.get(".we-record").attributes("data-event"), "2");
  const review = wrapper.findComponent({ name: "TerrainReview" });
  assert.equal(review.props("current"), null);
  assert.deepEqual(
    review.props("groupData").cells.map((c) => c.x),
    [11],
  );
  assert.equal(wrapper.find(".terrain-diff-overlay").exists(), false);
  await review.get('[role="switch"]').trigger("click");
  for (const line of wrapper.findAll("path.terrain-diff-overlay"))
    assert.equal(line.attributes("fill"), "none");
  await checkbox.setValue(false);
  assert.equal(wrapper.findAll(".we-session").length, 2);
  assert.equal(wrapper.findAll(".we-record").length, 2);
  await wrapper
    .findAll(".we-session")
    .find((b) => b.text().includes("1 格"))
    .trigger("click");
  await checkbox.setValue(true);
  assert.equal(wrapper.find(".we-current").exists(), false);
  assert.equal(wrapper.find(".terrain-pair").exists(), false);
  assert.equal(
    wrapper.get(".hd-map-svg").attributes("viewBox"),
    "0 -1404 8400 5208",
  );
  assert.equal(JSON.stringify(rows), original);
});

test("a persisted audit gap shows its origin and live writer diagnostics while queries still load", async (t) => {
  const { wrapper, calls } = await fixture(t, suffix => {
    if (suffix === "status") return {
      healthy: false, error: "1793800763925: History 写入队列已满或已停止",
      auditGap: { loadedAtStartup: true, detectedAt: 1793800763925, reason: "History 写入队列已满或已停止" },
      currentError: "", version: "2.6.3", queued: 0, queueCapacity: 4096, writerActivity: "idle", writerAlive: true,
      writtenEvents: 12, lastWriteCompletedAt: 1793881000000,
    };
  });
  assert.equal(wrapper.find(".history-settings-panel").exists(), false);
  await openSettings(wrapper);
  assert.equal(wrapper.get(".health").text(), "旧缺口 · 回退锁定");
  assert.match(wrapper.get(".history-audit-gap").text(), /重启载入的历史审计缺口/);
  assert.match(wrapper.get(".history-audit-gap").text(), /此记录不代表当前队列仍然已满/);
  assert.doesNotMatch(wrapper.get(".history-audit-gap").text(), /1793800763925:/);
  assert.match(wrapper.get(".history-runtime").text(), /History.dll 2.6.3/);
  assert.match(wrapper.get(".history-runtime").text(), /写入队列 0\s*\/ 4096/);
  assert.match(wrapper.get(".history-runtime").text(), /写入线程：空闲/);
  assert.equal(wrapper.find(".history-current-fault").exists(), false);
  assert.ok(calls.some(([url]) => url === "/api/history/players"));
  await new Promise(resolve => setTimeout(resolve, 250));
  await flushPromises();
  assert.ok(calls.some(([url]) => url === "/api/history/query"));
  assert.ok(wrapper.text().includes("Alice"));
  assert.equal(calls.some(([url]) => url === "/api/history/execute"), false);
});

test("old DLL status remains readable and a new runtime fault is not hidden by old evidence", async (t) => {
  let response = { healthy: false, error: "1793800763925: History 写入队列已满或已停止", version: "2.6.1", queued: 0 };
  const { wrapper } = await fixture(t, suffix => suffix === "status" ? response : undefined);
  await openSettings(wrapper);
  assert.match(wrapper.get(".history-audit-gap").text(), /审计缺口记录/);
  assert.doesNotMatch(wrapper.get(".history-audit-gap").text(), /重启载入/);
  assert.match(wrapper.get(".history-runtime").text(), /History.dll 2.6.1/);
  assert.match(wrapper.get(".history-runtime").text(), /未提供诊断/);
  response = { ...response, version: "2.6.3", currentError: "disk failed now", currentFaultAt: 1793881000000 };
  await wrapper.findAll("button").find(b => b.text() === "刷新玩家与方块目录").trigger("click");
  await flushPromises();
  assert.equal(wrapper.get(".health").text(), "本次审计故障");
  assert.match(wrapper.get(".history-current-fault").text(), /disk failed now/);
  assert.match(wrapper.get(".history-audit-gap").text(), /History 写入队列已满或已停止/);
});

test("retention loads server setting, validates days and saves through JSON without refreshing the map", async (t) => {
  const { wrapper, calls, state } = await fixture(t, (suffix, options) => {
    if (suffix === "status") return { healthy: true, retention: { retentionDays: 10 } };
    if (suffix === "retention/set") return { retentionDays: options.json.retentionDays };
  });
  await openSettings(wrapper);
  const input = wrapper.get('[aria-label="记录保留天数"]');
  assert.equal(input.element.value, "10");
  await input.setValue("0");
  await wrapper.get(".history-retention").trigger("submit");
  await flushPromises();
  assert.match(wrapper.text(), /请输入 1 至 3650 天的整数/);
  assert.equal(calls.filter(([url]) => url.endsWith("retention/set")).length, 0);
  await input.setValue("30");
  await wrapper.get(".history-retention").trigger("submit");
  await flushPromises();
  assert.deepEqual(calls.find(([url]) => url.endsWith("retention/set"))[1].json, { retentionDays: 30, maxDatabaseSizeMB: 1024 });
  assert.match(wrapper.text(), /已保存/);
  assert.equal(calls.filter(([url]) => url === "/api/history/map").length, 1);
  state.write = false;
  await flushPromises();
  assert.equal(wrapper.find('[aria-label="记录保留天数"]').exists(), false);
  assert.equal(wrapper.find('[aria-label="数据库最大大小 MB"]').exists(), false);
});

test("database size loads, validates and saves with retention; server switches reset it", async (t) => {
  let serverSize = 2048;
  const { wrapper, calls, state } = await fixture(t, (suffix, options) => {
    if (suffix === "status") return { healthy: true, retention: { retentionDays: 10, maxDatabaseSizeMB: serverSize, storage: { databaseBytes: 524288 } } };
    if (suffix === "retention/set") return { ...options.json };
  });
  await openSettings(wrapper);
  const size = wrapper.get('[aria-label="数据库最大大小 MB"]');
  assert.equal(size.element.value, "2048");
  assert.match(wrapper.text(), /当前主库 0.5 MB/);
  await size.setValue("0");
  await wrapper.get(".history-retention").trigger("submit");
  await flushPromises();
  assert.match(wrapper.text(), /请输入 1 至 1048576 MB 的整数/);
  assert.equal(calls.filter(([url]) => url.endsWith("retention/set")).length, 0);
  await size.setValue("512");
  await wrapper.get(".history-retention").trigger("submit");
  await flushPromises();
  assert.deepEqual(calls.find(([url]) => url.endsWith("retention/set"))[1].json, { retentionDays: 10, maxDatabaseSizeMB: 512 });
  serverSize = 1024;
  state.serverId = "two";
  await flushPromises();
  await openSettings(wrapper);
  assert.equal(wrapper.get('[aria-label="数据库最大大小 MB"]').element.value, "1024");
});

test("late retention failures cannot leak from the previous server", async (t) => {
  let rejectSave;
  const { wrapper, state } = await fixture(t, (suffix) => {
    if (suffix === "status") return { healthy: true, retention: { retentionDays: 10 } };
    if (suffix === "retention/set") return new Promise((_, reject) => { rejectSave = reject; });
  });
  await openSettings(wrapper);
  await wrapper.get(".history-retention").trigger("submit");
  state.serverId = "two";
  await flushPromises();
  rejectSave(new Error("previous server failure"));
  await flushPromises();
  assert.doesNotMatch(wrapper.text(), /previous server failure/);
  await openSettings(wrapper);
  assert.equal(wrapper.get('[aria-label="记录保留天数"]').element.disabled, false);
});

test("revoking rollback during a retention save does not leave the save button stuck", async (t) => {
  let resolveSave;
  const { wrapper, state } = await fixture(t, (suffix) => {
    if (suffix === "status") return { healthy: true, retention: { retentionDays: 10 } };
    if (suffix === "retention/set") return new Promise((resolve) => { resolveSave = resolve; });
  });
  await openSettings(wrapper);
  await wrapper.get(".history-retention").trigger("submit");
  state.write = false;
  await flushPromises();
  resolveSave({ retentionDays: 30 });
  await flushPromises();
  state.write = true;
  await flushPromises();
  await openSettings(wrapper);
  assert.equal(wrapper.get('[aria-label="记录保留天数"]').element.disabled, false);
  assert.equal(wrapper.get('[aria-label="记录保留天数"]').element.value, "10");
});

async function openSettings(wrapper) {
  if (!wrapper.find(".history-settings-panel").exists()) {
    await wrapper.findAll("button").find(b => b.text() === "设置与诊断").trigger("click");
  }
}

test("settings and diagnostics stay out of map flow; successful refresh clears abnormal status and restores rollback", async (t) => {
  let retried = false;
  const gap = { healthy: false, error: "SQLite rollback failed", auditGap: { loadedAtStartup: true, reason: "SQLite rollback failed" }, writeProbe: true, auditRecovery: true, currentError: "disk full" };
  const { wrapper, calls } = await fixture(t, (suffix, options, task) => {
    if (suffix === "status") return retried ? { healthy: true, error: "", auditGap: null, currentError: "", writeProbe: true, auditRecovery: true } : gap;
    if (suffix === "retry") { retried = true; return task({ message: "刷新恢复成功，异常状态已清除，已恢复使用" }); }
  });
  assert.equal(wrapper.find('[role="dialog"]').exists(), false);
  assert.equal(wrapper.find(".history-runtime").exists(), false);
  assert.match(wrapper.get(".history-health-summary").text(), /查看详情与重试/);
  await wrapper.get(".history-health-summary button").trigger("click");
  assert.equal(wrapper.get('[role="dialog"]').attributes("aria-modal"), "true");
  await wrapper.findAll("button").find(b => b.text() === "刷新并恢复使用").trigger("click");
  await flushPromises();
  assert.equal(calls.find(([url]) => url === "/api/history/retry")[1].method, "POST");
  assert.match(wrapper.get(".history-retry-result").text(), /恢复成功/);
  assert.equal(wrapper.find(".history-audit-gap").exists(), false);
  assert.equal(wrapper.find(".history-health-summary").exists(), false);
  assert.equal(wrapper.find(".history-current-fault").exists(), false);
  assert.equal(wrapper.get(".health").text(), "正在记录");
  await wrapper.get('[role="dialog"]').trigger("keydown", { key: "Escape" });
  assert.equal(wrapper.find('[role="dialog"]').exists(), false);
  assert.equal(calls.filter(([url]) => url === "/api/history/map").length, 1);
});

test("retry failure and late server responses are isolated; read-only users can refresh status", async (t) => {
  let rejectRetry;
  const { wrapper, state, calls } = await fixture(t, suffix => {
    if (suffix === "status") return { healthy: false, error: "old gap", writeProbe: true, auditRecovery: true };
    if (suffix === "retry") return new Promise((_, reject) => { rejectRetry = reject; });
  });
  await openSettings(wrapper);
  await wrapper.findAll("button").find(b => b.text() === "刷新并恢复使用").trigger("click");
  await flushPromises();
  rejectRetry(new Error("disk remains full"));
  await flushPromises();
  assert.match(wrapper.get(".history-retry-result").text(), /disk remains full/);
  await wrapper.findAll("button").find(b => b.text() === "刷新并恢复使用").trigger("click");
  await flushPromises();
  state.serverId = "two";
  await flushPromises();
  rejectRetry(new Error("previous server retry failure"));
  await flushPromises();
  await openSettings(wrapper);
  assert.equal(wrapper.find(".history-retry-result").exists(), false);
  state.write = false;
  await flushPromises();
  assert.equal(wrapper.findAll("button").some(b => b.text() === "刷新并恢复使用"), false);
  const before = calls.filter(([url]) => url === "/api/history/status").length;
  await wrapper.findAll("button").find(b => b.text() === "刷新状态").trigger("click");
  await flushPromises();
  assert.equal(calls.filter(([url]) => url === "/api/history/status").length, before + 1);
  assert.match(wrapper.get(".history-retry-result").text(), /状态已刷新/);
});


test("refresh status also recovers an abnormal server and restores the rollback UI", async (t) => {
  let recovered = false;
  const { wrapper, calls } = await fixture(t, (suffix, options, task) => {
    if (suffix === "status") return { healthy: recovered, error: recovered ? "" : "old error", auditGap: recovered ? null : { loadedAtStartup: true, reason: "old error" }, auditRecovery: true };
    if (suffix === "retry") { recovered = true; return task({ message: "刷新恢复成功" }); }
  });
  await openSettings(wrapper);
  await wrapper.findAll("button").find(b => b.text() === "刷新状态").trigger("click");
  await flushPromises();
  assert.equal(calls.filter(([url]) => url === "/api/history/retry").length, 1);
  assert.equal(wrapper.get(".health").text(), "正在记录");
  assert.equal(wrapper.find(".history-health-summary").exists(), false);
  assert.equal(wrapper.find(".history-audit-gap").exists(), false);
  assert.match(wrapper.get(".history-retry-result").text(), /恢复成功/);
});

test("old DLL cannot advertise restoration and a new concurrent fault cannot be shown as success", async (t) => {
  let capable = false;
  const { wrapper } = await fixture(t, (suffix, options, task) => {
    if (suffix === "status") return { healthy: false, error: "old gap", writeProbe: true, auditRecovery: capable, currentError: capable ? "new capture fault" : "" };
    if (suffix === "retry") return task({ message: "刷新恢复成功" });
  });
  await openSettings(wrapper);
  assert.equal(wrapper.findAll("button").some(b => b.text() === "刷新并恢复使用"), false);
  assert.match(wrapper.text(), /更新至 2.7.2/);
  capable = true;
  // The first refresh learns the new native capability, the next one performs recovery.
  await wrapper.findAll("button").find(b => b.text() === "刷新状态").trigger("click");
  await flushPromises();
  await wrapper.findAll("button").find(b => b.text() === "刷新并恢复使用").trigger("click");
  await flushPromises();
  assert.match(wrapper.get(".history-retry-result").text(), /new capture fault/);
  assert.doesNotMatch(wrapper.get(".history-retry-result").text(), /恢复成功/);
  assert.equal(wrapper.get(".health").text(), "本次审计故障");
});


test("item catalog search applies exact IDs and English names to server-side chest filters, with full candidate paging", async t => {
  const { wrapper, calls } = await fixture(t, (suffix, options, task) => {
    if (suffix === "catalog") return task({ rows: Array.from({length: 85}, (_, i) => ({ item: i+1, name: `Item ${i+1}`, tile: -1, wall: 0, style: 0 })) });
  });
  await wrapper.get('[aria-label="日志类型"] button:nth-child(2)').trigger("click");
  await settleAuto();
  const input = wrapper.get('[aria-label="搜索玩家或方块"]');
  await input.setValue("Item");
  assert.equal(wrapper.findAll('[data-facet="blocks"] .hc-block-options button').length, 25);
  await wrapper.findAll('button').find(b => b.text() === '下一页物品').trigger('click');
  assert.match(wrapper.get('[data-facet="blocks"]').text(), /Item 25/);
  await input.setValue("85");
  await input.trigger("keydown", {key: "Enter"});
  await settleAuto();
  const queries = () => calls.filter(([url]) => url === "/api/history/query");
  assert.deepEqual(queries().at(-1)[1].json.items, [85]);
  await input.setValue("Item 42");
  await wrapper.findAll('button').find(b => b.text() === '应用物品搜索').trigger('click');
  await settleAuto();
  assert.deepEqual(queries().at(-1)[1].json.items, [42]);
  for (const [label, duration] of [["近 5 分钟",300000],["近 15 分钟",900000],["近 30 分钟",1800000],["近 3 小时",10800000],["近 6 小时",21600000],["近 24 小时",86400000]]) {
    await wrapper.findAll('.hd-time button').find(b => b.text() === label).trigger('click');
    await settleAuto();
    const filter = queries().at(-1)[1].json;
    assert.equal(filter.to - filter.from, duration);
    assert.deepEqual(filter.items, [42], 'time changes preserve the item filter');
  }
  await wrapper.findAll('.hd-time button').find(b => b.text() === '自定义').trigger('click');
  await wrapper.get('.hd-dates input').setValue('2026-11-09T20:00');
  await wrapper.findAll('.hd-dates input')[1].setValue('2026-11-09T20:15');
  await settleAuto();
  assert.equal(queries().at(-1)[1].json.to - queries().at(-1)[1].json.from, 900000);
});

test("loaded chest search finds transient items in slot timelines by Chinese, English, internal name and ID", async t => {
  const wrapper = mount(ChestReview, { props: {
    rows: [{ id: 1, domain: 'chest', time: 1, account: '1', player: 'Alice', bounds: {x: 10, y: 10, width: 1, height: 1},
      chest: [{x: 10, y: 10, slots: [{slot: 0, before: {}, after: {}, history: [{id: 1, time: 1, action: '存入', before: {}, after: {type: 3, stack: 2}}, {id: 2, time: 2, action: '取出', before: {type: 3, stack: 2}, after: {}}]}]}] }],
    selected: [], dictionary: {3: {chinese: '石块', english: 'Stone Block', internal: 'StoneBlock'}}, catalog: [], total: 1,
  }});
  t.after(() => wrapper.unmount());
  const input = wrapper.get('[aria-label="搜索箱子记录"]');
  for (const term of ['石块', 'stone block', 'StoneBlock', '3']) {
    await input.setValue(term);
    assert.equal(wrapper.findAll('.cd-group-card').length, 1, term);
  }
  await input.setValue('不存在的物品');
  assert.equal(wrapper.findAll('.cd-group-card').length, 0);
});

test("chest search follows a matching slot to its page and limits bulk picks to matched slots", async t => {
  const slots = [3, 8].map((type, index) => {
    const after = { type, stack: 7 };
    return { slot:index * 45, before:{}, after,
      history:[{id:index+1,time:1,action:"存入",before:{},after}] };
  });
  const wrapper = mount(ChestReview, { props: {
    rows:[{id:1, groupId:"wood", domain:"chest", time:1, player:"Alice",
      chest:[{x:18,y:10,slots,capacity:80,afterName:"物资"}]}],
    dictionary:{3:{chinese:"石块"},8:{chinese:"火把"}}, canRollback:true, selected:[],total:1,
  }});
  t.after(() => wrapper.unmount());
  const input = wrapper.get('[aria-label="搜索箱子记录"]');
  await input.setValue("Alice 18");
  assert.equal(wrapper.findAll(".cd-group-card").length, 0);
  await input.setValue("Alice 8");
  assert.equal(wrapper.findAll(".cr-edit-row").length, 1);
  assert.equal(wrapper.get(".cd-slot.match").attributes("data-slot"), "45");
  await input.setValue("Alice 火把");
  assert.equal(wrapper.findAll(".cd-slot.match").length, 2);
  assert.equal(wrapper.get(".cd-slot.match").attributes("data-slot"), "45");
  assert.equal(wrapper.findAll(".cr-edit-row").length, 1);
  assert.match(wrapper.get(".journal-items").text(), /空槽.*火把 × 7/);
  await wrapper.get(".cd-slot.match").trigger("pointerenter");
  assert.equal(wrapper.findAll(".cd-slot.inspecting").length, 2);
  assert.match(wrapper.get(".journal-diff").text(), /第 46 格.*火把.*\+7/);
  assert.equal(wrapper.emitted("selection"), undefined);
  await wrapper.findAll("button").find(b => b.text()==="全选匹配记录").trigger("click");
  const picks = wrapper.emitted("selection").at(-1)[0];
  assert.deepEqual(picks, [{groupId:"wood",eventId:2,slot:45}]);
  await wrapper.setProps({selected:picks});
  await input.setValue("其他玩家");
  assert.match(wrapper.get(".journal-selection").text(), /筛选外的 1 组/);
  await input.trigger("keydown", {key:"Escape"});
  assert.equal(wrapper.findAll(".cr-edit-row").length, 2);
});

test("picking a chest outside page one keeps its area across time changes and scopes the rollback preview", async t => {
  const bounds = {x:55,y:22,width:1,height:1};
  const before = {type:1,stack:20}, after = {type:1,stack:10};
  const change = {id:77,time:1,action:"取出",before,after};
  let version = 0;
  const {wrapper,calls} = await fixture(t, (suffix,options,task) => {
    if (suffix === "query" && options.json.domain === "chest") {
      return task({queryId:"directory"+ ++version,world:"one",total:101,
        chestSites:[{x:8,y:8,name:"小屋",count:100},{x:55,y:22,name:"二楼",count:1},{x:60,y:22,name:"空箱",count:0}],
        events:{rows:[{id:1,domain:"chest",player:"Alice",time:2,groupId:"first",
          bounds:{x:8,y:8},chest:[{x:8,y:8,slots:[]}]}],next:100}});
    }
    if (suffix === "area") return task({
      queryId:"local"+version,world:"one",area:options.json.bounds,total:1,
      events:{rows:[{id:77,groupId:"upstairs",domain:"chest",player:"Bob",time:1,bounds,
        chest:[{x:55,y:22,afterName:"二楼",slots:[{slot:2,before,after,history:[change]}],
          timeline:[{...change,slots:[2]}]}]}],next:null}
    });
    if (suffix === "preview") return task({id:"plan",domain:"chest",units:[],conflicts:[]});
  });
  const latest = suffix => calls.filter(([url])=>url==="/api/history/"+suffix).at(-1)?.[1].json;
  await wrapper.get('[aria-label="日志类型"] button:nth-child(2)').trigger("click");
  await settleAuto();
  assert.equal(wrapper.findAll(".site-log").length,3);
  await wrapper.get('.site-pin[data-location="55,22"]').trigger("click");
  await flushPromises();
  assert.deepEqual(latest("area"),{queryId:"directory1",bounds});
  assert.match(wrapper.get(".cd-group-card").text(),/Bob/);
  await wrapper.findAll(".hd-time button").find(b=>b.text()==="近 3 小时").trigger("click");
  await settleAuto();
  assert.deepEqual(latest("area"),{queryId:"directory2",bounds});
  await wrapper.get('[aria-label="搜索箱子记录"]').setValue("土块");
  await wrapper.get(".journal-preview").trigger("click");
  await flushPromises();
  assert.equal(latest("preview").queryId,"local2");
  assert.deepEqual(latest("preview").bounds,bounds);
  assert.deepEqual(latest("preview").chestEdits,[{groupId:"upstairs",eventId:77,slot:2}]);
  assert.equal(latest("execute"),undefined);
  document.body.querySelector("dialog [data-preview-close]")?.click();
  await flushPromises();
});

test("world search changes from a single location to an account and an exact item without carrying the old scope", async t => {
  const bounds = {x:8,y:8,width:1,height:1};
  const slots = [1,2].map((type,slot) => {
    const before={type,stack:5}, after={type,stack:2};
    return {slot,before,after,history:[{id:3,time:2,action:"取出",before,after}]};
  });
  const group = {id:3,groupId:"g3",domain:"chest",account:"34",player:"Alex",time:2,bounds,
    chest:[{x:8,y:8,slots,timeline:[{id:3,time:2,action:"取出",slots:[0,1]}]}]};
  const {wrapper,calls} = await fixture(t,(suffix,options,task)=>{
    if (suffix==="query" && options.json.domain==="chest") return task({
      queryId:"global",world:"one",total:1,chestSites:[{x:8,y:8,count:1,name:"仓库"}],
      chestPlayers:[{account:"34",player:"Alex"},{account:"78",player:"Alex"}],
      events:{rows:[group],next:null}
    });
    if (suffix==="area") return task({queryId:"local",world:"one",area:bounds,total:1,events:{rows:[group],next:null}});
    if (suffix==="preview") return task({id:"plan",domain:"chest",units:[],conflicts:[]});
  });
  const latest = suffix => calls.filter(([url])=>url==="/api/history/"+suffix).at(-1)?.[1].json;
  const tab = name => wrapper.findAll(".lookup-tabs button").find(b=>b.text()===name).trigger("click");
  await wrapper.get('[aria-label="日志类型"] button:nth-child(2)').trigger("click");
  await settleAuto();
  await wrapper.get(".site-log").trigger("click");
  await flushPromises();
  await tab("查玩家");
  await wrapper.get('[aria-label="搜索玩家"]').setValue("Alex");
  assert.equal(wrapper.findAll(".lookup-choice").length,2);
  await wrapper.findAll(".lookup-choice").find(b=>b.text().includes("34")).trigger("click");
  await flushPromises();
  assert.deepEqual(latest("query").accounts,["34"]);
  assert.deepEqual(latest("query").items,[]);
  assert.match(wrapper.get(".journal-range").text(), /全世界/);
  await tab("查物品");
  await wrapper.get('[aria-label="搜索物品"]').setValue("Dirt");
  await wrapper.get(".chest-lookup").trigger("submit");
  await flushPromises();
  assert.deepEqual(latest("query").accounts,[]);
  assert.deepEqual(latest("query").items,[1]);
  assert.equal(calls.filter(([url])=>url.endsWith("/area")).length,1);
  assert.equal(wrapper.findAll(".cr-edit-row").length,1);
  await wrapper.get(".journal-preview").trigger("click");
  await flushPromises();
  assert.equal(latest("preview").queryId,"global");
  assert.deepEqual(latest("preview").chestEdits,[{groupId:"g3",eventId:3,slot:0}]);
  document.body.querySelector("dialog [data-preview-close]")?.click();
  await flushPromises();
  await tab("世界找箱");
  await flushPromises();
  assert.deepEqual(latest("query").items,[]);
  assert.ok(wrapper.find(".finder-list").exists());
});

test("a report with no local hits can query an exact item across the period and widen the time", async t => {
  const {wrapper,calls} = await fixture(t, (suffix,options,task) => {
    if (suffix === "catalog") return task({rows:[{item:19,name:"Gold Bar",tile:-1,wall:0,style:0}]});
    if (suffix === "query" && options.json.domain === "chest") {
      const filtered = options.json.items.length;
      return task({queryId:"scope",total:filtered ? 0 : 101,events:{
        rows:filtered ? [] : [{id:1,domain:"chest",player:"Bob",time:1,groupId:"a",bounds:{x:3,y:7},chest:[{x:3,y:7,slots:[]}]}],
        next:filtered ? null : 100,
      }});
    }
  });
  await wrapper.get('[aria-label="日志类型"] button:nth-child(2)').trigger("click");
  await settleAuto();
  await wrapper.get(".finder-foot button").trigger("click");
  await flushPromises();
  await wrapper.get('[aria-label="搜索箱子记录"]').setValue("1352,253 Gold Bar");
  assert.match(wrapper.text(), /还有 100 组未加载/);
  await wrapper.findAll("button").find(b=>b.text().includes("在整个时段查")).trigger("click");
  await settleAuto();
  const query = () => calls.filter(([url]) => url === "/api/history/query").at(-1)[1].json;
  assert.deepEqual(query().items, [19]);
  assert.deepEqual(query().accounts, []);
  await wrapper.findAll("button").find(b=>b.text()==="扩大到近 24 小时").trigger("click");
  await settleAuto();
  assert.equal(query().to - query().from, 86400000);
  assert.deepEqual(query().items, [19]);
});

test("reported missing items scope slot clicks, bulk picks and direct previews to the two withdrawals", async t => {
  const gold = stack => ({type:19,stack});
  const history = [[12,24],[24,18],[18,12]].map(([before,after],i) => ({
    id:i+1,time:i+1,action:i ? "取出" : "存入",before:gold(before),after:gold(after)
  }));
  const wrapper = mount(ChestReview, {props:{
    rows:[{id:10,groupId:"gold",player:"星河",domain:"chest",time:5,chest:[{
      x:1352,y:253,afterName:"金锭箱",timeline:history,slots:[{slot:14,before:gold(12),after:gold(12),history},
        {slot:15,before:{type:706,stack:3},after:{},history:[{id:4,time:4,action:"取出",before:{type:706,stack:3},after:{}}]}]
    }]}], selected:[], canRollback:true, total:1, dictionary:{19:{chinese:"金锭"}},
    catalog:[{item:19,name:"Gold Bar"},{item:706,name:"铂金锭"}],
  }});
  t.after(() => wrapper.unmount());
  const click = text => wrapper.findAll("button").find(b => b.text()===text).trigger("click");
  await wrapper.get('[aria-label="搜索箱子记录"]').setValue("金锭");
  await click("物品减少");
  assert.equal(wrapper.findAll(".cr-edit-row").length, 2);
  assert.match(wrapper.get(".journal-impact").text(), /金锭.*−12/);
  assert.equal(wrapper.emitted("selection"), undefined);
  const picks = [2,3].map(eventId=>({groupId:"gold",eventId,slot:14}));
  await wrapper.get(".journal-preview").trigger("click");
  assert.deepEqual(wrapper.emitted("selection").at(-1)[0], picks);
  assert.equal(wrapper.emitted("preview").length, 1);
  await click("查看全部明细");
  assert.equal(wrapper.findAll(".cr-edit-row").length, 4);
  assert.equal(wrapper.get(".cr-edit-row.outside input").attributes("disabled"), "");
  await click("全选匹配记录");
  assert.deepEqual(wrapper.emitted("selection").at(-1)[0], picks);
  await wrapper.get(".cd-slot.match").trigger("click");
  assert.deepEqual(wrapper.emitted("selection").at(-1)[0], picks);
  await wrapper.setProps({selected:picks});
  await click("物品增加");
  assert.match(wrapper.get(".journal-selection").text(), /筛选外的 1 组/);
  await click("只看已选");
  assert.equal(wrapper.findAll(".cr-edit-row").length, 2);
});

test("map item aliases survive block deduplication and domain switches preserve the selected time", async t => {
  const {wrapper, calls} = await fixture(t, (suffix, options, task) => {
    if (suffix === 'catalog') return task({rows: [{item: 2, name: 'Original Block', tile: 0, style: 0, wall: 0}, {item: 85, name: 'Alternate Block', tile: 0, style: 0, wall: 0}]});
  });
  await settleAuto();
  const input = wrapper.get('[aria-label="搜索玩家或方块"]');
  for (const term of ['85', 'Original Block', 'Alternate Block']) {
    await input.setValue(term);
    await input.trigger('keydown', {key: 'Enter'});
    await settleAuto();
    assert.deepEqual(calls.filter(([u]) => u === '/api/history/query').at(-1)[1].json.blocks, [{tile: 0, style: 0}]);
  }
  await wrapper.findAll('.hd-time button').find(b => b.text() === '近 15 分钟').trigger('click');
  await settleAuto();
  await wrapper.findAll('button').find(b => b.text() === '切换箱子物品查询').trigger('click');
  await settleAuto();
  const query = calls.filter(([u]) => u === '/api/history/query').at(-1)[1].json;
  assert.equal(query.domain, 'chest');
  assert.equal(query.to - query.from, 900000);
  assert.deepEqual(query.blocks, []);
  assert.equal(input.element.value, 'Alternate Block');
});

test("dual retention settings persist both budgets and prune only the confirmed journal", async t => {
  let retention = { retentionDays: 7, maxDatabaseSizeMB: 384, chest: { retentionDays: 30, maxDatabaseSizeMB: 128 } };
  const { wrapper, calls, state } = await fixture(t, (suffix, options) => {
    if (suffix === "status") return { healthy: true, retention };
    if (suffix === "retention/set") return retention = options.json;
    if (suffix === "retention/prune") return { taskId: "prune" };
    if (suffix.startsWith("task?taskId=prune")) return { state: "completed", result: { deleted: 14 } };
  });
  await openSettings(wrapper);
  const size = wrapper.get('[aria-label="箱子数据库最大大小 MB"]');
  assert.equal(size.element.value, "128");
  await size.setValue("0");
  await wrapper.get(".history-retention").trigger("submit");
  assert.equal(calls.filter(([u]) => u.endsWith("retention/set")).length, 0);
  const click = label => wrapper.findAll("button").find(b => b.text() === label).trigger("click");
  await click("节省空间");
  await wrapper.get('[aria-label="箱子保留天数"]').setValue("45");
  await wrapper.get(".history-retention").trigger("submit");
  await flushPromises();
  assert.deepEqual(retention, { retentionDays: 7, maxDatabaseSizeMB: 128, chest: { retentionDays: 45, maxDatabaseSizeMB: 64 } });
  await click("清理箱子过期记录");
  assert.equal(calls.filter(([u]) => u.endsWith("retention/prune")).length, 0);
  await click("确认清理");
  await flushPromises();
  assert.deepEqual(calls.find(([u]) => u.endsWith("retention/prune"))[1].json, { domain: "chest", days: 45, confirm: true });
  state.write = false;
  await flushPromises();
  assert.equal(wrapper.find('[aria-label="箱子保留天数"]').exists(), false);
  assert.doesNotMatch(wrapper.text(), /清理箱子过期记录/);
});

test("complete map survives pagination and a late area response cannot replace a newer selection", async t => {
  const cell = x => ({id:x, time:10, player:"A", source:"player", action:"放置", bounds:{x,y:8,width:1,height:1},
    cells:[{x,y:8,before:-1,after:1,fields:["active","type"]}]});
  let release;
  const {wrapper,calls} = await fixture(t, (suffix, options, task) => {
    if (suffix === "map") return task({world:"one",width:100,height:50,map:{base64:"one",started:1},snapshot:{chunks:[]}});
    if (suffix === "query") return task({world:"one",queryId:"main",upper:2000,markSize:8,total:2000,
      marks:[{x:8,y:8,count:1880},{x:72,y:8,count:120}],events:{rows:[cell(8)],next:100}});
    if (suffix === "area") {
      const area = options.json.bounds;
      const answer = task({world:"one",queryId:"region"+area.x,upper:2000,area,total:756,changes:5732,
        events:{rows:[cell(area.x)],next:100}});
      if(area.x === 41) return new Promise(resolve=>{release=()=>resolve(answer);});
      return answer;
    }
    if (suffix.startsWith("events?")) return {rows:[cell(74)],next:null};
  }, { WorldSnapshotLayer:true });
  await wrapper.find("form").trigger("submit");
  await flushPromises();
  const map=wrapper.findComponent({name:"HistoryMap"});
  const heat=()=>map.findAll(".map-coverage path").map(p=>p.attributes("d")).join("");
  assert.match(heat(),/M72 8/);
  const original=heat();
  const layer=map.get('[aria-label="地图图层"]');
  assert.equal(layer.element.value, "all");
  for (const mode of ["base","pins"]) {
    await layer.setValue(mode);
    assert.equal(heat(), "");
  }
  await layer.setValue("all");
  assert.equal(heat(), original);
  const box=x=>({x,y:8,width:8,height:1});
  map.vm.$emit("select",box(41));
  await new Promise(r=>setTimeout(r,220));
  map.vm.$emit("select",box(72));
  await new Promise(r=>setTimeout(r,220));
  release(); await flushPromises();
  assert.match(wrapper.get(".we-selection-bar").text(),/756 条记录/);
  assert.equal(wrapper.get(".we-selection-bar .we-primary").element.disabled, false);
  await wrapper.get(".we-pages button:last-child").trigger("click");
  await flushPromises();
  assert.equal(heat(),original);
  assert.ok(calls.some(([url])=>url.includes("events?queryId=region72&offset=100")));
  const page = wrapper.get(".we-page-jump input");
  await page.setValue("9");
  await wrapper.get(".we-page-jump").trigger("submit");
  assert.equal(page.element.value, "2");
  await page.setValue("8");
  await wrapper.get(".we-page-jump").trigger("submit");
  await flushPromises();
  assert.ok(calls.some(([url])=>url.includes("events?queryId=region72&offset=700")));
  await wrapper.get(".we-selection-bar .we-primary").trigger("click");
  await flushPromises();
  assert.deepEqual(calls.find(([url])=>url.endsWith("/preview"))[1].json,{queryId:"region72",bounds:box(72)});
});
test("material locations, nearby lookup and recent areas reuse the current query without previewing", async t => {
  const row = (x, id) => ({id, time: id * 1000, account: String(id), player: "P"+id,
    source:"player", action:"放置", bounds:{ x, y:20, width:1, height:1 },
    cells:[{ x, y:20, before:-1, after:1, fields:["active","type"] }]});
  const {wrapper,calls} = await fixture(t, (suffix,options,task) => {
    if (suffix === "status") return {healthy:true, mapLocator:true};
    if (suffix === "map") return task({world:"one",width:200,height:60,map:{base64:"one",started:1},snapshot:{chunks:[]}});
    if (suffix === "query" && options.json.locate) return task({world:"one",locations:[
      {x:20,y:20,right:21,bottom:21,current:0,history:3},
      {x:150,y:20,right:151,bottom:21,current:1,history:0},
    ]});
    if (suffix === "query") return task({world:"one",queryId:"root",filter:{from:1,to:5000},
      upper:42,markSize:1,total:2,marks:[],events:{rows:[row(20,1),row(21,2)],next:null}});
    if (suffix === "area") {
      const area = options.json.bounds;
      return task({world:"one",queryId:"sub",upper:42,area,total:2,changes:2,
        events:{rows:[row(area.x+10,1),row(area.x+11,2)],next:null}});
    }
  }, {WorldSnapshotLayer:true, TerrainReview:true});
  const areas = () => calls.filter(([url])=>url.endsWith("/area")).map(([,o])=>o.json);
  const settle = async () => { await new Promise(r=>setTimeout(r,180)); await flushPromises(); };
  await wrapper.get("form.history-tools").trigger("submit");
  await flushPromises();
  await wrapper.get(".we-report input").setValue("Dirt");
  await wrapper.get(".we-report").trigger("submit");
  await flushPromises();
  await wrapper.get(".we-site").trigger("click");
  await settle();
  const original = { queryId:"root", bounds:{x:10,y:10,width:21,height:21} };
  assert.deepEqual(areas()[0], original);
  await wrapper.get('[aria-label="下一处地点"]').trigger("click");
  await settle();
  assert.equal(areas()[1].bounds.x,140);
  assert.equal(calls.filter(([,o]) => o.json?.locate).length, 1);
  await wrapper.get(".area-history button").trigger("click");
  await settle();
  assert.deepEqual(areas()[2],original);
  const fields = wrapper.findAll(".area-fields input");
  await fields[2].setValue("198");
  assert.equal(wrapper.get(".area-actions button[type=submit]").element.disabled,true);
  await wrapper.get(".area-popup form").trigger("submit");
  await settle();
  assert.equal(areas().length,3);
  await fields[2].setValue("21");
  await wrapper.findAll(".area-actions button")[1].trigger("click");
  assert.equal(areas().length,3);
  await wrapper.get(".area-popup form").trigger("submit");
  await settle();
  assert.deepEqual(areas()[3].bounds,{x:5,y:5,width:31,height:31});
  await wrapper.get(".we-session").trigger("click");
  await wrapper.get(".we-inspector").trigger("keydown",{key:"ArrowDown"});
  assert.equal(wrapper.get(".we-browse span").text(),"2 / 2");
  await wrapper.get(".we-inspector").trigger("keydown",{key:"Escape"});
  assert.equal(wrapper.find(".we-current").exists(),false);
  assert.equal(areas().length,4);
  await wrapper.get(".we-session").trigger("click");
  await wrapper.get(".we-nearby button").trigger("click");
  await settle();
  assert.deepEqual(areas()[4], {queryId:"root",bounds:{x:6,y:10,width:21,height:21}});
  assert.equal(calls.some(([url])=>/\/(preview|execute)$/.test(url)),false);
});
test("reported location stays fixed through time expansion, inspection and player-scoped rollback", async t => {
  const area = { x:10, y:10, width:21, height:21 };
  const edit = { id:1, time:5, source:"player", player:"Alice", account:"1", action:"拆除",
    bounds:{x:9,y:10,width:2,height:1},
    cells:[9,10].map(x => ({x,y:10,before:1,after:-1,fields:["active","type"],
      beforeState:[1,0,0,0,0,0,0,0,0,0,0], afterState:[-1,0,0,0,0,0,0,0,0,0,0]})) };
  let seq=0;
  const {wrapper,calls} = await fixture(t, (suffix,options,task) => {
    if (suffix==="map") return task({world:"one",width:100,height:50,map:{base64:"one",started:1},snapshot:{chunks:[]}});
    if (suffix==="query") return task({world:"one",queryId:"main"+(++seq),upper:seq,markSize:1,
      marks:[{x:10,y:10,count:1}],total:1,events:{rows:[edit],next:null}});
    if (suffix==="area") return task({world:"one",queryId:"area"+seq,upper:seq,area:options.json.bounds,
      total:seq===1 ? 0 : 1, changes:seq===1 ? 0 : 1, events:{rows:seq===1 ? [] : [edit],next:null}});
  },{WorldSnapshotLayer:true, TerrainReview:true, teleport:true});
  const posted = name => calls.filter(([url])=>url.endsWith("/"+name)).map(([,o])=>o.json);
  const settle = async (ms=440) => {await new Promise(r=>setTimeout(r,ms));await flushPromises();};
  await wrapper.get("form.history-tools").trigger("submit");
  await flushPromises();
  assert.equal(wrapper.get(".map-panel").attributes("data-tool"),"select");
  const input = wrapper.get(".we-report input");
  await input.setValue("100,0");
  await wrapper.get(".we-report").trigger("submit");
  assert.equal(input.attributes("aria-invalid"), "true");
  assert.equal(posted("area").length,0);
  await input.setValue("X:20，Y:20");
  await wrapper.get(".we-report").trigger("submit");
  await flushPromises();
  assert.equal(wrapper.find(".we-session").exists(),false,"pending selection must not show global records");
  await settle(220);
  assert.deepEqual(posted("area")[0].bounds,area);
  assert.equal(wrapper.find(".we-primary").exists(),false);
  await wrapper.get(".we-extend").trigger("click");
  await settle();
  const extended=posted("query").at(-1);
  assert.equal(extended.to-extended.from,86400000);
  assert.deepEqual(posted("area").at(-1),{queryId:"main2",bounds:area});
  assert.match(wrapper.get(".we-session").text(),/破坏 1 格/);
  await wrapper.get(".we-session").trigger("click");
  await wrapper.get(".we-primary").trigger("click");
  await flushPromises();
  assert.deepEqual(posted("preview").at(-1),{queryId:"area2",bounds:{x:10,y:10,width:1,height:1},eventIds:[1]});
  await wrapper.get("[data-preview-close]").trigger("click");
  await wrapper.get(".we-close-detail").trigger("click");
  assert.deepEqual(wrapper.findComponent({name:"HistoryMap"}).props("bounds"),area);
  assert.equal(posted("area").length,2);
  await wrapper.get(".we-only-player").trigger("click");
  await settle();
  assert.deepEqual(posted("query").at(-1).accounts,["1"]);
  assert.deepEqual(posted("area").at(-1),{queryId:"main3",bounds:area});
  assert.match(wrapper.get(".we-selection-bar").text(),/Alice/);
  await wrapper.get(".we-primary").trigger("click");
  await flushPromises();
  assert.deepEqual(posted("preview").at(-1),{queryId:"area3",bounds:area});
  assert.equal(posted("execute").length,0);
  await wrapper.get("[data-preview-close]").trigger("click");
  await wrapper.get(".we-selection-bar button").trigger("click");
  await settle(240);
  assert.deepEqual(posted("query").at(-1).accounts,[]);
  assert.equal(posted("area").length,3);
});
