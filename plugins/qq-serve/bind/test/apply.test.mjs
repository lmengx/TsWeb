import { businessAuth } from '../../../accounts/test/business-auth.mjs'
/**
 * 装配级集成测试（真实 cordis Context + 真实 apply + 真实 HTTP）
 *
 * 验证 P1/P2 的装配是否成立：
 *   - apply 能注册 5 个绑定域能力与内置 legacy-http 适配器
 *   - /api/bot 路由真的挂在 webServer.app 上，且托管了台账/配置/下发
 *   - 走真实 HTTP 的「机器人绑定」全链路：查角色 → 写台账 → 下发快照
 *   - 错误路径同样走通（角色不存在 404 / 服务器未装 DLL → 501 serverHalfMissing）
 *
 * 注意：本测试**不启动任何服务器进程**，只在测试进程内挂一个 express 实例。
 * 运行：node test/apply.test.mjs
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import express from 'express'
import bcrypt from 'bcryptjs'
import { credentialFingerprint, receiveCredentialLogin } from '../credentials.js'
import { Context } from '@deepseek-ai/cordis'

const TOKEN = 'integration-bot-token'

let dataDir
let app
let server
let base
let ctx
let svc
/** apply 返回的释放钩子 */
let dispose
let terminalHandlers = {}
/** 模拟"先于 qq-bind 加载的插件"：用 ctx.inject 注册能力，验证晚到补注册 */
let lateInject = { ran: false }
/** 记录宿主对游戏服的调用 */
let calls
/** 每台假服务器的行为可单独覆盖 */
const qqStreams = new Map()
let fakeServers

