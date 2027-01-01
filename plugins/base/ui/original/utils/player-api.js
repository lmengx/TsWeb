import { buildImportOps } from '../../../client/io-logic.js'
import { validateBanSeconds } from '../../../ban-duration.js'
import { sessionFeedback } from '../../../session-feedback.js'

const ticks = ms => ms * 10000 + 621355968000000000
const query = values => new URLSearchParams(Object.entries(values).filter(([, value]) => value !== undefined && value !== null)).toString()

export function createPlayerApi(host) {
  // 方法与请求体写成「条件展开」：没有 body 时不带任何 option（GET），有 body 时显式带 { method, json }。
  // 这样契约闸门（plugins/task-scheduler/test/api-contract.test.mjs）能静态看到两个键，与 flow.js 的写法一致。
  const call = (path, body, method = 'POST') => host.api(path, { ...(body === undefined ? {} : { method, json: body }) })
  const action = (name, values) => call(`/api/base/players/${name}?${query(values)}`)
  const playerDetail = name => call(`/api/base/players/by-name/detail?player=${encodeURIComponent(name)}`)
  const manage = (action, fields) => call('/api/base/players/manage', { ...fields, action, serverId: host.state.serverId })
  const document = async name => {
    const result = await playerDetail(name)
    return result.document || result
  }
  const patch = (name, ops) => call(`/api/base/players/${encodeURIComponent(name)}`, { ops }, 'PATCH')
  const hasPlugin = name => name === 'qq-bind' && host.canFeature
    ? ['qq-bind:qq', 'qq-bind:binding', 'qq-bind:qq-bind'].some(id => host.canFeature(id))
    : host.registry.pages.some(page => page.owner === name)
  const lookup = async names => hasPlugin('qq-bind') ? call('/api/qq-bind/lookup', { names }) : { qq: {}, nickname: {} }
  async function optionalLookup(names) {
    try {
      return await lookup(names)
    } catch (error) {
      return { qq: {}, nickname: {}, warning: `QQ 信息查询失败：${error.message}` }
    }
  }
  const online = async () => {
    const id = host.state.serverId
    const names = new Set()
    for (let page = 1; ; page++) {
      const result = await call('/api/base/players/list?onlineOnly=true' + (page === 1 ? '' : '&page=' + page + '&pageSize=100'))
      if (host.state.serverId !== id) throw new Error('服务器已切换')
      for (const user of result.users || []) if (user.IsOnline === true) names.add(user.Username)
      if (!(page * 100 < result.total)) return [...names]
      if (!result.users?.length) throw new Error('在线玩家分页不完整')
    }
  }
  async function request(url, body, method = 'GET') {
    const parsed = new URL(url, 'http://tsweb.local')
    const path = parsed.pathname
    const values = Object.fromEntries(parsed.searchParams)
    const b = body || {}
    const serverId = host.state.serverId
    const ensureCurrent = () => {
      if (serverId !== host.state.serverId) throw new Error('服务器已切换，请刷新后操作')
    }
    const name = b.player || b.username || b.name || b.account || values.player || values.username
    if (path === '/api/tshock/users') {
      const result = await call(`/api/base/players/list?${parsed.searchParams}`)
      const bindings = await optionalLookup((result.users || []).map(user => user.Username))
      return { ...result, warning: bindings.warning, users: (result.users || []).map(user => ({
        ...user, id: user.ID, name: user.Username, group: user.Usergroup,
        isOnline: !!user.IsOnline, hasCharacter: !!user.HasCharacter,
        qq: bindings.qq?.[user.Username], qqNickname: bindings.nickname?.[user.Username],
      })) }
    }
    if (path === '/api/tshock/userdata') {
      const detail = await playerDetail(name)
      const a = (detail.document || detail).account
      const bindings = await optionalLookup([a.username])
      return { status: '200', management: detail.management, supportsTimedBan: detail.supportsTimedBan === true, warning: bindings.warning, users: [{ ID: a.id, Username: a.username, Usergroup: a.group,
        Registered: a.registered, LastAccessed: a.lastAccess, UUID: a.uuid,
        UUIDs: Array.isArray(a.uuids) ? a.uuids : (a.uuid ? [a.uuid] : []),
        DevicesAvailable: a.devicesAvailable !== false,
        KnownIPs: JSON.stringify(a.knownIPs || []), QQ: bindings.qq?.[a.username],
      }] }
    }
    if (path === '/api/tshock/invsee' || path === '/api/tshock/stats') {
      const doc = await document(name)
      if (doc.exists === false || !doc.stats) throw new Error('该账号没有 SSC 角色数据，可从 PLR 存档导入角色')
      return path.endsWith('/stats') ? { status: '200', data: doc.stats }
        : { status: '200', inventory: { inventory: doc.inventory || [] } }
    }
    if (path === '/api/tshock/editinv') {
      const doc = await document(name)
      const slot = Number(b.slotIndex)
      if (!Number.isInteger(slot) || !doc.inventory?.[slot]) throw new Error('无效背包槽位')
      ensureCurrent()
      return patch(name, [{ op: 'replace', path: `/inventory/${slot}`, value: {
        ...doc.inventory[slot], netID: Number(b.itemId), stack: Number(b.stack), prefix: Number(b.prefix),
      } }])
    }
    if (path === '/api/tshock/stats/set') {
      const doc = await document(name)
      const ops = Object.entries(b).filter(([key]) => Object.hasOwn(doc.stats || {}, key))
        .map(([key, value]) => ({ op: 'replace', path: `/stats/${key}`, value }))
      if (!ops.length) throw new Error('没有可保存的角色属性')
      ensureCurrent()
      return patch(name, ops)
    }
    if (path === '/api/tshock/batch-edit') {
      const ops = buildImportOps(await document(name), b.data, b.clearUnspecified)
      if (!ops.length) throw new Error('没有可导入的角色数据')
      ensureCurrent()
      return patch(name, ops)
    }
    if (path === '/api/tshock/groups') return call('/api/base/groups/list')
    if (path === '/api/tshock/duplicateips') return action('duplicateips', values)
    if (path === '/api/tshock/activeusers') return { activeusers: (await online()).join('\t') }
    if (path === '/api/unverified/list') {
      const serverId = host.state.serverId
      const read = async path => {
        const data = await call(path)
        if (!Array.isArray(data.players)) throw new Error('接口未返回会话列表，请更新游戏服 Base 插件及对应认证组件')
        return data
      }
      const canIngress = host.canAction?.('dimensions.player-sessions.read')
      const [game, entry] = await Promise.allSettled([read('/api/base/players/unverified'),
        canIngress ? read(`/api/dimensions/player-sessions?serverId=${encodeURIComponent(serverId)}`) : Promise.resolve(null)])
      if (game.status === 'rejected' && (!canIngress || entry.status === 'rejected')) throw game.reason
      const result = game.status === 'fulfilled' ? game.value : { players: [] }
      const ingress = entry.status === 'fulfilled' ? entry.value : null
      const ids = new Set((ingress?.players || []).map(player => player.sessionId))
      const players = [...result.players.filter(player => !ids.has(player.authentication?.providerSessionId)), ...(ingress?.players || [])]
      const warning = [game.status === 'rejected' && `游戏服会话查询失败：${game.reason.message}；当前仅显示已读取的维度入口记录`,
        entry.status === 'rejected' && `维度入口会话查询失败：${entry.reason.message}`].filter(Boolean).join('；')
      return { ...result, warning, ingressBans: ingress?.bans || [], players: players.map(player => ({ ...player, feedback: sessionFeedback(player) })) }
    }
    if (path === '/api/unverified/action') {
      const target = b.source === 'dimensions' ? (b.action === 'login' ? '/api/dimensions/player-sessions/login' : '/api/dimensions/player-sessions/action')
        : (b.action === 'login' ? '/api/base/players/session-login' : '/api/base/players/session-action')
      return call(target, b)
    }
    if (path === '/api/tshock/command') return call('/api/base/players/command', { cmd: b.command })
    if (path === '/api/tshock/give-items') return call('/api/base/players/command', { give: b })
    if (['/api/player/password', '/api/player/kick', '/api/player/group'].includes(path)) return action(path.split('/').at(-1), b)
    if (path === '/api/tshock/ban') {
      const fields = { player: name, reason: b.reason }
      if (b.scopeRevision) fields.scopeRevision = b.scopeRevision
      if (Object.hasOwn(b, 'durationSeconds')) {
        const durationSeconds = validateBanSeconds(b.durationSeconds)
        return call('/api/base/players/timed-ban', { ...fields, durationSeconds })
      }
      return action('ban', fields)
    }
    if (path === '/api/tshock/unban') return action('unban', { ticket: b.ticket, fullDelete: false })
    if (path === '/api/tshock/clearcharacter') return manage('clear', { player: b.player, accountId: b.accountId })
    if (path === '/api/tshock/banlist') {
      const result = await call('/api/base/bans/list')
      return { status: '200', bans: (result.bans || []).map(ban => ({ ...ban,
        start_date_ticks: ticks(ban.startMs), end_date_ticks: ban.permanent ? 3155378976000000000 : ticks(ban.endMs),
        banning_user: ban.operator,
        ticket_number: ban.ticket,
      })) }
    }
    if (path === '/api/useradmin/message') return manage('message', b)
    if (path === '/api/useradmin/teleport') return manage('teleport', b)
    if (path === '/api/useradmin/delete') return manage('delete', { ...b, player: name })
    if (path === '/api/useradmin/rename' || path === '/api/useradmin/uuid') {
      const operation = path.split('/').at(-1)
      const fields = { ...b, player: name }
      if (b.mode === 'qq' || b.broadcast) {
        if (!b.accountId) throw new Error('请确认所选服务器及账号')
        const { targets, skipped } = await manage('targets', { ...fields, operation })
        ensureCurrent()
        const scope = targets.map(t => t.name + ' [' + t.serverId + '] #' + t.accountId).join('、')
        const skip = skipped.length ? '\n跳过 ' + skipped.join('、') : ''
        if (!confirm('确认这些同名账号属于同一玩家并同步修改？\n' + name + ' — ' + scope + skip +
          (operation === 'rename' ? '\n成功后同步 QQ 台账，跳过的服不会改名。' : ''))) throw new Error('已取消联动')
        fields.targets = targets
      }
      return manage(operation, fields)
    }
    if (path.startsWith('/api/bot/qq-')) {
      if (path.endsWith('qq-rebind')) {
        if (b.newPlayer && b.qq) throw new Error('请分两次修改绑定玩家和 QQ 号')
        if (b.newPlayer) return call('/api/qq-bind/transfer', b)
        return call('/api/qq-bind/rebind', b)
      }
      return call(path.replace('/api/bot/qq-', '/api/qq-bind/'), { ...b, serverId: host.state.serverId })
    }
    if (path === '/api/useradmin/batch') {
      if (b.action === 'unbind') return call('/api/qq-bind/batch', b)
      const failed = [], skipped = []
      const serverId = host.state.serverId
      let ok = 0
      for (const username of b.users || []) {
        try {
          if (host.state.serverId !== serverId) throw new Error('服务器已切换，已停止原服务器的批量操作')
          if (b.action === 'message') {
            await manage('message', { player: username, message: b.params.message })
          } else if (b.action === 'ban') {
            if (!b.params?.permanent && !b.params?.durationSeconds) throw new Error('请明确选择封禁期限')
            await request('/api/tshock/ban', { player: username, reason: b.params.reason,
              ...(b.params.permanent === true ? {} : { durationSeconds: b.params.durationSeconds }) })
          } else {
            if (!['group', 'password', 'kick'].includes(b.action)) throw new Error('未知批量操作')
            const data = await action(b.action, { ...b.params, player: username })
            if (b.action === 'kick' && data.online === false) { skipped.push(username); continue }
          }
          ok++
        } catch (error) { failed.push({ username, error: error.message }) }
      }
      return { ok, total: (b.users || []).length, failed, skipped }
    }
    if (path.startsWith('/api/presets/')) {
      const target = path.replace('/api/presets/', '/api/base/presets/')
      return method === 'DELETE' ? call(target, values) : call(target + parsed.search, body)
    }
    if (path.startsWith('/api/players/')) {
      const endpoint = path.slice('/api/players/'.length)
      const plr = { 'backend-save': 'save', 'backend-list': 'list', 'backend-download': 'file', 'backend-delete': 'delete' }[endpoint]
      if (plr) return call(`/api/base/plr/${plr}${parsed.search}`, body)
      if (endpoint === 'import-from-server') return action(endpoint, { player: name, path: b.path })
      if (endpoint === 'import') return call('/api/base/players/import', { player: name, plrBase64: b.plrBase64 })
      if (!['export', 'export-all', 'export-list'].includes(endpoint)) throw new Error('未知存档操作')
      return action(endpoint, { ...values, player: name })
    }
    if (path === '/api/online/player') return call(`/api/online-stats/playtime?${query({ username: values.name, year: values.year })}`)
    if (path === '/api/online/hourly') return call(`/api/online-stats/hourly${parsed.search}`)
    if (path === '/api/ip-lookup') return call(`/api/base/ip-lookup${parsed.search}`)
    if (path === '/api/tshock/user/create') return manage('create', { ...b, player: b.username })
    if (path === '/api/tshock/clear-preview') return manage('preview', {})
    if (path === '/api/tshock/clearallcharacter') return manage('clearAll', b)
    throw new Error(`未提供此操作：${path}`)
  }
  const response = async (url, body, method) => {
    const serverId = host.state.serverId
    const data = await request(url, body, method)
    if (method === 'GET' && serverId !== host.state.serverId) throw new Error('服务器已切换，请重新读取数据')
    return { ok: true, json: async () => data }
  }
  return { get: url => response(url), post: (url, body) => response(url, body, 'POST'), del: url => response(url, undefined, 'DELETE') }
}
