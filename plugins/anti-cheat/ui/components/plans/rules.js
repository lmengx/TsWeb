import { computed, ref, inject } from "vue";
import { banDurationLabel, validBanDuration } from "../../utils/banDuration.js";
import { broadcastCommand } from "../../utils/itemPlanDefaults.js";
import { builtIn as itemGroups, stages } from "../../../item-plan-data.js";
export { stages };
export { stageHints } from "../../../item-plan-data.js";
export const fixedProgressOrder = ["始终生效", ...stages.map(([name]) => name)];
export const getProgressImageUrl = (name) =>
  Object.hasOwn(badge, name) ? sprite(badge[name]) : null;
export const planGroupsKey = Symbol("planGroups");
// 每个工作区标签独立持有目录，物品与弹幕 ID 不能跨页复用。
export function createCatalog(
  data = { list: [], dict: {} },
  embedded,
  profile = null,
) {
  const projectile = !!profile;
  const noun = projectile ? "弹幕" : "物品";
  const builtIn = profile?.builtIn ?? itemGroups;
  const items = data.list.filter((i) => i.id > 0);
  const dict = data.dict;
  function sprite(id) {
    if (embedded) return embedded[id] || embedded.fallback || embedded[2336];
    const base = "/plugins/data-items/client/img/";
    if (projectile) {
      const suffix = "?v=" + encodeURIComponent(profile.version || "");
      if (typeof id === "number")
        return (
          "/plugins/data-projectiles/client/img/proj/proj_" +
          id +
          ".png" +
          suffix
        );
      const match = /^(?:stage|source)-(\d+)$/.exec(id);
      if (match) return base + "img/Item_" + match[1] + ".png" + suffix;
    }
    if (typeof id === "number") return base + "img/Item_" + id + ".png";
    if (!stages.some(([, image]) => image === id))
      return base + "img/Item_2336.png";
    return (
      base +
      "Boss/" +
      id +
      (["Eater_of_Worlds", "Goblin"].includes(id) ? ".webp" : ".png")
    );
  }
  const matches = (id, q) => {
    if (!q) return true;
    if (/^#?\d+$/.test(q)) return id === Number(q.replace("#", ""));
    const i = dict[id];
    return [i?.chinese, i?.internal, i?.english, i?.search].some((f) =>
      f?.toLowerCase().includes(q),
    );
  };
  const coverName = (id) =>
    typeof id === "number"
      ? (dict[id]?.chinese || "#" + id) + " #" + id
      : stages.find(([, image]) => image === id)?.[0] || id;
  const stageIcon = (stage) => {
    const id = badge[stage];
    return sprite(projectile && typeof id === "number" ? "stage-" + id : id);
  };
  const rule = (target, limit = 1, stage = "", action = "记录") =>
    readRule({ target, ...(projectile ? {} : { limit }), stage, action });

  return {
    projectile,
    noun,
    profile,
    builtIn,
    items,
    dict,
    sprite,
    matches,
    stageIcon,
    coverName,
    rule,
  };
}
export function createPlanGroups(initial = {}, source = createCatalog()) {
  const { builtIn, dict, sprite } = source;
  const groupEdits = ref(initial);
  const groups = computed(() => ({ ...builtIn, ...groupEdits.value }));
  const names = (id) => groups.value[id]?.name || dict[id]?.chinese || "#" + id;
  const members = (id) => groups.value[id]?.ids || [id];
  const icon = (id) => sprite(groups.value[id]?.icon || id);
  return { ...source, groupEdits, groups, names, members, icon };
}
export const defaultGroups = createPlanGroups();
export const { groupEdits, groups, names, members, icon, sprite } =
  defaultGroups;
export const usePlanCatalog = () => inject(planGroupsKey, defaultGroups);
export const badge = Object.fromEntries(
  stages.map(([stage, image]) => [stage, image]),
);
export const period = (stage) => (stage ? stage + "前" : "全时期");
export const actions = ["记录", "踢出", "封禁", "触发命令"];
export const templates = [
  { desc: "广播提醒", label: broadcastCommand },
  { desc: "广播物品图标", label: '/bc "{playername}违规使用{itemtag}"' },
  { desc: "踢出玩家", label: '/kick "{playername}" "违规使用{itemname}"' },
  { desc: "清除物品", label: '/remove "{playername}" {itemid}' },
];
// Previous preview snapshots stored the display label alone.
export function readRule(row) {
  const data = { duration: 1440, command: "", ...row };
  if (row.action === "广播命令")
    Object.assign(data, { action: "触发命令", command: broadcastCommand });
  else if (["永久封禁", "封禁 1 天"].includes(row.action))
    Object.assign(data, {
      action: "封禁",
      duration: row.action === "永久封禁" ? 0 : 1440,
    });
  return data;
}
export function actionText(row) {
  if (row.action !== "封禁") return row.action;
  if (!validBanDuration(row.duration)) return "封禁";
  return row.duration === 0
    ? "永久封禁"
    : "封禁 " + banDurationLabel(row.duration);
}
export function actionError(row) {
  if (row.action === "触发命令") {
    const cmd = row.command.trim();
    if (!cmd || cmd === "/") return "请输入触发命令";
    if (/^(ban|kick|log|command)$/i.test(cmd))
      return "请选择对应的处理方式，或填写完整命令";
    if (/[\r\n]/.test(cmd)) return "每条规则只填写一条命令";
  }
  if (row.action === "封禁" && !validBanDuration(row.duration))
    return "请填写有效的封禁时长";
  return "";
}
export function methodFields(row) {
  return {
    action: row.action,
    command: row.action === "触发命令" ? row.command.trim() : "",
    duration: row.action === "封禁" ? row.duration : 1440,
  };
}
