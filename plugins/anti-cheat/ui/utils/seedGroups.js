import { builtIn } from "../../item-plan-data.js";
import { sourceItems } from "../../projectile-weapon-rules.js";

// 仅用于展示。制作站与套装在默认方案中是单件规则，不修改其检测范围。
const itemFamilies = [
  builtIn.chlorophyteProducts,
  { name: "海龟套装", icon: 1316, ids: [1316, 1317, 1318] },
  builtIn.hardmodeOreGear,
  { name: "新三矿制作站", icon: 525, ids: [525, 1220, 524, 1221] },
];
const shotFamilies = [
  ["叶绿制品弹幕", builtIn.chlorophyteProducts],
  ["新三矿物品弹幕", builtIn.hardmodeOreGear],
].map(([name, group]) => ({
  name,
  ids: Object.keys(sourceItems).filter(id => group.ids.includes(sourceItems[id])).map(Number),
}));

export function seedGroups(workspace, catalog, projectile) {
  const byStage = new Map();
  for (const plan of workspace?.plans ?? []) {
    if (!plan.enabled) continue;
    for (const { stage, target, limit } of plan.rules) {
      if (typeof target !== "string" || (!projectile && limit !== 1)) continue;
      const group = workspace.groups?.[target] ?? catalog[target];
      if (!group?.ids?.length) continue;
      if (!byStage.has(stage)) byStage.set(stage, new Set());
      byStage.get(stage).add(group);
    }
  }
  // 游戏服只返回生效的 ID。同一时期、原因内每个 ID 最多归入一组，避免重叠组重复计数。
  return (stage, entries) => {
    const remaining = new Map(entries.map(row => [row.id, row]));
    const bundles = new Map();
    function collect(group, configured) {
      const members = group.ids.map(id => remaining.get(id)).filter(Boolean);
      if (members.length < (configured ? 1 : 2)) return;
      const first = members[0];
      bundles.set(first.id, {
        ...first,
        name: group.name,
        icon: group.icon ?? first.id,
        total: configured ? group.ids.length : members.length,
        members,
      });
      for (const row of members) remaining.delete(row.id);
    }
    for (const group of byStage.get(stage) ?? []) collect(group, true);
    for (const family of projectile ? shotFamilies : itemFamilies) collect(family, false);
    return entries.map(row => bundles.get(row.id) ?? remaining.get(row.id)).filter(Boolean);
  };
}