before(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), 'qqbind-apply-'))
  process.env.TSWEB_QQBIND_TOKEN = TOKEN

  app = express()
  app.use(express.json({ limit: '100mb' }))
  calls = []

  ctx = new Context()
  ctx.webServer = { app }
  ctx.auth = businessAuth({
    verifyAuth: () => (req, res, next) => next(),
    requireAdmin: () => (req, res, next) => next(),
  })
  ctx.paths = { dataOf: (n) => path.join(dataDir, n) }
  ctx.logger = { info() {}, warn() {}, error() {} }

  // 三台假服务器：缺失标志按路径前缀生效（"装了 Base、没装 QqBind"是现实中的常见组合）
  fakeServers = {
    s1: {
      raw: { id: 's1', name: '一服', host: '127.0.0.1', port: 7777, token: 'token-s1', enabled: true },
      findAccount: { found: true, passwordHash: '$2y$hash-from-tshock', uuid: 'a'.repeat(32), online: false },
      halfMissing: false, // 没装 QqBind.dll
      baseMissing: false, // 没装 Base.dll
    },
    s2: {
      raw: { id: 's2', name: '二服', host: '127.0.0.1', port: 7778, token: 'token-s2', enabled: true },
      halfMissing: true,
      baseMissing: true,
    },
    s3: {
      raw: { id: 's3', name: '三服', host: '127.0.0.1', port: 7779, token: 'token-s3', enabled: true },
      halfMissing: false, // 装了 QqBind.dll（UUID 落盘走本件端点，见 gameOps.syncCredentialsToServer 注释）
      baseMissing: false,
    },
  }

  ctx.servers = {
    list: async () => Object.values(fakeServers).map((s) => ({ ...s.raw })),
    getRaw: (id) => (fakeServers[id] ? { ...fakeServers[id].raw } : null),
  }
  app.get('/qq-bind/events', (req, res) => {
    const id = req.headers.authorization === 'Bearer ' + 'a'.repeat(64) ? 's1' : 's3'
    assert.equal(req.headers.authorization, 'Bearer ' + (id === 's1' ? 'a' : 'b').repeat(64))
    res.setHeader('Content-Type', 'text/event-stream')
    res.write('event: connected\ndata: {}\n\n')
    qqStreams.set(id, res)
    req.on('close', () => { if (qqStreams.get(id) === res) qqStreams.delete(id) })
  })
  server = app.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  base = `http://127.0.0.1:${server.address().port}`
  ctx.tshock = {
    baseUrl: srv => `${base}/?serverId=${srv.id}`,
    fetchFor: async (srv, pathname, params) => {
      calls.push({ kind: 'GET', server: srv.id, pathname, params })
      const fake = fakeServers[srv.id]
      if (fake.halfMissing && pathname.startsWith('/data/qq/')) return { ok: false, status: 404, data: {} }
      if (fake.baseMissing && pathname.startsWith('/data/base/')) return { ok: false, status: 404, data: {} }
      if (fake.baseMissing && pathname.startsWith('/v2/')) return { ok: false, status: 404, data: {} }
      if (pathname === '/data/qq/connect') return { ok: true, status: 200, data: { protocol: 2, port: server.address().port, key: (srv.id === 's1' ? 'a' : 'b').repeat(64) } }
      if (pathname === '/data/qq/snapshot') return { ok: true, status: 200, data: { applied: true, protocol: 2, hash: params.hash } }
      if (pathname === '/data/qq/uuid') {
        // 本件端点：落盘 UUID（kick 由游戏服半按账号名匹配已登录角色后自行执行）
        return { ok: true, status: 200, data: { ok: true, username: params.username } }
      }
      if (pathname === '/data/qq/find-account') {
        const wanted = String(params.name || '').toLowerCase()
        if (wanted === 'steve') return { ok: true, status: 200, data: fake.findAccount }
        if (wanted === 'onlineguy') {
          // 该角色只在 s1 存在：s3 虽然装了 QqBind.dll 但没有这个账号
          if (srv.id !== 's1') return { ok: true, status: 200, data: { found: false } }
          return {
            ok: true,
            status: 200,
            data: {
              found: true,
              passwordHash: '$2y$hash-online',
              uuid: '0'.repeat(32),
              group: 'default',
              online: true,
              onlineUuid: 'abcdef0123456789abcdef0123456789',
            },
          }
        }
        return { ok: true, status: 200, data: { found: false } }
      }
      if (pathname === '/data/qq/player-data') {
        return {
          ok: true,
          status: 200,
          data: { found: true, player: params.name, group: 'vip', registered: '2026-01-01', deaths: 3, fishing_quests: 5 },
        }
      }
      return { ok: true, status: 200, data: { ok: true } }
    },
    postFor: async (srv, pathname, body) => {
      calls.push({ kind: 'POST', server: srv.id, pathname, body })
      const fake = fakeServers[srv.id]
      if (fake.halfMissing && pathname.startsWith('/data/qq/')) return { ok: false, status: 404, data: {} }
      return { ok: true, status: 200, data: { ok: true, version: body && body.version, count: (body && body.records || []).length } }
    },
  }

  // 终端命令用的假服务（可选服务：本件用可选访问，不写进 inject）
  terminalHandlers = {}
  ctx.terminal = {
    register(cmdName, desc, fn) {
      terminalHandlers[cmdName] = fn
    },
  }

  // 关键：在 qq-bind 之前注册（模拟 servers/online-stats 先加载的真实顺序）。
  // 这正是 servers/online-stats 里用的写法：ctx.inject 让"服务晚到"也能补注册。
  lateInject = { ran: false }
  ctx.inject(['qqBind'], (c) => {
    lateInject.ran = true
    const off = c.qqBind.registerCapability(
      'server.list',
      async () => ({ servers: [{ id: 's1', name: '主服', enabled: true, note: '' }] }),
      { legacy: { path: '/api/bot/servers', method: 'get' }, description: '服务器列表' },
    )
    return off
  })
  assert.equal(lateInject.ran, false, 'qqBind 尚未出现，注入回调不应提前执行')

  const mod = await import('../index.js')
  assert.equal(mod.name, 'qq-bind')
  assert.deepEqual(mod.inject, ['webServer', 'auth', 'servers', 'tshock', 'paths'])
  dispose = mod.apply(ctx)
  assert.equal(typeof dispose, 'function', 'apply 必须返回释放钩子（宿主在卸载时调用）')
  await ctx.qqBind.ready
  svc = ctx.qqBind

  await Promise.allSettled(Object.values(fakeServers).map(s => svc.channels.ensure(s.raw)))
  await svc._ensurePushed()

})

after(async () => {
  delete process.env.TSWEB_QQBIND_TOKEN
  dispose?.()
  for (const stream of qqStreams.values()) stream.end()
  if (server) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)) }
  await rm(dataDir, { recursive: true, force: true })
})

