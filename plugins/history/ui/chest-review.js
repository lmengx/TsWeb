const access = new Set(["打开", "关闭", "登记"]);
const structure = new Set(["放置箱子", "拆除箱子", "扩容/缩容", "锁状态"]);
export const pickKey = (p) => `${p.groupId}:${p.eventId}:${p.slot ?? "whole"}`;

// A reported position identifies a chest, not the person who opened it.
export function chestClues(input) {
  let position;
  const text = input.toLowerCase().replace(
    /(?:^|[\s(（])(?:x\s*[:：=]?\s*)?(\d+)\s*(?:[,，、]\s*(?:y\s*[:：=]?\s*)?|y\s*[:：=]?\s*|\s+)(\d+)(?=$|[\s)）])/,
    (_, x, y) => {
      position = {x:Number(x), y:Number(y)};
      return " ";
    },
  );
  return {position, terms:text.split(/[\s()（）]+/).filter(Boolean)};
}

// Sum the actual transactions. An intervening edit by someone else must
// never be attributed to this player by comparing the first and last image.
function movements({before, after}) {
  if (before.id === after.id && before.prefix === after.prefix)
    return before.id ? [{...before, delta:after.count - before.count}] : [];
  const changes = [];
  if (before.id) changes.push({...before, delta:-before.count});
  if (after.id) changes.push({...after, delta:after.count});
  return changes;
}
export function investigateChest(g, {position, terms}, direction, selectedKeys) {
  if (position && (g.x !== position.x || g.y !== position.y)) return null;
  const label = `${g.name} ${g.player || ""} ${g.day}`.toLowerCase();
  const wanted = terms.filter(t => /^\d+$/.test(t) || !label.includes(t));
  const narrowed = !!(wanted.length || direction || selectedKeys);
  const keys = new Set(), sums = new Map();
  for (const slot of g.slots) {
    for (const h of slot.history) {
      if (selectedKeys && !selectedKeys.has(h.key)) continue;
      const changes = movements(h).filter(item =>
        (!direction || Math.sign(item.delta) === direction) &&
        wanted.every(t => /^\d+$/.test(t) ? item.id === Number(t) : item.search.toLowerCase().includes(t))
      );
      if (!changes.length) continue;
      keys.add(h.key);
      for (const item of changes) {
        const id = item.id + ":" + item.prefix;
        if (!sums.has(id)) sums.set(id, {...item, delta:0});
        sums.get(id).delta += item.delta;
      }
    }
  }
  // A capacity/structure change is indivisible, even when just one item matches.
  const hits = selectedKeys ? g.operations.filter(r => selectedKeys.has(r.key))
    : narrowed ? g.operations.filter(r => keys.has(r.key)) : g.operations;
  if (narrowed && !hits.length) return null;
  const deltas = [...sums.values()].filter(i => i.delta).sort((a,b) => Math.abs(b.delta)-Math.abs(a.delta));
  return {...g, hits, narrowed, deltas};
}

export function reviewGroups(
  rows,
  dictionary = {},
  catalog = [],
  conflicts = [],
) {
  const names = new Map(catalog.map(r => [r.item, r.name]));
  const item = (i = {}) => ({
    id: i.type || 0,
    count: i.stack || 0,
    name:
      dictionary[i.type]?.chinese ||
      names.get(i.type) ||
      `物品 ${i.type}`,
    search: `${i.type || 0} ${dictionary[i.type]?.chinese || ""} ${dictionary[i.type]?.english || ""} ${dictionary[i.type]?.internal || ""} ${names.get(i.type) || ""}`,
    prefix: i.prefix || 0,
  });
  return rows
    .filter((r) => r.domain === "chest")
    .map((r) => {
      const c = r.chest?.[0] || { x: r.bounds.x, y: r.bounds.y, slots: [] };
      const id = r.groupId || String(r.id);
      const timeline = c.timeline || [
        { ...r, slots: (c.slots || []).map((s) => s.slot) },
      ];
      const atomic = new Set(
        timeline
          .filter(
            (t) =>
              structure.has(t.action) || t.beforeCapacity !== t.afterCapacity,
          )
          .map((t) => t.id),
      );
      const operations = new Map();
      const slots = (c.slots || []).map((s) => {
        const history = (
          s.history || [{ ...r, before: s.before, after: s.after }]
        ).map((h) => {
          const pick = {
            groupId: id,
            eventId: h.id,
            slot: atomic.has(h.id) ? null : s.slot,
          };
          const op = {
            ...h,
            ...pick,
            key: pickKey(pick),
            time: h.clock || new Date(h.time).toLocaleTimeString(),
            before: item(h.before),
            after: item(h.after),
            canSelect: r.reversible !== false && !access.has(h.action),
            slots: [s.slot],
          };
          if (operations.has(op.key)) operations.get(op.key).slots.push(s.slot);
          else operations.set(op.key, op);
          return op;
        });
        const conflict = conflicts.some(
          (f) =>
            f.bounds.x === c.x &&
            f.bounds.y === c.y &&
            f.target?.some((cell) => {
              const actual = f.expected?.find(
                (e) => e.x === cell.x && e.y === cell.y,
              );
              return (
                cell.fields?.[`slot:${s.slot}`] !==
                actual?.fields?.[`slot:${s.slot}`]
              );
            }),
        );
        return {
          ...s,
          conflict,
          before: item(s.before),
          after: item(s.after),
          history,
        };
      });
      for (const h of timeline) {
        if ([...operations.values()].some((o) => o.eventId === h.id)) continue;
        const pick = { groupId: id, eventId: h.id, slot: null };
        operations.set(pickKey(pick), {
          ...h,
          ...pick,
          key: pickKey(pick),
          time: h.clock || new Date(h.time).toLocaleTimeString(),
          slots: [],
          canSelect: r.reversible !== false && !access.has(h.action),
        });
      }
      return {
        id,
        raw: r,
        x: c.x,
        y: c.y,
        player: r.player,
        day: r.day || new Date(r.time).toLocaleDateString(),
        segment: r.segments > 1 ? `第 ${r.segment}/${r.segments} 段` : "",
        name: c.afterName || c.beforeName || "未命名箱子",
        start: r.firstClock || "",
        end: r.lastClock || "",
        edits: r.eventCount || timeline.length,
        capacity: Math.max(
          40,
          c.capacity || 0,
          c.beforeCapacity || 0,
          c.afterCapacity || 0,
          ...slots.map((s) => s.slot + 1),
        ),
        slots,
        operations: [...operations.values()].sort(
          (a, b) => a.eventId - b.eventId || (a.slot ?? -1) - (b.slot ?? -1),
        ),
      };
    });
}
