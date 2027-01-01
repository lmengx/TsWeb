export const timeOptions = {
  "5m": "近 5 分钟", "15m": "近 15 分钟", "30m": "近 30 分钟", hour: "近 1 小时",
  "3h": "近 3 小时", "6h": "近 6 小时", day: "近 24 小时", today: "今天", week: "近 7 天", custom: "自定义",
};

// A reported point uses a small neighborhood. Four values specify an exact
// top-left rectangle, which must never be silently clipped or enlarged.
export function reportArea(text, width, height) {
  const input = text.trim().replace(/[，、]/g, ",").replace(/：/g, ":");
  const point = /^(?:x\s*[:=]?\s*)?(\d+)(?:\s*,\s*|\s+)(?:y\s*[:=]?\s*)?(\d+)$/i.exec(input);
  if (point) {
    const x = Number(point[1]), y = Number(point[2]);
    if (x >= width || y >= height) return null;
    const left = Math.max(0, x - 10), top = Math.max(0, y - 10);
    return { x: left, y: top, width: Math.min(width, x + 11) - left, height: Math.min(height, y + 11) - top };
  }
  const parts = input.split(/\s*,\s*|\s+/);
  if (parts.length !== 4 || !parts.every(s => /^\d+$/.test(s))) return null;
  const [x, y, w, h] = parts.map(Number);
  if (w < 1 || h < 1 || x + w > width || y + h > height) return null;
  return { x, y, width: w, height: h };
}

// Padding may stop at a world edge. Shrinking must leave at least one tile
// on both axes. Typed coordinates are validated separately by reportArea.
export function padArea(area, padding, width, height) {
  const x = Math.max(0, area.x - padding), y = Math.max(0, area.y - padding);
  const right = Math.min(width, area.x + area.width + padding);
  const bottom = Math.min(height, area.y + area.height + padding);
  if (right <= x || bottom <= y) return null;
  return { x, y, width: right - x, height: bottom - y };
}

export function investigationScope(filters, players) {
  const scope = [filters.time === "custom" ? [filters.from, filters.to].join(" 至 ").replaceAll("T", " ") : timeOptions[filters.time]];
  const names = filters.accounts.map(id => players.find(p => p.account === id)?.player || "账号 " + id);
  scope.push(names.length
    ? (filters.accountMode === "exclude" ? "排除 " : "") + (names.length > 2 ? names.length + " 位玩家" : names.join("、"))
    : filters.ignoreWorld ? "全部玩家" : "全部玩家及世界变动");
  if (filters.actions.length) scope.push((filters.actionMode === "exclude" ? "排除 " : "") + filters.actions.join("、"));
  if (filters.blocks.length) scope.push((filters.blockMode === "exclude" ? "排除 " : "") + filters.blocks.length + " 种方块或墙");
  return scope.join(" · ");
}
// Join neighboring 32-tile bins, capping the span so a vein of a common
// material cannot turn one result into a world-sized rollback selection.
export function landmarkAreas(locations, width, height) {
  const key = (x,y) => x + "," + y;
  const cells = new Map(locations.map(p=>[key(p.x>>5,p.y>>5),p]));
  const groups = [];
  for (const seed of locations) {
    if (!cells.delete(key(seed.x>>5,seed.y>>5))) continue;
    const area = { ...seed }, queue = [seed];
    for (const point of queue) {
      for(let i=-1;i<=1;i++) for(let j=-1;j<=1;j++) {
        const k=key((point.x>>5)+i,(point.y>>5)+j), p=cells.get(k);
        if (!p) continue;
        const x=Math.min(p.x,area.x), y=Math.min(p.y,area.y);
        const right=Math.max(p.right,area.right), bottom=Math.max(p.bottom,area.bottom);
        if (right-x>128 || bottom-y>96) continue;
        Object.assign(area,{x,y,right,bottom});
        area.current+=p.current;
        area.history+=p.history;
        cells.delete(k);
        queue.push(p);
      }
    }
    // Leave context around architectural features such as roofs and columns.
    const padding=Math.min(24,Math.max(10,Math.ceil(Math.max(area.right-area.x,area.bottom-area.y)/4)));
    const x=Math.max(0,area.x-padding), y=Math.max(0,area.y-padding);
    groups.push({
      ...area, bounds:{x,y,width:Math.min(width,area.right+padding)-x,height:Math.min(height,area.bottom+padding)-y},
    });
  }
  return groups.sort((a,b)=>b.history-a.history || b.current-a.current);
}
