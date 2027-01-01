export const people = ["小满", "星河", "晚风", "北岛", "橘子汽水"];
export const blocks = [
  { name: "土块", tile: 0, item: 2 },
  { name: "石块", tile: 1, item: 3 },
  { name: "木材", tile: 30, item: 9 },
  { name: "玻璃", tile: 54, item: 170 },
  { name: "木平台", tile: 19, item: 94 },
  { name: "木箱", tile: 21, item: 48 },
];
export const actions = ["放置", "拆除", "替换", "涂色"];
export const areas = [
  { name: "出生点建筑群", x: 4180, y: 480 },
  { name: "西侧矿道", x: 2370, y: 1120 },
  { name: "丛林边缘", x: 6430, y: 740 },
];
export const now = new Date(2026, 9, 18, 15, 28).getTime();
export const edits = Array.from({ length: 96 }, (_, i) => {
  const block = blocks[(i * 7 + Math.floor(i / 7)) % blocks.length];
  const area = areas[Math.floor(i / 8) % 3];
  const action = actions[(i * 3 + Math.floor(i / 6)) % 4];
  return {
    id: 2096 - i,
    player: people[Math.floor(i / 4) % people.length],
    block: block.name,
    tile: block.tile,
    item: block.item,
    action,
    time: now - i * 4 * 60000 - Math.floor(i / 32) * 86400000,
    area: area.name,
    x: area.x + (i % 8) * 17 - 45,
    y: area.y + (i % 5) * 9 - 18,
    cells: i % 11 === 0 ? 6 : 1 + (i % 4),
    conflict: i % 9 === 0,
    laterPlayer: people[(Math.floor(i / 4) + 2) % people.length],
    before:
      action === "放置"
        ? "空格"
        : action === "替换"
          ? block.name === "石块"
            ? "土块"
            : "石块"
          : action === "涂色"
            ? block.name + "（原色）"
            : block.name,
    after:
      action === "拆除"
        ? "空格"
        : action === "涂色"
          ? block.name + "（蓝漆）"
          : block.name,
  };
});
export const newFilters = () => ({
  q: "",
  time: "today",
  from: "2026-10-18T09:00",
  to: "2026-10-18T15:30",
  players: [],
  blocks: [],
  actions: [],
  modes: { players: "include", blocks: "include", actions: "include" },
});
export function filterRows(rows, f, omit = "") {
  return rows.filter((r) => {
    const age = now - r.time;
    if (
      (f.time === "hour" && age > 3600000) ||
      (f.time === "today" && new Date(r.time).getDate() !== 18) ||
      (f.time === "week" && age > 7 * 86400000)
    )
      return false;
    if (
      f.time === "custom" &&
      (r.time < new Date(f.from).getTime() || r.time > new Date(f.to).getTime())
    )
      return false;
    for (const [key, value] of [
      ["players", r.player],
      ["blocks", r.block],
      ["actions", r.action],
    ]) {
      if (key === omit || !f[key].length) continue;
      const matched = f[key].includes(value);
      if (f.modes[key] === "exclude" ? matched : !matched) return false;
    }
    return f.q
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .every((term) => {
        const token = term.match(/^(tile|item|x|y):(\d+)$/);
        if (token) return r[token[1]] === Number(token[2]);
        return `${r.player} ${r.block} ${r.action} ${r.area} ${r.tile} ${r.item} ${r.x},${r.y}`
          .toLowerCase()
          .includes(term);
      });
  });
}
export const clock = (time) =>
  new Date(time).toLocaleTimeString("zh-CN", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
  });
export const day = (time) =>
  new Date(time).toLocaleDateString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
  });
