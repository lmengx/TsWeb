import History from "./History.vue";
import Gallery from "./demos/HistoryDemos.vue";
import { watch } from "vue";
export default (ctx) => {
  let registered;
  const stop = watch(
    () => [
      ctx.canFeature("history:browse"),
      ctx.canFeature("history:rollback"),
      ctx.canFeature("history:manage"),
    ],
    ([browse, rollback, manage]) => {
      const feature =
        browse ? "history:browse" : rollback ? "history:rollback" : manage ? "history:manage" : "history:browse";
      if (feature === registered) return;
      if (registered) {
        ctx.removePage("history");
        ctx.removePage("history-demos");
      }
      ctx.page({
        id: "history",
        feature,
        title: "地图编辑历史",
        path: "/s/history",
        section: "server",
        sidebar: false,
        ownHeader: true,
        icon: "clock",
        component: History,
      });
      ctx.page({
        id: "history-demos",
        feature,
        title: "箱子日志 · 三种布局演示",
        path: "/s/history/demos",
        section: "server",
        sidebar: false,
        ownHeader: true,
        component: Gallery,
      });
      registered = feature;
    },
    { immediate: true },
  );
  ctx.onDispose(stop);
  const parent = ctx.navigation.ensureGroup({
    key: "shared:more-plugins",
    title: "更多插件",
  });
  ctx.navigation.link({
    id: "history",
    page: "history",
    parent,
    icon: "clock",
    order: 30,
  });
};
