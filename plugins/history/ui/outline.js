// Clockwise edges keep the occupied tile on the right, including around holes.
export function outlinePath(cells) {
  const tiles = new Set(cells.map(({ x, y }) => x + "," + y));
  const edges = new Map();
  function add(x, y, direction) {
    const key = x + "," + y;
    edges.set(key, (edges.get(key) || 0) | (1 << direction));
  }
  for (const tile of tiles) {
    const [x, y] = tile.split(",").map(Number);
    if (!tiles.has(x + "," + (y - 1))) add(x, y, 0);
    if (!tiles.has((x + 1) + "," + y)) add(x + 1, y, 1);
    if (!tiles.has(x + "," + (y + 1))) add(x + 1, y + 1, 2);
    if (!tiles.has((x - 1) + "," + y)) add(x, y + 1, 3);
  }

  const dx = [1, 0, -1, 0], dy = [0, 1, 0, -1];
  const path = [];
  for (const [start, mask] of edges) {
    if (!mask) continue;
    let [x, y] = start.split(",").map(Number);
    let key = start, direction = 31 - Math.clz32(mask);
    path.push("M", x, " ", y);
    do {
      edges.set(key, edges.get(key) & ~(1 << direction));
      x += dx[direction];
      y += dy[direction];
      key = x + "," + y;
      if (key === start) break;
      const next = edges.get(key);
      // Turn right at a diagonal contact to keep the two loops separate.
      const right = (direction + 1) % 4;
      if (next & (1 << direction)) continue;
      path.push(dx[direction] ? "H" + x : "V" + y);
      direction = next & (1 << right) ? right : (direction + 3) % 4;
    } while (true);
    path.push("Z");
  }
  return path.join("");
}
