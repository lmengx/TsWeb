import { createApp, defineAsyncComponent, h, reactive, shallowReactive } from "vue";
import { createRouter, createWebHashHistory } from "vue-router";
import { HostKey } from "@tsweb/client";
import App from "../../../../client/App.vue";
import ItemRestrict from "../views/console/ItemRestrictView.vue";
import ProjRestrict from "../views/console/ProjRestrictView.vue";
import { configure } from "../utils/api.js";
import { sidebarDefinition } from "../../../../client/core/sidebar.js";
import { emptyLayout } from "../../../web/navigation-model.js";
import itemDefaults from "../../resources/物品违禁.json";
import projDefaults from "../../resources/弹幕违禁.json";
import "../../../../client/theme.css";
import "../compact-layouts.css";
import "./preview.css";

// Mount the production host and production restriction views. Only API data is
// isolated here; none of the production page markup is copied into this preview.
const params = new URLSearchParams(location.search);
const layout = ["production", "a", "a1", "a2", "a3", "b", "c", "original"].includes(params.get("layout")) ? params.get("layout") : "production";
// Production has no candidate family, so candidate CSS cannot style this route.
document.documentElement.dataset.anticheatLayout = layout;
document.documentElement.dataset.anticheatFamily = /^a[123]?$/.test(layout) ? "a" : "";
document.documentElement.dataset.previewClean = params.get("clean") === "1" ? "true" : "false";
const copy = value => structuredClone(value);
const initial = {
  item: { ...copy(itemDefaults), 启用: false, 自动扫描: true, 实时审查手持物品: true, 没收违禁物品: false, 扫描间隔: 10 },
  proj: copy(projDefaults),
};
const current = copy(initial);
const libraries = Object.fromEntries(["item", "proj"].map(kind => [kind, {
  version: 1, selectedId: "", presets: [
    { id: "daily", name: "日常服规则", revision: 1, config: copy(initial[kind]) },
    { id: "progress", name: "开荒阶段限制", revision: 1, config: { ...copy(initial[kind]), 启用: true } },
  ],
}]));
let created = 0;
const calls = [];
async function api(path, options = {}) {
  calls.push({ path, method: options.method || "GET" });
  const url = new URL(path, location.origin), body = options.json || {};
  if (url.pathname === "/api/setup/check") return { hasAccounts: true };
  if (url.pathname === "/api/servers") return { servers: copy(state.servers) };
  if (url.pathname === "/api/anticheat/presets") return { library: copy(libraries[url.searchParams.get("kind") || "item"]) };
  if (url.pathname === "/api/anticheat/presets/create") {
    const { kind, source, name, sourceId } = body, library = libraries[kind];
    const config = source === "copy" ? copy(body.config || library.presets.find(p => p.id === sourceId)?.config || current[kind])
      : source === "blank" ? { ...copy(initial[kind]), 启用: false, 限制列表: [] } : copy(initial[kind]);
    const id = `preview-${++created}`;
    library.presets.push({ id, name, revision: 1, config });
    return { library: { ...copy(library), createdId: id } };
  }
  if (url.pathname === "/api/anticheat/presets/apply") {
    const library = libraries[body.kind], preset = library.presets.find(p => p.id === body.id);
    if (preset) { preset.config = copy(body.config); preset.revision++; }
    current[body.kind] = copy(body.config); library.selectedId = body.id;
    return { library: copy(library) };
  }
  const kind = url.pathname === "/api/anticheat/item-config" ? "item" : url.pathname === "/api/anticheat/proj-config" ? "proj" : null;
  if (kind) {
    if (options.method === "POST") current[kind] = copy(body);
    return copy(current[kind]);
  }
  if (url.pathname === "/api/tshock/itemscan") return { status: 200, scannedPlayers: 0, violationCount: 0, durationMs: 0, players: [] };
  if (url.pathname === "/api/tshock/itemscan-by-id") return { status: 200, players: [], itemId: body.itemId };
  throw new Error(`预览未接入此操作：${url.pathname}`);
}
// Exercise the real registration entry, or the actual plugin build with
// bundle=1. API calls still use the isolated fixture above in both modes.
const productionViews = layout === "production" ? Promise.all([
  params.get("bundle") === "1" ? import("../../dist/index.js") : import("../index.js"),
  params.get("bundle") === "1" ? import("../../dist/style.css") : Promise.resolve(),
]).then(([module]) => {
  const registered = {};
  module.default({ api, state, initStep() {}, onDispose() {},
    navigation: { group: () => "tools", link() {} },
    page: page => { registered[page.id] = page.component; },
  });
  return registered;
}) : null;
const productionView = (id, fallback) => productionViews
  ? defineAsyncComponent(() => productionViews.then(views => views[id])) : fallback;
