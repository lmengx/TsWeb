const revision = new URL(import.meta.url).search;
const { default: access } = await import(`./access.js${revision}`);
export const name = 'risk-control';
export const inject = ['webServer', 'auth', 'servers', 'tshock'];
function riskFields(value) {
  if (!value) return
  const record = {}
  for (const section of ['blockEnter', 'blockChat']) {
    record[section] = value[section]?.enabled
    if (Array.isArray(value[section]?.targets)) record[section + 'Targets'] = [...value[section].targets].sort().join('、')
  }
  record.qqBindExempt = value.qqBindExempt
  if (Array.isArray(value.exemptGroups)) record.exemptGroups = [...value.exemptGroups].sort().join('、')
  for (const name of ['enabled','cacheTtlHours','includeUnknown','allowIsps','proxyKeywords']) {
    const field = value.proxy?.[name]
    record[name] = Array.isArray(field) ? [...field].sort().join('、') : field
  }
  return record
}
const riskLabels = { blockEnter: '阻止进入', blockEnterTargets: '拒绝入服群体', blockChat: '限制聊天',
  blockChatTargets: '限制聊天群体', qqBindExempt: 'QQ 绑定豁免', exemptGroups: '豁免用户组', enabled: '代理检测',
  cacheTtlHours: '缓存时长（小时）', includeUnknown: '包含未知来源', allowIsps: '允许的运营商', proxyKeywords: '代理关键词' }
export function apply(ctx) {
  try {
    const app = ctx.auth.access.policyApp(ctx.webServer.app, access, ctx);
    let disposed = false;
    ctx.on('dispose', () => { disposed = true; });
    const fail = (status, message) => Object.assign(new Error(message), { status });
    const route = (suffix, write = false, prepare = () => ({})) => async (req, res) => {
      try {
        if (disposed) throw fail(503, '实时风控插件已停用');
        const allowed = ctx.auth.filterServers(req.user, await ctx.servers.list(), req).filter(s => s.enabled !== false);
        const id = req.headers['x-server-id'] || req.query.serverId || req.body?.serverId;
        const server = allowed.find(s => s.id === (id || allowed[0]?.id));
        if (!server) throw fail(id ? 403 : 400, id ? '无权访问该服务器或服务器已停用' : '请先选择服务器');
        const raw = ctx.servers.getRaw(server.id);
        if (!raw || raw.enabled === false) throw fail(503, '目标服务器不可用');
        const params = prepare(req);
        let before
        if (req.operationAudit && suffix === 'config/set') {
          try {
            const old = await ctx.tshock.fetchFor(raw, '/data/risk-control/config', {}, { timeoutMs: 3000 })
            if (old.ok && old.data?.config?.revision === params.revision) before = riskFields(old.data.config)
          } catch { /* versioned write remains authoritative */ }
        }
        const response = await ctx.tshock[write ? 'postFor' : 'fetchFor'](raw,
          '/data/risk-control/' + suffix, params, { timeoutMs: 12000 });
        const data = response.data, status = Number(data?.status || response.status);
        if (!response.ok || !data || !Number.isFinite(status) || status >= 400 || data.error) {
          throw fail([400, 409, 503].includes(status) ? status : 502,
            status === 404 ? '游戏服尚未加载 RiskControl.dll，请检查插件同步'
            : status === 401 || status === 403 ? '游戏服 token 缺少 tsweb.risk-control.manage 权限'
            : data?.error || '游戏服未确认操作，请重新读取状态核对');
        }
        if (write && req.operationAudit) {
          const audit = req.operationAudit
          if (suffix === 'config/set') audit.record({ serverId: server.id,
            state: before && data.config ? 'confirmed' : 'submitted',
            changes: audit.compare(before, riskFields(data.config || req.body.patch), riskLabels) })
          else audit.record({ serverId: server.id, state: data.failed > 0 ? (data.kicked ? 'partial' : 'failed') : 'event',
            note: suffix === 'kick' ? '踢出 ' + data.kicked + ' 人，跳过 ' + data.skipped + ' 人，失败 ' + data.failed + ' 人' : '已请求重新检测',
            target: params.targets })
        }
        if (disposed) throw fail(503, '实时风控插件已停用')
        if (write) console.info(`[risk-control] ${JSON.stringify({ actor: req.user.username, serverId: server.id,
          operation: suffix, revision: data.config?.revision, kicked: data.kicked, skipped: data.skipped, failed: data.failed })}`);
        if (!res.destroyed) res.json(data);
      } catch (err) {
        if (!res.headersSent && !res.destroyed) res.status(err.status || 502).json({ error: err.message });
      }
    };
    app.get('/api/risk-control/config', route('config'));
    app.get('/api/risk-control/players', route('players'));
    app.post('/api/risk-control/config', route('config/set', true, req => {
      if (typeof req.body?.revision !== 'string' || !req.body.revision ||
          !req.body.patch || typeof req.body.patch !== 'object' || Array.isArray(req.body.patch))
        throw fail(400, '缺少配置版本或修改内容');
      return { revision: req.body.revision, patch: JSON.stringify(req.body.patch) };
    }));
    app.post('/api/risk-control/kick', route('kick', true, req => {
      const { targets, confirmed, revision } = req.body || {};
      if (confirmed !== true || typeof revision !== 'string' || !revision || !Array.isArray(targets) || !targets.length ||
          targets.some(t => !['all', 'proxy', 'register-under-1h', 'playtime-under-1h', 'not-logged-in'].includes(t)))
        throw fail(400, '请先选择群体并确认踢出');
      return { targets: [...new Set(targets)].join(','), revision, confirmed: true };
    }));
    app.post('/api/risk-control/proxy/refresh', route('proxy/refresh', true));
  } catch (err) {
    console.error('[risk-control] 初始化失败：' + err.message);
    throw err;
  }
}
