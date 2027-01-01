import fs from 'node:fs/promises'
import path from 'node:path'
import { attach } from './accounts.js'
import { atomic, exists, install, start, stageUpdate } from './deployment.js'
import { syncRegistry } from './registered.js'
import { authorize } from './scope.js'
import { mountCenterTransport } from './callback.js'
import access from './access.js'
import { workspace } from './workspace.js'
export const name = 'dimensions-v2'
export const inject = ['webServer', 'auth', 'servers', 'tshock', 'paths', 'plugins']

// This plugin owns no process, socket listener or player state. Unload only
// removes policy-managed routes. The kernel is never a TSWeb child process.
export async function apply(ctx) {
  if (ctx.plugins.entries.some((p) => p.name === 'dimensions' && p.enabled) || ctx.get('dimensionAccounts'))
    throw Error('维度 1.x 与 2.0 不能同时启用，请先完成迁移')
  const old = ctx.paths.dataOf('dimensions')
  if (await exists(path.join(old, 'gateway.json')))
    throw Error('检测到旧目录的独立服务，请先核对并迁移，禁止重复部署')
  const app = ctx.auth.access.policyApp(ctx.webServer.app, access, ctx)
  const file = path.join(ctx.paths.dataOf(name), 'gateway.json')
  const base = path.dirname(file)
  const plan = path.join(base, 'install.json')
  const bundled = await exists(new URL('./bundle.json', import.meta.url))
  if (bundled && !(await exists(file)) && (await exists(plan))) {
    if ((await exists(path.join(old, 'state.json'))) || (await exists(path.join(old, 'accounts.json'))))
      throw Error('检测到维度 1.x 存档，请先备份并迁移')
    const home = path.join(base, 'service')
    await install(plan, home, base, null, ctx)
    if (JSON.parse(await fs.readFile(plan, 'utf8')).automaticStart !== false) start(home)
  }
  const gateway = async () => {
    const g = JSON.parse(await fs.readFile(file, 'utf8'))
    if (
      !Number.isInteger(g.controlPort) ||
      g.controlPort < 1 ||
      g.controlPort > 65535 ||
      !/^[0-9a-f]{64}$/.test(g.managementKey)
    )
      throw Error('无效网关')
    return g
  }
  const rpc = async (method, data) => {
    const { controlPort, managementKey } = await gateway()
    const r = await fetch('http://127.0.0.1:' + controlPort + '/control', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(160000),
      headers: { authorization: 'Bearer ' + managementKey, 'content-type': 'application/json' },
      body: JSON.stringify({ method, data }),
    })
    const result = await r.json()
    if (!r.ok) throw Object.assign(Error(result.error), { status: r.status })
    return result
  }
  let directory
  if (await exists(file)) {
    const g = await gateway()
    ctx.effect(() => mountCenterTransport(ctx.webServer.app, g.controlPort))
    if (g.targets && g.identity) {
      if (g.home) {
        const active = path.join(g.home, 'active.json')
        if (await exists(active)) {
          const pointer = JSON.parse(await fs.readFile(active, 'utf8'))
          const settings = pointer.policy?.advanced?.settings
          if (settings?.identity) g.identity = settings.identity
          g.targets = offlineTargets(g.targets, pointer)
        }
      }
      directory = attach(ctx, g, rpc)
      try {
        const { config } = await rpc('configuration')
        directory.identity = config.identity
        directory.targets = config.targets
      } catch {}
    }
    if (g.home && bundled) {
      try {
        const version = await stageUpdate(g.home, ctx)
        const marker = path.join(g.home, 'market-version.json')
        const previous = (await exists(marker))
          ? JSON.parse(await fs.readFile(marker, 'utf8')).version
          : g.version
        if (g.automaticUpdate && previous && previous !== version) {
          const s = await rpc('status')
          if (s.version !== previous && s.version !== version)
            throw Error('当前运行版与上次市场决定不同，请在面板核对')
          // Older workers cannot checkpoint departed writers. Keep the decision
          // open and the current sockets untouched until reconciliation.
          if (s.version !== version && (s.pendingDepartures || s.dirty || s.automationBusy ||
              (await rpc('bridges')).some(p => p.unconfirmed)))
            throw Error('存在待处理交档，已暂存新版，不切换当前业务')
          // Record the one automatic attempt before RPC. Reopening the panel must not reverse a manual rollback.
          const operationId = crypto.randomUUID()
          await atomic(marker, JSON.stringify({ version, previous, operationId }))
          if (s.version !== version) await rpc('reload', { version, expectedEpoch: s.epoch, operationId })
        }
      } catch (e) {
        console.warn('[dimensions] 暂缓更新', e.message)
      }
    }
  }
  if (await exists(file)) {
    const onReconnect = () => syncRegistry(ctx, rpc).catch(() => {})
    ctx.on('push/connected', onReconnect)
    ctx.on('host/connected', onReconnect)
    ctx.on('servers/loaded', onReconnect)
    onReconnect()
    ctx.effect(() => {
      const timer = setInterval(() => syncRegistry(ctx, rpc, true).catch(() => {}), 15000)
      timer.unref()
      return () => clearInterval(timer)
    })
  }
  const advanced = workspace({
    ctx,
    base,
    rpc,
    gateway,
    start,
    changed(config) {
      if (directory) {
        directory.identity = config.identity
        directory.targets = config.targets
      }
    },
  })
  for (const action of access.actions) {
    const method = action.id.slice('dimensions.'.length)
    app[action.method.toLowerCase()](action.path, async (req, res) => {
      try {
        let targets
        if (req.user?.usergroup !== 'superadmin') {
          const g = await gateway()
          targets = g.targets
          try {
            targets = (await rpc('configuration')).config.targets
          } catch {
            if (method !== 'process.start' || !g.home)
              throw Object.assign(Error('无法确认管理范围'), { status: 403 })
            const state = path.join(g.home, 'active.json')
            const pointer = (await exists(state)) ? JSON.parse(await fs.readFile(state, 'utf8')) : {}
            targets = offlineTargets(targets, pointer)
          }
        }
        const extra =
          method === 'worlds.prepare'
            ? [req.body?.target?.serverId]
            : method === 'config.save'
              ? (req.body?.targets ?? []).map((t) => t.serverId)
              : []
        const actor = authorize(ctx.auth, req.user, method, targets, extra)
        const {
          version,
          sessionId,
          targetId,
          operationId,
          expectedEpoch,
          policy,
          query,
          name,
          group,
          password,
          id,
        } = req.body ?? {}
        if (
          ['reload', 'configure'].includes(method) &&
          (!Number.isSafeInteger(expectedEpoch) || !operationId)
        )
          return res.status(400).json({ error: '请刷新版本信息后再提交' })
        let result
        if (
          method === 'accounts.create' &&
          typeof query === 'string' &&
          Object.keys(req.body).every((k) => k === 'query')
        )
          result = await rpc('directory', { op: 'list', query })
        else if (advanced.handles(method, req)) result = await advanced.execute(method, req, actor)
        else if (method === 'installation') result = { configured: await exists(file), bundled }
        else if (method === 'archives.info') {
          const { archives, dirty, pendingDepartures } = await rpc('status')
          result = { archives, dirty, pendingDepartures }
        } else if (method === 'archives.import') {
          // Permission identifier for the existing workflow. Browser requests cannot acquire group locks.
          return res.status(409).json({ error: '请使用自动化整组维护任务导入存档' })
        } else if (method === 'directory') result = await rpc('directory', { op: 'list', query })
        else if (method === 'saveAccount')
          result = await rpc('directory', { op: id ? 'update' : 'create', id, name, group, password })
        else if (method === 'reload' && (await rpc('status')).pendingDepartures)
          return res.status(409).json({ error: '存在待处理的离线交档，暂不切换业务' })
        else if (method === 'stage') {
          const { home } = await gateway()
          if (!home || !bundled) return res.status(409).json({ error: '请先完成独立服务安装' })
          result = { version: await stageUpdate(home, ctx) }
        } else
          result = await rpc(method, {
            version,
            sessionId,
            targetId,
            operationId,
            expectedEpoch,
            policy: policy ? { ...policy, advanced: undefined } : undefined,
          })
        if (method === 'options') result.installed = bundled && !!(await gateway()).home
        res.set('Cache-Control', 'no-store').json(result)
      } catch (e) {
        if (e.status) return res.status(e.status).json({ error: e.message })
        res.status(503).json({ error: '无法查询维度服务，请核对当前任务状态' })
      }
    })
  }
}

// The installation file may still refer to nodes retired since first boot.
// Only expose the public scope metadata, never the on-disk binding secrets.
export function offlineTargets(initial, pointer) {
  const live = pointer.bindings?.map((a) => a.target) ?? [
    ...initial,
    ...(pointer.additions ?? []).map((a) => a.target),
  ]
  return live.map(({ id, serverId, sscMode, archiveGroupId, enabled }) => ({
    id,
    serverId,
    sscMode,
    archiveGroupId,
    enabled,
  }))
}
