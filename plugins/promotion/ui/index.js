import Promotion from "./Promotion.vue";
export default (ctx) => {
  // The shared configuration API requires superadmin, independent of navigation.
  ctx.page({
    feature: "promotion:promotion",
    id: "promotion",
    sidebar: false,
    icon: "key",
    title: "权限提升",
    ownHeader: true,
    section: "server",
    path: "/s/promotion",
    component: Promotion,
  });
  const parent = ctx.navigation.ensureGroup({
    key: "shared:more-plugins",
    title: "更多插件",
  });
  ctx.navigation.link({
    id: "promotion",
    page: "promotion",
    parent,
    icon: "key",
    order: 30,
  });
};
