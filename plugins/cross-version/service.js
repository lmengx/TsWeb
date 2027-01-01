import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { validateConfig } from './policy.js';
const fail = (status, message) => Object.assign(new Error(message), { status });
export function revisionOf(body) {
  if (!Number.isSafeInteger(body?.expectedRevision) || body.expectedRevision < 0) throw fail(400, '配置版本无效，请刷新后重试');
  return body.expectedRevision;
}
export class CrossVersionService {
  constructor(ctx) { this.ctx = ctx; this.disposed = false; }
  async call(id, suffix, params = {}, signal) {
    if (this.disposed) throw fail(503, '跨版本联机正在停用');
    signal?.throwIfAborted();
    if (typeof id !== 'string' || !id) throw fail(400, '请先选择服务器');
    const server = this.ctx.servers.getRaw(id); if (!server) throw fail(404, '服务器不存在');
    let response;
    try { response = await this.ctx.tshock.fetchFor(server, `/data/cross-version/${suffix}`, params, { signal, timeoutMs: 15000 }); }
    catch (err) { signal?.throwIfAborted(); throw fail(502, '连接游戏服失败：' + err.message); }
    signal?.throwIfAborted();
    if (this.disposed) throw fail(503, '跨版本联机正在停用');
    const data = response.data, status = Number(data?.status || response.status || 502);
    if (status === 404) throw fail(501, '游戏服尚未启用跨版本联机，请先核对 DLL 同步状态');
    if ([401, 403].includes(status)) throw fail(502, '游戏服令牌需要 tsweb.cross-version.manage 权限');
    if (!response.ok || status >= 400 || !data || data.error) throw fail([400, 409, 503].includes(status) ? status : 502, data?.error || '游戏服未返回有效结果');
    return data;
  }
  save(id, body, signal) {
    return this.call(id, 'config/set', { expectedRevision: revisionOf(body), config: JSON.stringify(validateConfig(body?.config)) }, signal);
  }
  async download(id, packageId, body, signal) {
    const expectedRevision = revisionOf(body);
    if (!['326-319', '326-329', '319-326', '319-329'].includes(packageId)) throw fail(400, '兼容包不存在');
    const bytes = await fs.readFile(new URL(`./packages/${packageId}.json`, import.meta.url));
    return this.call(id, 'packages/install', { expectedRevision, packageId, payload: bytes.toString('base64'), sha256: createHash('sha256').update(bytes).digest('hex') }, signal);
  }
  managePackage(id, packageId, action, body, signal) {
    const expectedRevision = revisionOf(body);
    if (!['326-319', '326-329', '319-326', '319-329'].includes(packageId) || !['enable', 'disable', 'delete'].includes(action)) throw fail(400, '兼容包操作无效');
    return this.call(id, `packages/${action}`, { expectedRevision, packageId }, signal);
  }
}
