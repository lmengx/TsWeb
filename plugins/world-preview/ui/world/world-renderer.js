// 资产由 world-preview 插件静态服务提供（宿主按 /plugins/<name> 挂载插件目录）。
// Snapshot sprites use their captured client UVs; historical reconstruction uses
// local TEdit metadata. Wall framing/layers follow Terraria Framing/WallDrawing.
const base = "/plugins/world-preview/assets/world-v1/";
let metadata;
async function unpack(response) {
  if (!response.ok) throw Error(`资源读取失败 (${response.status})`);
  return new Response(
    response.body.pipeThrough(new DecompressionStream("gzip")),
  ).arrayBuffer();
}
function loadMetadata() {
  if (!metadata)
    metadata = Promise.all([
      fetch(base + "properties.json").then((r) => {
        if (!r.ok) throw Error("图格元数据读取失败");
        return r.json();
      }),
      fetch(base + "blendrules.json.gz")
        .then(unpack)
        .then((b) => JSON.parse(new TextDecoder().decode(b)).table),
    ]).catch((e) => {
      metadata = null;
      throw e;
    });
  return metadata;
}
export const emptyCell = Object.freeze({
  loaded: true,
  id: -1,
  wall: 0,
  fx: -1,
  fy: -1,
  b: 0,
  c: 0,
  d: 0,
  paint: 0,
  wp: 0,
  liquid: 0,
  lt: 0,
});
const unknown = Object.freeze({
  ...emptyCell,
  loaded: false,
  id: null,
  wall: null,
});
export function historicalCell(a) {
  if (!Array.isArray(a) || a.length !== 11 || !a.every(Number.isInteger))
    return unknown;
  const [id, wall, fx, fy, b, c, d, paint, wp, liquid, lt] = a;
  return { loaded: true, id, wall, fx, fy, b, c, d, paint, wp, liquid, lt };
}
export function describeCell(t) {
  if (!t?.loaded) return "未记录或尚未加载";
  const shape =
    ["完整", "半砖", "斜坡1", "斜坡2", "斜坡3", "斜坡4"][(t.b >> 4) & 7] ||
    "未知形状";
  return `${t.id < 0 ? "空气" : "图格 " + t.id} · 墙 ${t.wall} · 帧 ${t.fx},${t.fy} · ${shape} · 漆 ${t.paint}/墙漆 ${t.wp} · 液体 ${["无", "水", "岩浆", "蜂蜜", "微光"][t.lt] || "未知"} ${t.liquid}/255 · 制动器 ${t.c & 2 ? "有" : "无"} / 虚化 ${t.c & 4 ? "是" : "否"} · 涂层 ${t.d}`;
}
export function decodeChunk(buffer, w, h) {
  if (buffer.byteLength !== w * h * 16) throw Error("区块长度不匹配");
  return { data: new DataView(buffer), w, h };
}
export function readChunk(chunk, x, y) {
  if (!chunk) return unknown;
  const i = (y * chunk.w + x) * 16,
    d = chunk.data;
  return {
    loaded: true,
    id: d.getUint16(i, true) - 1,
    wall: d.getUint16(i + 2, true),
    fx: d.getInt16(i + 4, true),
    fy: d.getInt16(i + 6, true),
    b: d.getUint8(i + 8),
    c: d.getUint8(i + 9),
    d: d.getUint8(i + 10),
    paint: d.getUint8(i + 11),
    wp: d.getUint8(i + 12),
    liquid: d.getUint8(i + 13),
    lt: d.getUint8(i + 14),
  };
}
/** Match the recorded 2x2 container to actual chest sprite cells, never walls or air. */
export function chestTint(tile, x, y, mark) {
  if (
    !mark ||
    !tile.loaded ||
    ![21, 467].includes(tile.id) ||
    tile.fx < 0 ||
    tile.fy < 0
  )
    return null;
  const dx = x - mark.x,
    dy = y - mark.y;
  if (
    dx < 0 ||
    dx > 1 ||
    dy < 0 ||
    dy > 1 ||
    Math.floor(tile.fx / 18) % 2 !== dx ||
    Math.floor(tile.fy / 18) % 2 !== dy
  )
    return null;
  return mark.color;
}
/** One gentle pulse and a white sweep per 1.8 seconds, independent of chest material. */
export function chestPulse(time = 0, reducedMotion = false) {
  const phase = (((time % 1800) + 1800) % 1800) / 1800;
  return {
    alpha: reducedMotion
      ? 0.8
      : 0.25 + (0.65 * (1 - Math.cos(phase * Math.PI * 2))) / 2,
    sweep: reducedMotion ? null : phase * 72 - 20,
  };
}
// One decoded cache per snapshot, shared by map and chest view. Keep 16 MiB
// when idle; active viewports retain their working sets until they leave view.
const snapshotCaches = new WeakMap();

