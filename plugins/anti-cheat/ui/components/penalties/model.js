export * from "../../../penalties.js";
import { periods } from "../../../penalties.js";
export function history(rows, policies, player, p, now = Date.now()) {
  const ids = p.group
    ? policies.filter((o) => o.group === p.group).map((o) => o.id)
    : [p.id];
  const entries = rows
    .filter((r) => r.player === player && ids.includes(r.id))
    .flatMap((r) => r.events)
    .sort((a, b) => b.time - a.time);
  const days = [Infinity, 1, 7, 30, p.days, p.days][periods.indexOf(p.period)],
    ms = days * 86400000;
  let last = now;
  const used = [];
  for (const e of entries) {
    if (last - e.time > ms) break;
    if (p.period === periods[5] && e.amount > 0) last = e.time;
    used.push(e);
    if (e.reset || e.setTo !== undefined) break;
  }
  return {
    entries,
    count: used
      .reverse()
      .reduce(
        (n, e) => e.setTo ?? (e.reset ? 0 : Math.max(0, n + e.amount)),
        0,
      ),
  };
}

export function playerCounts(
  { rows, policies, players },
  { query = "", filter = "", sort = "", descending = true } = {},
  now = Date.now(),
) {
  const keyword = query.trim().toLowerCase();
  const result = [];
  const live = new Map(
    rows.filter((r) => r.account).map((r) => [r.account + ":" + r.key, r]),
  );
  for (const row of players) {
    const { player, account } = typeof row === "string" ? { player: row } : row;
    if (!player.toLowerCase().includes(keyword)) continue;
    const groups = new Map();
    const cells = [];
    let total = 0,
      last = 0,
      score = 0;
    for (const p of policies) {
      let stats = p.group && groups.get(p.group);
      if (!stats) {
        if (account) {
          const current = live.get(
            account + ":" + (p.group ? "group:" + p.group : "id:" + p.id),
          );
          stats = {
            entries: current?.events ?? [],
            count: current?.count ?? 0,
          };
        } else stats = history(rows, policies, player, p, now);
        if (p.group) groups.set(p.group, stats);
        total += stats.count;
      }
      if (sort === p.id) score = stats.count;
      if (filter && p.id !== filter) continue;
      cells.push({ p, player, account, ...stats });
      last = Math.max(last, stats.entries[0]?.time ?? 0);
    }
    if (!total || (filter && !cells[0]?.count)) continue;
    result.push({
      player,
      account,
      cells,
      total,
      last,
      score: sort ? score : total,
    });
  }
  return result.sort(
    (a, b) =>
      (descending ? b.score - a.score : a.score - b.score) ||
      b.last - a.last ||
      a.player.localeCompare(b.player, "zh-CN"),
  );
}
