export function snapshot(name = "晨光之境") {
  const fields = {
    name,
    mode: 2,
    seed: "05162020",
    worldId: 158426,
    uuid: "1a9be174-694e-4a80-95bb-a86e21887a76",
    downedSlimeKing: true,
    downedBoss2: false,
    hardMode: false,
    eclipse: false,
    downedTowerSolar: false,
    moonPhase: 0,
    rainIntensity: 0.3,
    isStorming: false,
  };
  const meta = {};
  for (const [key, label, group, type, extra] of [
    ["name", "世界名称", "basic", "text"],
    [
      "mode",
      "难度模式",
      "basic",
      "select",
      { options: { 1: "经典", 2: "专家", 3: "大师", 4: "旅行" } },
    ],
    ["seed", "世界种子", "basic", "text"],
    ["worldId", "世界 ID", "basic", "number"],
    ["uuid", "世界 UUID", "basic", "text"],
    ["downedSlimeKing", "史莱姆王", "boss", "bool"],
    ["downedBoss2", "世界吞噬怪 / 克苏鲁之脑", "boss", "bool"],
    ["hardMode", "血肉墙（困难模式）", "boss", "bool", { danger: true }],
    ["eclipse", "日食", "weather", "bool", { danger: true }],
    ["downedTowerSolar", "日耀柱", "boss", "bool"],
    [
      "moonPhase",
      "月相",
      "moon",
      "select",
      { options: { 0: "满月", 1: "亏凸月" } },
    ],
    ["rainIntensity", "雨量强度", "weather", "float"],
    ["isStorming", "雷暴中（派生）", "weather", "bool", { readonly: true }],
  ])
    meta[key] = {
      group,
      label,
      type,
      readonly: false,
      danger: false,
      ...extra,
    };
  return {
    worldToken: name + ":1",
    fields,
    meta,
    groups: [],
    progress: {
      TotalBossCount: 18,
      DownedBossCount: 1,
      Bosses: [
        { Name: "史莱姆王", NPCID: 50, KillCount: 7, Downed: true },
        { Name: "世界吞噬者", NPCID: 13, KillCount: 0, Downed: false },
        { Name: "克苏鲁之脑", NPCID: 266, KillCount: 3, Downed: false },
        { Name: "血肉墙", NPCID: 113, KillCount: 0, Downed: false },
      ],
      Events: [{ Name: "日食", EventID: 4, Downed: true, IsCompleted: true }],
    },
  };
}
