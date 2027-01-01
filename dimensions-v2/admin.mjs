import { playerSessions, sessionAction, unbanSession } from '../plugins/dimensions/player-sessions.js'
import { SessionBans } from '../plugins/dimensions/session-bans.js'
import { fail, validateConfig, defaults } from '../plugins/dimensions/config.js'
import { assertPlayerName } from '../plugins/dimensions/name-policy.js'
import { effect } from './replica.mjs'

// Account updates serialize with login, handoff and departure. A rename ends
// the old writer. Other edits leave the current session and character intact.
async function releaseForRename(accounts, runtime, session, sourceBarrier) {
  const { accountId, sessionId, targetId, fence } = session
  const state = accounts.observations.get(sessionId)
  if (session.kind === 'direct' || !targetId || !state) {
    const target = accounts.service.state.config.targets.find((t) => t.id === targetId)
    if (session.kind === 'proxy' && (target?.archiveGroupId || target?.sscMode === 'local'))
      throw fail(409, '无法确认原服角色，请等待离服交档后再改名')
    return accounts.flush(session, true)
  }
  if (state.fence !== fence || state.targetId !== targetId) throw fail(409, '原服会话已变化')
  if (state.detached) return accounts.flush(session, true, true)
  const client = runtime.clients.get(sessionId)
  const meta = client && runtime.meta(client)
  if (!client?.connected || !client.ingame || !meta?.networkReady || meta.pending || meta.preparing ||
      client.disconnecting || client.socket.destroyed || !client.server.socket.writable)
    throw fail(409, '玩家仍在进服或交档，请稍后重试')
  if (client.bufferPacket?.length || state.chest >= 0 || state.openingUntil > Date.now())
    throw fail(409, '请等待游戏消息完整并关闭箱子后再改名')

  const socket = client.server.socket
  meta.preparing = true
  try {
    await sourceBarrier({ sessionId }, true)
    if (accounts.center.sessions.get(accountId) !== session || session.fence !== fence ||
        session.targetId !== targetId || runtime.clients.get(sessionId) !== client ||
        client.socket.destroyed || client.disconnecting || client.server.socket !== socket || !socket.writable)
      throw fail(409, '改名前原服会话已变化')
    // Use the maintenance loadout check and freeze before closing the TCP leg.
    state.maintenancePending = true
    try {
      await accounts.flush(session)
    } catch (error) {
      if (!error.sourceRetained) runtime.disconnect(client, '改名交档未确认，请核对存档后重连')
      throw error
    } finally {
      delete state.maintenancePending
    }
    if (runtime.clients.get(sessionId) === client) runtime.kick(sessionId)
  } finally {
    meta.preparing = false
  }
}

// Local control RPC only. The TSWeb adapter checks the signed-in actor and
// all target scopes before dispatch. Workers never receive web credentials.
export function management(service, accounts, runtime, initialBans, sourceBarrier) {
  const bans = new SessionBans('.')
  bans.rows = initialBans
  bans.persist = (rows) => effect('storeBans', rows)
  const authorized = (user) =>
    user?.usergroup === 'superadmin' ||
    (user?.dimensionGrant === true &&
      Array.isArray(user.serverIds) &&
      service.state.config.targets.every((t) => user.serverIds.includes(t.serverId)))
  Object.assign(service, {
    accounts,
    sessionBans: bans,
    importLedger: (body) => ({ records: Object.fromEntries(body.owners ?? []) }),
    active() {
      if (accounts.closed) throw fail(503, '服务已停止')
    },
    assertScope(user) {
      if (!authorized(user)) throw fail(403, '需要维度管理权限')
    },
  })
  service.ctx.auth = {
    access: { hasModule: authorized, module: (id) => id },
    canAccessServer: (user, id) =>
      authorized(user) && (user.usergroup === 'superadmin' || user.serverIds.includes(id)),
  }
  service.supervisor.status = { phase: 'running' }
  runtime.setSessionBans(bans.list())
  return async ({ action, body = {}, actor, serverId }) => {
    service.assertScope(actor)
    switch (action) {
      case 'player-sessions.read':
        return playerSessions(service, serverId, actor)
      case 'player-sessions.action':
      case 'player-sessions.login':
        return sessionAction(service, body, actor, action.endsWith('.login'))
      case 'player-sessions.unban':
        return unbanSession(service, body, actor)
      case 'node.status': {
        const t = service.state.config.targets.find((t) => t.id === body.id)
        if (!t) throw fail(404, '节点不存在')
        return service.remote(t.serverId, '/data/dimensions/status')
      }
      case 'admission.read':
      case 'admission.save': {
        // MaxSlots belongs to TShock, including when this route is disabled.
        const target = service.state.config.targets.find((t) => t.id === body.targetId)
        if (!target) throw fail(404, '子服不存在')
        let posted
        if (action.endsWith('.save')) {
          const { revision, maxSlots, reservedSlots, serverFullReason } = body
          if (
            !/^[a-f0-9]{64}$/.test(revision) ||
            !Number.isInteger(maxSlots) ||
            maxSlots < 1 ||
            maxSlots > 255 ||
            !Number.isInteger(reservedSlots) ||
            reservedSlots < 0 ||
            reservedSlots > 255 ||
            typeof serverFullReason !== 'string' ||
            !serverFullReason.trim() ||
            serverFullReason.length > 500
          )
            throw fail(400, '人数上限参数无效')
          posted = { revision, maxSlots, reservedSlots, serverFullReason }
        }
        return service.remote(target.serverId, '/data/dimensions/settings', posted)
      }
      case 'accounts.list':
      case 'accounts.create':
      case 'accounts.update':
      case 'accounts.bind':
      case 'accounts.preview':
      case 'accounts.import':
      case 'archives.info':
      case 'archives.import': {
        const op = action.replace('accounts.', '').replace('archives.', 'archive-')
        if (op === 'update' && body.name !== undefined) {
          service.active()
          assertPlayerName(body.name, fail)
          return accounts.accountJob(body.id, async () => {
            const { center } = accounts
            const current = center.account(body.id)
            const session = center.sessions.get(body.id)
            if (body.name !== current.name && session) {
              if (center.find(body.name)) throw fail(409, '玩家名已被占用')
              await releaseForRename(accounts, runtime, session, sourceBarrier)
              center.logout(body.id, session.sessionId)
              if (center.sessions.has(body.id)) throw fail(409, '旧账号会话尚未结束')
            }
            return { account: await center.update(body.id, body) }
          })
        }
        if (
          ['import', 'archive-import'].includes(op) &&
          Object.keys(accounts.center.state.automationLocks ?? {}).length
        )
          throw fail(409, '自动化维护完成后才能导入')
        return accounts.admin(op, body, actor)
      }
      default:
        throw fail(400, '未知管理操作')
    }
  }
}

export function publicConfig(config, revision) {
  const normalized = {
    ...defaults(),
    ...config,
    revision,
    targets: config.targets.map((t) => ({ hidden: false, distributionValue: 10, ...t })),
  }
  return validateConfig(normalized)
}
