import RewardChest from "./RewardChest.vue";
export default (ctx) => {
  ctx.page({
    id: "reward-chest",
    feature: "reward-chest:manage",
    title: "奖励箱",
    path: "/s/reward-chest",
    section: "server",
    icon: "box",
    ownHeader: true,
    sidebar: false,
    component: RewardChest,
  });
  const parent = ctx.navigation.ensureGroup({
    key: "shared:more-plugins",
    title: "更多插件",
  });
  ctx.navigation.link({
    id: "reward-chest",
    page: "reward-chest",
    parent,
    icon: "box",
    order: 35,
  });
};
