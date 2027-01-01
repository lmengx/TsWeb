import { isFragileTile } from "./fragile-tiles.js";
const coordinate = (c) => `${c.x},${c.y}`;
const state = (cell, side) => cell[`${side}State`] ?? null;

/** Background ticks are explicitly attributed by EditCapture to source=world.
 * Guest/session identities are still player activity, even without an account. */
export function worldEdit(row) {
  return (
    row.source === "world" ||
    (!row.source &&
      !row.account &&
      ["世界变化", "世界自身变动"].includes(row.player))
  );
}

/** A visual group never crosses an actor or a 128-tile chunk boundary. */
export function terrainGroups(rows, chunkSize = 128) {
  const groups = new Map();
  for (const row of [...rows].sort((a, b) => a.id - b.id)) {
    if (row.domain === "chest") continue;
    const actor =
      Number(row.account) > 0
        ? ["account", row.account]
        : ["source", row.player || "", row.source || ""];
    for (const cell of row.cells || []) {
      const cx = Math.floor(cell.x / chunkSize),
        cy = Math.floor(cell.y / chunkSize);
      const key = JSON.stringify([row.world || "", actor, cx, cy]);
      if (!groups.has(key))
        groups.set(key, {
          key,
          player: row.player,
          account: row.account,
          cx,
          cy,
          bounds: {
            x: cx * chunkSize,
            y: cy * chunkSize,
            width: chunkSize,
            height: chunkSize,
          },
          rows: [],
          cells: new Map(),
          first: row.time,
          last: row.time,
        });
      const group = groups.get(key);
      if (!group.rows.some((r) => r.id === row.id)) group.rows.push(row);
      group.first = Math.min(group.first, row.time);
      group.last = Math.max(group.last, row.time);
      const k = coordinate(cell),
        previous = group.cells.get(k),
        before = state(cell, "before"),
        after = state(cell, "after");
      if (!previous)
        group.cells.set(k, {
          x: cell.x,
          y: cell.y,
          before,
          after,
          interrupted: false,
          eventIds: [row.id],
        });
      else {
        previous.interrupted ||=
          before === null ||
          previous.after === null ||
          JSON.stringify(previous.after) !== JSON.stringify(before);
        previous.after = after;
        previous.eventIds.push(row.id);
      }
    }
  }
  return [...groups.values()]
    .map((g) => ({
      ...g,
      cells: [...g.cells.values()],
      incomplete: [...g.cells.values()].some(
        (c) => c.before === null || c.after === null,
      ),
      interrupted: [...g.cells.values()].some((c) => c.interrupted),
    }))
    .sort((a, b) => b.last - a.last || a.cy - b.cy || a.cx - b.cx);
}

/** Chest footprints are 2x2; several log groups may refer to one location. */
export function chestsInBounds(rows, bounds) {
  return rows.filter(
    (r) =>
      r.x < bounds.x + bounds.width &&
      r.x + 2 > bounds.x &&
      r.y < bounds.y + bounds.height &&
      r.y + 2 > bounds.y,
  );
}

const visual = (c, side) => {
  const value = c[`${side}State`] ?? c[side];
  return Array.isArray(value)
    ? value
    : typeof value === "number"
      ? [value]
      : null;
};
export const changeLabels = {
  placed: "放置",
  removed: "破坏",
  replaced: "替换",
  adjusted: "调整",
  unchanged: "无净变化",
  unknown: "状态缺失",
};
export const changeColors = {
  placed: "#4ee0a0",
  removed: "#ff707d",
  replaced: "#ffc45c",
  adjusted: "#8eafff",
  unchanged: "#8292a6",
  unknown: "#b5a1bc",
};
/** Air is -1; tile zero is a solid dirt tile, never air. */
export function terrainChange(cell) {
  const before = visual(cell, "before"),
    after = visual(cell, "after");
  if (
    !before ||
    !after ||
    !Number.isInteger(before[0]) ||
    !Number.isInteger(after[0])
  )
    return "unknown";
  if (before[0] >= 0 && after[0] === -1) return "removed";
  if (before[0] === -1 && after[0] >= 0) return "placed";
  if (before[0] !== after[0]) return "replaced";
  return JSON.stringify(before) === JSON.stringify(after)
    ? "unchanged"
    : "adjusted";
}
export function terrainSummary(cells) {
  const counts = {};
  for (const cell of cells) {
    const kind = terrainChange(cell);
    counts[kind] = (counts[kind] || 0) + 1;
  }
  return Object.keys(changeLabels)
    .filter((kind) => counts[kind])
    .map((kind) => ({
      kind,
      label: changeLabels[kind],
      count: counts[kind],
      color: changeColors[kind],
    }));
}

/** Neighbor framing is renderer bookkeeping, not another player edit. */
export function terrainAuxiliary(cell) {
  const before = visual(cell, "before"),
    after = visual(cell, "after");
  return (
    Array.isArray(before) &&
    before.length === 11 &&
    Array.isArray(after) &&
    after.length === 11 &&
    (before[2] !== after[2] || before[3] !== after[3]) &&
    before.every((value, i) => i === 2 || i === 3 || value === after[i])
  );
}

