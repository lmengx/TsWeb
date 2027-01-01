import { visibleView } from "../../world-preview/ui/world/geometry.js";
export { visibleView };

export function worldAt(clientX, clientY, rect, view) {
  const scale = Math.min(rect.width / view.width, rect.height / view.height);
  const left = rect.left + (rect.width - view.width * scale) / 2;
  const top = rect.top + (rect.height - view.height * scale) / 2;
  return {
    x: view.x + (clientX - left) / scale,
    y: view.y + (clientY - top) / scale,
  };
}

export function tileAt(clientX, clientY, rect, view, world) {
  const point = worldAt(clientX, clientY, rect, view);
  return {
    x: Math.max(0, Math.min(world.width - 1, Math.floor(point.x))),
    y: Math.max(0, Math.min(world.height - 1, Math.floor(point.y))),
  };
}
export function selection(a, b) {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x) + 1,
    height: Math.abs(a.y - b.y) + 1,
  };
}
/** Keep record focus at readable sprite scale instead of fitting a huge log box. */
export function detailView(bounds, world, viewport, pixelsPerTile = 20) {
  const width = Math.min(
    world.width,
    Math.max(8, viewport.width / pixelsPerTile),
  );
  const height = Math.min(
    world.height,
    Math.max(8, viewport.height / pixelsPerTile),
  );
  const cell = bounds.cells?.[0];
  const cx = cell ? cell.x + 0.5 : bounds.x + bounds.width / 2,
    cy = cell ? cell.y + 0.5 : bounds.y + bounds.height / 2;
  return {
    x: Math.max(0, Math.min(world.width - width, cx - width / 2)),
    y: Math.max(0, Math.min(world.height - height, cy - height / 2)),
    width,
    height,
  };
}
export function zoom(view, factor, center, world) {
  // One scale on both axes: independent clamps change the SVG letterbox and
  // move the point under the cursor as either dimension reaches a limit.
  factor = Math.max(
    Math.min(1, 8 / Math.min(view.width, view.height)),
    Math.min(world.width / view.width, world.height / view.height, factor),
  );
  const width = view.width * factor;
  const height = view.height * factor;
  return {
    x: Math.max(
      0,
      Math.min(
        world.width - width,
        center.x - ((center.x - view.x) * width) / view.width,
      ),
    ),
    y: Math.max(
      0,
      Math.min(
        world.height - height,
        center.y - ((center.y - view.y) * height) / view.height,
      ),
    ),
    width,
    height,
  };
}

/** Resize the viewport at the current center and pixels per tile. */
export function resizeView(view, previous, next, world) {
  const scale = Math.min(
    previous.width / view.width,
    previous.height / view.height,
  );
  if (!(scale > 0) || !(next.width > 0 && next.height > 0)) return { ...view };
  let width = next.width / scale,
    height = next.height / scale;
  const factor = Math.min(1, world.width / width, world.height / height);
  width *= factor;
  height *= factor;
  return {
    x: Math.max(
      0,
      Math.min(world.width - width, view.x + (view.width - width) / 2),
    ),
    y: Math.max(
      0,
      Math.min(world.height - height, view.y + (view.height - height) / 2),
    ),
    width,
    height,
  };
}

/** Cluster actual screen collisions, including contacts across grid boundaries.
 * Numbers belong to activities and never change as the camera or filters move. */
export function clusterActivities(activities, view, viewport, radius = 58) {
  const scale = Math.min(
    viewport.width / view.width,
    viewport.height / view.height,
  );
  if (!Number.isFinite(scale) || scale <= 0) return [];
  const visibleBounds = visibleView(view, viewport);
  const visible = activities.filter(
    (a) =>
      Number.isFinite(a.x) &&
      Number.isFinite(a.y) &&
      a.x >= visibleBounds.x &&
      a.y >= visibleBounds.y &&
      a.x <= visibleBounds.x + visibleBounds.width &&
      a.y <= visibleBounds.y + visibleBounds.height,
  );
  const parents = visible.map((_, i) => i);
  const root = (i) => {
    while (parents[i] !== i) {
      parents[i] = parents[parents[i]];
      i = parents[i];
    }
    return i;
  };
  for (let i = 0; i < visible.length; i++)
    for (let j = 0; j < i; j++)
      if (
        Math.hypot(visible[i].x - visible[j].x, visible[i].y - visible[j].y) *
          scale <
        radius
      )
        parents[root(i)] = root(j);
  const sets = new Map();
  for (let i = 0; i < visible.length; i++) {
    const key = root(i);
    if (!sets.has(key)) sets.set(key, []);
    sets.get(key).push(visible[i]);
  }
  const center = (items) => ({
    x: items.reduce((n, a) => n + a.x, 0) / items.length,
    y: items.reduce((n, a) => n + a.y, 0) / items.length,
  });
  const groups = [...sets.values()];
  // A long connected cluster's centroid can coincide with another cluster.
  for (let changed = true; changed;) {
    changed = false;
    outer: for (let i = 0; i < groups.length; i++)
      for (let j = 0; j < i; j++) {
        const a = center(groups[i]),
          b = center(groups[j]);
        if (Math.hypot(a.x - b.x, a.y - b.y) * scale < radius) {
          groups[j].push(...groups[i]);
          groups.splice(i, 1);
          changed = true;
          break outer;
        }
      }
  }
  return groups
    .map((items) => {
      items.sort((a, b) => a.number - b.number);
      return {
        key: items.map((a) => a.key).join("|"),
        ...center(items),
        items,
        number: items[0].number,
      };
    })
    .sort((a, b) => a.number - b.number);
}