const pages = [
  { id: "items", key: "anti-cheat:items", title: "物品限制", path: "/s/item-restrict", feature: "anti-cheat:items", section: "server", owner: "anti-cheat", sidebar: false, component: productionView("items", ItemRestrict) },
  { id: "projectiles", key: "anti-cheat:projectiles", title: "弹幕限制", path: "/s/proj-restrict", feature: "anti-cheat:projectiles", section: "server", owner: "anti-cheat", sidebar: false, component: productionView("projectiles", ProjRestrict) },
];
const sidebar = [sidebarDefinition("anti-cheat", { id: "tools", title: "反作弊", icon: "shield", section: "server", type: "group", defaultOpen: true, order: 100 }),
  ...pages.map((page, index) => sidebarDefinition("anti-cheat", { id: page.id, page: page.id, title: page.title, icon: index ? "shield" : "box", section: "server", type: "link", parent: "tools", order: index }))];
const state = reactive({ user: { username: "预览账户", usergroup: "superadmin" }, serverId: "preview", token: "isolated-preview",
  servers: [{ id: "preview", name: "预览服务器", connected: true, restConnected: true }],
  notice: "", errors: {}, disposing: [], sidebarConfig: emptyLayout(), accessPending: false, access: { revision: 1 } });
const host = {
  state, api, leaveGuards: new Set(),
  registry: shallowReactive({ pages, sidebar, sections: [], columns: [], overviewPanels: [] }),
  canFeature: feature => !feature || feature.startsWith("anti-cheat:"),
  canAction: () => true, resumeLogin: async () => {}, syncPlugins: async () => {},
  refreshServers: async () => {}, selectServer: () => true, manager: { clear() {} },
  logout: async () => { state.notice = "这是独立预览，所有配置仅保存在本页内存中。"; },
};
configure(api, () => state.serverId);
const router = createRouter({ history: createWebHashHistory(), routes: [
  { path: "/", redirect: "/s/item-restrict" },
  ...pages.map(page => ({ path: page.path, name: page.key, component: page.component })),
  { path: "/:pathMatch(.*)*", redirect: "/s/item-restrict" },
] });
const labels = { production: "A2 已实装", a1: "A1 均衡压缩", a2: "A2 轻量工具栏", a3: "A3 分组开关" };
const otherLabels = { a: "A 原方案", b: "B 横向合并", c: "C 左侧控制栏", original: "最初页面" };
const link = key => `?layout=${key}${key === "production" && params.get("bundle") === "1" ? "&bundle=1" : ""}${location.hash || "#/s/item-restrict"}`;
const Preview = {
  render() { return [
    h("div", { class: "preview-switcher" }, [
      h("strong", "反作弊 · A2 实装验证"),
      h("nav", { "aria-label": "选择布局方案" }, Object.entries(labels).map(([key, label]) => h("a", { href: link(key), class: { selected: key === layout } }, label))),
      h("select", { class: "preview-other", "aria-label": "其他对照方案", value: Object.hasOwn(otherLabels, layout) ? layout : "", onChange: event => { location.href = link(event.target.value); } }, [
        h("option", { value: "", disabled: true }, "其他对照"),
        ...Object.entries(otherLabels).map(([key, label]) => h("option", { value: key }, label)),
      ]),
      h("span", { class: "preview-note" }, "真实组件 · 示例数据 · 保存仅作用于预览"),
    ]), h("div", { class: "preview-stage" }, [h(App)]),
  ]; },
};
const app = createApp(Preview).provide(HostKey, host).use(router);
router.isReady().then(() => app.mount("#app"));
window.__anticheatPreview = { layout, calls, current, libraries };