/** A readable activity headline; raw frame changes remain in the evidence. */
export function terrainActivity(group) {
  const primary = group.cells.filter(
    (c) => !terrainAuxiliary(c) && terrainChange(c) !== "unchanged",
  );
  const summary = terrainSummary(primary);
  const auxiliaryOnly = group.records.every((r) =>
    r.cells.every(
      (c) => terrainAuxiliary(c) || terrainChange(c) === "unchanged",
    ),
  );
  return {
    summary,
    cellCount: new Set(
      group.records.flatMap((r) =>
        r.cells
          .filter(
            (c) => !terrainAuxiliary(c) && terrainChange(c) !== "unchanged",
          )
          .map((c) => `${c.x},${c.y}`),
      ),
    ).size,
    kinds: [
      ...new Set(
        group.records.flatMap((r) =>
          r.cells.filter((c) => !terrainAuxiliary(c)).map(terrainChange),
        ),
      ),
    ],
    auxiliaryOnly,
    color:
      summary.length > 1
        ? "#d7e3f0"
        : summary[0]?.color || changeColors.unchanged,
    title: summary.length
      ? summary.length > 1
        ? `混合编辑 ${summary.reduce((n, s) => n + s.count, 0)} 格`
        : `${summary[0].label} ${summary[0].count} 格`
      : auxiliaryOnly
        ? "贴图同步"
        : "操作后恢复原状",
    auxiliaryCount: group.cells.filter(terrainAuxiliary).length,
  };
}
export const terrainAction = (cells) =>
  terrainSummary(cells)
    .filter((s) => s.kind !== "unchanged")
    .map((s) => `${s.label} ${s.count} 格`)
    .join(" · ") || "无净变化";
const tightBounds = (cells) => {
  const xs = cells.map((c) => c.x),
    ys = cells.map((c) => c.y),
    x = Math.min(...xs),
    y = Math.min(...ys);
  return {
    x,
    y,
    width: Math.max(...xs) - x + 1,
    height: Math.max(...ys) - y + 1,
  };
};

/** Hide only changes exclusively involving known cuttable tiles and air.
 * A replacement with a solid block or a simultaneous wall/wire edit survives. */
export function terrainFragile(cell) {
  const before = visual(cell, "before"),
    after = visual(cell, "after");
  if (
    !before ||
    !after ||
    !Number.isInteger(before[0]) ||
    !Number.isInteger(after[0])
  )
    return false;
  const types = [before[0], after[0]].filter((id) => id >= 0);
  if (!types.length || !types.every(isFragileTile)) return false;
  if (before[0] < -1 || after[0] < -1) return false;
  // Unknown extra fields are not assumed to match.
  for (const i of [1, 4, 5, 6, 7, 8, 9, 10])
    if (before[i] !== after[i]) return false;
  return true;
}

/** Project an existing session without regrouping or changing its identity. */
export function filterTerrainGroup(group, include, includeRecord = () => true) {
  const records = group.records.filter(includeRecord).flatMap((record) => {
    const cells = record.cells.filter(include);
    return cells.length
      ? [
          {
            ...record,
            cells,
            bounds: tightBounds(cells),
            count: cells.length,
            action: terrainAction(cells),
          },
        ]
      : [];
  });
  if (!records.length) return null;
  const merged = terrainGroups(records)[0];
  return {
    ...group,
    ...merged,
    key: group.key,
    chunkBounds: group.chunkBounds,
    records,
    bounds: tightBounds(merged.cells),
    summary: terrainSummary(merged.cells),
  };
}

/** Local work sessions: same actor/chunk, <=2 min gap, <=10 min span,
 * and <=16 tiles between consecutive event footprints. Never combine days. */
export function terrainRecordGroups(rows) {
  const sessions = terrainGroups(rows).flatMap((group) => {
    const result = [];
    for (const row of [...group.rows].sort(
      (a, b) => a.time - b.time || a.id - b.id,
    )) {
      const cells = (row.cells || []).filter(
        (c) =>
          Math.floor(c.x / 128) === group.cx &&
          Math.floor(c.y / 128) === group.cy,
      );
      const bounds = tightBounds(cells),
        previous = result.at(-1);
      const distance = previous
        ? Math.max(
            0,
            bounds.x - previous.tail.x - previous.tail.width + 1,
            previous.tail.x - bounds.x - bounds.width + 1,
            bounds.y - previous.tail.y - previous.tail.height + 1,
            previous.tail.y - bounds.y - bounds.height + 1,
          )
        : Infinity;
      if (
        !previous ||
        row.time - previous.last > 120000 ||
        row.time - previous.first > 600000 ||
        distance > 16
      )
        result.push({
          rows: [{ ...row, cells }],
          first: row.time,
          last: row.time,
          tail: bounds,
        });
      else {
        previous.rows.push({ ...row, cells });
        previous.last = row.time;
        previous.tail = bounds;
      }
    }
    return result.map((session) => {
      const merged = terrainGroups(session.rows)[0];
      return {
        ...merged,
        key: `${group.key}:session:${session.rows[0].id}`,
        chunkBounds: merged.bounds,
        bounds: tightBounds(merged.cells),
        summary: terrainSummary(merged.cells),
      };
    });
  });
  return sessions
    .map((group) => ({
      ...group,
      records: [...group.rows]
        .sort((a, b) => b.time - a.time || b.id - a.id)
        .map((row) => {
          const cells = (row.cells || []).filter(
            (c) =>
              Math.floor(c.x / 128) === group.cx &&
              Math.floor(c.y / 128) === group.cy,
          );
          const xs = cells.map((c) => c.x),
            ys = cells.map((c) => c.y),
            x = Math.min(...xs),
            y = Math.min(...ys);
          return {
            ...row,
            originalAction: row.action,
            action: terrainAction(cells),
            cells,
            count: cells.length,
            bounds: {
              x,
              y,
              width: Math.max(...xs) - x + 1,
              height: Math.max(...ys) - y + 1,
            },
          };
        }),
    }))
    .sort(
      (a, b) =>
        b.last - a.last ||
        b.rows.at(-1).id - a.rows.at(-1).id ||
        b.records[0].cells.filter((c) =>
          ["placed", "removed", "replaced"].includes(terrainChange(c)),
        ).length -
          a.records[0].cells.filter((c) =>
            ["placed", "removed", "replaced"].includes(terrainChange(c)),
          ).length,
    );
}
