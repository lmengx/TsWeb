import { createHash } from 'node:crypto'
import { privateIp } from './panel/world.js'
import { isIP } from 'node:net'

const fail = (message, status = 409) => Object.assign(Error(message), { status })
const keyId = (t) => createHash('sha256').update(t.bridgeKey).digest('hex')
export const same = (x, y) => x.id === y.id && x.serverId === y.serverId
export const baseEntries = (config, backends) =>
  config.targets.map((target) => ({ target, backend: backends[target.serverId] }))

// 2.0.3 recorded the enabled flag in the advanced policy, separate
// from the immutable installation and the list of later additions.
export function installedBindings(config, backends, pointer) {
  const entries = pointer?.bindings ?? [...baseEntries(config, backends), ...(pointer?.additions ?? [])]
  if (pointer?.bindings) return entries
  return entries.map(({ target, backend }) => {
    const row = pointer?.policy?.advanced?.settings?.targets?.find((t) => same(t, target))
    return {
      target: row ? { ...target, ...row, bridgeKey: target.bridgeKey, sscMode: target.sscMode } : target,
      backend,
    }
  })
}

// Only the game endpoint is user editable. REST and the signing identity
// are pinned to the installation for this server, independent of game DNS.
export function checkBindings(rows, listen, controlPort, managementKey) {
  const ids = new Set(),
    servers = new Set(),
    keys = new Set([managementKey]),
    ports = new Set(['127.0.0.1:' + controlPort])
  const validPort = (n) => Number.isInteger(n) && n > 0 && n <= 65535
  if (
    !validPort(listen.listenPort) ||
    !isIP(listen.listenHost) ||
    listen.listenPort === controlPort ||
    rows.length > 32
  )
    throw fail('入口地址或端口无效')
  function endpoint(host, port) {
    const id = host.toLowerCase() + ':' + port
    if (
      !validPort(port) ||
      ports.has(id) ||
      (port === listen.listenPort && [listen.listenHost, '127.0.0.1', 'localhost', '::1'].includes(host))
    )
      throw fail('入口、控制端或子服端口重复')
    ports.add(id)
  }
  for (const { target: t, backend: b } of rows) {
    const url = new URL(b.endpoint)
    if (
      url.protocol !== 'http:' ||
      url.origin !== b.endpoint ||
      !privateIp(url.hostname) ||
      !b.token ||
      !/^[a-f0-9]{64}$/.test(t.bridgeKey) ||
      keys.has(t.bridgeKey) ||
      ids.has(t.id) ||
      servers.has(t.serverId) ||
      !t.id ||
      !t.serverId ||
      t.serverId in Object.prototype ||
      !t.host ||
      (t.allowDirect && !t.backupUsers) ||
      (t.sscMode &&
        (!['local', 'client', 'shared', 'auto'].includes(t.sscMode) ||
          (t.sscMode === 'shared') !== !!t.archiveGroupId))
    )
      throw fail('无效的子服绑定')
    if (t.enabled && listen.identity.enabled && !listen.centerBaseUrl && b.hook === '')
      throw fail('请先为跨机子服设置中心回连地址')
    endpoint(t.host, t.port)
    endpoint(url.hostname, Number(url.port || 80))
    keys.add(t.bridgeKey)
    ids.add(t.id)
    servers.add(t.serverId)
  }
}

