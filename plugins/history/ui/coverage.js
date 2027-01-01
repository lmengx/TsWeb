// Packed with bit 0 at the left of each byte. Produce disjoint horizontal
// strips so neither repeated changes nor adjacent filled cells darken seams.
export function visibleCoverage(blocks, view, tiles) {
  const x0 = Math.max(0, Math.floor(view.x)), y0 = Math.max(0, Math.floor(view.y));
  const x1 = Math.ceil(view.x + view.width), y1 = Math.ceil(view.y + view.height);
  let path = "";
  for (let by = y0 >> 6; by * 64 < y1; by++)
    for (let bx = x0 >> 6; bx * 64 < x1; bx++) {
      const data = blocks[(by << 16) | bx];
      if (!data) continue;
      const bytes = atob(data);
      if (bytes.length !== 512) throw Error("图格标记长度不匹配");
      const left = Math.max(x0, bx * 64), right = Math.min(x1, bx * 64 + 64);
      for (let y = Math.max(y0, by * 64); y < Math.min(y1, by * 64 + 64); y++) {
        const offset = (y & 63) * 8;
        let start = -1;
        for (let x = left; x <= right; x++) {
          const marked = x < right && (bytes.charCodeAt(offset + ((x & 63) >> 3)) & (1 << (x & 7)));
          if (marked && start < 0) start = x;
          if (!marked && start >= 0) {
            if (tiles) for (let i = start; i < x; i++) tiles.push({ x: i, y });
            path += `M${start} ${y}h${x-start}v1h-${x-start}Z`;
            start = -1;
          }
        }
      }
    }
  return path;
}

export const levels = [
  { min: 1, label: "1–9", color: "#45eeff", diameter: 5.5 },
  { min: 10, label: "10–49", color: "#68ffae", diameter: 7 },
  { min: 50, label: "50–199", color: "#ffdc57", diameter: 9 },
  { min: 200, label: "200+", color: "#ff7659", diameter: 11 },
];

// World-anchored buckets keep points still while dragging. The source
// histogram is the complete query, independent of the current list page.
export function pointAtlas(marks, size, width, height, step) {
  const span = Math.max(step, size);
  const groups = new Map();
  for (const m of marks) {
    const x = Math.floor(m.x / span) * span, y = Math.floor(m.y / span) * span;
    const key = y * width + x;
    let p = groups.get(key);
    if (!p) {
      p = { x, y, width: Math.min(span,width-x), height: Math.min(span,height-y), count: 0, cx: 0, cy: 0 };
      groups.set(key, p);
    }
    p.count += m.count;
    p.cx += (m.x + Math.min(size, width-m.x) / 2) * m.count;
    p.cy += (m.y + Math.min(size, height-m.y) / 2) * m.count;
  }
  const bands = levels.map(level => ({ ...level, d: "" }));
  for (const p of groups.values()) {
    p.cx /= p.count;
    p.cy /= p.count;
    let index = bands.length - 1;
    while (index > 0 && p.count < bands[index].min) index--;
    const band = bands[index];
    p.diameter = band.diameter;
    p.color = band.color;
    band.d += `M${+p.cx.toFixed(3)} ${+p.cy.toFixed(3)}h0.001`;
  }
  return { bands: bands.filter(b => b.d), groups, span, width };
}

export function nearestPoint(atlas, position, scale) {
  const {span,groups,width} = atlas;
  const x = Math.floor(position.x / span) * span;
  const y = Math.floor(position.y / span) * span;
  let nearest = null, best = Infinity;
  for (let i=x-span;i<=x+span;i+=span) for (let j=y-span;j<=y+span;j+=span) {
    if (i<0 || j<0 || i>=width) continue;
    const p = groups.get(j * width + i);
    if (!p) continue;
    const distance = Math.hypot(position.x-p.cx, position.y-p.cy)*scale;
    if (distance < best && distance < p.diameter/2+5) {
      best = distance;
      nearest = p;
    }
  }
  return nearest;
}
