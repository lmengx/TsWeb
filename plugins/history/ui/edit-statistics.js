import { terrainChange, terrainAuxiliary } from "./terrain-review.js";
export const actorKey = (row) =>
  JSON.stringify([String(row.account || ""), row.player || "世界变化"]);
export const playerColors = [
  "#76baff",
  "#a69aff",
  "#5dd5b0",
  "#f2ba75",
  "#ef8fa7",
  "#7ed8e3",
];

/** Counts edit occurrences, not unique coordinates or renderer frame updates. */
export function editStatistics(rows, bucketCount = 16) {
  const players = new Map(),
    edits = [],
    unique = new Set();
  const counts = {
    placed: 0,
    removed: 0,
    replaced: 0,
    adjusted: 0,
    unknown: 0,
  };
  for (const row of rows) {
    const cells = (row.cells || []).filter(
      (c) => !terrainAuxiliary(c) && terrainChange(c) !== "unchanged",
    );
    if (!cells.length) continue;
    const key = actorKey(row);
    if (!players.has(key))
      players.set(key, {
        key,
        name: row.player || "世界变化",
        account: row.account,
        total: 0,
        records: 0,
      });
    const player = players.get(key);
    player.total += cells.length;
    player.records++;
    for (const cell of cells) {
      counts[terrainChange(cell)]++;
      unique.add(`${cell.x},${cell.y}`);
    }
    edits.push({
      key,
      time: Number(row.time),
      count: cells.length,
      id: row.id,
    });
  }
  const actors = [...players.values()].sort(
    (a, b) => b.total - a.total || a.key.localeCompare(b.key),
  );
  actors.forEach((p, i) => {
    p.color = playerColors[i % playerColors.length];
  });
  const times = edits.map((e) => e.time).filter(Number.isFinite);
  const start = times.length ? Math.min(...times) : 0,
    last = times.length ? Math.max(...times) : start;
  const step = Math.max(
    60000,
    Math.ceil((last - start + 1) / bucketCount / 60000) * 60000,
  );
  const from = Math.floor(start / step) * step;
  const length = Math.max(
    1,
    Math.min(bucketCount + 1, Math.floor((last - from) / step) + 1),
  );
  const buckets = Array.from({ length }, (_, i) => ({
    from: from + i * step,
    to: from + (i + 1) * step,
    total: 0,
    players: [],
  }));
  for (const bucket of buckets) {
    bucket.players = actors.map((p) => ({
      key: p.key,
      name: p.name,
      color: p.color,
      count: 0,
    }));
  }
  for (const edit of edits) {
    if (!Number.isFinite(edit.time)) continue;
    const bucket =
      buckets[
        Math.min(buckets.length - 1, Math.floor((edit.time - from) / step))
      ];
    bucket.total += edit.count;
    bucket.players.find((p) => p.key === edit.key).count += edit.count;
  }
  return {
    players: actors,
    buckets,
    counts,
    total: edits.reduce((n, e) => n + e.count, 0),
    records: edits.length,
    unique: unique.size,
    from: start,
    to: last,
  };
}