function bot(pathname, body, { token = TOKEN, method = 'POST' } = {}) {
  const sep = pathname.includes('?') ? '&' : '?'
  return fetch(`${base}${pathname}${sep}token=${token}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: method === 'POST' ? JSON.stringify(body || {}) : undefined,
  })
}

/** 一次读完响应体（避免 text() 与 json() 二次读取同一 Response） */
async function readJson(res) {
  const text = await res.text()
  let data = null
  try {
    data = JSON.parse(text)
  } catch {
    data = null
  }
  return { status: res.status, data, text }
}

test('装配：能力、适配器、服务与数据目录齐备', async () => {
  const names = svc.capabilities.list().map((c) => c.name).sort()
  // 本件自带的是绑定域能力；server.list 由测试里"先加载的插件"注册（见 P6 端到端用例），
  // 它出现在这里恰好证明能力注册表是跨插件共享的（本件不反向依赖业务插件）。
  assert.deepEqual(names, [
    'binding.bind',
    'binding.changePassword',
    'binding.register',
    'binding.resolve',
    'binding.status',
    'nickname.claim',
    'nickname.report',
    'server.list',
  ])
  const adapters = svc.adapters.list()
  assert.equal(adapters.length, 1)
  assert.equal(adapters[0].name, 'legacy-http')
  assert.equal(adapters[0].capabilities[0], '*')
  assert.equal(svc.ledger.size, 0)

  // 配置首次运行应落盘，token 来自环境变量
  const cfg = JSON.parse(await readFile(path.join(dataDir, 'qq-bind', 'bind-config.json'), 'utf8'))
  assert.equal(cfg.adapters['legacy-http'].token, TOKEN)
  assert.equal(cfg.snapshot.pushOnChange, true)
})

test('装配：/api/bot 中间件与管理路由都以可观测行为生效', async () => {
  // 用行为断言而不是 Express 内部结构（Express 5 已把 app._router 改为 app.router）
  const botUnknown = await readJson(await bot('/api/bot/not-a-real-command', {}))
  assert.equal(botUnknown.status, 404, botUnknown.text)
  assert.match(botUnknown.data.error, /未知的机器人命令/, '/api/bot 中间件未挂载')

  // 未带令牌访问任何路径都先 401（不泄漏"哪些能力已注册"）
  const botNoToken = await readJson(await fetch(`${base}/api/bot/not-a-real-command`, { method: 'POST' }))
  assert.equal(botNoToken.status, 401, '鉴权必须先于路径匹配')
  assert.equal(botNoToken.data.error, '机器人密钥不正确')

  // 用无副作用的参数校验路径验证路由已通（避免污染台账）
  const bind = await readJson(await fetch(`${base}/api/qq-bind/bind`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  }))
  assert.equal(bind.status, 400, bind.text)
  assert.match(bind.data.error, /缺少参数: qq/)

  for (const p of ['/api/qq-bind/list', '/api/qq-bind/status', '/api/qq-bind/config']) {
    const res = await fetch(`${base}${p}`)
    assert.equal(res.status, 200, `管理路由未生效：${p}`)
    assert.equal(typeof (await res.json()), 'object')
  }
})

test('管理接口：逐列编辑/清空、昵称覆盖缓存、密码只写及修订冲突', async () => {
  const username = 'AdminEditorTest'
  const identity = { provider: 'qq-official', appId: '123', subject: 'ADMIN_EDITOR_OPENID' }
  await svc.ledger.bind({ username, identity, passwordHash: 'do-not-expose' })
  await svc.ledger.enrichOfficialIdentity({ identity, qq: '987654' })
  await svc.nicknameStore().saveNicknames([{ qq: '987654', nickname: '缓存昵称' }])
  const get = async () => {
    const response = await fetch(`${base}/api/qq-bind/record?username=${username}`)
    assert.equal(response.status, 200)
    return response.json()
  }
  const initial = await get()
  assert.equal(initial.record.nickname, '缓存昵称')
  assert.equal(initial.record.hasPasswordHash, true)
  assert.equal(JSON.stringify(initial).includes('do-not-expose'), false)
  const post = payload => fetch(`${base}/api/qq-bind/record`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
  const result = await post({ username, revision: initial.record.revision, changes: { openId: '', nickname: '', passwordHash: '' } })
  assert.equal(result.status, 200, await result.clone().text())
  const saved = await result.json()
  assert.equal(saved.record.appId, '123'); assert.equal(saved.record.openId, '')
  assert.equal(saved.record.hasPasswordHash, false)
  assert.equal(svc.ledger.getByIdentity(identity), null)
  const listed = await (await fetch(`${base}/api/qq-bind/list?keyword=${username}`)).json()
  assert.equal(listed.rows[0].nickname, '')
  assert.equal(Object.hasOwn(listed.rows[0], 'passwordHash'), false)
  const stale = await post({ username, revision: initial.record.revision, changes: { qq: '' } })
  assert.equal(stale.status, 409)
  assert.equal((await get()).record.qq, '987654')
  const cleared = await post({ username, revision: saved.record.revision, changes: { appId: '', qq: '', boundAt: '', updatedAt: '', source: '', uuid: '' } })
  assert.equal(cleared.status, 200, await cleared.clone().text())
  const empty = await (await fetch(`${base}/api/qq-bind/list?status=empty&keyword=${username}`)).json()
  assert.equal(empty.total, 1); assert.equal(empty.rows[0].username, username)
  await svc.ledger.remove(username)
})

test('端到端：机器人「绑定」→ 查角色 → 写台账 → 下发快照', async () => {
  // 逐服开关默认全 false（对齐旧版 backend/config.js:171-172）：显式开启 s1、保持 s2 关闭，
  // 以验证"哈希只发给开了 syncCredentials 的服"
  const cfgRes = await fetch(`${base}/api/qq-bind/config`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      updates: {
        'servers.s1.syncCredentials': true,
        'servers.s2.syncCredentials': false,
      },
    }),
  })
  assert.equal(cfgRes.status, 200, await cfgRes.text())

  calls.length = 0
  const res = await readJson(await bot('/api/bot/bind', { qq: '10001', player: 'steve' }))
  assert.equal(res.status, 200, res.text)
  const data = res.data

  assert.equal(data.success, true)
  assert.equal(data.player, 'steve', '角色名按用户输入回显（旧版卡片读 res.data.player）')
  assert.equal(data.server, '一服')
  assert.equal(data.qq, '10001')
  assert.equal(data.uuidSync, null, '角色离线时不做 UUID 同步')

  // 台账已落盘
  assert.equal(svc.ledger.size, 1)
  assert.equal(svc.getByQq('10001').username, 'steve')
  const onDisk = JSON.parse(await readFile(path.join(dataDir, 'qq-bind', 'bindings.json'), 'utf8'))
  assert.equal(onDisk.records.steve.qq, '10001')
  assert.equal(onDisk.records.steve.passwordHash, '$2y$hash-from-tshock', '免密哈希来自游戏服')

  // s1/s3 建立独立 QQ 通道后推送；s2 缺少 DLL，在连接协商时返回 501。
  const pushes = calls.filter((c) => c.pathname === '/data/qq/snapshot')
  assert.equal(pushes.length, 2)
  // 传输契约：分块 GET；每块的 payload 是该块的**记录数组**，
  // 元数据（version/chunk/chunks/total/开关）在 query 参数里
  const parsed = pushes.map((p) => ({ server: p.server, records: JSON.parse(p.params.payload), params: p.params }))
  const toS1 = parsed.find((p) => p.server === 's1')
  const toS2 = parsed.find((p) => p.server === 's3')
  assert.equal(toS1.records.length, 1)
  assert.equal(toS1.records[0].username, 'steve')
  assert.equal(toS1.records[0].passwordHash, '$2y$hash-from-tshock')
  assert.equal(toS1.params.syncCredentials, 1)
  assert.equal(toS1.params.chunks, 1, '单条记录只推一块')
  assert.equal(toS1.params.total, 1)
  assert.equal(toS2.records[0].passwordHash, '', '未开 syncCredentials 的服不下发哈希')

  const failed = data.snapshot.servers.find((s) => s.id === 's2')
  assert.equal(failed.ok, false)
  assert.equal(failed.serverHalfMissing, true, '未装 QqBind.dll 必须如实标注，不能假装成功')
  assert.equal(data.snapshot.ok, false, '有服未成功时整体 ok=false（不静默）')
})

test('端到端：1:1 约束与旧版文案（重复绑定被拒）', async () => {
  const again = await readJson(await bot('/api/bot/bind', { qq: '10001', player: 'steve' }))
  assert.equal(again.status, 409)
  assert.equal(again.data.error, '该 QQ 已绑定角色')

  const other = await readJson(await bot('/api/bot/bind', { qq: '10002', player: 'STEVE' }))
  assert.equal(other.status, 409)
  assert.match(other.data.error, /该角色已绑定 QQ：10001/)
})

test('绑定在线角色只导入已保存凭据；验证后的 SSE 更新后台并下发到来源服', async () => {
  svc.config.servers.s3 = { syncCredentials: true, kickDuplicate: true }
  calls.length = 0
  const res = await readJson(await bot('/api/bot/bind', { qq: '30001', player: 'onlineguy' }))
  assert.equal(res.status, 200, res.text)
  assert.equal(res.data.uuidSync, null)
  const rec = svc.ledger.secretsOf('onlineguy')
  assert.equal(rec.uuid, '0'.repeat(32), '未验证的在线设备不能覆盖已保存 UUID')
  assert.equal(calls.filter(c => c.pathname === '/data/qq/uuid').length, 0)
  calls.length = 0
  const event = { serverId: 's1', data: { username: rec.username, qq: rec.qq,
    fingerprint: credentialFingerprint(rec), uuid: 'b'.repeat(32) } }
  assert.equal(await receiveCredentialLogin(svc, event), true)
  assert.equal(svc.ledger.secretsOf('onlineguy').uuid, event.data.uuid)
  const source = calls.find(c => c.pathname === '/data/qq/snapshot' && c.server === 's1')
  assert.equal(JSON.parse(source.params.payload).find(r => r.username === 'onlineguy').uuid, event.data.uuid)
  const kick = calls.filter(c => c.pathname === '/data/qq/uuid')
  assert.equal(kick.length, 1)
  assert.deepEqual(kick[0].params, { username: 'onlineguy', operation: 'kick', kick: 1 })
  assert.equal(await receiveCredentialLogin(svc, event), false, '拒绝旧凭据事件')
  const now = svc.ledger.secretsOf('onlineguy')
  qqStreams.get('s1').write('event: qq-credentials.uuid\ndata: ' + JSON.stringify({
    username: now.username, qq: now.qq, fingerprint: credentialFingerprint(now), uuid: 'ccdd',
  }) + '\n\n')
  const deadline = Date.now() + 3000
  while (svc.ledger.secretsOf('onlineguy').uuid !== 'ccdd' && Date.now() < deadline)
    await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(svc.ledger.secretsOf('onlineguy').uuid, 'ccdd', '独立 QQ SSE 必须实际更新台账')

  await svc.unbind({ username: 'onlineguy' })
})

test('端到端：角色不存在 → 404；全服未装 DLL → 501 + serverHalfMissing', async () => {
  const missing = await readJson(await bot('/api/bot/bind', { qq: '20001', player: 'Nobody' }))
  assert.equal(missing.status, 404, missing.text)
  assert.match(missing.data.error, /所有可查询的服务器中都不存在/)
  assert.match(missing.data.error, /另有 1 台服务器未能查询/, '部分服查不到时应如实标注')

  // 三台服都没装 QqBind.dll → 一台都没答上来，必须报 501 而不是"角色不存在"
  const saved = { s1: fakeServers.s1.halfMissing, s3: fakeServers.s3.halfMissing }
  fakeServers.s1.halfMissing = true
  fakeServers.s3.halfMissing = true
  const half = await readJson(await bot('/api/bot/bind', { qq: '20002', player: 'Nobody' }))
  assert.equal(half.status, 501, half.text)
  assert.equal(half.data.serverHalfMissing, true)
  fakeServers.s1.halfMissing = saved.s1
  fakeServers.s3.halfMissing = saved.s3
})

test('端到端：绑定后可查「我的信息」（卡片所需字段齐全）', async () => {
  const res = await readJson(await bot('/api/bot/player-info?qq=10001', null, { method: 'GET' }))
  assert.equal(res.status, 200, res.text)
  const data = res.data
  assert.equal(data.username, 'steve')
  assert.equal(data.qq, '10001')
  assert.equal(data.game.group, 'vip')
  assert.equal(data.game.fishing_quests, 5)
  assert.equal(data.playtime.unavailable, true, '未装 online-stats 时应如实标注不可用')
  assert.ok(data.playtime.hint)

  const unbound = await readJson(await bot('/api/bot/player-info?qq=99999', null, { method: 'GET' }))
  assert.equal(unbound.status, 403)
  assert.equal(unbound.data.needBind, true)
})

test('改密直接更新后台哈希并下发；各服不需要先存在本地账号', async () => {
  calls.length = 0
  const res = await readJson(await bot('/api/bot/change-password', { qq: '10001', password: 'newpass123' }))
  assert.equal(res.status, 200, res.text)
  assert.ok(res.data.servers.includes('一服'))
  assert.equal(res.data.failed.length, 1)
  assert.match(res.data.failed[0].error, /QqBind\.dll/)
  assert.equal(calls.filter(c => c.pathname === '/data/base/players/password').length, 0)
  assert.equal(await bcrypt.compare('newpass123', svc.ledger.secretsOf('steve').passwordHash), true)
  assert.ok(calls.some(c => c.pathname === '/data/qq/snapshot'))
})

test('全部游戏服不可用时仍能中心注册与改密，不查本地重名、不预建游戏账号', async () => {
  const saved = Object.values(fakeServers).map(s => s.halfMissing)
  try {
    for (const fake of Object.values(fakeServers)) fake.halfMissing = true
    calls.length = 0
    const result = await svc.registerPlayer({ qq: '40001', player: 'FreshHero' })
    assert.equal(result.created, true)
    assert.deepEqual(result.servers, [])
    assert.equal(calls.some(c => c.pathname === '/v2/users/create'), false)
    assert.equal(calls.some(c => c.pathname === '/data/qq/find-account'), false)
    assert.equal(result.snapshot.ok, false)
    assert.match(svc.ledger.secretsOf('FreshHero').passwordHash, /^\$2[aby]\$/)
    assert.equal(svc.ledger.secretsOf('FreshHero').uuid, '')
    for (const fake of Object.values(fakeServers)) fake.halfMissing = true
    const changed = await svc.changePassword({ qq: '40001', password: 'offline-password' })
    assert.equal(changed.failed.length, 3)
    assert.equal(await bcrypt.compare('offline-password', svc.ledger.secretsOf('FreshHero').passwordHash), true)
  } finally {
    Object.values(fakeServers).forEach((fake, i) => { fake.halfMissing = saved[i] })
    if (svc.ledger.getByUsername('FreshHero')) await svc.unbind({ username: 'FreshHero' })
  }
})

test('端到端：管理接口受保护且可用（列表/状态/配置）', async () => {
  const list = await fetch(`${base}/api/qq-bind/list`)
  assert.equal(list.status, 200)
  const listData = await list.json()
  assert.equal(listData.total, 1)
  assert.equal(listData.rows[0].username, 'steve')

  const status = await fetch(`${base}/api/qq-bind/status`)
  assert.equal(status.status, 200)
  const statusData = await status.json()
  assert.equal(statusData.ledger.count, 1)
  assert.equal(statusData.adapters[0].name, 'legacy-http')
  assert.ok(statusData.snapshot.servers.length >= 1)
  assert.notEqual(statusData.config.adapters['legacy-http'].token, TOKEN, '状态接口必须脱敏令牌')
  assert.equal(statusData.config.adapters['legacy-http'].tokenSet, true)

  const config = await fetch(`${base}/api/qq-bind/config`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: 'binding.allowSelfRegister', value: true }),
  })
  assert.equal(config.status, 200)
  assert.equal((await config.json()).config.binding.allowSelfRegister, true)
  const reread = JSON.parse(await readFile(path.join(dataDir, 'qq-bind', 'bind-config.json'), 'utf8'))
  assert.equal(reread.binding.allowSelfRegister, true, '配置变更必须落盘')
})

test('端到端：解绑只删绑定关系（旧版语义），并再下发一次快照', async () => {
  calls.length = 0
  const res = await fetch(`${base}/api/qq-bind/unbind`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'steve' }),
  })
  assert.equal(res.status, 200, await res.text())
  assert.equal(svc.ledger.size, 0)
  const pushes = calls.filter((c) => c.pathname === '/data/qq/snapshot')
  assert.equal(JSON.parse(pushes[0].params.payload).length, 0, '快照应变为空（旧版：整份替换）')
})

test('审计：绑定/解绑/配置变更都留痕', async () => {
  const denied = await fetch(`${base}/api/bot/votes?token=never-log-this-value`, { headers: { 'User-Agent': 'legacy-responder-test' } })
  assert.equal(denied.status, 401)
  // The adapter was mounted before service.ready populated audit. Trace must still be written.
  await new Promise(resolve => setTimeout(resolve, 20))
  const rows = await svc.audit.tail(50)
  const rejection = rows.find(row => row.action === 'qqbind.bot.reject' && row.userAgent === 'legacy-responder-test')
  assert.ok(rejection)
  assert.match(rejection.remoteAddress, /127\.0\.0\.1/)
  assert.equal(rejection.path, 'GET /api/bot/votes')
  assert.doesNotMatch(JSON.stringify(rejection), /never-log-this-value/)
  const actions = rows.map((r) => r.action)
  for (const a of ['qqbind.bind', 'qqbind.unbind', 'qqbind.config.set']) {
    assert.ok(actions.includes(a), `审计缺少 ${a}（实际：${actions.join(',')}）`)
  }
})

test('配置变更立即下发快照（改动已体现在载荷里），不依赖对账周期', async () => {
  // 先关闭周期对账：证明"立即下发"不是靠对账定时器兜的
  const off = await fetch(`${base}/api/qq-bind/config`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: 'snapshot.reconcileIntervalMs', value: 0 }),
  })
  assert.equal(off.status, 200)

  calls.length = 0
  // 逐服开关是最能代表"改了必须立刻到服上"的一类配置：它直接决定快照载荷里的 syncCredentials/syncCredentials。
  // 关闭 s3 的凭据同步，立即推送无凭据的绑定快照。
  const res = await fetch(`${base}/api/qq-bind/config`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      updates: { 'servers.s3.syncCredentials': false },
    }),
  })
  const data = await readJson(res)
  assert.equal(data.status, 200, data.text)

  const pushes = calls.filter((c) => c.pathname === '/data/qq/snapshot')
  assert.ok(pushes.length >= 1, '配置变更后必须立即下发快照（否则要等对账周期，关闭时永远不生效）')
  assert.ok(data.data.snapshot, '响应应如实回显下发结果，不假装成功')

  // 改动必须真的出现在下发载荷里（否则就是"界面上改了、服上没改"那类静默失效）；
  // 已连接的游戏服必须立即收到开关变化。
  const toS2 = pushes.find((p) => p.server === 's3')
  assert.ok(toS2, '逐服开关变更后也必须给该服推快照')
  assert.equal(toS2.params.syncCredentials, 0, '刚写入的逐服开关必须立刻体现在快照参数里')
})

// 历史说明：原「终端命令 qqbind-import：导入旧台账、幂等、试运行不写入」用例已随入口迁出本件。
// 该入口（终端命令 qqbind-import 与 POST /api/qq-bind/import）现由 legacy-import 插件提供，
// 其等价行为（幂等 / 冲突逐条 / --dry 不落盘 / 真实 qq-bind 台账落库 / actor=terminal）由
// plugins/legacy-import/test/{apply,qqbind-integration}.test.mjs 覆盖。

test('P6 端到端：先于本件加载的插件用 ctx.inject 注册的能力，旧路径立刻可用；无人提供的目录路径回 501', async () => {
  assert.equal(lateInject.ran, true, 'qqBind 服务出现后，晚注册的回调应已执行（加载顺序无关）')

  // 真实 HTTP + 真实适配器：旧机器人路径 /api/bot/servers 由 meta.legacy 投影而来
  const res = await fetch(`${base}/api/bot/servers?token=${TOKEN}`)
  assert.equal(res.status, 200, '能力注册后旧路径必须立刻可用')
  const data = await res.json()
  assert.equal(data.success, true)
  assert.deepEqual(data.servers, [{ id: 's1', name: '主服', enabled: true, note: '' }])

  // 目录里有（vote.list 归属投票类插件）但无人提供 → 501 + 指明该装哪个插件
  const missing = await fetch(`${base}/api/bot/votes?token=${TOKEN}`)
  assert.equal(missing.status, 501, '已知路径但无人提供能力 → 501，而不是 404 或空数据')
  const body = await missing.json()
  assert.equal(body.missingCapability, 'vote.list')
  assert.match(String(body.missingPlugin), /投票/)

  // 完全未知的路径仍 404
  const unknown = await fetch(`${base}/api/bot/not-a-real-command?token=${TOKEN}`)
  assert.equal(unknown.status, 404)
})

test('P6 回归：机器人「在线抽奖」路径必须在命令目录里（漏登记会回 404 误导管理员）', async () => {
  /**
   * 旧机器人确实会调这条路径：TsWeb/plugin-son/koishi/common/plugins/group.ts:356
   * （群主/管理员的「在线抽奖」）。它不在 LEGACY_CATALOG 时，适配器会落到
   * "目录里也没有" 的分支回 404「未知的机器人命令」——把一条**真实存在的旧命令**
   * 说成"命令拼错了"，排障方向被带偏。登记后应回 501 + 指明该装哪个插件。
   */
  const res = await fetch(`${base}/api/bot/lottery-draw?token=${TOKEN}`, { method: 'POST' })
  assert.equal(res.status, 501, '已登记但无人提供 → 501（不是 404，也不是空数据冒充成功）')
  const body = await res.json()
  assert.equal(body.missingCapability, 'lottery.draw')
  assert.match(String(body.missingPlugin), /抽奖/)
})

test('回归：没有开启 syncCredentials 的服时，绑定不得假报「全服免密已开通」', async () => {
  const off = await fetch(`${base}/api/qq-bind/config`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      updates: { 'servers.s1.syncCredentials': false, 'servers.s2.syncCredentials': false, 'servers.s3.syncCredentials': false },
    }),
  })
  assert.equal(off.status, 200)

  calls.length = 0
  const res = await readJson(await bot('/api/bot/bind', { qq: '50001', player: 'onlineguy' }))
  assert.equal(res.status, 200, res.text)
  /**
   * onlineguy 在 s1 在线（假服务器如此配置）→ 旧链路会尝试 UUID 同步；但一台服都没开
   * syncCredentials 时 syncCredentials() 的 targets=[]，空数组 every() 恒真 → 返回
   * {ok:true, targetCount:0}。旧机器人卡片拿 `uuidSync != null` 当"全服免密已开通"
   * （cards/account.ts:62-63），所以直接回它就是把"什么都没做"报成"已开通全服免密"。
   */
  assert.equal(res.data.uuidSync, null, '没有任何目标服时必须回 null，而不是 {ok:true,targetCount:0}')
  assert.equal(calls.filter((c) => c.pathname === '/data/qq/uuid').length, 0, '没有目标服就不该调任何 UUID 端点')

  // 收尾：解绑，避免影响后续用例
  await fetch(`${base}/api/qq-bind/unbind`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'onlineguy' }),
  })
})

test('回归：时长必须读 online-stats 的真实契约 totalMin（曾误写成 total → 恒为 0）', async () => {
  /**
   * online-stats 的真实契约（plugins/online-stats/index.js:292）：
   *   playtime: { totalMin, unit: 'min', perServer: [{ serverId, name, totalMin, year }] }
   * 本件对外要回的是**旧版形状** { total, servers: { 服id: 分钟 } }（机器人卡片读 total）。
   * 曾写成 `Number(pt.total ?? 0)` / `pt.servers ?? {}`：这两个字段名在该契约里都不存在，
   * `??` 把它们静默变成 0 和 {}，于是"装了 online-stats 反而恒显示 0 分钟"，
   * 且因为该分支直接 return，真正正确的兜底路径永远走不到。
   */
  const fake = {
    async getPlayerStats(name) {
      return {
        username: name,
        online: true,
        currentServers: [],
        playtime: {
          totalMin: 123,
          unit: 'min',
          perServer: [
            { serverId: 's1', name: '一服', totalMin: 100, year: 2026 },
            { serverId: 's3', name: '三服', totalMin: 23, year: 2026 },
          ],
        },
        calendar: null,
      }
    },
    async getAllPlaytime() {
      return { stats: { steve: 120 } }
    },
  }
  ctx.onlineStats = fake

  const bound = await readJson(await bot('/api/bot/bind', { qq: '10001', player: 'steve' }))
  assert.equal(bound.status, 200, bound.text)

  const info = await readJson(await bot('/api/bot/player-info?qq=10001', null, { method: 'GET' }))
  assert.equal(info.status, 200, info.text)
  assert.equal(info.data.playtime.total, 123, 'total 必须取自 online-stats 的 totalMin')
  assert.equal(info.data.onlineMinutes, 123)
  assert.deepEqual(
    info.data.playtime.servers,
    { s1: 100, s3: 23 },
    'perServer 数组要翻译成旧版「服id → 分钟」映射',
  )

  // 列表三态：真实值 / 未统计（null）/ 整份不可用
  const withData = await svc.list({ keyword: 'steve' })
  assert.equal(withData.playtimeSource, 'online-stats')
  assert.equal(withData.rows[0].playtime, 120)
  assert.equal(withData.rows[0].playtimeUnavailable, false)

  fake.getAllPlaytime = async () => ({ stats: { somebodyelse: 5 } })
  const noRecord = await svc.list({ keyword: 'steve' })
  assert.equal(noRecord.rows[0].playtime, null, '不在映射里必须回 null（未统计），不能假装 0')
  assert.equal(noRecord.rows[0].playtimeUnavailable, false, '整份数据取到了，只是没有这个角色')

  ctx.onlineStats = null
  const none = await svc.list({ keyword: 'steve' })
  assert.equal(none.playtimeSource, 'unavailable')
  assert.equal(none.rows[0].playtime, null)
  assert.equal(none.rows[0].playtimeUnavailable, true)
})

test('兜底对账：按配置周期补推，释放钩子能停下来', async () => {
  const set = await fetch(`${base}/api/qq-bind/config`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: 'snapshot.reconcileIntervalMs', value: 60 }),
  })
  assert.equal(set.status, 200)
  assert.equal(svc.startReconcile(), true, '配置变更后应立即按新周期重启对账')

  calls.length = 0
  await new Promise((r) => setTimeout(r, 220))
  const periodic = calls.filter((c) => c.pathname === '/data/qq/snapshot').length
  assert.ok(periodic > 0, `未看到兜底对账推送（实际 ${periodic}）`)

  // 0 = 关闭
  const off = await fetch(`${base}/api/qq-bind/config`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: 'snapshot.reconcileIntervalMs', value: 0 }),
  })
  assert.equal(off.status, 200)
  calls.length = 0
  await new Promise((r) => setTimeout(r, 150))
  assert.equal(calls.filter((c) => c.pathname === '/data/qq/snapshot').length, 0, '0 应关闭对账')

  // 释放钩子：即使定时器在跑也必须停下（否则插件卸载后仍在打游戏服）
  await fetch(`${base}/api/qq-bind/config`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: 'snapshot.reconcileIntervalMs', value: 60 }),
  })
  await new Promise((r) => setTimeout(r, 100))
  dispose()
  calls.length = 0
  await new Promise((r) => setTimeout(r, 200))
  assert.equal(calls.filter((c) => c.pathname === '/data/qq/snapshot').length, 0, '释放后不得再推送')
})
