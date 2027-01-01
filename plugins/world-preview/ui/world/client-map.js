// Terraria Main.DrawMap fullscreen camera. Scale is screen pixels per map
// tile, not a multiplier on a world-aspect SVG or a screenshot's resolution.
export function mapLimits(world, viewport) {
  return { min: (viewport.width / world.width) * 0.599, max: 31.18 };
}

export function mapCamera(center, pixelsPerTile, world, viewport) {
  const limits = mapLimits(world, viewport);
  const scale = Math.max(limits.min, Math.min(limits.max, pixelsPerTile));
  const width = viewport.width / scale,
    height = viewport.height / scale;
  // The client clamps its center, allowing the map edges to move into the
  // viewport. It does not clamp the entire visible rectangle into the world.
  const x =
    world.width > 20
      ? Math.max(10, Math.min(world.width - 10, center.x))
      : world.width / 2;
  const y =
    world.height > 29
      ? Math.max(10, Math.min(world.height - 19, center.y))
      : world.height / 2;
  return { x: x - width / 2, y: y - height / 2, width, height };
}

export function mapCenter(view) {
  return { x: view.x + view.width / 2, y: view.y + view.height / 2 };
}

export function mapScale(view, viewport) {
  return Math.min(viewport.width / view.width, viewport.height / view.height);
}

export function fitClientMap(world, viewport) {
  return mapCamera(
    { x: world.width / 2, y: world.height / 2 },
    Math.min(viewport.width / world.width, viewport.height / world.height),
    world,
    viewport,
  );
}

export function focusClientMap(bounds, world, viewport) {
  const cell = bounds.cells?.[0];
  return mapCamera(
    cell
      ? { x: cell.x + 0.5, y: cell.y + 0.5 }
      : { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 },
    20,
    world,
    viewport,
  );
}

export function zoomClientMap(view, factor, world, viewport) {
  // Like M-map, zoom changes only the scale and retains mapFullscreenPos.
  return mapCamera(
    mapCenter(view),
    mapScale(view, viewport) / factor,
    world,
    viewport,
  );
}

export function panClientMap(view, dx, dy, world, viewport) {
  const scale = mapScale(view, viewport),
    center = mapCenter(view);
  return mapCamera(
    { x: center.x - dx / scale, y: center.y - dy / scale },
    scale,
    world,
    viewport,
  );
}

export function resizeClientMap(view, previous, next, world) {
  return mapCamera(mapCenter(view), mapScale(view, previous), world, next);
}
