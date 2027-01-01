import WorldInfo from "./WorldInfo.vue";
export default (ctx) => {
  ctx.page({
    id: "world-info",
    feature: "world-info:manage",
    title: "世界信息",
    path: "/s/world-info",
    section: "server",
    icon: "layers",
    sidebar: false,
    component: WorldInfo,
  });
  const parent = ctx.navigation.ensureGroup({
    key: "shared:more-plugins",
    title: "更多插件",
  });
  ctx.navigation.link({
    id: "world-info",
    page: "world-info",
    parent,
    icon: "layers",
    order: 30,
  });
};
