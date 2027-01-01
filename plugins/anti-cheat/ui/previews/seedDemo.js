
// 仅供独立预览，模拟尚未击败 Boss 的腐化世界。正式页面只读取游戏服快照。
export function previewReport({ plans, settings, groups }, {builtIn,projectile}) {
  const query = new URLSearchParams(location.search);
  const seeds = new Set(query.get("demoSeed")?.split(","));
  const names = {
    remix: "颠倒世界",
    anniversary: "十周年",
    bees: "蜜蜂世界",
    portal: "宝箱传送枪",
    rainbow: "彩虹世界",
  };
  const traits = Object.keys(names)
    .filter((s) => seeds.has(s))
    .map((s) => names[s]);
  const rows = [];
  const enabled = !!settings.enabled;
  if (!traits.length || !enabled) return { demo: true, traits, enabled, rows };
  function add(stage, items, shots, reason, target = 0) {
    for (const id of projectile ? shots : items) {
      if (
        plans.some(
          (plan) =>
            plan.enabled &&
            plan.rules.some(
              (rule) =>
                rule.stage === stage &&
                (projectile || rule.limit === 1) &&
                (
                  (groups?.[rule.target] ?? builtIn[rule.target])?.ids ?? [
                    rule.target,
                  ]
                ).includes(id),
            ),
        )
      )
        rows.push({ stage, id, reason, target });
    }
  }
  if (seeds.has("remix")) {
    add(
      "猪龙鱼公爵",
      [2623],
      [410],
      "地牢与猪鲨掉落互换",
      projectile ? 22 : 157,
    );
    add("骷髅王", [157], [22], "地牢与猪鲨掉落互换", projectile ? 410 : 2623);
  }
  if (seeds.has("portal"))
    add("月亮领主", [3384], [600, 601, 602], "宝箱可提前开出传送枪");
  if (seeds.has("rainbow"))
    add("月亮领主", [4469], [], "彩虹世界宝箱可开出矿车");
  if (seeds.has("anniversary")) {
    if (seeds.has("bees")) {
      add("蜂后", [1130], [183], "摇树可获得蜜蜂手榴弹");
      add(
        "蜂后",
        [2431, 2361, 2362, 2363, 2364, 5294],
        [373, 374, 999],
        "蜜蜂手榴弹可拆解为蜂蜡",
      );
      if (!seeds.has("remix")) add("蜂后", [1158], [], "开局巫医夜间出售");
    }
    add("血肉墙", [779], [145, 147], "蒸汽朋克人开局出售装备");
  }
  return { demo: true, traits, enabled, rows };
}
