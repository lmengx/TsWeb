import { loadItemData } from "./itemDataApi.js";

const root = "/plugins/data-projectiles/client/";
let cachedProjectileData, loading, enriched, cachedVersion;

async function json(url) {
  const response = await fetch(url, { cache: "no-cache" });
  if (!response.ok) throw new Error(url + " HTTP " + response.status);
  return response.json();
}

export async function loadProjectileData(version) {
  if (version && cachedVersion !== version) {
    clearProjectileDataCache();
    cachedVersion = version;
  }
  if (cachedProjectileData) return cachedProjectileData;
  if (loading) return loading;
  const suffix = version ? "?v=" + encodeURIComponent(version) : "";
  const request = json(root + "ProjectileData.json" + suffix);
  const pending = request.then((data) => {
    if (loading === pending) cachedProjectileData = data;
    return data;
  }).catch((error) => {
    console.warn("弹幕数据不可用", error);
    if (loading === pending) loading = null;
    return { list: [], dict: {} };
  });
  loading = pending;
  return pending;
}

// 来源是可选的展示信息。通用弹药可按枪弓名称检索，但不能据此判定持有某把武器。
export function withSources(data, items, map) {
  const name = (id) => items.dict[id]?.chinese || items.dict[id]?.english;
  const list = data.list.map((row) => {
    const sources = map.byProjectile[row.id] ?? [];
    const compatible = map.compatible[row.id] ?? [];
    const origin = map.origins[row.id];
    const label = sources.map(name).filter(Boolean).join(" / ") || origin;
    const detail = [
      sources.length ? label : "",
      origin,
      compatible.length && "兼容武器 · " + compatible.map(name).join(" / "),
    ].filter(Boolean).join("\n");
    const search = [...sources, ...compatible].flatMap((id) => {
      const item = items.dict[id];
      return item ? [item.chinese, item.internal, item.english] : [];
    }).concat(origin || "").join(" ").toLowerCase();
    return { ...row, sources, label, detail, search };
  });
  return { list, dict: Object.fromEntries(list.map((row) => [row.id, row])),
    version: map.version, gameVersion: map.gameVersion };
}

// 再次打开选择器时只重新验证清单。相同数量的字典也可能已更名，不能只比较条数。
export async function loadProjectileCatalog() {
  try {
    const [im, pm] = await Promise.all([
      json("/plugins/data-items/client/catalog.json"), json(root + "catalog.json"),
    ]);
    if (pm.schema !== 1 || im.schema !== 1 || !pm.version || im.version !== pm.version ||
        im.gameVersion !== pm.gameVersion) throw new Error("基础库版本不一致");
    if (enriched?.version === pm.version) return enriched;
    const [data, items, map] = await Promise.all([
      loadProjectileData(pm.version), loadItemData(pm.version),
      json(root + "ProjectileSources.json?v=" + encodeURIComponent(pm.version)),
    ]);
    if (map.schema !== 1 || map.version !== pm.version || map.gameVersion !== pm.gameVersion ||
        map.itemsSha256 !== im.sha256 || map.projectilesSha256 !== pm.sha256 ||
        items.list.length !== im.count || data.list.length !== pm.count)
      throw new Error("来源索引与字典不匹配");
    const result = withSources(data, items, map);
    if (cachedVersion === pm.version) enriched = result;
    return result;
  } catch (error) {
    console.warn("来源装备暂不可用，保留弹幕名称和 ID", error);
    return loadProjectileData();
  }
}

export function getProjectileNameById(id) {
  return cachedProjectileData?.dict?.[String(id)]?.chinese ?? null;
}

export function clearProjectileDataCache() {
  cachedProjectileData = loading = enriched = cachedVersion = null;
}
