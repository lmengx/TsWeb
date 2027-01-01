import { startDimensionAudit } from './operation-audit.js'
const revision = new URL(import.meta.url).search
const { default: access } = await import(`./access.js${revision}`)
const { DimensionsService } = await import(`./service.js${revision}`)
const { WorldOnboarding } = await import(`./worlds.js${revision}`)
const { mountCenterTransport } = await import(`./center-service.js${revision}`)
import { Service } from '@deepseek-ai/cordis'
import { archiveGroups, archiveOperation } from './automation-archives.js'
class DimensionAccountsService extends Service {
  constructor(ctx, coordinator) { super(ctx, 'dimensionAccounts', true); this.coordinator = coordinator }
  manages(serverId) { return this.coordinator.manages(serverId) }
  get center() { return this.coordinator.center }
  automationGroups(ids) { return archiveGroups(this.coordinator.service.state.config, ids) }
  automationGroup(serverId) {
    const config = this.coordinator.service.state.config
    return config.identity.enabled ? config.targets.find(t => t.enabled && t.serverId === serverId)?.archiveGroupId || '' : ''
  }
  automationArchive(step, plan) { return archiveOperation(this.coordinator, step, plan) }
  get enabled() { return this.coordinator.policy.enabled }
  get policy() { return structuredClone(this.coordinator.policy) }
  owned(owner) { return this.coordinator.owned(owner) }
  bind(owner, name) { return this.coordinator.bindOwner(owner, name) }
  register(owner, name) {
    let binding
    try { binding = this.ctx.get('qqBind')?.config?.binding } catch {}
    if (binding?.allowSelfRegister !== true) throw Object.assign(new Error('当前未开放 QQ 自助注册，请联系管理员。'), { status: 403 })
    return this.center.create({ name, group: this.coordinator.policy.registrationGroup, owner })
  }
  password(owner, accountId, password) { return this.center.update(accountId, { owner, password }, { ownerRequired: true }) }
  pending(owner) { return this.center.pending(owner) }
  confirm(id, owner) { return this.center.confirm(id, owner) }
}
export const name = 'dimensions'
import { playerSessions, sessionAction, unbanSession } from './player-sessions.js'
export const inject = ['webServer', 'auth', 'servers', 'tshock', 'paths', 'plugins']
export async function apply(ctx) {
  const service = new DimensionsService(ctx)
  const worlds = new WorldOnboarding(service)
  ctx.effect(() => async () => { await worlds.close(); await service.close() })
  try {
    await service.init()
    if (ctx.plugins.registerUpdateGuard) ctx.effect(() =>
      ctx.plugins.registerUpdateGuard(name, () => service.accounts.reserveUpdate()))
    new DimensionAccountsService(ctx, service.accounts)
    ctx.on('automation/actions', add => add({ id: 'dimensions.characters', title: '重置整组共享角色', kind: 'shared', access: 'dimensions.archives.import', version: 1 }))
    const unmountCenter = mountCenterTransport(ctx, service.accounts)
    ctx.effect(() => unmountCenter)
    const app = ctx.auth.access.policyApp(ctx.webServer.app, access, ctx)
    const wrap = execute => async (req, res) => {
      try {
        service.active()
        let report
        try { report = await startDimensionAudit(service, req) } catch { /* retain request fallback */ }
        const result = await execute(req)
        try { report?.(result) } catch { console.warn('[dimensions] 未能记录字段变更') }
        if (!res.destroyed) res.json(result)
      }
      catch (error) { if (!res.headersSent && !res.destroyed) res.status(error.status || 502).json({ error: error.message }) }
    }
    app.get('/api/dimensions/config', wrap(req => { service.assertScope(req.user); return { config: structuredClone(service.state.config), targetIssues: service.targetIssues() } }))
    app.put('/api/dimensions/config', wrap(req => {
      if (Array.isArray(req.body?.targets) && req.body.targets.some(row => !service.state.config.targets.some(old => old.id === row.id))) throw Object.assign(new Error('新增世界必须通过添加向导完成 DLL 与游戏协议验证'), { status: 400 })
      return service.save(req.body, req.user)
    }))
    app.get('/api/dimensions/status', wrap(req => service.status(req.user)))
    app.get('/api/dimensions/player-sessions', wrap(req => playerSessions(service, String(req.query?.serverId || req.headers['x-server-id'] || ''), req.user)))
    app.post('/api/dimensions/player-sessions/action', wrap(req => sessionAction(service, req.body, req.user)))
    app.post('/api/dimensions/player-sessions/login', wrap(req => sessionAction(service, req.body, req.user, true)))
    app.post('/api/dimensions/player-sessions/unban', wrap(req => unbanSession(service, req.body, req.user)))
    app.get('/api/dimensions/accounts', wrap(req => service.accounts.admin('list', req.query, req.user)))
    app.get('/api/dimensions/qq-groups', wrap(req => { service.assertScope(req.user); return { groups: service.accounts.notificationGroups() } }))
    app.post('/api/dimensions/accounts', wrap(req => service.accounts.admin('create', req.body, req.user)))
    app.put('/api/dimensions/accounts', wrap(req => service.accounts.admin('update', req.body, req.user)))
    app.post('/api/dimensions/accounts/bind', wrap(req => service.accounts.admin('bind', req.body, req.user)))
    app.post('/api/dimensions/accounts/preview', wrap(req => service.accounts.admin('preview', req.body, req.user)))
    app.post('/api/dimensions/accounts/import', wrap(req => service.accounts.admin('import', req.body, req.user)))
    app.post('/api/dimensions/archives/import', wrap(req => service.accounts.admin('archive-import', req.body, req.user)))
    app.get('/api/dimensions/archives/info', wrap(req => service.accounts.admin('archive-info', req.query, req.user)))
    app.get('/api/dimensions/logs', wrap(req => service.logs(req.query || {}, req.user)))
    app.get('/api/dimensions/captcha-worlds', wrap(req => service.captchaWorld('list', null, req.user)))
    app.get('/api/dimensions/main-city-worlds', wrap(req => service.mainCityWorld('list', null, req.user)))
    app.get('/api/dimensions/main-city-world', wrap(req => service.mainCityWorld('read', req.query || {}, req.user)))
    app.post('/api/dimensions/main-city-world', wrap(req => service.mainCityWorld('upload', req.body || {}, req.user)))
    app.delete('/api/dimensions/main-city-world', wrap(req => service.mainCityWorld('remove', req.query || {}, req.user)))
    app.get('/api/dimensions/captcha-world', wrap(req => service.captchaWorld('read', req.query || {}, req.user)))
    app.post('/api/dimensions/captcha-world', wrap(req => service.captchaWorld('upload', req.body || {}, req.user)))
    app.delete('/api/dimensions/captcha-world', wrap(req => service.captchaWorld('remove', req.query || {}, req.user)))
    app.get('/api/dimensions/maintenance-worlds', wrap(req => service.maintenanceWorld('list', null, req.user)))
    app.get('/api/dimensions/maintenance-world', wrap(req => service.maintenanceWorld('read', req.query || {}, req.user)))
    app.post('/api/dimensions/maintenance-world', wrap(req => service.maintenanceWorld('upload', req.body || {}, req.user)))
    app.delete('/api/dimensions/maintenance-world', wrap(req => service.maintenanceWorld('remove', req.query || {}, req.user)))
    app.post('/api/dimensions/process/start', wrap(req => service.control('start', req.body || {}, req.user)))
    app.post('/api/dimensions/process/stop', wrap(req => service.control('stop', req.body || {}, req.user)))
    app.post('/api/dimensions/process/restart', wrap(req => service.control('restart', req.body || {}, req.user)))
    app.get('/api/dimensions/servers', wrap(async req => ({ servers: ctx.auth.filterServers(req.user, await ctx.servers.list()).map(row => ({ id: row.id, name: row.name, enabled: row.enabled })) })))
    app.post('/api/dimensions/reconcile', wrap(async req => { service.assertScope(req.user); await service.reconcile(); return service.status(req.user) }))
    app.post('/api/dimensions/switch', wrap(req => service.switch(req.body, req.user)))
    app.post('/api/dimensions/kick', wrap(req => service.kick(req.body, req.user)))
    app.get('/api/dimensions/worlds/jobs', wrap(req => worlds.list(req.user)))
    app.post('/api/dimensions/worlds/prepare', wrap(req => worlds.prepare(req.body || {}, req.user)))
    app.post('/api/dimensions/worlds/check', wrap(req => worlds.check(req.body?.jobId, req.body || {}, req.user)))
    app.post('/api/dimensions/worlds/cancel', wrap(req => worlds.cancel(req.body?.jobId, req.user)))
    app.get('/api/dimensions/admission', wrap(req => service.admission(req.query?.targetId, req.user)))
    app.post('/api/dimensions/admission', wrap(req => service.admission(req.body?.targetId, req.user, req.body)))
    ctx.on('push/connected', () => service.reconcile().catch(() => {}))
    ctx.on('servers/loaded', () => service.reconcile().catch(() => {}))
  } catch (error) { await service.close(); console.error('[dimensions] 初始化失败：' + error.message); throw error }
}
