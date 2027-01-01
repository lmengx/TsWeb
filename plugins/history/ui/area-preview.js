// Subdivide only after the full selection exceeds planning limits. Bins are
// anchored to the world and never split between choices, even for coarse maps.
export function partitionArea(area, marks, markSize = 1) {
  const step = Math.max(markSize, 2 ** Math.min(6,
    Math.ceil(Math.log2(Math.max(area.width, area.height))) - 1));
  const parts = new Map();
  for (const mark of marks) {
    const left = Math.floor(mark.x / step) * step;
    const top = Math.floor(mark.y / step) * step;
    const x = Math.max(area.x, left), y = Math.max(area.y, top);
    const width = Math.min(area.x + area.width, left + step) - x;
    const height = Math.min(area.y + area.height, top + step) - y;
    if (width <= 0 || height <= 0) continue;
    const key = x + "," + y;
    if (!parts.has(key)) parts.set(key, { bounds: { x, y, width, height }, count: 0 });
    parts.get(key).count += mark.count;
  }
  return [...parts.values()].filter(({bounds:b}) => b.width < area.width || b.height < area.height)
    .sort((a,b) => b.count - a.count || a.bounds.y - b.bounds.y || a.bounds.x - b.bounds.x);
}
