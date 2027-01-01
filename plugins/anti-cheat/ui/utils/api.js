// Adapt the existing Vue views to the Cordis host; authentication stays in the host.
import { assertActivationReady, noteActivationResult } from './activation.js'
let request, currentServer
export function configure(api, getServerId = () => '') {
  request = api
  currentServer = getServerId
}
/**
 * 受「等待激活」闸门约束的请求，返回宿主原始响应。
 * 已知这台服的反作弊插件还没激活时直接抛，不再打网络；真实失败照旧向上抛。
 */
export async function gatedRequest(path, options = {}, host) {
  if (!request) throw new Error('反作弊插件已停用')
  const serverId = currentServer?.() || ''
  assertActivationReady(serverId)
  try {
    const data = await request(path, options)
    noteActivationResult(serverId, null)
    return data
  } catch (error) {
    noteActivationResult(serverId, error)
    throw error
  }
}
export async function apiRequest(path, options = {}, host) {
  const data = await gatedRequest(path, options, host)
  return { ok: true, status: 200, json: async () => data }
}
export const get = (path, options = {}, host) =>
  apiRequest(path, { ...options, method: "GET" }, host);
export const post = (path, json, host) => apiRequest(path, { method: "POST", json }, host);
