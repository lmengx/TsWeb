import { decodeChunk, readChunk } from "./world-renderer.js";

// Same field order and flags as HistoryEngine.VisualState.
const visualKeys =
  "active type wall frameX frameY slope half paint wallPaint liquid liquidType red blue green yellow actuator inactive invisible wallInvisible bright wallBright".split(
    " ",
  );
export function visualState(f) {
  if (
    !f ||
    visualKeys.some((k) => f[k] == null || !Number.isInteger(Number(f[k])))
  )
    return null;
  const n = (key) => Number(f[key]);
  const shape = n("half") ? 1 : n("slope") ? n("slope") + 1 : 0;
  return [
    n("active") ? n("type") : -1,
    n("wall"),
    n("frameX"),
    n("frameY"),
    (n("red") * 2) | (n("blue") * 4) | (n("green") * 8) | (shape << 4),
    (n("actuator") * 2) | (n("inactive") * 4) | (n("yellow") * 32),
    (n("invisible") * 2) |
      (n("wallInvisible") * 4) |
      (n("bright") * 8) |
      (n("wallBright") * 16),
    n("paint"),
    n("wallPaint"),
    n("liquid"),
    n("liquid") ? n("liquidType") + 1 : 0,
  ];
}
const key = (c) => c.x + "," + c.y;
export function rollbackRows(plan, forces) {
  return plan.units.flatMap((unit) => {
    const observed = new Map((unit.observed || []).map((c) => [key(c), c]));
    const skipped = !!unit.conflictId && !forces[unit.conflictId];
    return (unit.changes || []).map((change) => {
      const { x, y } = change.before;
      const current = observed.get(key(change.before)) || change.before;
      // Planning.Apply only writes the inverse delta. Keep unrelated live fields.
      const fields = { ...current.fields };
      for (const field of change.fields || [])
        fields[field] = change.after.fields[field] ?? "0";
      const proposed = change.fields ? { x, y, fields } : change.after;
      return { x, y, current, proposed, target: skipped ? current : proposed, skipped, conflictId: unit.conflictId };
    });
  });
}

// Visual differences are separate from plan eligibility. A frame change on
// air has no sprite, and a skipped conflict has no projected write.
export function difference(before, after) {
  if (!before || !after) return "缺少贴图数据";
  if (before[0] !== after[0])
    return before[0] < 0 ? "恢复方块" : after[0] < 0 ? "移除方块" : "替换方块";
  if (before[1] !== after[1]) return "墙体变化";
  if (before[9] !== after[9] || before[10] !== after[10]) return "液体变化";
  if (before[7] !== after[7] || before[8] !== after[8]) return "涂色变化";
  if (before[4] !== after[4] || before[5] !== after[5] || before[6] !== after[6]) return "形状、线路或涂层";
  if (before[2] !== after[2] || before[3] !== after[3]) return before[0] < 0 ? "空格帧同步" : "贴图帧变化";
  return "外观相同";
}

function frame(cells, selection) {
  let left = selection?.x ?? Infinity, top = selection?.y ?? Infinity;
  let right = selection ? left + selection.width : -Infinity;
  let bottom = selection ? top + selection.height : -Infinity;
  for (const { x, y } of cells) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + 1);
    bottom = Math.max(bottom, y + 1);
  }
  const height = Math.max(12, bottom - top + 8, Math.ceil(((right - left + 10) * 9) / 16));
  const width = Math.ceil((height * 16) / 9);
  return {
    x: Math.floor((left + right - width) / 2),
    y: Math.floor((top + bottom - height) / 2),
    width, height,
  };
}

// Keep an overview for moderately sized selections. Distant edits still use
// local views so a few distant points never require loading the entire world.
export function regions(rows, selection) {
  if (!rows.length) return [];
  const overview = frame(rows, selection);
  // Search padding can make a compact building look like several distant
  // edits. Fit the changed tiles first if the selection itself is too large.
  if (selection && (overview.width > 144 || overview.height > 81)) {
    const footprint = frame(rows);
    if (footprint.width <= 144 && footprint.height <= 81)
      return [{ ...footprint, overview:true }];
  }
  const left = Math.min(...rows.map(c => c.x));
  const top = Math.min(...rows.map(c => c.y));
  const groups = new Map();
  for (const cell of rows) {
    const id = Math.floor((cell.x - left) / 64) + "," + Math.floor((cell.y - top) / 40);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(cell);
  }
  const pages = [...groups.values()].map(cells => ({
    ...frame(cells),
    anchor: { x: cells[0].x, y: cells[0].y },
    count: cells.filter(c => !c.conflictId).length,
  })).sort((a,b) => b.count - a.count);
  if (overview.width <= 144 && overview.height <= 81) {
    const whole = { ...overview, overview:true };
    if (pages.length === 1 && overview.width <= pages[0].width * 1.5) return [whole];
    pages.unshift(whole);
  }
  return pages;
}

export async function surroundings(map, view, signal) {
  const { snapshot, width, height } = map;
  const x0 = Math.max(0, view.x - 2),
    y0 = Math.max(0, view.y - 2);
  const x1 = Math.min(width, view.x + view.width + 2),
    y1 = Math.min(height, view.y + view.height + 2);
  const cells = [],
    tasks = [];
  async function load(cx, cy) {
    const encoded =
      snapshot.chunks?.[cx + "-" + cy] ??
      (await snapshot.loadChunk?.(cx, cy, signal));
    if (!encoded) throw Error("地图没有这个区块");
    signal.throwIfAborted();
    const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
    const stream = new Response(bytes).body.pipeThrough(
      new DecompressionStream("gzip"),
    );
    const chunk = decodeChunk(
      await new Response(stream).arrayBuffer(),
      Math.min(128, width - cx * 128),
      Math.min(128, height - cy * 128),
    );
    signal.throwIfAborted();
    for (let y = Math.max(y0, cy * 128); y < Math.min(y1, (cy + 1) * 128); y++)
      for (
        let x = Math.max(x0, cx * 128);
        x < Math.min(x1, (cx + 1) * 128);
        x++
      ) {
        const t = readChunk(chunk, x & 127, y & 127);
        const state = [
          t.id,
          t.wall,
          t.fx,
          t.fy,
          t.b,
          t.c,
          t.d,
          t.paint,
          t.wp,
          t.liquid,
          t.lt,
        ];
        cells.push({ x, y, before: state, after: state });
      }
  }
  for (let cy = y0 >> 7; cy * 128 < y1; cy++)
    for (let cx = x0 >> 7; cx * 128 < x1; cx++) tasks.push(load(cx, cy));
  const results = await Promise.allSettled(tasks);
  signal.throwIfAborted();
  return { cells, incomplete: results.some((t) => t.status === "rejected") };
}
