import { defineComponent, h, watch } from "vue";
import { NAV_ORDER } from "@tsweb/client";
import Plugins from "./Plugins.vue";
import Configuration from "./Configuration.vue";
import Gallery from "./demos/Gallery.vue";
import "./workspace.css";

export default async (ctx) => {
  let stopped = false,
    generation = 0,
    controller;
  const registered = new Map();
  async function refresh() {
    if (stopped) return;
    const current = ++generation;
    controller?.abort();
    controller = new AbortController();
    if (!ctx.state.serverId || !ctx.state.token) {
      reconcile([]);
      return;
    }
    try {
      const result = await ctx.api("/api/config-anything/bindings", {
        signal: controller.signal,
      });
      if (!stopped && current === generation) reconcile(result.bindings);
    } catch (error) {
      if (error.name !== "AbortError" && current === generation) throw error;
    }
  }
  function reconcile(rows) {
    const wanted = new Map(rows.map((row) => [row.id, row]));
    for (const [id, old] of registered) {
      const next = wanted.get(id);
      if (!next || JSON.stringify(next) !== JSON.stringify(old)) {
        ctx.removePage(old.pageId);
        registered.delete(id);
      }
    }
    for (const row of rows) {
      if (registered.has(row.id) || !ctx.canFeature(row.feature)) continue;
      ctx.page({
        id: row.pageId,
        title: row.title,
        path: row.pagePath,
        feature: row.feature,
        section: "server",
        ownHeader: true,
        icon: "file",
        sidebar:
          row.sidebar === false ? false : { order: NAV_ORDER.AFTER_BASE + 71 },
        component: defineComponent({
          setup: () => () => h(Configuration, { binding: row }),
        }),
      });
      registered.set(row.id, row);
    }
  }
  const stop = watch(
    () => [ctx.state.serverId, ctx.state.token],
    () => {
      reconcile([]);
      refresh().catch(() => {});
    },
  );
  const stopAccess = watch(
    () => ctx.accessSignature?.(),
    () => refresh().catch(() => {}),
  );
  const timer = setInterval(() => refresh().catch(() => {}), 15000);
  ctx.onDispose(() => {
    stopped = true;
    generation++;
    controller?.abort();
    clearInterval(timer);
    stop();
    stopAccess();
  });
  ctx.page({
    id: "plugins",
    title: "插件配置",
    path: "/s/config-anything",
    feature: "config-anything:manage",
    section: "server",
    ownHeader: true,
    icon: "file",
    sidebar: { order: NAV_ORDER.AFTER_BASE + 70 },
    component: defineComponent({
      setup: () => () => h(Plugins, { refreshPages: refresh }),
    }),
  });
  ctx.page({
    id: "demos",
    title: "配置界面预览",
    path: "/s/config-anything/demos",
    feature: "config-anything:manage",
    section: "server",
    ownHeader: true,
    sidebar: false,
    component: Gallery,
  });
  await refresh();
};
