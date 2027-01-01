import BossLimit from "./BossLimit.vue";
export default (ctx) => {
  ctx.page({
    id: "boss-limit",
    feature: "boss-limit:manage",
    title: "Boss 限制",
    path: "/s/boss-limit",
    section: "server",
    icon: "shield",
    sidebar: false,
    ownHeader: true,
    component: BossLimit,
  });
  const parent = ctx.navigation.ensureGroup({
    key: "shared:more-plugins",
    title: "更多插件",
  });
  ctx.navigation.link({
    id: "boss-limit",
    page: "boss-limit",
    parent,
    icon: "shield",
    order: 30,
  });
};
