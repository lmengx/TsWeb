// The page is global; every operation is checked against the chosen server
// and, for a joint job, against all of its members. Shared endpoints do not
// confer a right to run the other kind of job.
const task = ["workspace", "preview", "submit", "cancel", "restore", "resume"];
const reset = [...task, "upload", "preset"];
const moduleOf = (name, title, description, routes) => ({
  id: "automation." + name,
  permission: "automation." + name,
  scope: "server",
  roles: ["superadmin"],
  title,
  description,
  requires: routes.map(route => "automation." + route),
});
const modules = [
  moduleOf("reset", "开新档", "上传地图、保存开档方案、立即或预约换图。清理项另按业务权限检查。", reset),
  moduleOf("backup", "手动整服备份", "立即或预约停服备份，完成后原图重启。", task),
  moduleOf("r2", "配置 Cloudflare R2 存储", "可更换接收新备份的私有桶和密钥，调整自动上传范围。", ["workspace", "cloud"]),
  // Existing grants cover both kinds of job, never R2 or backup management.
  { ...moduleOf("manage", "开新档和手动整服备份（旧授权）", "同时授予开新档和手动备份。只保留一项时，先取消旧授权，再勾选所需权限。", reset),
    legacy: true, replacedBy: ["automation.reset", "automation.backup"] },
  { ...moduleOf("local", "本地备份管理", "", ["storage"]), superadminOnly: true, grantable: false },
];
const actions = [...reset, "storage", "cloud"].map(name => ({
  id: "automation." + name,
  module: "automation." + (name === "storage" ? "local" : name === "cloud" ? "r2" :
    ["upload", "preset"].includes(name) ? "reset" : "manage"),
  scope: "global",
  method: name === "workspace" ? "GET" : "POST",
  path: "/api/automation/" + name,
}));
export default {
  owner: "automation",
  version: 2,
  actions,
  modules,
  features: modules.filter(module => !module.superadminOnly).map(module => ({
    id: module.id.replace(".", ":"),
    scope: "global",
    module: module.id,
    requires: module.requires,
  })),
};
