import path from 'node:path'
import { registered, binding, provision, syncRegistry } from './registered.js'
import { atomic, exists, payload } from './deployment.js'
import fs from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { CaptchaWorldAssets, validateConfig, fail, maintenanceActive } from './resources.js'
import legacy from './legacy-access.js'
const prefixes = ['captcha', 'main-city', 'maintenance']
const supported = new Set(legacy.actions.map((a) => a.id.slice(11)))
const runtime = (s) => ({
  phase: s.paused || s.enabled === false ? 'stopped' : s.listening ? 'running' : 'waiting',
  pid: s.paused || s.enabled === false ? null : s.pid,
  servicePid: s.pid,
  version: s.version,
  entryReady: s.entryReady,
  console: s.console,
  connections: s.connectedPlayers,
  startedAt: s.startedAt,
  uptimeMs: s.uptimeMs,
  rss: s.rss,
  lastHeartbeat: s.lastHeartbeat,
  appliedRevision: s.epoch,
  error: s.enabled !== false && !s.paused && !s.entryReady ? '暂无完成对接的默认子服，正在等待重连' : '',
})
const read = async (file) => JSON.parse(await fs.readFile(file, 'utf8'))
export function workspace({ ctx, base, rpc, gateway, start, changed }) {
  const assets = Object.fromEntries(
    prefixes.map((name) => [
      name,
      new CaptchaWorldAssets(path.join(base, name + '-worlds'), { allowTsb: name !== 'captcha' }),
    ]),
  )
  const jobs = new Map()
  let queue = Promise.resolve()
  const activeConfig = async () => (await rpc('configuration')).config
  const admin = (actor, action, body, serverId) => rpc('admin', { actor, action, body, serverId })
  async function snapshot(legacyStatus = false) {
    const [s, peers, config] = await Promise.all([rpc('status'), rpc('bridges'), activeConfig()])
    const bridges = {},
      population = []
    for (const t of config.targets) {
      const peer = peers.find((p) => p.serverId === t.serverId)
      const health = s.bridgeHealth?.find((r) => r.id === t.id)
      bridges[t.id] = {
        ...peer,
        ...health,
        ready: peer?.active === s.version && health?.ready !== false,
        checkedAt: health?.checkedAt ?? Date.now(),
      }
      population.push(
        s.population?.find((r) => r.id === t.id) ?? {
          id: t.id,
          online: peer?.online ?? s.leases.filter((l) => l.targetId === t.id).length,
          checkedAt: Date.now(),
        },
      )
    }
    const events = (await rpc('logs'))
      .map(({ time, event }) => ({ at: time, ...(typeof event === 'object' ? event : { type: event }) }))
      .reverse()
    return {
      ...(legacyStatus ? { ...s, serviceEvents: s.events, error: runtime(s).error } : { config }),
      runtime: runtime(s),
      revision: config.revision,
      sessions: s.players,
      events,
      bridges,
      population,
      targetIssues: s.targetIssues ?? [],
      pendingRevocations: s.pendingRevocations ?? 0,
    }
  }
  async function prepareEntry(config, input, replace) {
    const { home } = await gateway()
    if (!home) throw fail(409, '请先配置独立服务')
    const settings = await read(path.join(home, 'service.json'))
    const pointer = await read(path.join(home, 'active.json')).catch((e) => {
      if (e.code !== 'ENOENT') throw e
      return {}
    })
    const retired = pointer.retired?.find((r) => r.target.serverId === input.serverId)
    if (retired?.pending) throw fail(409, '等待旧绑定完成撤销')
    if (retired && !retired.backend.managed) {
      if (replace && replace.id !== retired.target.id) throw fail(409, '本机世界需保留原维度标识')
      const t = retired.target
      const entry = {
        backend: retired.backend,
        target: {
          ...t,
          ...(replace ?? { command: input.command, name: input.name }),
          enabled: true,
          entry: !!replace?.entry,
        },
      }
      const { bridgeKey, backendReady, sscMode, ...visible } = entry.target
      if (!replace) validateConfig({ ...config, targets: [...config.targets, visible] })
      const file = path.join(home, 'pending-' + t.id + '.json')
      await atomic(file, JSON.stringify(entry))
      return { entry, file, visible }
    }
    const server = registered(ctx, input.serverId)
    const entry = binding(server, input, { ...settings, config })
    if (replace) {
      entry.target.id = replace.id
      entry.target.host = replace.host
    }
    if (retired) {
      if (
        retired.backend.endpoint !== entry.backend.endpoint ||
        (replace && replace.id !== retired.target.id)
      )
        throw fail(409, '原子服登记地址或维度标识不一致，请核对原绑定')
      entry.target.id = retired.target.id
      entry.target.bridgeKey = retired.target.bridgeKey
      entry.backend = retired.backend
      if (replace && !replace.archiveGroupId) entry.target.sscMode = 'auto'
    }
    const { bridgeKey, backendReady, sscMode, ...visible } = entry.target
    if (!replace) validateConfig({ ...config, targets: [...config.targets, visible] })
    const file = path.join(home, 'pending-' + entry.target.id + '.json')
    if (await exists(file)) {
      const prev = await read(file)
      if (
        prev.target.serverId !== entry.target.serverId ||
        prev.backend.endpoint !== entry.backend.endpoint ||
        (retired && prev.target.bridgeKey !== retired.target.bridgeKey) ||
        [
          'archiveGroupId',
          'allowDirect',
          'backupUsers',
          'host',
          'port',
          ...(replace ? [] : ['sscMode']),
        ].some((k) => prev.target[k] !== entry.target[k])
      )
        throw fail(409, '之前的下发任务绑定不同，请核对后重试')
      entry.target.bridgeKey = prev.target.bridgeKey
      entry.backend.token = prev.backend.token
    }
    const persist = () => atomic(file, JSON.stringify(entry))
    if (retired) await persist()
    else {
      const release = await payload()
      if (release.version !== (await rpc('status')).version)
        throw fail(409, '请使用与入口生效版本相同的安装包扩容')
      await provision(
        ctx,
        entry.target,
        entry.backend,
        release,
        config.identity.guestGroup,
        true,
        persist,
        config.centerBaseUrl,
        config.identity.enabled,
        !!replace,
      )
    }
    return { entry, file, visible }
  }
  async function paired(entry) {
    const { target: t, backend: b } = entry
    if (!b.managed) return true
    const server = registered(ctx, t.serverId)
    if (b.endpoint !== 'http://' + server.host + ':' + server.port) throw fail(409, '登记地址已变化')
    const res = await ctx.tshock.fetchFor(server, '/data/dimensions/release', {}, { timeoutMs: 5000 })
    if (!res.ok || Number(res.data?.status) !== 200) return false
    if (res.data.active !== (await rpc('status')).version || res.data.unconfirmed !== 0)
      throw fail(409, '子服版本或存档未就绪')
    return true
  }
  async function save(body, addition, probePassword) {
    const config = validateConfig(body)
    const old = await activeConfig()
    if (config.revision !== old.revision) throw fail(409, '配置已变化，请刷新')
    const changes = body.maintenanceTransfers ?? []
    if (!Array.isArray(changes) || changes.length > 32) throw fail(400, '维护转移参数无效')
    const seen = new Set()
    for (const row of changes) {
      if (
        !config.targets.some((t) => t.id === row?.targetId && t.enabled && maintenanceActive(t)) ||
        seen.has(row.targetId) ||
        !(
          ['keep', 'maintenance'].includes(row.destinationId) ||
          config.targets.some((t) => t.id === row.destinationId && t.enabled && !maintenanceActive(t))
        )
      )
        throw fail(400, '维护转移来源或目标无效')
      seen.add(row.targetId)
    }
    const sessions = await rpc('sessions')
    for (const t of config.targets)
      if (
        t.enabled &&
        maintenanceActive(t) &&
        !maintenanceActive(old.targets.find((r) => r.id === t.id)) &&
        !seen.has(t.id) &&
        sessions.some((s) => s.targetId === t.id)
      )
        throw fail(409, '存在在线玩家，请选择维护期间的转移方案')
    const worlds = { maintenance: {} }
    if (config.captchaEnabled) worlds.captcha = await assets.captcha.prepare(config.captchaWorld)
    const city = config.identity.mainCity
    if (city.enabled && city.virtual) worlds.city = await assets['main-city'].prepare(city.world)
    for (const t of config.targets)
      if (t.enabled && maintenanceActive(t))
        worlds.maintenance[t.id] = await assets.maintenance.prepare(t.maintenance.world)
    const policy = {
      ...Object.fromEntries(
        ['routingMode', 'connectionLimit', 'connectionRate', 'connectTimeoutMs', 'fallbackId'].map((k) => [
          k,
          config[k],
        ]),
      ),
      chatRate: config.identity.chatRate ?? 2,
      targets: config.targets.map(({ id, entry, hidden, name, distributionValue }) => ({
        id,
        entry,
        hidden,
        name,
        distributionValue,
      })),
      advanced: { settings: config, worlds },
    }
    let staged
    if (!addition) {
      const replacements = config.targets.filter((row) =>
        old.targets.some((t) => t.id === row.id && t.serverId !== row.serverId),
      )
      if (replacements.length > 1) throw fail(409, '请逐个核对要改绑的子服')
      if (replacements.length) {
        const t = replacements[0]
        if (!t.enabled || old.targets.some((r) => r.serverId === t.serverId) || sessions.length)
          throw fail(409, '请在无人时改绑至未关联的子服并启用该节点')
        staged = await prepareEntry(
          config,
          { ...t, group: t.archiveGroupId, sscMode: t.archiveGroupId ? 'shared' : 'local' },
          t,
        )
        addition = staged.entry
        if (!(await paired(addition)))
          throw fail(409, '已下发至新子服，请正常重启新子服加载 Loader 后再次保存，原绑定仍生效')
      }
    }
    const saved = await rpc(addition ? 'attachNode' : 'configure', {
      addition,
      probePassword,
      operationId: crypto.randomUUID(),
      expectedEpoch: config.revision,
      policy,
    })
    if (staged) await fs.unlink(staged.file).catch(() => {})
    const current = await activeConfig()
    changed?.(current)
    await syncRegistry(ctx, rpc).catch(() => {})
    let maintenanceTransfer
    if (changes.some((c) => c.destinationId !== 'keep')) {
      try {
        maintenanceTransfer = await rpc('maintenanceTransfer', { expectedEpoch: saved.epoch, changes })
      } catch (err) {
        maintenanceTransfer = { error: err.message }
      }
    }
    return { saved: true, config: current, runtime: runtime(await rpc('status')), maintenanceTransfer }
  }
  async function control(method, body) {
    const { home } = await gateway()
    if (!home) throw fail(409, '未配置独立服务目录')
    if (method !== 'process.start') {
      const before = await snapshot()
      if (body.confirm !== true || body.revision !== before.revision) throw fail(409, '请刷新并确认进程操作')
      if (method === 'process.stop') {
        await rpc('listener', { enabled: false, expectedEpoch: before.revision })
        return snapshot()
      }
      await rpc('stop')
      await delay(600)
    } else {
      const running = await rpc('status').catch(() => null)
      if (running) {
        let revision = body.revision
        if (running.enabled === false) {
          const saved = await save({ ...(await activeConfig()), revision, enabled: true })
          revision = saved.config.revision
        }
        await rpc('listener', { enabled: true, expectedEpoch: revision })
        return snapshot()
      }
    }
    start(home)
    for (let i = 0; i < 40; i++) {
      await delay(250)
      try {
        const s = await snapshot()
        if (s.runtime.phase !== 'stopped') return s
        await rpc('listener', { enabled: true, expectedEpoch: s.revision })
        return await snapshot()
      } catch {}
    }
    throw fail(503, '已请求启动，请核对子服、监控进程和日志')
  }
  async function worldJob(method, body, actor, user) {
    const owner = actor.username
    for (const [key, j] of jobs) if (j.until < Date.now() && !j.busy) jobs.delete(key)
    if (method === 'worlds.jobs') return { jobs: [...jobs.values()].filter((j) => j.owner === owner) }
    if (method === 'worlds.prepare') {
      const config = await activeConfig()
      const row = config.targets.find((t) => t.serverId === body.target?.serverId)
      if (config.revision !== body.revision || row?.enabled) throw fail(409, '请检查现有节点或刷新页面')
      if (jobs.size >= 32 || [...jobs.values()].some((j) => j.target.serverId === body.target?.serverId))
        throw fail(409, '请先处理未完成的添加任务')
      let target
      if (row) {
        target = { ...row, enabled: true, name: body.target.name, command: body.target.command }
        validateConfig({ ...config, targets: config.targets.map((t) => (t === row ? target : t)) })
      } else {
        target = (await prepareEntry(config, body.target)).visible
      }
      const job = {
        id: crypto.randomUUID(),
        owner,
        target,
        revision: config.revision,
        until: Date.now() + 1200000,
        steps: {},
        registered: !row,
        phase: row ? 'pairing' : 'deploying',
        message: row ? '正在核对子服版本、配对与协议' : '已下发，请正常重启目标子服以加载 Loader。等待验证。',
      }
      jobs.set(job.id, job)
      return job
    }
    const job = jobs.get(body.jobId)
    if (!job || job.owner !== owner || job.busy) throw fail(409, '任务不存在、已过期或正在执行')
    if (actor.usergroup !== 'superadmin' && !ctx.auth.canAccessServer(user, job.target.serverId))
      throw fail(403, '目标子服超出管理范围')
    if (method === 'worlds.cancel') {
      jobs.delete(job.id)
      return { cancelled: true }
    }
    job.busy = true
    try {
      const { home } = await gateway()
      if (job.registered) {
        const file = path.join(home, 'pending-' + job.target.id + '.json')
        const entry = await read(file)
        const { target: t } = entry
        const config = await activeConfig()
        if (config.revision !== job.revision || t.serverId !== job.target.serverId)
          throw fail(409, '节点已变化，请重新添加')
        if (!(await paired(entry))) return job
        job.steps.deploy = true
        const first = !config.targets.length
        const target = first ? { ...job.target, entry: true } : job.target
        const result = await save(
          {
            ...config,
            fallbackId: first ? target.id : config.fallbackId,
            targets: [...config.targets, target],
          },
          entry,
          body.password,
        )
        job.steps.pairing = true
        job.steps.protocol = true
        jobs.delete(job.id)
        await fs.unlink(file).catch(() => {})
        return { ...job, ...result, phase: 'complete', message: '子服已完成部署验证并开放路由' }
      }
      const config = await activeConfig()
      const t = config.targets.find((r) => r.id === job.target.id && r.serverId === job.target.serverId)
      if (!t || config.revision !== job.revision) throw fail(409, '节点已变化，请重新添加')
      job.steps.deploy = true
      const result = await save(
        { ...config, targets: config.targets.map((r) => (r === t ? job.target : r)) },
        undefined,
        body.password,
      )
      job.steps.pairing = true
      job.steps.protocol = true
      jobs.delete(job.id)
      return { ...job, ...result, phase: 'complete', message: '子服已验证并启用' }
    } finally {
      job.busy = false
    }
  }
  async function execute(method, req, actor) {
    if (!actor) throw fail(403, '缺少管理范围')
    const body = (req.method === 'GET' || req.method === 'DELETE' ? req.query : req.body) ?? {}
    const serverId = String(req.query?.serverId || req.headers?.['x-server-id'] || '')
    if (method === 'status') return snapshot(true)
    if (method === 'workspace') return snapshot()
    if (method === 'reconcile') {
      const rows = await syncRegistry(ctx, rpc)
      if (rows.some((r) => !r.ready && !r.disabled))
        throw fail(409, '部分节点未完成重新对接，请检查子服版本、绑定及存档模式')
      return snapshot()
    }
    if (method === 'config.read')
      return { ...(await rpc('configuration')), targetIssues: (await rpc('status')).targetIssues ?? [] }
    if (method === 'config.save') return save(body, undefined, body.password)
    if (method === 'servers') {
      const rows = ctx.servers?.list
        ? ctx.auth.filterServers(req.user, await ctx.servers.list())
        : (await activeConfig()).targets.map((t) => ({ id: t.serverId, name: t.name, enabled: true }))
      const servers = rows.map(({ id, name, enabled }) => ({ id, name, enabled }))
      const { home } = await gateway()
      if (home && (await exists(path.join(home, 'active.json')))) {
        const pointer = await read(path.join(home, 'active.json'))
        for (const { target: t, backend: b, pending } of pointer.retired ?? []) {
          if (pending || b.managed || pointer.bindings?.some((r) => r.target.serverId === t.serverId))
            continue
          if (actor.usergroup !== 'superadmin' && !ctx.auth.canAccessServer(req.user, t.serverId)) continue
          const item = {
            id: t.serverId,
            name: t.name,
            host: t.host,
            port: t.port,
            command: t.command,
            staged: true,
            enabled: true,
          }
          const existing = servers.find((s) => s.id === t.serverId)
          if (!existing) servers.push(item)
          else if (existing.enabled !== false) Object.assign(existing, item)
        }
      }
      return { servers }
    }
    if (method === 'qq-groups') {
      const groups = ctx.get('qqServe')?.groups
      return {
        groups: groups
          ? [...groups.numeric.values(), ...groups.official.values()]
              .filter((g) => g.enabled && g.joined !== false)
              .map((g) => ({
                id: g.appId ? 'official:' + g.appId + ':' + g.id : 'onebot:' + g.id,
                name: (g.name || g.id) + (g.appId ? '（官方）' : ''),
              }))
          : [],
      }
    }
    if (method === 'logs') {
      const events = await rpc('logs')
      const cursor = events.at(-1)?.id ?? 0,
        after = Number(body.after ?? 0),
        limit = Number(body.limit ?? 200)
      if (!Number.isSafeInteger(after) || after < 0 || !Number.isInteger(limit) || limit < 1 || limit > 400)
        throw fail(400, '日志游标或条数无效')
      const logs = events
        .filter((e) => e.id > after)
        .slice(-limit)
        .map(({ event, id, time }) => ({
          id,
          at: time,
          level: 'info',
          source: 'proxy',
          message: typeof event === 'string' ? event : JSON.stringify(event),
        }))
      return {
        cursor,
        logs,
        truncated:
          events.filter((e) => e.id > after).length > limit || (after > 0 && after + 1 < events[0]?.id),
      }
    }
    if (method.startsWith('process.')) return control(method, body)
    if (method.startsWith('worlds.')) return worldJob(method, body, actor, req.user)
    for (const name of prefixes)
      if (method.startsWith(name + '-world')) {
        const store = assets[name]
        if (method.endsWith('worlds')) return store.list()
        if (method.endsWith('.read')) return store.describe(body.id)
        if (method.endsWith('.upload')) return store.upload(body)
        const config = await activeConfig()
        if (name === 'maintenance' && config.targets.some((t) => t.maintenance.world.assetId === body.id))
          throw fail(409, '维护世界仍在使用此建筑')
        return store.remove(
          body.id,
          name === 'captcha' ? config.captchaWorld : config.identity.mainCity.world,
        )
      }
    if (method.startsWith('player-sessions.') && ctx.auth.canAccessServer) {
      const config = await activeConfig()
      if (config.targets.some((t) => !ctx.auth.canAccessServer(req.user, t.serverId)))
        throw fail(403, '缺少关联服务器的管理权限')
    }
    if (method === 'accounts.preview') {
      const records = ctx.get('qqBind')?.ledger?.records ?? {}
      const owners = Object.entries(records).map(([name, r]) => [
        name,
        {
          qq: r?.qq,
          identity: r?.identity && {
            provider: r.identity.provider,
            subject: r.identity.subject,
            openid: r.identity.openid,
            appId: r.identity.appId,
            botId: r.identity.botId,
          },
        },
      ])
      return admin(actor, method, { targetId: body.targetId, owners }, serverId)
    }
    return admin(actor, method, body, serverId)
  }
  return {
    handles: (op, req) =>
      op === 'workspace' ||
      op === 'status' ||
      (supported.has(op) &&
        !['status', 'switch', 'kick'].includes(op) &&
        (op !== 'archives.info' || req.query?.accountId) &&
        (op !== 'archives.import' || req.body?.accountId)),
    execute(method, req, actor) {
      if (
        !['config.save', 'worlds.prepare', 'worlds.check', 'worlds.cancel'].includes(method) &&
        !method.endsWith('.delete') &&
        !method.startsWith('process.')
      )
        return execute(method, req, actor)
      const job = queue.then(() => execute(method, req, actor))
      queue = job.catch(() => {})
      return job
    },
  }
}
