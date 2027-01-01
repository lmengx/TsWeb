const actions = ["GET", "POST"].map((method, i) => ({
  id: i ? "reward-chest.change" : "reward-chest.list",
  module: "reward-chest.manage",
  method,
  path: "/api/reward-chest",
  scope: "server",
}));
const requires = actions.map((action) => action.id);
export default {
  owner: "reward-chest",
  version: 2,
  modules: [
    {
      id: "reward-chest.manage",
      permission: "reward-chest.manage",
      title: "奖励箱管理",
      scope: "server",
      roles: ["superadmin", "admin"],
      requires,
    },
  ],
  actions,
  features: [
    { id: "reward-chest:manage", module: "reward-chest.manage", requires },
  ],
};
