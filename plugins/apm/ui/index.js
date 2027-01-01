import { defineComponent, h, watch } from "vue";
import { NAV_ORDER } from "@tsweb/client";
import Browser from "./Browser.vue";
import Configuration from "./ConfigurationPage.vue";
import "../../config-anything/ui/workspace.css";
import "./style.css";

export default async (ctx) => {
  const parent = ctx.navigation.group({
    id: "apm",
    title: "APM",
    icon: "box",
    defaultVisible: true,
    order: NAV_ORDER.AFTER_BASE + 80,
  });
  const registered = new Map();
  let stopped = false,
    generation = 0,
    controller;
  function reconcile(rows) {
    const wanted = new Map(rows.map((row) => [row.id, row]));
    for (const [id, old] of registered) {
      if (
        !wanted.has(id) ||
        JSON.stringify(old) !== JSON.stringify(wanted.get(id)) ||
        !ctx.canFeature(old.feature)
      ) {
        ctx.removePage(`config-${id}`);
        registered.delete(id);
      }
    }
    for (const row of rows) {
      if (registered.has(row.id) || !ctx.canFeature(row.feature)) continue;
      ctx.page({
        id: `config-${row.id}`,
        title: row.title,
        path: `/s/apm/configs/${row.id}`,
        feature: row.feature,
        section: "server",
        ownHeader: true,
        icon: "file",
        sidebar: { parent, order: 20 },
        component: defineComponent({
          setup: () => () => h(Configuration, { binding: row }),
        }),
      });
      registered.set(row.id, row);
    }
  }
  async function refresh() {
    if (stopped) return;
    const current = ++generation;
    controller?.abort();
    controller = new AbortController();
    if (!ctx.state.serverId || !ctx.state.token) return reconcile([]);
    try {
      const result = await ctx.api("/api/apm/pages", {
        signal: controller.signal,
      });
      if (!stopped && current === generation) reconcile(result.pages);
    } catch (err) {
      if (current === generation && err.name !== "AbortError") {
        reconcile([]);
        throw err;
      }
    }
  }
  ctx.page({
    id: "browse",
    title: "插件浏览",
    path: "/s/apm",
    feature: "apm:browse",
    section: "server",
    ownHeader: true,
    icon: "box",
    sidebar: { parent, order: 10 },
    component: defineComponent({
      setup: () => () => h(Browser, { refreshPages: refresh }),
    }),
  });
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
  await refresh();
};
