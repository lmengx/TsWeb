// Civil minutes: never interpret server-local schedule values in the browser timezone.
const minute = (date, time = '00:00') => Date.parse(date + 'T' + time + ':00Z') / 60000;
export function windowFor(date) { const start = minute(date, '18:00'); return [start, start + 960]; }
export function intervals(rule, date) {
  const [start, end] = windowFor(date);
  if (!rule.enabled) return [];
  const spans = [];
  if (rule.repeatDaily) {
    for (const offset of [-1, 0, 1]) {
      const base = minute(date) + offset * 1440;
      const [h, m] = rule.startTime.split(':').map(Number), [eh, em] = rule.endTime.split(':').map(Number);
      const a = base + h * 60 + m; let b = base + eh * 60 + em;
      if (b <= a) b += 1440;
      spans.push([a, b]);
    }
  } else spans.push([minute(rule.startDate, rule.startTime), minute(rule.endDate, rule.endTime)]);
  return spans.map(([a, b]) => [Math.max(a, start), Math.min(b, end)]).filter(([a, b]) => b > a);
}
export function union(spans) {
  const result = [];
  for (const [a, b] of spans.slice().sort((x, y) => x[0] - y[0])) {
    const last = result[result.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b); else result.push([a, b]);
  }
  return result;
}
export const bar = ([a, b], date) => { const [start] = windowFor(date); return { left: `${(a - start) / 9.6}%`, width: `${(b - a) / 9.6}%` }; };
export function label(value, date) {
  const dateStart = minute(date), d = new Date(value * 60000);
  return (value >= dateStart + 1440 ? '次日 ' : '') + d.toISOString().slice(11, 16);
}
