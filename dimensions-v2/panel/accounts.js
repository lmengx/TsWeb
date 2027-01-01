import { legacyDirectory } from './legacy-qq.js'
import { Service } from '@deepseek-ai/cordis'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { authorize } from './scope.js'

export function projectDevices({ accounts, mappings }, serverId) {
  const byId = new Map(accounts.map(a => [a.id, a]))
  const devices = []
  for (const m of mappings) {
    if (m.serverId !== serverId) continue
    const account = byId.get(m.accountId)
    if (!account) continue
    const uuids = account.uuids.map(({ value }) =>
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
        ? createHash('sha512').update(value, 'utf8').digest('hex').toUpperCase() : value)
    devices.push({ localId: m.localId, name: account.name, uuids: [...new Set(uuids)] })
  }
  return devices
}

export class Directory extends Service {
  constructor(ctx, config, call) {
    super(ctx, 'dimensionAccounts', true)
    this.call = call
    this.targets = config.targets
    this.identity = config.identity
    this.center = { find: (name) => call('find', { name }) }
  }
  get enabled() {
    return this.identity.enabled === true
  }
  get policy() {
    return structuredClone(this.identity)
  }
  manages(id) {
    return this.enabled && this.targets.some((t) => t.enabled && t.serverId === id)
  }
  automationGroup(id) {
    if (!this.enabled) return ''
    return this.targets.find((t) => t.serverId === id && t.enabled)?.archiveGroupId || ''
  }
  automationGroups(ids) {
    if (!this.enabled) return []
    // Like archiveGroups in the worker, include disabled selections first.
    // A disabled group must fail preview even if all its members are offline.
    const groups = new Set(
      this.targets.filter((t) => ids.includes(t.serverId) && t.archiveGroupId).map((t) => t.archiveGroupId),
    )
    if (this.targets.some((t) => groups.has(t.archiveGroupId) && (!t.enabled || !ids.includes(t.serverId))))
      throw Object.assign(Error('共享组重置需要选中全部成员并启用对应子服'), { status: 409 })
    return [...groups].sort()
  }
  automationArchive(step, plan) {
    return this.call('archive', { step, plan })
  }
  owned(owner) {
    return this.call('owned', { owner })
  }
  pending(owner) {
    return this.call('pending', { owner })
  }
  confirm(id, owner) {
    return this.call('confirm', { id, owner })
  }
  bind(owner, name) {
    return this.call('bind', { owner, name })
  }
  register(owner, name) {
    if (this.ctx.get('qqBind')?.config?.binding?.allowSelfRegister !== true)
      throw Object.assign(Error('当前未开放 QQ 自助注册'), { status: 403 })
    return this.call('register', { owner, name })
  }
  password(owner, id, password) {
    return this.call('password', { owner, id, password })
  }
}

// The kernel retains pending requests across a panel reload. Claim each one
// before contacting QQ, including when a platform response may be lost.
export function loginNotifications(base) {
  const folder = path.join(base, 'login-notices')
  const sent = new Map()
  let pruneAt = 0
  return async (rows, notify, disposed) => {
    const now = Date.now()
    if (now >= pruneAt) {
      pruneAt = now + 60000
      for (const [id, expiresAt] of sent) if (expiresAt <= now) sent.delete(id)
      const files = await fs.readdir(folder).catch((error) => {
        if (error.code !== 'ENOENT') throw error
        return []
      })
      for (const file of files) {
        const match = /^(\d+)-[a-f0-9]{64}$/.exec(file)
        if (match && Number(match[1]) <= now) await fs.rm(path.join(folder, file), { force: true })
      }
    }
    for (const row of rows) {
      if (disposed()) return
      const { id, expiresAt } = row
      if (sent.has(id) || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) continue
      const key = createHash('sha256').update(id).digest('hex')
      await fs.mkdir(folder, { recursive: true, mode: 0o700 })
      try {
        await fs.writeFile(path.join(folder, expiresAt + '-' + key), '', { mode: 0o600, flag: 'wx' })
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
        sent.set(id, expiresAt)
        continue
      }
      sent.set(id, expiresAt)
      if (!disposed() && expiresAt > Date.now()) await notify(row)
    }
  }
}

export function attach(ctx, config, rpc) {
  const call = (op, data) => rpc('directory', { ...data, op })
  const directory = new Directory(ctx, config, legacyDirectory(ctx, config, call))
  // During staging, 2.0.4 has no device callback. Use the existing authorized
  // account read and expose only account mappings and devices to Base.
  directory.legacyDevices = async (user, serverId, query = '') => {
    if (disposed || !directory.manages(serverId)) return null
    const state = await rpc('status')
    if (state.version !== '2.0.4' || state.updating) return null
    const actor = authorize(ctx.auth, user, 'accounts.list', directory.targets)
    const rows = await rpc('admin', { actor, action: 'accounts.list', body: { query }, serverId })
    if (disposed || !directory.manages(serverId)) throw Error('维度账号服务已切换')
    return projectDevices(rows, serverId)
  }
  ctx.on('automation/actions', (add) =>
    add({
      id: 'dimensions.characters',
      title: '重置整组共享角色',
      kind: 'shared',
      access: 'dimensions.archives.import',
      version: 1,
    }),
  )

  const deliver = loginNotifications(ctx.paths.dataOf('dimensions-v2'))
  let busy = false,
    disposed = false
  const timer = setInterval(async () => {
    if (busy || disposed || !directory.enabled || directory.identity.loginMethod !== 'qq') return
    busy = true
    try {
      const qq = ctx.get('qqBind')
      if (!qq?.notifyDimensionLogin) return
      await deliver(
        await call('notifications'),
        (row) => qq.notifyDimensionLogin(row),
        () => disposed,
      )
    } catch {
      /* A login can still be queried and confirmed through QQ. */
    } finally {
      busy = false
    }
  }, 2000)
  timer.unref()
  ctx.effect(() => () => {
    disposed = true
    clearInterval(timer)
  })
  return directory
}
