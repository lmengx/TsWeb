let cachedItemData = null;
let cachedVersion;

export async function loadItemData(version) {
  if (cachedItemData && (!version || version === cachedVersion)) {
    return cachedItemData;
  }

  try {
    const suffix = version ? "?v=" + encodeURIComponent(version) : "";
    const response = await fetch("/plugins/data-items/client/ID.json" + suffix, { cache: "no-cache" });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const data = await response.json();
    cachedItemData = data;
    cachedVersion = version;
    return cachedItemData;
  } catch (error) {
    console.error("Failed to load item data:", error);
    return { list: [], dict: {} };
  }
}

export function getItemNameById(id) {
  if (!cachedItemData) return null;

  const item = cachedItemData.dict?.[id] ?? cachedItemData.list?.find(i => i.id === id);
  return item?.chinese ?? item?.cn ?? null;
}

export function clearItemDataCache() {
  cachedItemData = null;
  cachedVersion = undefined;
}