// Terraria Framing.WallFrame: connections include unlike walls; large wall
// patterns use a fourth variant. Coordinates are world anchored, never random
// on redraw. Snapshot v1 does not retain the client's random wallFrameNumber.
const wallFrames = [
  [9, 3, 10, 3, 11, 3, 6, 6],
  [6, 3, 7, 3, 8, 3, 4, 6],
  [12, 0, 12, 1, 12, 2, 12, 5],
  [1, 4, 3, 4, 5, 4, 3, 6],
  [9, 0, 9, 1, 9, 2, 9, 5],
  [0, 4, 2, 4, 4, 4, 2, 6],
  [6, 4, 7, 4, 8, 4, 5, 6],
  [1, 2, 2, 2, 3, 2, 3, 5],
  [6, 0, 7, 0, 8, 0, 6, 5],
  [5, 0, 5, 1, 5, 2, 5, 5],
  [1, 3, 3, 3, 5, 3, 1, 6],
  [4, 0, 4, 1, 4, 2, 4, 5],
  [0, 3, 2, 3, 4, 3, 0, 6],
  [0, 0, 0, 1, 0, 2, 0, 5],
  [1, 0, 2, 0, 3, 0, 1, 5],
  [1, 1, 2, 1, 3, 1, 2, 5],
  [6, 1, 7, 1, 8, 1, 7, 5],
  [6, 2, 7, 2, 8, 2, 8, 5],
  [10, 0, 10, 1, 10, 2, 10, 5],
  [11, 0, 11, 1, 11, 2, 11, 5],
];
export function wallFrame(x, y, read, properties = {}) {
  let mask = 0;
  for (const [dx, dy, bit] of [
    [0, -1, 1],
    [-1, 0, 2],
    [1, 0, 4],
    [0, 1, 8],
  ]) {
    const t = read(x + dx, y + dy);
    if (
      t.loaded &&
      !(t.d & 4) &&
      (t.wall > 0 || [54, 328, 459, 748].includes(t.id))
    )
      mask |= bit;
  }
  if (mask === 15)
    mask += [
      [2, 0, 0],
      [0, 1, 4],
      [0, 3, 0],
    ][x % 3][y % 3];
  const variant =
    properties.largeFrameType === 1
      ? [
          [2, 4, 2],
          [1, 3, 1],
          [2, 2, 4],
          [1, 1, 3],
        ][y % 4][x % 3] - 1
      : properties.largeFrameType === 2
        ? [
            [1, 3],
            [2, 4],
          ][x % 2][y % 2] - 1
        : (x * 7 + y * 11) % 3;
  return [
    wallFrames[mask][variant * 2] * 36,
    wallFrames[mask][variant * 2 + 1] * 36,
  ];
}

