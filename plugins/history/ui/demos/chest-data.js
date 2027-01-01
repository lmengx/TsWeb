export const items = {
  dirt: { id: 2, name: "土块" },
  stone: { id: 3, name: "石块" },
  wood: { id: 9, name: "木材" },
  torch: { id: 8, name: "火把" },
  iron: { id: 22, name: "铁锭" },
  gold: { id: 19, name: "金锭" },
  potion: { id: 28, name: "弱效治疗药水" },
  glass: { id: 170, name: "玻璃" },
  chest: { id: 48, name: "木箱" },
};
const state = (key, count) =>
  count ? { ...items[key], count } : { id: 0, name: "空槽", count: 0 };
function change(
  slot,
  key,
  before,
  after,
  conflict = false,
  replacement = null,
) {
  const first = state(key, before),
    last = state(replacement || key, after);
  const history = [
    {
      id: 3101 + slot,
      time: "09:16:23",
      action: before > after ? "取出物品" : "存入物品",
      before: first,
      after: state(key, Math.max(1, Math.floor((before + after) / 2))),
    },
    {
      id: 3201 + slot,
      time: "14:32:08",
      action: replacement
        ? "替换物品"
        : before > after
          ? "取出物品"
          : "存入物品",
      before: state(key, Math.max(1, Math.floor((before + after) / 2))),
      after: last,
    },
  ];
  if (conflict)
    history.push({
      id: 3301 + slot,
      time: "17:08:41",
      action: "取出物品",
      before: last,
      after: state(replacement || key, Math.max(1, after - 5)),
      other: "星河",
    });
  return { slot, before: first, after: last, conflict, history, edits: 2 };
}
export const groups = Array.from({ length: 9 }, (_, i) => ({
  id: `day-${i}`,
  player: ["小满", "星河", "晚风"][Math.floor(i / 3)],
  day: i < 6 ? "2026-10-19" : "2026-10-18",
  name: ["出生点 · 建筑材料", "矿场 · 金属储备", "基地 · 探索补给"][i % 3],
  x: [4180, 2370, 6430][i % 3],
  y: [480, 1120, 740][i % 3],
  capacity: i === 2 ? 80 : 40,
  start: ["09:16", "10:25", "11:03"][i % 3],
  end: ["16:42", "15:17", "18:06"][i % 3],
  edits: 18 + i * 3,
  slots: [
    change(0, "dirt", 240 + i * 20, 120),
    change(1, "stone", 0, 360),
    change(2, "wood", 180, 60),
    change(5, "torch", 32, 64),
    change(9, "glass", 0, 80),
    change(11, "iron", 60, 36, i % 3 === 0),
    change(14, "gold", 24, 12),
    change(20, "potion", 10, 25),
    change(26, "wood", 40, 12, false, "stone"),
    change(31, "glass", 90, 0),
    change(35, "torch", 0, 30),
    change(39, "iron", 18, 32),
    ...(i === 2
      ? [change(45, "torch", 10, 20), change(79, "glass", 0, 120)]
      : []),
  ],
})).map((g, i) => ({
  ...g,
  slots: g.slots
    .filter(
      (s) =>
        i % 3 === 0 ||
        (i % 3 === 1
          ? [1, 5, 11, 14, 39].includes(s.slot)
          : [2, 5, 9, 20, 26, 31, 35, 45, 79].includes(s.slot)),
    )
    .map((s) => ({
      ...s,
      history: s.history.map((r) =>
        r.other ? { ...r, other: g.player === "星河" ? "晚风" : "星河" } : r,
      ),
    })),
}));
export const modes = [
  {
    id: "a",
    name: "左列表 · 右箱子",
    hint: "连续查日志，点击即在右侧查看箱子",
    description:
      "日记录固定在左边，右边完整呈现箱子和槽位明细。适合反复切换玩家、箱子，逐组审阅。",
    fit: "推荐 · 日常审阅",
  },
  {
    id: "b",
    name: "上列表 · 双箱对比",
    hint: "修改前和修改后，两个箱子并排对照",
    description:
      "上方用表格扫读记录，下方把首次修改前、最后修改后分为两个同位置箱子。适合检查物品替换和批量变化。",
    fit: "适合 · 前后核对",
  },
  {
    id: "c",
    name: "箱子主视图 · 右侧明细",
    hint: "格子占据中心，逐槽时间线固定在右边",
    description:
      "顶部卡片切换日记录，中心查看箱子，右侧持续显示所选槽位的操作时间线。适合深入追查某只箱子。",
    fit: "适合 · 逐槽调查",
  },
];
