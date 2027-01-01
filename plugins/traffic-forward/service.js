import { error, validateConfig, revision } from './config.js';
export class ForwardService {
  constructor(ctx) { this.ctx = ctx; this.disposed = false; }
  async call(id, action, body = {}, signal) {
    if (this.disposed) throw error(503, '流量转发插件已停用');
    if (typeof id !== 'string' || !id) throw error(400, '请先选择服务器');
    const server = this.ctx.servers.getRaw(id);
    if (!server) throw error(404, '服务器不存在');
    let params = {};
    if (action === 'config') params = { config: JSON.stringify(validateConfig(body.config)), expectedRevision: revision(body.expectedRevision) };
    else if (action === 'credential') params = { expectedRevision: revision(body.expectedRevision) };
    else if (action === 'disconnect') {
      if (!/^[a-f0-9]{12}$/.test(body.id || '')) throw error(400, '无效的会话 ID');
      params.id = body.id;
    } else if (!['status', 'probe'].includes(action)) throw error(400, '未知操作');
    signal?.throwIfAborted();
    let response;
    try {
      const path = `/data/traffic-forward/${action}`;
      response = ['status', 'probe'].includes(action)
        ? await this.ctx.tshock.fetchFor(server, path, {}, { timeoutMs: 12000 })
        : await this.ctx.tshock.postFor(server, path, params, { timeoutMs: 12000 });
    } catch { signal?.throwIfAborted(); throw error(502, '无法连接游戏服，请检查服务和 REST 配置'); }
    signal?.throwIfAborted();
    if (this.disposed) throw error(503, '流量转发插件已停用');
    const data = response.data, status = Number(data?.status || response.status || 502);
    if (status === 404) throw error(501, '游戏服尚未加载流量转发 DLL，请检查插件同步状态');
    if (status === 401 || status === 403) throw error(502, '游戏服 REST 凭据需要 tshock.rest.manage 权限');
    if (!response.ok || status >= 400 || !data || data.error) throw error([400, 409, 503].includes(status) ? status : 502, data?.error || '游戏服响应无效');
    if (action === 'status' || action === 'config') {
      validateConfig(data.config);
      if (!/^[a-f0-9]{64}$/.test(data.revision || '') || typeof data.listenerActive !== 'boolean' || !Array.isArray(data.sessions)) throw error(502, '游戏服状态结构不兼容，请更新 DLL');
    }
    return data;
  }
}