function cacheFor(snapshot) {
  if (!snapshotCaches.has(snapshot))
    snapshotCaches.set(snapshot, { chunks: new Map(), views: new Map() });
  return snapshotCaches.get(snapshot);
}
export function createWorldRenderer(
  canvas,
  manifest,
  notify,
  historical = false,
  highlightCanvas = null,
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("浏览器不支持 Canvas 2D");
  const tintCanvas = canvas.ownerDocument.createElement("canvas");
  const tintContext = tintCanvas.getContext("2d");
  const highlightContext = highlightCanvas?.getContext("2d");
  let highlightSprites = [],
    highlightView;
  function animateHighlights(time = 0, reducedMotion = false) {
    if (!highlightContext || disposed) return;
    const h = highlightContext;
    h.setTransform(1, 0, 0, 1, 0, 0);
    h.clearRect(0, 0, highlightCanvas.width, highlightCanvas.height);
    if (!highlightSprites.length) return;
    const { scale, scaleY, x, y } = highlightView;
    h.setTransform(scale / 16, 0, 0, scaleY / 16, -x * scale, -y * scaleY);
    h.imageSmoothingEnabled = false;
    for (const s of highlightSprites) {
      const pulse = chestPulse(time, reducedMotion || !s.animated);
      tintCanvas.width = s.sw;
      tintCanvas.height = s.sh;
      tintContext.imageSmoothingEnabled = false;
      tintContext.drawImage(s.image, s.sx, s.sy, s.sw, s.sh, 0, 0, s.sw, s.sh);
      tintContext.globalCompositeOperation = "source-in";
      tintContext.fillStyle = s.tint;
      tintContext.fillRect(0, 0, s.sw, s.sh);
      if (pulse.sweep !== null) {
        // Use the whole chest's local coordinates so four sprite cells share one sweep.
        const at = pulse.sweep - s.localX - s.localY * 0.35;
        const sheen = tintContext.createLinearGradient(at - 7, 0, at + 7, 0);
        sheen.addColorStop(0, "#ffffff00");
        sheen.addColorStop(0.5, "#ffffffff");
        sheen.addColorStop(1, "#ffffff00");
        tintContext.globalCompositeOperation = "source-atop";
        tintContext.fillStyle = sheen;
        tintContext.fillRect(0, 0, s.sw, s.sh);
      }
      h.globalAlpha = pulse.alpha * s.opacity;
      h.drawImage(tintCanvas, s.dx, s.dy, s.sw, s.sh);
    }
    h.globalAlpha = 1;
  }
  const cache = cacheFor(manifest),
    chunks = cache.chunks,
    textures = new Map(),
    pending = new Set(),
    errors = new Map(),
    attempts = new Map(),
    timers = new Map(),
    chunkRequests = new Map();
  const viewKey = Symbol();
  function trimChunks() {
    if (chunks.size <= 64) return;
    const visible = new Set([...cache.views.values()].flatMap(keys => [...keys]));
    for (const key of chunks.keys()) {
      if (chunks.size <= 64) break;
      if (!visible.has(key)) chunks.delete(key);
    }
  }
  let disposed = false,
    tp = new Map(),
    wp = new Map(),
    rules = null,
    overrides = new Map(),
    stats = {},
    textureBytes = 0;
  const visibleTextures = new Set();
  const flags = { walls: true, liquids: true };
  const neighbors = [
    [1, 0, 1],
    [0, -1, 16],
    [-1, 0, 256],
    [0, 1, 4096],
    [1, -1, 65536],
    [-1, -1, 1048576],
    [-1, 1, 16777216],
    [1, 1, 268435456],
  ];
  function schedule() {
    if (!disposed) notify();
  }
  function tracked(key, fn) {
    if (disposed || pending.has(key) || errors.has(key)) return;
    pending.add(key);
    Promise.resolve()
      .then(fn)
      .then(() => {
        attempts.delete(key);
      })
      .catch((e) => {
        if (disposed) return;
        if (e.name === "AbortError") { attempts.delete(key); errors.delete(key); return; }
        const n = (attempts.get(key) || 0) + 1;
        attempts.set(key, n);
        errors.set(key, { fn, message: `${key}: ${e.message}` });
        if (n < 3)
          timers.set(
            key,
            setTimeout(
              () => {
                timers.delete(key);
                errors.delete(key);
                tracked(key, fn);
              },
              300 * 2 ** (n - 1),
            ),
          );
      })
      .finally(() => {
        pending.delete(key);
        schedule();
      });
  }
  function init() {
    tracked("metadata", async () => {
      const [p, r] = await loadMetadata();
      if (disposed) return;
      tp = new Map(p.tiles.map((t) => [t.id, t]));
      wp = new Map(p.walls.map((w) => [w.id, w]));
      rules = r;
    });
  }
  init();
  function loadChunk(cx, cy) {
    if (
      disposed ||
      historical ||
      cx < 0 ||
      cy < 0 ||
      cx * 128 >= manifest.width ||
      cy * 128 >= manifest.height
    )
      return;
    const key = `${cx}-${cy}`;
    if (chunks.has(key)) {
      const v = chunks.get(key);
      chunks.delete(key);
      chunks.set(key, v);
      if (!manifest.live || Date.now() - v.at < 5000) return;
    }
    if (!chunkRequests.has(key)) chunkRequests.set(key, new AbortController());
    const signal = chunkRequests.get(key).signal;
    tracked("chunk:" + key, async () => {
      signal.throwIfAborted();
      const encoded = manifest.chunks?.[key] ?? (manifest.loadChunk && await manifest.loadChunk(cx, cy, signal));
      signal.throwIfAborted();
      if (typeof encoded !== "string") throw Error("快照缺少此区块");
      const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
      const buffer = await unpack(new Response(bytes));
      signal.throwIfAborted();
      const value = decodeChunk(
        buffer,
        Math.min(128, manifest.width - cx * 128),
        Math.min(128, manifest.height - cy * 128),
      );
      value.at = Date.now();
      chunks.set(key, value);
      trimChunks();
    });
  }
  function retainChunks(wanted) {
    if (disposed) cache.views.delete(viewKey);
    else cache.views.set(viewKey, wanted);
    trimChunks();
    for (const [key, controller] of chunkRequests) {
      if (wanted.has(key)) continue;
      controller.abort(); chunkRequests.delete(key);
      const task = "chunk:" + key;
      clearTimeout(timers.get(task)); timers.delete(task);
      errors.delete(task); attempts.delete(task);
    }
  }
  function cell(x, y) {
    if (x < 0 || y < 0 || x >= manifest.width || y >= manifest.height)
      return unknown;
    if (historical) return overrides.get(`${x},${y}`) || unknown;
    return readChunk(chunks.get(`${x >> 7}-${y >> 7}`), x & 127, y & 127);
  }
  function tex(name) {
    visibleTextures.add(name);
    if (textures.has(name)) {
      const v = textures.get(name);
      textures.delete(name);
      textures.set(name, v);
      return v;
    }
    tracked("texture:" + name, async () => {
      const img = new Image();
      img.src = base + "textures/" + name + ".png";
      await img.decode();
      if (disposed) return;
      textures.set(name, img);
      textureBytes += img.width * img.height * 4;
    });
    return null;
  }
  function merged(a, b) {
    return (
      b &&
      (a.mergeWith === b.id ||
        b.mergeWith === a.id ||
        (a.mergeWith !== undefined && a.mergeWith === b.mergeWith))
    );
  }
  function uv(t, x, y, p) {
    let m0 = 0,
      m1 = 0;
    for (let i = 0; i < 8; i++) {
      const [dx, dy, bit] = neighbors[i],
        n = cell(x + dx, y + dy),
        np = tp.get(n.id);
      if (!n.loaded || n.id < 0) continue;
      if (
        n.id === t.id ||
        (p.mergeWith === -1 ? i < 4 : p.isStone ? np?.isStone : merged(p, np))
      )
        m0 |= bit;
      if (p.mergeWith >= 0 && n.id === p.mergeWith) m1 |= bit;
    }
    const strict = p.isGrass ? 2 : p.mergeWith >= 0 ? 1 : 0;
    let result = rules[`${strict}:${m0}:${m1}`];
    if (!result) {
      stats.ruleFallback++;
      result = rules[`0:${m0}:0`];
    }
    if (!result) {
      stats.ruleFallback++;
      return [18, 18];
    }
    const n = (x * 7 + y * 11) % 3,
      u = result[n] || result[0];
    return [u[0] * 18, u[1] * 18];
  }
  function imageDraw(image, sx, sy, sw, sh, x, y, w = sw, h = sh) {
    if (!image) return;
    if (sx < 0 || sy < 0 || sx + sw > image.width || sy + sh > image.height) {
      stats.invalidFrames++;
      if (stats.invalidSamples.length < 12)
        stats.invalidSamples.push({
          texture: image.src.split("/").pop(),
          sx,
          sy,
          sw,
          sh,
          x: x / 16,
          y: y / 16,
          width: image.width,
          height: image.height,
        });
      return;
    }
    ctx.drawImage(image, sx, sy, sw, sh, x, y, w, h);
  }

  function render(
    view,
    width,
    height,
    cells = [],
    side = "before",
    highlights = [],
    minTilePixels = 4,
  ) {
    visibleTextures.clear();
    const marks = new Map();
    for (const h of highlights)
      for (let dy = 0; dy < 2; dy++)
        for (let dx = 0; dx < 2; dx++) marks.set(`${h.x + dx},${h.y + dy}`, h);
    stats = {
      ruleFallback: 0,
      invalidFrames: 0,
      invalidSamples: [],
      drawnTiles: 0,
    };
    overrides = new Map(
      cells.map((c) => [`${c.x},${c.y}`, historicalCell(c[side])]),
    );
    const screenScale = Math.min(width / view.width, height / view.height);
    const resolution = Math.min(1, 2048 / width, 2048 / height);
    width = Math.max(1, Math.round(width * resolution));
    height = Math.max(1, Math.round(height * resolution));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    highlightSprites = [];
    if (highlightContext) {
      if (highlightCanvas.width !== width) highlightCanvas.width = width;
      if (highlightCanvas.height !== height) highlightCanvas.height = height;
      highlightContext.setTransform(1, 0, 0, 1, 0, 0);
      highlightContext.clearRect(0, 0, width, height);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = false;
    const scale = width / view.width, scaleY = height / view.height;
    highlightView = { scale, scaleY, x: view.x, y: view.y };
    if (!historical && screenScale < minTilePixels) {
      retainChunks(new Set());
      return { mode: "overview", errors: [], pending: 0 };
    }
    if (!rules)
      return {
        mode: "detail",
        errors: [...errors.values()].map((e) => e.message),
        pending: pending.size,
      };
    const b = {
      x0: Math.max(0, Math.floor(view.x) - 7),
      x1: Math.min(manifest.width, Math.ceil(view.x + view.width) + 7),
      y0: Math.max(0, Math.floor(view.y) - 7),
      y1: Math.min(manifest.height, Math.ceil(view.y + view.height) + 7),
    };
    // A 4K viewport at four CSS pixels per tile contains about 0.5M tiles.
    // The old 100K guard silently disabled the automatically mounted layer.
    if ((b.x1 - b.x0) * (b.y1 - b.y0) > (historical ? 100000 : 1000000)) {
      retainChunks(new Set());
      return { mode: "overview", errors: [], pending: 0 };
    }
    const wanted = new Set();
    for (let cy = b.y0 >> 7; cy <= (b.y1 - 1) >> 7; cy++)
      for (let cx = b.x0 >> 7; cx <= (b.x1 - 1) >> 7; cx++) wanted.add(`${cx}-${cy}`);
    retainChunks(wanted);
    for (let cy = b.y0 >> 7; cy <= (b.y1 - 1) >> 7; cy++)
      for (let cx = b.x0 >> 7; cx <= (b.x1 - 1) >> 7; cx++) loadChunk(cx, cy);
    // Align shared backdrop edges in device pixels, avoiding translucent seams.
    // A checkerboard distinguishes unknown/unrecorded cells from actual air.
    for (let y = b.y0; y < b.y1; y++)
      for (let x = b.x0; x < b.x1; x++) {
        const t = cell(x, y);
        ctx.fillStyle = !t.loaded
          ? (x + y) % 2
            ? "#26313d"
            : "#202a36"
          : y < manifest.surface
            ? "#6397ba"
            : "#28252b";
        const left = Math.round((x-view.x)*scale), top = Math.round((y-view.y)*scaleY);
        ctx.fillRect(left, top, Math.round((x+1-view.x)*scale)-left, Math.round((y+1-view.y)*scaleY)-top);
      }
    ctx.setTransform(
      scale / 16,
      0,
      0,
      scaleY / 16,
      -view.x * scale,
      -view.y * scaleY,
    );
    if (flags.walls) {
      const walls = [];
      for (let y = b.y0; y < b.y1; y++)
        for (let x = b.x0; x < b.x1; x++) {
          const t = cell(x, y);
          if (t.loaded && t.wall > 0 && !(t.d & 4) && t.wall !== 318)
            walls.push({
              x,
              y,
              t,
              layer: ((t.id >= 0 ? 1 : 0) << 21) | (t.wp << 16) | t.wall,
            });
        }
      // WallDrawing uses TileBatch layers by foreground presence, paint and
      // wall ID. The 32px sprites overlap 16px cells; retain this ordering
      // regardless of viewport, asset arrival order, and cache insertion order.
      walls.sort((a, b) => a.layer - b.layer || a.y - b.y || a.x - b.x);
      const blend = (id) => wp.get(id)?.blendType ?? id;
      for (const { x, y, t } of walls) {
        const image = tex(`Wall_${t.wall}`);
        const [u, v] = wallFrame(x, y, cell, wp.get(t.wall));
        imageDraw(image, u, v, 32, 32, x * 16 - 8, y * 16 - 8);
        for (const [dx, dy, sx, sy, sw, sh] of [
          [-1, 0, 0, 0, 2, 16],
          [1, 0, 14, 0, 2, 16],
          [0, -1, 0, 0, 16, 2],
          [0, 1, 0, 14, 16, 2],
        ]) {
          const neighbor = cell(x + dx, y + dy);
          if (
            neighbor.loaded &&
            neighbor.wall > 0 &&
            !(neighbor.d & 4) &&
            blend(neighbor.wall) !== blend(t.wall)
          )
            imageDraw(
              tex("Wall_Outline"),
              sx,
              sy,
              sw,
              sh,
              x * 16 + sx,
              y * 16 + sy,
            );
        }
      }
    }
    for (let y = b.y0; y < b.y1; y++)
      for (let x = b.x0; x < b.x1; x++) {
        const t = cell(x, y);
        if (!t.loaded || t.id < 0) continue;
        const p = tp.get(t.id) || { textureGrid: [16, 16] };
        let image = tex(`Tiles_${t.id}`);
        let [sw, sh] = p.textureGrid || [16, 16],
          sx = t.fx,
          sy = t.fy,
          dx = x * 16 + (16 - sw) / 2,
          dy = y * 16 + 16 - sh;
        const wrap = p.textureWrap;
        if (
          wrap &&
          wrap.wrapThreshold > 0 &&
          (wrap.conditionalV === undefined || wrap.conditionalV === sy)
        ) {
          if (wrap.axis === "U") {
            const n = Math.floor(sx / wrap.wrapThreshold);
            sx -= n * wrap.wrapThreshold;
            sy += n * wrap.offsetIncrement;
          } else if (wrap.axis === "V") {
            const n = Math.floor(sy / wrap.wrapThreshold);
            sy -= n * wrap.wrapThreshold;
            sx += n * wrap.offsetIncrement;
          }
        }
        if (t.id === 617) {
          if (sy % 72 === 54) sx %= 54;
          else {
            image = tex("Extra_198");
            sx = ((t.fx % 54) / 18) * 16;
            sy = Math.floor((t.fy % 72) / 18) * 16 + Math.floor(t.fx / 54) * 50;
          }
        }
        if (sx < 0 || sy < 0 || (historical && !p.isFramed)) {
          [sx, sy] = uv(t, x, y, p);
          sw = 16;
          sh = 16;
          dx = x * 16;
          dy = y * 16;
        }
        if (t.id === 5 && t.fx >= 22 && t.fy >= 198) {
          const v = x % 3;
          if (t.fx === 22) {
            imageDraw(
              tex("Tree_Tops_0"),
              v * 82,
              0,
              80,
              80,
              x * 16 - 32,
              y * 16 - 64,
            );
          } else if (t.fx === 44 || t.fx === 66) {
            imageDraw(
              tex("Tree_Branches_0"),
              t.fx === 44 ? 0 : 42,
              v * 42,
              40,
              40,
              x * 16 + (t.fx === 44 ? -24 : 0),
              y * 16 - 12,
            );
          }
          continue;
        }
        const shape = (t.b >> 4) & 7;
        ctx.save();
        if (t.c & 4) ctx.globalAlpha = 0.35;
        if (shape === 1) {
          sh /= 2;
          dy += 8;
          ctx.beginPath();
          ctx.rect(x * 16, y * 16 + 8, 16, 8);
          ctx.clip();
        } else if (shape >= 2 && shape <= 5) {
          const X = x * 16,
            Y = y * 16;
          ctx.beginPath();
          const pts =
            shape === 2
              ? [
                  [0, 0],
                  [16, 16],
                  [0, 16],
                ]
              : shape === 3
                ? [
                    [16, 0],
                    [16, 16],
                    [0, 16],
                  ]
                : shape === 4
                  ? [
                      [0, 0],
                      [16, 0],
                      [0, 16],
                    ]
                  : [
                      [0, 0],
                      [16, 0],
                      [16, 16],
                    ];
          ctx.moveTo(X + pts[0][0], Y + pts[0][1]);
          for (const [a, b] of pts.slice(1)) ctx.lineTo(X + a, Y + b);
          ctx.closePath();
          ctx.clip();
        }
        if (image) {
          imageDraw(image, sx, sy, sw, sh, dx, dy);
          const tint = chestTint(t, x, y, marks.get(`${x},${y}`));
          if (
            tint &&
            tintContext &&
            sx >= 0 &&
            sy >= 0 &&
            sx + sw <= image.width &&
            sy + sh <= image.height
          ) {
            if (
              highlightContext &&
              !shape &&
              x >= view.x - 1 &&
              x < view.x + view.width &&
              y >= view.y - 1 &&
              y < view.y + view.height
            ) {
              const mark = marks.get(`${x},${y}`);
              highlightSprites.push({
                image,
                sx,
                sy,
                sw,
                sh,
                dx,
                dy,
                tint,
                animated: mark.animated !== false,
                localX: (x - mark.x) * 16,
                localY: (y - mark.y) * 16,
                opacity: t.c & 4 ? 0.35 : 1,
              });
            } else if (!highlightContext || shape) {
              // Tint only opaque source pixels, preserving sprite silhouette and gaps.
              tintCanvas.width = sw;
              tintCanvas.height = sh;
              tintContext.imageSmoothingEnabled = false;
              tintContext.drawImage(image, sx, sy, sw, sh, 0, 0, sw, sh);
              tintContext.globalCompositeOperation = "source-in";
              tintContext.fillStyle = tint;
              tintContext.fillRect(0, 0, sw, sh);
              ctx.save();
              ctx.globalAlpha *= 0.55;
              ctx.drawImage(tintCanvas, dx, dy, sw, sh);
              ctx.restore();
            }
          }
        } else {
          ctx.fillStyle = (p.color || "#ba58b7").slice(0, 7);
          ctx.fillRect(x * 16, y * 16, 16, 16);
        }
        ctx.restore();
        stats.drawnTiles++;
      }
    if (flags.liquids)
      for (let y = b.y0; y < b.y1; y++)
        for (let x = b.x0; x < b.x1; x++) {
          const t = cell(x, y);
          if (t.liquid && (!tp.get(t.id)?.isSolid || (t.b >> 4) & 7)) {
            const height = (t.liquid / 255) * 16;
            ctx.fillStyle =
              ["", "#397ccaaf", "#f77822cf", "#d7a431c0", "#b387e6bd"][t.lt] ||
              "#397ccaaf";
            ctx.fillRect(x * 16, y * 16 + 16 - height, 16, height);
          }
        }

    if (historical && cells.length && manifest.showGrid !== false) {
      ctx.strokeStyle = "#ffc96c66";
      ctx.lineWidth = (0.5 / scale) * 16;
      if (scale >= 12)
        for (const c of cells) ctx.strokeRect(c.x * 16, c.y * 16, 16, 16);
      else {
        const xs = cells.map((c) => c.x),
          ys = cells.map((c) => c.y),
          x0 = Math.min(...xs),
          y0 = Math.min(...ys);
        ctx.strokeRect(
          x0 * 16,
          y0 * 16,
          (Math.max(...xs) - x0 + 1) * 16,
          (Math.max(...ys) - y0 + 1) * 16,
        );
      }
    }
    // Pin the entire visible working set, even if it exceeds the idle budget.
    // Evicting a currently visible wall caused decode -> redraw -> eviction
    // loops and alternating missing walls in material-rich views.
    for (const [k, v] of textures) {
      if (textureBytes <= 64 * 1024 * 1024) break;
      if (visibleTextures.has(k)) continue;
      textureBytes -= v.width * v.height * 4;
      textures.delete(k);
    }
    animateHighlights(0);
    return {
      mode: "detail",
      animated: highlightSprites.some((s) => s.animated),
      // Live revalidation keeps drawing the last successful chunk. It must not
      // make a complete viewport look as if its initial load never finished.
      pending: [...pending].filter(key => !key.startsWith("chunk:") || !chunks.has(key.slice(6))).length,
      errors: [...errors.values()].map((e) => e.message),
      invalidFrames: stats.invalidFrames,
      ruleFallback: stats.ruleFallback,
      textureBytes,
    };
  }
  function retry() {
    for (const [k, e] of errors) {
      clearTimeout(timers.get(k));
      timers.delete(k);
      errors.delete(k);
      attempts.delete(k);
      tracked(k, e.fn);
    }
    schedule();
  }
  function dispose() {
    disposed = true;
    retainChunks(new Set());
    highlightSprites = [];
    for (const t of timers.values()) clearTimeout(t);
    timers.clear();
    textures.clear();
  }
  function inspect(x, y) {
    if (!historical) loadChunk(x >> 7, y >> 7);
    return cell(x, y);
  }
  return { render, retry, dispose, inspect, animateHighlights };
}
