export const blockKey = (b) =>
  b.tile >= 0 ? `tile:${b.tile}:${b.style || 0}` : `wall:${b.wall}`;
export function describeBlock(catalog, dictionary, tile, style = 0, wall = 0) {
  if (!(tile >= 0) && !(wall > 0))
    return { key: "empty", name: "空格", empty: true };
  const row =
    tile >= 0
      ? catalog.find((r) => r.tile === tile && r.style === style)
      : catalog.find((r) => r.wall === wall && r.tile < 0);
  const detail = tile >= 0 ? `方块 ${tile} · 样式 ${style}` : `墙 ${wall}`;
  return {
    key: tile >= 0 ? `tile:${tile}:${style}` : `wall:${wall}`,
    item: row?.item,
    name: row
      ? dictionary[row.item]?.chinese || row.name || `物品 ${row.item}`
      : detail,
    detail: `${detail}${row ? ` · 物品 ${row.item}` : " · 未找到物品映射"}`,
  };
}
export function unionBounds(rows) {
  const boxes = rows.map((r) => r.bounds);
  const x = Math.min(...boxes.map((b) => b.x)),
    y = Math.min(...boxes.map((b) => b.y));
  return {
    x,
    y,
    width: Math.max(...boxes.map((b) => b.x + b.width)) - x,
    height: Math.max(...boxes.map((b) => b.y + b.height)) - y,
  };
}
export const intersects = (a, b) =>
  a.x < b.x + b.width &&
  b.x < a.x + a.width &&
  a.y < b.y + b.height &&
  b.y < a.y + a.height;
export function activityGroups(rows) {
  const groups = new Map();
  for (const row of rows) {
    const rx = Math.floor(row.bounds.x / 128),
      ry = Math.floor(row.bounds.y / 128);
    const key = `${row.account}:${rx}:${ry}:${Math.floor(row.time / 1800000)}`;
    if (!groups.has(key))
      groups.set(key, {
        key,
        player: row.player,
        time: row.time,
        area: `区域 ${rx * 128}, ${ry * 128}`,
        rows: [],
      });
    groups.get(key).rows.push(row);
  }
  return [...groups.values()].map((g) => ({
    ...g,
    bounds: unionBounds(g.rows),
  }));
}
