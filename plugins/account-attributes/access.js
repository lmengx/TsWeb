const read = [
  ["list", "attributes"],
  ["servers", "servers"],
  ["meta", "meta"],
  ["export", "export"],
].map(([id, path]) => ({
  id: `account-attributes.${id}`,
  method: "GET",
  path: `/api/account-attributes/${path}`,
  module: "account-attributes.manage",
  scope: "global",
}));
const purge = [
  {
    id: "account-attributes.preview",
    method: "GET",
    path: "/api/account-attributes/purge/preview",
  },
  {
    id: "account-attributes.execute",
    method: "POST",
    path: "/api/account-attributes/purge/execute",
  },
].map((a) => ({ ...a, module: "account-attributes.manage", scope: "global" }));
export default {
  owner: "account-attributes",
  version: 2,
  modules: [
    {
      id: "account-attributes.manage",
      permission: "account-attributes.manage",
      title: "账号属性与小号清理",
      roles: ["superadmin", "admin", "subadmin"],
      // 授权仍按服保存，后端页按请求实时汇总有权访问的目标。
      scope: "server",
      requires: [...read, ...purge].map((a) => a.id),
    },
  ],
  actions: [...read, ...purge],
  features: [
    {
      id: "account-attributes:analysis",
      module: "account-attributes.manage",
      scope: "global",
      requires: read.map((a) => a.id),
    },
    {
      id: "account-attributes:cleanup",
      module: "account-attributes.manage",
      scope: "global",
      requires: [...read, ...purge].map((a) => a.id),
    },
  ],
};
