import House from "./House.vue";
export default (ctx) => {
  ctx.page({
    id: "houses",
    feature: "house:houses",
    title: "房屋与建筑",
    section: "server",
    path: "/s/house",
    sidebar: false,
    component: House,
  });
  ctx.page({
    id: "buildings",
    feature: "house:buildings",
    title: "建筑存档",
    section: "server",
    path: "/s/house/buildings",
    sidebar: false,
    component: House,
  });
  const parent = ctx.navigation.ensureGroup({
    key: "shared:more-plugins",
    title: "更多插件",
  });
  ctx.navigation.link({
    id: "houses",
    page: "houses",
    parent,
    icon: "home",
    order: 35,
  });
  ctx.navigation.link({
    id: "buildings",
    page: "buildings",
    parent,
    icon: "archive",
    order: 36,
  });
};
