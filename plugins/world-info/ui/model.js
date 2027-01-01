export const categories = [
  ["secret", "特殊种子", "修改世界规则，不会重新生成地形。", 4956],
  ["npc", "NPC 解锁", "管理城镇居民、宠物与史莱姆的解锁状态。", 267],
  ["boss", "其他进度", "管理四柱、节日敌怪和撒旦军队的完成标记。", 3457],
  [
    "environment",
    "时间与环境",
    "月亮样式修改后会切换到夜晚并将时间归零。",
    3064,
  ],
  ["basic", "世界与地形", "修改世界标识或地层分界前，请先核对存档。", 53],
];
export const bossKeys = {
  50: "downedSlimeKing",
  4: "downedBoss1",
  13: "downedBoss2",
  266: "downedBoss2",
  222: "downedQueenBee",
  668: "downedDeerclops",
  35: "downedBoss3",
  113: "hardMode",
  657: "downedQueenSlime",
  134: "downedMechBoss1",
  127: "downedMechBoss3",
  125: "downedMechBoss2",
  262: "downedPlantBoss",
  245: "downedGolemBoss",
  370: "downedFishron",
  636: "downedEmpressOfLight",
  439: "downedAncientCultist",
  398: "downedMoonlord",
};
export const eventKeys = {
  0: "downedGoblins",
  2: "downedPirates",
  3: "downedMartians",
  4: "eclipse",
  8: "downedChristmasIceQueen",
  9: "downedHalloweenKing",
};
const bossImages = {
  50: "King_Slime.png",
  4: "Eye_of_Cthulhu.png",
  13: "Eater_of_Worlds.webp",
  266: "Brain_of_Cthulhu.png",
  222: "QueenBee.png",
  668: "Deerclops.png",
  35: "Skeletron.png",
  113: "Wall_of_Flesh.png",
  657: "Queen_Slime.png",
  134: "The_Destroyer.png",
  127: "Skeletron_Prime.png",
  125: "The_Twins.png",
  262: "Plantera.png",
  245: "Golem.png",
  370: "Duke_Fishron.png",
  636: "Empress_of_Light.png",
  439: "Lunatic_Cultist.png",
  398: "Moon_Lord.png",
};
const eventImages = {
  0: "Goblin.webp",
  2: "Flying_Dutchman.png",
  3: "Martian_Saucer.png",
  4: "eclipse.webp",
  8: "Ice_Queen.png",
  9: "Pumpking.png",
};
export function imageOf(item, event = false) {
  const file = (event ? eventImages : bossImages)[
    event ? item.EventID : item.NPCID
  ];
  return file ? "/plugins/world-info/assets/boss/" + file : "";
}
export function changes(fields, draft, meta) {
  return Object.fromEntries(
    Object.entries(draft || {}).filter(
      ([k, v]) => meta?.[k] && !meta[k].readonly && v !== fields[k],
    ),
  );
}
export function reconcile(snapshot, previousDraft, results) {
  const draft = { ...snapshot.fields };
  for (const [key, result] of Object.entries(results))
    if (result !== "ok") draft[key] = previousDraft[key];
  return draft;
}
const overviewKeys = new Set([
  "name",
  "mode",
  "seed",
  "moonPhase",
  "moonPhaseName",
  "rainIntensity",
  "bloodMoon",
  "slimeRain",
  "sandstorm",
  ...Object.values(bossKeys),
  ...Object.values(eventKeys),
]);
export function parameterGroup(key, meta) {
  if (overviewKeys.has(key)) return null;
  if (["time", "weather", "moon"].includes(meta.group)) return "environment";
  if (meta.group === "terrain") return "basic";
  return meta.group;
}
export const descriptions = {
  drunkWorld: "醉酒世界",
  tenthAnniversaryWorld: "十周年庆典",
  getGoodWorld: "受苦世界",
  notTheBeesWorld: "蜂巢世界",
  dontStarveWorld: "饥荒联动",
  remixWorld: "颠倒世界",
  noTrapsWorld: "陷阱世界",
  zenithWorld: "天顶世界",
  skyblockWorld: "空岛世界",
  vampireSeed: "吸血鬼",
  infectedSeed: "感染世界",
  teamBasedSpawnsSeed: "团队生成点",
  dualDungeonsSeed: "双地牢",
  worldId: "世界文件的数字标识",
  uuid: "世界的唯一标识，修改前请核对关联数据",
};
export const hints = {
  drunkWorld: "05162020",
  tenthAnniversaryWorld: "05162021",
  getGoodWorld: "For the worthy",
  notTheBeesWorld: "Not the bees",
  dontStarveWorld: "The constant",
  remixWorld: "Don't dig up",
  noTrapsWorld: "No traps",
  zenithWorld: "Get fixed boi",
  worldSurface: "地表与地下分界",
  rockLayer: "地下与洞穴分界",
  windSpeed: "西风 −1 至东风 1",
  numClouds: "0 – 200",
  spawnMeteor: "开启后触发陨石坠落",
};
export function fieldLabel(key, meta) {
  return meta.group === "secret"
    ? descriptions[key] || meta.label
    : meta.label.split("（")[0];
}

// Mirror the bounds applied by WorldFields.cs so a saved value matches the draft.
const limits = {
  rainIntensity: [0, 1],
  windSpeed: [-1, 1],
  numClouds: [0, 200],
  worldSurface: [0, 2147483647],
  rockLayer: [0, 2147483647],
  sundialCooldown: [0, 2147483647],
  moondialCooldown: [0, 2147483647],
  worldId: [-2147483648, 2147483647],
};
export function fieldError(key, value, meta) {
  if (typeof value === "string" && value.length > 4096)
    return "长度不能超过 4096 个字符";
  if (!["number", "float", "select"].includes(meta.type)) return "";
  if (!Number.isFinite(value)) return "请输入数值";
  if (meta.type !== "float" && !Number.isInteger(value)) return "请输入整数";
  const bounds = limits[key];
  if (bounds && (value < bounds[0] || value > bounds[1])) {
    if (bounds[1] === 2147483647 && value < 0 && bounds[0] === 0)
      return "不能为负数";
    return "范围为 " + bounds[0] + " 至 " + bounds[1];
  }
  return "";
}
export function overviewLinks(snapshot, term) {
  if (!term) return [];
  const links = [];
  const match = (...values) => values.join(" ").toLowerCase().includes(term);
  for (const [key, m] of Object.entries(snapshot.meta)) {
    if (!overviewKeys.has(key) || key === "moonPhaseName") continue;
    if (Object.values(bossKeys).includes(key) && key !== "hardMode") continue;
    if (Object.values(eventKeys).includes(key) && key !== "eclipse") continue;
    const title = key === "hardMode" ? "困难模式" : fieldLabel(key, m);
    if (
      match(
        key,
        title,
        key === "name" ? "改名" : "",
        ...Object.values(m.options || {}),
      )
    )
      links.push({ key, title });
  }
  for (const item of snapshot.progress.Bosses) {
    const key = bossKeys[item.NPCID];
    if (snapshot.meta[key] && match("boss", key, item.Name))
      links.push({
        key,
        title: item.Name,
        npc: item.NPCID,
        art: imageOf(item),
      });
  }
  for (const item of snapshot.progress.Events) {
    const key = eventKeys[item.EventID];
    if (
      key !== "eclipse" &&
      snapshot.meta[key] &&
      match("事件", key, item.Name)
    )
      links.push({ key, title: item.Name, art: imageOf(item, true) });
  }
  return links;
}
