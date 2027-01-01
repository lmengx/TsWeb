import StatusPanel from "./StatusPanel.vue";
export default (ctx) => {
  ctx.page({
    feature: "status-panel:status-panel",
    id: "status-panel",
    sidebar: false,
    icon: "grid",
    title: "状态面板",
    section: "server",
    path: "/s/status-panel",
    component: StatusPanel,
  });
  const parent = ctx.navigation.ensureGroup({
    key: "shared:more-plugins",
    title: "更多插件",
  });
  ctx.navigation.link({
    id: "status-panel",
    page: "status-panel",
    parent,
    icon: "grid",
    order: 20,
  });
};