// Never trust a browser to supply REST credentials, a bridge identity or a
// storage mode. New bindings must have completed the installation handshake.
export function planBindings(previous, retired, before, after, addition) {
  const entries = [],
    pending = structuredClone(retired)
  const changed = [],
    detached = []
  let used = false
  for (const row of after.targets) {
    const old = previous.find((x) => same(x.target, row))
    let source = old
    if (!source && addition && same(addition.target, row)) {
      if (previous.some((x) => x.target.serverId === row.serverId)) throw fail('该子服已关联其他世界')
      if (
        pending.some(
          (x) =>
            x.target.serverId === row.serverId &&
            (x.pending || x.target.bridgeKey !== addition.target.bridgeKey),
        )
      )
        throw fail('旧绑定尚未完成撤销或密钥不一致')
      source = addition
      used = true
    }
    if (!source) throw fail('请先通过向导配对子服')
    const t = source.target
    const target = { ...t, ...row, bridgeKey: t.bridgeKey, backendReady: t.backendReady }
    target.sscMode = row.archiveGroupId ? 'shared' : t.archiveGroupId ? 'auto' : (t.sscMode ?? 'auto')
    const entry = { target, backend: source.backend }
    const ownership =
      !!old &&
      (t.enabled !== row.enabled ||
        (t.archiveGroupId ?? '') !== (row.archiveGroupId ?? '') ||
        before.identity.enabled !== after.identity.enabled)
    const address = t.host !== row.host || t.port !== row.port
    if (
      row.enabled &&
      (!old || ownership || address || t.allowDirect !== row.allowDirect || t.backupUsers !== row.backupUsers)
    ) {
      target.backendReady = false
      changed.push({
        entry,
        ownership,
        address,
        adding: !old,
        restoring: old?.target.enabled === false || pending.some((r) => same(r.target, target)),
      })
    }
    if (row.enabled && pending.some((r) => r.target.serverId === row.serverId && r.pending))
      throw fail('子服仍在等待撤销，完成后可重新启用')
    if (row.enabled)
      for (let i = pending.length - 1; i >= 0; i--)
        if (pending[i].target.serverId === row.serverId) pending.splice(i, 1)
    entries.push(entry)
  }
  if (addition && !used) throw fail('新增子服与配置不匹配')
  for (const { target, backend } of previous) {
    const next = entries.find((x) => same(x.target, target))
    if (next?.target.enabled || (!target.enabled && next)) continue
    if (!pending.some((x) => same(x.target, target))) {
      const record = { target, backend, pending: true }
      pending.push(record)
      detached.push(record)
    }
  }
  return { entries, retired: pending, changed, detached }
}

export async function bridgeCall(entry, route, body) {
  const url = new URL('/data/dimensions/' + route, entry.backend.endpoint)
  url.searchParams.set('token', entry.backend.token)
  const res = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(4500),
    ...(body
      ? {
          method: 'POST',
          body: new URLSearchParams(body),
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
        }
      : {}),
  })
  const data = await res.json()
  if (!res.ok || Number(data.status) !== 200) {
    const reasons = [
      '请先等待本服玩家退出，完成交接及授权回收',
      '目标存档来源与子服实际 SSC 开关不符',
      '本服存在待确认的角色存档，请先完成对账',
      '请等待直连登录完成后再调整策略',
      '绑定身份已变化，已保留当前配置',
      '桥接落盘身份已变化，禁止覆盖',
      '子服配对参数或账号策略无效',
      '桥接配置读写未完成，请核对原文件及权限',
    ]
    throw fail(reasons.includes(data.error) ? data.error : '子服拒绝调整，请检查在线人数、存档及桥接配对')
  }
  return data
}
export async function configurePeer(entry, config, controlPort, { revoke = false, dryRun = false } = {}) {
  const { target: t, backend: b } = entry
  const id = keyId(t)
  const managed = !!config.identity.enabled
  const body = {
    dimension: t.id,
    serverId: t.serverId,
    keyId: id,
    enabled: String(!revoke),
    dryRun: String(dryRun),
  }
  if (!revoke)
    Object.assign(body, {
      storage: t.archiveGroupId ? 'shared' : (t.sscMode ?? 'client'),
      group: t.archiveGroupId || '',
      direct: String(!!t.allowDirect),
      backup: String(!!t.backupUsers),
      managed: String(managed),
      hook:
        config.centerBaseUrl ||
        (b.hook === '' ? 'http://127.0.0.1' : (b.hook ?? 'http://127.0.0.1:' + controlPort)),
      guest: config.identity.guestGroup || 'guest',
    })
  let res
  for (let i = 0; ; i++) {
    try {
      res = await bridgeCall(entry, 'configure', body)
      break
    } catch (e) {
      // TShock can retain a just-closed signed probe until its next update.
      if (!dryRun || i >= 5 || e.message !== '请先等待本服玩家退出，完成交接及授权回收') throw e
      await new Promise((resolve) => setTimeout(resolve, 230))
    }
  }
  if (
    res.protocol !== 1 ||
    res.dimension !== t.id ||
    res.keyId !== id ||
    res.enabled !== !revoke ||
    (!revoke &&
      (res.managed !== managed ||
        (body.storage === 'auto'
          ? !['local', 'client'].includes(res.storage)
          : res.storage !== body.storage))) ||
    (dryRun && res.dryRun !== true)
  )
    throw fail('桥接未确认目标配置')
  return res
}
