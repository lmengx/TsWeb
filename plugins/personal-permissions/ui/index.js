import PersonalPermissions from "./PersonalPermissions.vue";
export default (ctx) => {
  ctx.page({
    id: "personal-permissions",
    feature: "personal-permissions:manage",
    title: "个人权限",
    path: "/s/personal-permissions",
    section: "server",
    sidebar: false,
    component: PersonalPermissions,
  });
  const parent = ctx.navigation.ensureGroup({
    key: "shared:more-plugins",
    title: "更多插件",
  });
  ctx.navigation.link({
    id: "personal-permissions",
    page: "personal-permissions",
    parent,
    icon: "shield",
    order: 30,
  });
};
