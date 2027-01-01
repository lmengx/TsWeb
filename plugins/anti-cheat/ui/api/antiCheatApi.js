import { get, post } from "../utils/api.js";
async function read(path, host) {
  let result = await (await get(path, {}, host)).json();
  for (let depth = 0; depth < 4; depth++) {
    if (!result || typeof result !== "object" || Array.isArray(result))
      throw new Error("配置响应格式无效");
    if (
      result.success === false ||
      (result.status && Number(result.status) >= 400)
    )
      throw new Error(result.error || result.message || "配置读取失败");
    if (!Object.hasOwn(result, "config")) return result;
    result = result.config;
  }
  throw new Error("配置响应嵌套过深");
}
async function save(path, config, host) {
  try {
    await post(path, config, host);
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
}
export const getItemConfig = () => read("/api/anticheat/item-config");
export const getProjConfig = (host) => read("/api/anticheat/proj-config", host);
export const getAntiCheatConfig = () => read("/api/anticheat/config");
export const saveItemConfig = (config) =>
  save("/api/anticheat/item-config", config);
export const saveProjConfig = (config, host) =>
  save("/api/anticheat/proj-config", config, host);
export const enableAntiCheat = async (item = false, proj = false) =>
  (await post("/api/anticheat/enable", { item, proj })).json();
export const scanItems = async (host) =>
  (await post("/api/tshock/itemscan", undefined, host)).json();
export const scanItemById = async (itemId, scope = "online", host) =>
  (await post("/api/tshock/itemscan-by-id", { itemId, scope }, host)).json();
export const checkAnomalyItem = async (id, stack) =>
  (await post("/api/anticheat/check-anomaly", { id, stack })).json();
// Configuration is always fetched for the selected server; no cross-server cache.
export function clearItemCache() {}
export function clearProjCache() {}
export function clearAntiCheatCache() {}
