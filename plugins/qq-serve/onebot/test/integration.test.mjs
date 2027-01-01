import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { mkdtemp, rm, readdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import express from 'express'
import bcrypt from 'bcryptjs'
import { WebSocketServer } from 'ws'
import { Context } from '@deepseek-ai/cordis'
import { businessAuth } from '../../../accounts/test/business-auth.mjs'
import * as binding from '../../bind/index.js'
import * as bridge from '../index.js'
import * as canonical from '../../mode.js'
import { BotManager } from '../../official/service.js'
import { renderVisualReply } from '../../official/presentation.js'
import { GroupMappingStore } from '../../bind/identity/group-map.js'
import { CorrespondenceEngine } from '../../bind/identity/correspond.js'
import { DimensionCenter, ownerKey } from '../../../dimensions/center.js'

const until = async condition => {
  const deadline = Date.now() + 3000
  while (!condition() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
  assert.ok(condition(), 'expected asynchronous operation before deadline')
}

test('hybrid and official menus produce exactly one official card with images enabled and no OneBot duplicate', async t => {
  const f = await fixture(t), officialSent = [], handlers = new Map()
  let now = 10000, renders = 0, uploads = 0
  const bot = {
    on: (name, fn) => handlers.set(name, fn),
    off: name => handlers.delete(name),
    start: signal => new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })),
    stop() {},
    send: async value => { officialSent.push(value) },
    uploadMedia: async () => { uploads++; return { file_info: 'unexpected-menu-image' } },
  }
  const renderer = { config: { enabled: true }, render: async () => { renders++; return { images: [Buffer.from('89504e470d0a1a0a', 'hex')] } } }
  f.ctx.provide('qqRenderer', renderer)
  const manager = new BotManager({ dataDir: path.join(f.directory, 'official-menu'), now: () => now, createBot: async () => bot,
    renderReply: (value, options) => renderVisualReply(value, { ...options, renderer }) })
  await manager.load()
  manager.groupPolicy = f.ctx.qqServe.groups
  await manager.saveConfig({ expectedRevision: manager.revision, config: { appId: '123', appSecret: 'offline-only', responseMode: 'markdown', keyboardMode: 'custom' } })
  f.ctx.qqServe.config.official = { appId: '123', appSecret: 'offline-only' }
  await f.configure('hybrid')
  const unregister = f.ctx.qqServe.registerAdapter('official', manager)
  try {
    for (const mode of ['hybrid', 'official']) {
      await f.configure(mode)
      if (mode === 'official') {
        f.ctx.qqServe.groups.observeOfficial('GROUP_OPENID')
        await f.ctx.qqServe.groups.setEnabled({ mode, id: 'GROUP_OPENID', enabled: true })
      }
      handlers.get('ready')?.()
      assert.equal(manager.status().connected, true)
      for (const kind of ['group', 'c2c']) {
        now += 5000
        const id = `${mode}-${kind}`, before = officialSent.length, onebotBefore = f.sent.length
        const officialMessage = { kind, messageId: id, senderId: 'OPENID', content: '菜单',
          ...(kind === 'group' ? { groupOpenid: 'GROUP_OPENID' } : {}),
          replyTarget: { scope: kind, targetId: kind === 'group' ? 'GROUP_OPENID' : 'OPENID', msgId: id } }
        const onebotEvent = f.event('help', '123456', kind === 'group' ? 'group' : 'private')
        await Promise.all([f.service.handleEvent(onebotEvent), handlers.get('message')({}, officialMessage)])
        assert.equal(officialSent.length, before + 1, `${mode}/${kind} sends one official reply`)
        assert.equal(f.sent.length, onebotBefore, `${mode}/${kind} suppresses the OneBot reply`)
        assert.equal(officialSent.at(-1).msgType, 2)
        assert.match(officialSent.at(-1).markdown.content, /TSWeb 机器人/)
        assert.ok(officialSent.at(-1).keyboard.content.rows.length)
        await handlers.get('message')({}, officialMessage)
        assert.equal(officialSent.length, before + 1, 'gateway redelivery must not duplicate the card')
      }
    }
    assert.equal(renders, 0)
    assert.equal(uploads, 0)
  } finally { unregister(); await manager.dispose() }
})

test('optional renderer sends server and global player images and preserves text fallback and hybrid suppression', async t => {
  const f = await fixture(t), rendered = []
  const image = await sharp({ create: { width: 960, height: 480, channels: 3, background: '#00aa00' } }).png().toBuffer()
  const renderer = { config: { enabled: true }, render: async kind => { rendered.push(kind); return { images: [image, image] } } }
  f.ctx.provide('qqRenderer', renderer)
  await f.service.handleEvent(f.event('服务器列表'))
  await f.service.handleEvent(f.event('在线玩家'))
  assert.deepEqual(rendered, ['servers', 'players'])
  assert.equal(f.sent.length, 2, 'each paginated render is sent as one message')
  for (const row of f.sent) {
    assert.equal(row.message.length, 1)
    assert.equal(row.message[0].type, 'image')
    const meta = await sharp(Buffer.from(row.message[0].data.file.slice(9), 'base64')).metadata()
    assert.equal(meta.width, 960); assert.equal(meta.height, 960)
  }
  renderer.config.enabled = false
  await f.service.handleEvent(f.event('服务器列表'))
  assert.equal(f.sent.at(-1).message, '暂无启用的服务器。')
  await f.configure('hybrid')
  renderer.config.enabled = true
  await f.service.handleEvent(f.event('在线玩家'))
  assert.deepEqual(rendered, ['servers', 'players'], 'hybrid mode must not send a duplicate OneBot reply')
})

test('my information renders bound and unbound account states as one image reply', async t => {
  const f = await fixture(t), image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1kAAAAASUVORK5CYII=', 'base64'), profiles = []
  f.ctx.provide('qqRenderer', { config: { enabled: true }, render: async (kind, options) => { assert.equal(kind, 'account'); profiles.push(options.profile); return { images: [image] } } })
  await f.service.handleEvent(f.event('我的信息'))
  assert.equal(f.sent.at(-1).message.length, 1)
  assert.equal(f.sent.at(-1).message[0].type, 'image')
  assert.equal(profiles.at(-1).bound, false)
  await f.core.ledger.bind({ username: 'ProfileHero', qq: '123456', passwordHash: 'hidden-hash', source: 'test' })
  f.core.playerInfo = async () => ({ server: '测试服', game: { found: true, group: 'default', deaths: 0, fishing_quests: 4 }, onlineMinutes: 15 })
  await f.service.handleEvent(f.event('我的信息'))
  assert.equal(f.sent.at(-1).message.length, 1)
  assert.equal(f.sent.at(-1).message[0].type, 'image')
  assert.equal(profiles.at(-1).bound, true)
  assert.equal(profiles.at(-1).username, 'ProfileHero')
  assert.equal(profiles.at(-1).adapter, 'onebot')
  assert.deepEqual(profiles.at(-1).game, { found: true, server: '测试服', group: 'default', deaths: 0, fishingQuests: 4, onlineMinutes: 15 })
  assert.equal(JSON.stringify(profiles).includes('hidden-hash'), false)
})

test('enabled center retains real profile queries, account images, text statistics and precise feedback', async t => {
  const f = await fixture(t), center = new DimensionCenter(path.join(f.directory, 'center'))
  await center.init(); t.after(() => center.close())
  const owner = { provider: 'onebot', subject: '123456' }
  const service = { enabled: true, center, manages: id => id === 'managed',
    owned: identity => center.list().filter(a => a.owners.some(o => ownerKey(o) === ownerKey(identity))),
    register: (identity, name) => center.create({ name, owner: identity }),
    bind: (identity, name) => center.bind(center.find(name).id, identity), pending: identity => center.pending(identity) }
  f.ctx.provide('dimensionAccounts', service)
  const profiles = [], queries = [], image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1kAAAAASUVORK5CYII=', 'base64')
  const renderer = { config: { enabled: true }, render: async (kind, options) => { assert.equal(kind, 'account'); profiles.push(options.profile); return { images: [image] } } }
  f.ctx.provide('qqRenderer', renderer)
  await f.core.ledger.bind({ username: 'CenterHero', qq: owner.subject, passwordHash: 'old-secret', source: 'test' })
  await f.service.handleEvent(f.event('我的信息'))
  assert.equal(profiles.at(-1).migrationRequired, true, 'old binding must be reported as needing import')
  const account = await center.create({ name: 'CenterHero', owner, group: 'vip' })
  center.request(account.id, 'device', '127.0.0.1')
  f.core.config.binding.defaultServerId = 'independent'
  f.core.gameOps = { enabledServers: async () => [{ id: 'independent', name: '独立服' }, { id: 'managed', name: '中心生存服' }],
    playerData: async (server, name) => { queries.push({ server: server.id, name }); return { found: true, group: 'obsolete', deaths: 0, fishing_quests: 8 } } }
  f.core._playtimeOf = async name => { assert.equal(name, 'CenterHero'); return { total: 1365 } }
  f.core.playerInfo = Object.getPrototypeOf(f.core).playerInfo.bind(f.core)
  for (const alias of ['我的信息', '我的账号', '个人信息', 'account', '账号服务']) await f.service.handleEvent(f.event(alias))
  assert.equal(queries.length, 5); assert.ok(queries.every(q => q.server === 'managed'))
  assert.deepEqual(profiles.at(-1).game, { found: true, server: '中心生存服', group: 'vip', deaths: 0, fishingQuests: 8, onlineMinutes: 1365 })
  assert.equal(f.sent.at(-1).message[0].type, 'image')
  renderer.config.enabled = false
  await f.service.handleEvent(f.event('我的信息'))
  assert.match(f.sent.at(-1).message, /死亡次数：0[\s\S]*钓鱼任务：8[\s\S]*累计游戏时长：1365/)
  assert.doesNotMatch(f.sent.at(-1).message, /账号来源|仅展示当前|密码操作|游戏资料：已获取/)
  service.policy = { loginMethod: 'password' }
  await f.service.handleEvent(f.event('我的信息'))
  assert.doesNotMatch(f.sent.at(-1).message, /允许登录|待确认登录/)
  renderer.config.enabled = true
  await f.service.handleEvent(f.event('我的信息'))
  assert.equal(profiles.at(-1).qqLogin, false)
  renderer.config.enabled = false; service.policy.loginMethod = 'qq'
  await f.service.handleEvent(f.event('我的信息'))
  assert.match(f.sent.at(-1).message, /待确认登录：1/)
  for (const command of ['注册 CenterHero', '绑定 CenterHero']) {
    await f.service.handleEvent(f.event(command)); assert.equal(f.sent.at(-1).message, '你已绑定角色CenterHero')
    await f.service.handleEvent(f.event(command, '654321')); assert.equal(f.sent.at(-1).message, '玩家名“CenterHero”已经绑定qq123456')
  }
  for (const command of ['注册', '绑定']) {
    await f.service.handleEvent(f.event(command)); assert.match(f.sent.at(-1).message, /角色名，例如/)
  }
  await f.service.handleEvent(f.event('改密码secret123', '654321', 'private'))
  assert.match(JSON.stringify(f.sent.at(-1)), /已启用的群内.*注册 角色名/); assert.doesNotMatch(JSON.stringify(f.sent.at(-1)), /secret123/)
  f.core.gameOps.playerData = async () => { throw Error('offline secret') }
  await f.service.handleEvent(f.event('我的信息'))
  assert.match(f.sent.at(-1).message, /角色：CenterHero[\s\S]*游戏服资料暂不可用/)
  assert.doesNotMatch(JSON.stringify(profiles), /old-secret|passwordHash|127\.0\.0\.1/)
  service.enabled = false
  await f.service.handleEvent(f.event('我的信息'))
  assert.match(f.sent.at(-1).message, /角色：CenterHero/)
  await f.configure('hybrid'); const count = f.sent.length
  service.enabled = true
  await f.service.handleEvent(f.event('我的信息')); assert.equal(f.sent.length, count)
})

test('image replies recheck authorization after rasterization and never retry uncertain vote deliveries', async t => {
  const f = await fixture(t)
  let release, start
  const gate = new Promise(resolve => { release = resolve }), started = new Promise(resolve => { start = resolve })
  f.ctx.provide('qqRenderer', { config: { enabled: true }, rasterize: async () => { start(); await gate; return Buffer.from('image') } })
  const pending = f.service.handleEvent(f.event('投票'))
  await started
  await f.ctx.qqServe.groups.setEnabled({ mode: 'onebot', id: '1234567', enabled: false })
  release(); await pending
  assert.equal(f.sent.length, 0)
  await f.ctx.qqServe.groups.setEnabled({ mode: 'onebot', id: '1234567', enabled: true })
  let attempts = 0
  f.service.client = () => ({ sendMessage: async () => { attempts++; throw Error('transport result unknown') } })
  await assert.rejects(f.service.handleEvent(f.event('投票')), /transport result unknown/)
  assert.equal(attempts, 1)
})

test('render failure retains complete text and partial text rasterization never loses later content', async t => {
  const f = await fixture(t), text = Array.from({ length: 90 }, (_, i) => '完整行' + i).join('\n')
  const off = f.core.registerCapability('vote.list', async () => { throw Object.assign(Error('business'), { publicMessage: text }) })
  t.after(off)
  let calls = 0
  f.ctx.provide('qqRenderer', { config: { enabled: true }, rasterize: async () => { if (++calls === 2) throw Error('unavailable'); return Buffer.from('first-page') } })
  await f.service.handleEvent(f.event('投票'))
  assert.equal(calls, 2)
  assert.equal(f.sent.length, 1)
  assert.equal(f.sent[0].message, text)
})

test('group policy blocks queued commands and leave notices revoke authorization; private messages stay ignored', async t => {
  const f = await fixture(t)
  let resume
  const ready = f.core.ready
  f.core.ready = new Promise(resolve => { resume = resolve })
  const first = f.service.handleEvent(f.event('注册 DisabledHero'))
  const second = f.service.handleEvent(f.event('help'))
  await until(() => f.service.queues.size > 0)
  await f.ctx.qqServe.groups.setEnabled({ mode: 'onebot', id: '1234567', enabled: false })
  resume(); await Promise.all([first, second]); f.core.ready = ready
  assert.equal(f.core.ledger.size, 0); assert.equal(f.sent.length, 0)
  await f.service.handleEvent(f.event('help', '123456', 'private'))
  assert.equal(f.sent.length, 0)
  await f.ctx.qqServe.groups.setEnabled({ mode: 'onebot', id: '1234567', enabled: true })
  await f.service.handleEvent({ post_type: 'notice', notice_type: 'group_decrease', self_id: 9000000004, user_id: 9000000004, group_id: 1234567 })
  assert.equal(f.ctx.qqServe.groups.allowsNumeric('1234567'), false)
  assert.equal(f.ctx.qqServe.groups.snapshot().groups[0].joined, false)
  const observeNumeric = f.ctx.qqServe.groups.observeNumeric.bind(f.ctx.qqServe.groups)
  let observed = 0
  f.ctx.qqServe.groups.observeNumeric = event => { observed++; return observeNumeric(event) }
  await f.service.handleEvent(f.event('help'))
  assert.equal(observed, 1, 'disabled groups remain observable for discovery and automatic mapping')
  assert.equal(f.ctx.qqServe.groups.snapshot().groups[0].enabled, false)
  assert.equal(f.sent.length, 0)
})
async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'qq-serve-integration-'))
  const ctx = new Context(), app = express(), remote = express(), calls = [], sent = []
  let sequence = 0
  const endpoint = remote.listen(0, '127.0.0.1')
  await new Promise(resolve => endpoint.once('listening', resolve))
  const sockets = new WebSocketServer({ server: endpoint })
  sockets.on('connection', socket => socket.on('message', raw => {
    const request = JSON.parse(raw)
    socket.send(JSON.stringify({ status: 'ok', echo: request.echo, data: { user_id: 9000000004 } }))
  }))
  remote.use(express.json({ limit: '20mb' }))
  remote.post('/:action', (req, res) => {
    calls.push(req.params.action)
    assert.equal(req.headers.authorization, 'Bearer integration-only')
    if (req.params.action.startsWith('send_')) sent.push({ action: req.params.action, ...req.body })
    const data = req.params.action === 'get_group_list' ? [{ group_id: 1234567, group_name: '已授权测试群', member_count: 3 }]
      : req.params.action === 'get_group_member_info' ? { user_id: Number(req.body.user_id), nickname: '测试昵称' } : { message_id: ++sequence }
    res.json({ status: 'ok', retcode: 0, data })
  })
  app.use(express.json())
  ctx.provide('webServer', { app })
  ctx.provide('auth', businessAuth({ verifyAuth: () => (_req, _res, next) => next(), requireAdmin: () => (_req, _res, next) => next() }))
  ctx.provide('paths', { dataOf: name => path.join(directory, name) })
  ctx.provide('servers', { list: async () => [] })
  ctx.provide('tshock', {})
  ctx.provide('plugins', { get: () => null })
  const bindFork = await ctx.plugin({ ...binding, name: 'binding-test' })
  await ctx.qqBind.ready
  const core = ctx.qqBind
  core.config.binding.allowSelfRegister = true
  core.gameOps = { enabledServers: async () => [{ id: 'offline', name: '离线服' }] }
  core._schedulePush = core._ensurePushed = async () => ({ ok: false, pending: true, servers: [] })
  core.playerInfo = async () => { throw new Error('replica offline') }
  const settingsFork = await ctx.plugin({ ...canonical, name: 'settings-test' })
  const adapterFork = await ctx.plugin({ ...bridge, name: 'adapter-test' })
  const service = ctx.onebotBridge, config = { endpoint: 'http://127.0.0.1:' + endpoint.address().port, accessToken: 'integration-only', botQq: '9000000004', allowTransfer: true }
  const configure = async mode => {
    ctx.qqServe.config.mode = mode; ctx.qqServe.config.onebot = config
    await ctx.qqServe.save(); await ctx.qqServe.applyMode()
  }
  await configure('onebot')
  await until(() => service.status().connected)
  await ctx.qqServe.groups.refreshNumeric({ force: true })
  await ctx.qqServe.groups.setEnabled({ mode: 'onebot', id: '1234567', enabled: true })
  const mapping = new GroupMappingStore({ file: path.join(directory, 'qq-serve/group-map.json') })
  const engine = new CorrespondenceEngine({ mapping, memoize: true })
  ctx.qqServe.groups.attachIdentity(engine, mapping)
  for (let i = 0; i < 5; i++) mapping.observe('GROUP_OPENID', '1234567')
  await mapping.flush()
  const host = app.listen(0, '127.0.0.1')
  await new Promise(resolve => host.once('listening', resolve))
  t.after(async () => {
    await adapterFork.dispose(); await settingsFork.dispose(); await bindFork.dispose()
    for (const socket of sockets.clients) socket.terminate()
    await new Promise(resolve => sockets.close(resolve))
    endpoint.closeAllConnections(); host.closeAllConnections()
    await Promise.all([new Promise(resolve => endpoint.close(resolve)), new Promise(resolve => host.close(resolve))])
    await rm(directory, { recursive: true, force: true })
  })
  let messageId = 100
  const event = (text, user = '123456', type = 'group') => ({ post_type: 'message', self_id: 9000000004, message_id: ++messageId, message_type: type, user_id: Number(user), group_id: type === 'group' ? 1234567 : undefined, sender: { nickname: 'QQ 昵称' }, message: [{ type: 'text', data: { text } }] })
  return { ctx, core, service, config, configure, event, sent, calls, sockets, directory, base: 'http://127.0.0.1:' + host.address().port }
}

test('native OneBot registration writes once, prompts a private password change and never auto-sends a password', async t => {
  const f = await fixture(t), request = f.event('注册 NativeHero')
  for (const socket of f.sockets.clients) socket.send(JSON.stringify(request))
  await until(() => f.sent.some(row => row.action === 'send_group_msg' && row.message.includes('注册成功')))
  assert.match(f.sent.at(-1).message, /请私信机器人发送“改密码 新密码”/)
  assert.doesNotMatch(f.sent.at(-1).message, /初始密码|领取密码|已私信发送/)
  assert.equal(f.core.ledger.size, 1)
  assert.equal(f.calls.includes('send_private_msg'), false)
  assert.equal((await f.service.handleEvent(request)).duplicate, true)
  assert.equal(f.sent.length, 1)
  assert.equal((await readdir(path.join(f.directory, 'onebot-bridge'))).some(file => file.includes('credential-delivery')), false)
  await f.service.handleEvent(f.event('我的信息'))
  assert.ok(f.sent.at(-1).message.includes('NativeHero')); assert.ok(f.sent.at(-1).message.includes('QQ：123456'))
  assert.equal(await f.core.nicknames.getNickname('123456'), 'QQ 昵称')
  const passwordRequest = f.event('改密码 secret123', '123456', 'private')
  await f.service.handleEvent(passwordRequest)
  assert.equal(await bcrypt.compare('secret123', f.core.ledger.secretsOf('NativeHero').passwordHash), true)
  assert.equal(f.sent.at(-1).action, 'send_group_msg')
  assert.equal(f.sent.at(-1).group_id, '1234567')
  assert.deepEqual(f.sent.at(-1).message[0], { type: 'at', data: { qq: '123456' } })
  assert.match(JSON.stringify(f.sent.at(-1).message), /密码修改成功：NativeHero/)
  assert.doesNotMatch(JSON.stringify(f.sent.at(-1).message), /secret123/)
  assert.equal(f.calls.includes('send_private_msg'), false)
  const sent = f.sent.length, hash = f.core.ledger.secretsOf('NativeHero').passwordHash
  assert.equal((await f.service.handleEvent(passwordRequest)).duplicate, true)
  assert.equal(f.sent.length, sent); assert.equal(f.core.ledger.secretsOf('NativeHero').passwordHash, hash)
})

test('OneBot changes legacy passwords without a Chinese command separator and never changes them in groups', async t => {
  const f = await fixture(t)
  await f.core.ledger.bind({ username: 'CompactHero', qq: '123456', source: 'test' })
  for (const command of ['改密码', '修改密码']) {
    const password = `${command}Ab+/123!`
    const request = f.event(`/${command}${password}`, '123456', 'private')
    await f.service.handleEvent(request)
    assert.equal(await bcrypt.compare(password, f.core.ledger.secretsOf('CompactHero').passwordHash), true)
    assert.match(JSON.stringify(f.sent.at(-1)), /密码修改成功/)
    assert.equal(JSON.stringify(f.sent).includes(password), false)
    const hash = f.core.ledger.secretsOf('CompactHero').passwordHash
    await f.service.handleEvent(request)
    assert.equal(f.core.ledger.secretsOf('CompactHero').passwordHash, hash, 'redelivery cannot change the password again')
    await f.service.handleEvent(f.event(`/${command}GroupSecret123`))
    assert.equal(f.core.ledger.secretsOf('CompactHero').passwordHash, hash)
    assert.equal(JSON.stringify(f.sent).includes('GroupSecret123'), false)
  }
})

test('OneBot ignores private business and password claim commands without mutation or delivery', async t => {
  const f = await fixture(t)
  await f.core.ledger.bind({ username: 'ExistingHero', qq: '123456', passwordHash: 'unchanged-hash', source: 'legacy-import' })
  const before = JSON.stringify(f.core.ledger.snapshot()), calls = f.calls.length
  let invoked = 0
  const off = f.core.registerCapability('vote.cast', async () => { invoked++; throw Error('private capability must not run') }); t.after(off)
  const commands = ['help', '领取密码', 'claimpassword', '注册 PrivateHero', '绑定 ExistingHero', '我的信息', '在线', '参与投票 1', '投票提案 新选项']
  for (const text of commands) {
    const event = f.event(text, '123456', 'private'), [command, ...args] = text.split(' ')
    assert.equal((await f.service.handleEvent(event)).ignored, true)
    assert.equal((await f.service.processEvent(event)).ignored, true)
    assert.equal((await f.service.handleCommand(event, command, args)).ignored, true)
  }
  for (const text of ['领取密码', 'claimpassword']) await f.service.handleEvent(f.event(text))
  assert.equal((await f.service.handleCommand(f.event('改密码 secret123', '123456', 'private'), '在线', [])).ignored, true)
  assert.equal(f.calls.length, calls); assert.equal(f.sent.length, 0); assert.equal(invoked, 0)
  assert.equal(f.service.seen.size, 2, 'unsupported private messages never occupy deduplication records')
  assert.equal(f.service.queues.size, 0)
  assert.equal(JSON.stringify(f.core.ledger.snapshot()), before)
  assert.equal(typeof f.service.deliverPassword, 'undefined')
  assert.equal(f.service.delivery, undefined)
})

test('OneBot password changes require private input and the sender own QQ; hybrid leaves them to the official bot', async t => {
  const f = await fixture(t)
  await f.core.ledger.bind({ username: 'PrivateHero', qq: '123456', passwordHash: 'original-hash', source: 'legacy-import' })
  await f.service.handleEvent(f.event('改密码 secret123'))
  assert.match(f.sent.at(-1).message, /请私信机器人/)
  assert.doesNotMatch(f.sent.at(-1).message, /secret123/)
  assert.equal(f.core.ledger.secretsOf('PrivateHero').passwordHash, 'original-hash')
  await f.service.handleEvent(f.event('改密码 secret123', '654321', 'private'))
  assert.match(JSON.stringify(f.sent.at(-1).message), /未绑定/)
  assert.equal(f.core.ledger.secretsOf('PrivateHero').passwordHash, 'original-hash')
  await f.service.handleEvent(f.event('改密码 secret123 extra', '123456', 'private'))
  assert.match(JSON.stringify(f.sent.at(-1).message), /用法/)
  assert.equal(f.core.ledger.secretsOf('PrivateHero').passwordHash, 'original-hash')
  await f.ctx.qqServe.groups.setEnabled({ mode: 'onebot', id: '1234567', enabled: false })
  await f.service.handleEvent(f.event('/password secret123', '123456', 'private'))
  assert.equal(await bcrypt.compare('secret123', f.core.ledger.secretsOf('PrivateHero').passwordHash), true)
  const count = f.sent.length, hash = f.core.ledger.secretsOf('PrivateHero').passwordHash
  await f.configure('hybrid')
  await f.service.handleEvent(f.event('改密码 different123', '123456', 'private'))
  assert.equal(f.sent.length, count)
  assert.equal(f.core.ledger.secretsOf('PrivateHero').passwordHash, hash)
})

test('private password failures mention the requester in an enabled group without leaking input', async t => {
  const f = await fixture(t)
  await f.core.ledger.bind({ username: 'FeedbackHero', qq: '123456', passwordHash: 'original-hash', source: 'test' })
  for (const text of ['改密码', '改密码 short', 'password secret123 extra']) {
    await f.service.handleEvent(f.event(text, '123456', 'private'))
    const reply = f.sent.at(-1)
    assert.equal(reply.action, 'send_group_msg'); assert.equal(reply.group_id, '1234567')
    assert.deepEqual(reply.message[0], { type: 'at', data: { qq: '123456' } })
    assert.match(JSON.stringify(reply.message), /用法|至少 6 位/)
  }
  await f.service.handleEvent(f.event('改密码 secret123', '654321', 'private'))
  assert.deepEqual(f.sent.at(-1).message[0], { type: 'at', data: { qq: '654321' } })
  assert.match(JSON.stringify(f.sent.at(-1).message), /未绑定/)
  f.core.changePassword = async () => { throw Object.assign(Error('internal'), { publicMessage: '修改未完成：secret123 integration-only' }) }
  await f.service.handleEvent(f.event('改密码 secret123', '123456', 'private'))
  assert.match(JSON.stringify(f.sent.at(-1).message), /修改未完成|已隐藏/)
  assert.doesNotMatch(JSON.stringify(f.sent), /short|secret123|extra|integration-only|original-hash/)
  assert.equal(f.core.ledger.secretsOf('FeedbackHero').passwordHash, 'original-hash')
  assert.equal(f.calls.includes('send_private_msg'), false)
})

test('private password results verify membership and select only one enabled shared group', async t => {
  const f = await fixture(t), groups = f.ctx.qqServe.groups, queried = []
  for (const id of ['2345678', '3456789', '4567890', '5678901']) groups.observeNumeric({ group_id: id })
  for (const id of ['2345678', '3456789', '5678901']) await groups.setEnabled({ mode: 'onebot', id, enabled: true })
  groups.observeNumericMembership({ post_type: 'notice', notice_type: 'group_decrease', group_id: 5678901, user_id: 9000000004 }, '9000000004')
  const client = f.service.client(), call = client.call.bind(client)
  client.call = async (action, params) => {
    if (action !== 'get_group_member_info') return call(action, params)
    queried.push(String(params.group_id)); assert.equal(params.no_cache, true); assert.equal(params.user_id, '123456')
    if (String(params.group_id) === '1234567') return { user_id: 654321 }
    if (String(params.group_id) === '2345678') throw Error('not a member')
    return { user_id: 123456 }
  }
  f.service.client = () => client
  await f.service.handleEvent({ ...f.event('改密码', '123456', 'private'), group_id: 9999999 })
  assert.deepEqual(queried, ['1234567', '2345678', '3456789'])
  assert.equal(f.sent.length, 1); assert.equal(f.sent[0].action, 'send_group_msg'); assert.equal(f.sent[0].group_id, '3456789')
  assert.deepEqual(f.sent[0].message[0], { type: 'at', data: { qq: '123456' } })
})

test('private password feedback uses a private reply when no enabled shared group can be verified', async t => {
  const f = await fixture(t), client = f.service.client(), call = client.call.bind(client)
  let lookups = 0
  client.call = async (action, params) => {
    if (action !== 'get_group_member_info') return call(action, params)
    lookups++
    if (lookups === 1) throw Error('not a member')
    return { user_id: 654321 }
  }
  f.service.client = () => client
  for (let i = 0; i < 2; i++) {
    await f.service.handleEvent(f.event('改密码', '123456', 'private'))
    assert.equal(f.sent.at(-1).action, 'send_private_msg'); assert.equal(f.sent.at(-1).user_id, '123456')
    assert.match(f.sent.at(-1).message, /未绑定/)
  }
  await f.ctx.qqServe.groups.setEnabled({ mode: 'onebot', id: '1234567', enabled: false })
  await f.service.handleEvent(f.event('改密码', '123456', 'private'))
  assert.equal(lookups, 2); assert.equal(f.sent.at(-1).action, 'send_private_msg')
  assert.equal(f.sent.length, 3); assert.equal(f.calls.includes('send_group_msg'), false)
})

test('password feedback rechecks group authorization, session and mode after membership lookup', async t => {
  for (const change of ['disable group', 'retire session', 'change mode']) await t.test(change, async t => {
    const f = await fixture(t), client = f.service.client(), call = client.call.bind(client)
    let release, start
    const gate = new Promise(resolve => { release = resolve }), started = new Promise(resolve => { start = resolve })
    client.call = async (action, params) => {
      if (action === 'get_group_member_info') { start(); await gate }
      return call(action, params)
    }
    f.service.client = () => client
    const pending = f.service.handleEvent(f.event('改密码', '123456', 'private'))
    await started
    if (change === 'disable group') await f.ctx.qqServe.groups.setEnabled({ mode: 'onebot', id: '1234567', enabled: false })
    else if (change === 'retire session') f.service.events.stop()
    else await f.configure('hybrid')
    release(); await pending
    assert.equal(f.calls.includes('send_group_msg'), false)
    assert.equal(f.sent.length, change === 'disable group' ? 1 : 0)
    if (change === 'disable group') assert.equal(f.sent[0].action, 'send_private_msg')
  })
})

test('uncertain group delivery never repeats a private password change or sends another result', async t => {
  const f = await fixture(t), client = f.service.client(), targets = []
  await f.core.ledger.bind({ username: 'OnceHero', qq: '123456', passwordHash: 'original-hash', source: 'test' })
  const change = f.core.changePassword.bind(f.core)
  let changes = 0
  f.core.changePassword = async options => { changes++; return change(options) }
  client.sendMessage = async target => { targets.push(target); throw Error('transport result unknown') }
  f.service.client = () => client
  const request = f.event('改密码 secret123', '123456', 'private')
  await assert.rejects(f.service.handleEvent(request), /transport result unknown/)
  assert.equal((await f.service.handleEvent(request)).duplicate, true)
  assert.equal(changes, 1); assert.deepEqual(targets, [{ group_id: '1234567' }]); assert.equal(f.sent.length, 0)
  assert.equal(await bcrypt.compare('secret123', f.core.ledger.secretsOf('OnceHero').passwordHash), true)
})

test('password group feedback keeps a native mention with images and complete text fallback', async t => {
  const f = await fixture(t), sources = []
  const image = await sharp({ create: { width: 40, height: 20, channels: 3, background: '#fff' } }).png().toBuffer()
  const renderer = { config: { enabled: true }, rasterize: async source => { sources.push(source); return image } }
  f.ctx.provide('qqRenderer', renderer)
  await f.core.ledger.bind({ username: 'ImageHero', qq: '123456', passwordHash: 'original-hash', source: 'test' })
  await f.service.handleEvent(f.event('改密码 secret123', '123456', 'private'))
  assert.equal(f.sent.length, 1); assert.equal(f.sent[0].action, 'send_group_msg')
  assert.deepEqual(f.sent[0].message[0], { type: 'at', data: { qq: '123456' } })
  assert.equal(f.sent[0].message.length, 2); assert.equal(f.sent[0].message[1].type, 'image')
  assert.match(sources.join(''), /密码修改成功/); assert.doesNotMatch(sources.join(''), /secret123|original-hash/)
  renderer.rasterize = async () => { throw Error('renderer unavailable') }
  await f.service.handleEvent(f.event('改密码 short', '123456', 'private'))
  assert.equal(f.sent.length, 2); assert.equal(f.sent[1].action, 'send_group_msg')
  assert.deepEqual(f.sent[1].message[0], { type: 'at', data: { qq: '123456' } })
  assert.equal(f.sent[1].message[1].type, 'text'); assert.match(f.sent[1].message[1].data.text, /至少 6 位/)
  assert.doesNotMatch(JSON.stringify(f.sent), /secret123|short|original-hash/)
})

test('hybrid migration joins one token message from both adapters without confirmation; modes retain ledger and credentials', async t => {
  const f = await fixture(t), identity = { provider: 'qq-official', appId: '123', subject: 'OPENID_A' }, replies = []
  await f.core.ledger.bind({ username: 'LegacyHero', qq: '123456', passwordHash: 'legacy-hash', source: 'legacy-import' })
  await f.configure('hybrid')
  const challenge = f.service.beginTransfer({ identity, groupOpenid: 'GROUP_OPENID' })
  const context = { reply: async message => replies.push(message) }
  assert.match(challenge.code, /^[.\-_|\\/]{20}$/)
  const forged = f.event('/绑定转移 ' + challenge.code); forged.group_id = 999999
  await f.service.handleEvent(forged)
  assert.equal(f.calls.includes('get_group_member_info'), false)
  await f.service.handleEvent(f.event('/绑定转移 ' + challenge.code))
  assert.equal(f.core.ledger.getByIdentity(identity), null, 'OneBot alone must not mutate identity')
  assert.equal(replies.length, 0, 'no intermediate confirmation message')
  await assert.rejects(() => f.service.observeOfficialTransfer({ identity: { ...identity, subject: 'OPENID_B' }, groupOpenid: 'GROUP_OPENID', code: challenge.code, context }))
  await assert.rejects(() => f.service.observeOfficialTransfer({ identity, groupOpenid: 'WRONG_GROUP', code: challenge.code, context }))
  await f.service.observeOfficialTransfer({ identity, groupOpenid: 'GROUP_OPENID', code: challenge.code, context })
  assert.equal(f.core.ledger.getByIdentity(identity).username, 'LegacyHero')
  assert.equal(f.core.ledger.secretsOf('LegacyHero').passwordHash, 'legacy-hash')
  assert.equal(f.core.ledger.getByIdentity(identity).qqNickname, '测试昵称')
  assert.equal(replies.length, 1); assert.match(replies[0].text, /绑定转移成功/)
  await assert.rejects(() => f.service.observeOfficialTransfer({ identity, groupOpenid: 'GROUP_OPENID', code: challenge.code, context }))
  await f.service.handleEvent(f.event('/绑定转移 ' + challenge.code))
  assert.equal(replies.length, 1)
  const count = f.calls.length
  await f.service.handleEvent(f.event('注册 ShouldNotCreate', '654321'))
  assert.equal(f.calls.length, count, 'hybrid must not duplicate official business replies')
  const before = JSON.stringify(f.core.ledger.snapshot())
  await f.configure('official'); assert.equal(f.service.status().connected, false)
  await f.configure('onebot'); await until(() => f.service.status().connected)
  assert.equal(JSON.stringify(f.core.ledger.snapshot()), before)
  const response = await fetch(f.base + '/api/qq-serve/config')
  assert.equal((await response.text()).includes('integration-only'), false)
  const webhook = f.base + '/api/onebot-bridge/webhook'
  const rejected = await fetch(webhook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(f.event('注册 ForgedHero')) })
  assert.equal(rejected.status, 403)
  f.service.configure({ webhookToken: 'test-webhook-secret' })
  assert.equal((await fetch(webhook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401)
  const accepted = await fetch(webhook, { method: 'POST', headers: { 'content-type': 'application/json', 'x-onebot-token': 'test-webhook-secret' }, body: JSON.stringify({ post_type: 'meta_event' }) })
  assert.equal(accepted.status, 200)
  assert.equal(f.core.ledger.getByUsername('ForgedHero'), null)
})

test('official-first token joins concurrent OneBot deliveries exactly once', async t => {
  const f = await fixture(t), identity = { provider: 'qq-official', appId: '123', subject: 'OFFICIAL_FIRST' }, replies = []
  await f.core.ledger.bind({ username: 'FirstHero', qq: '123456', passwordHash: 'unchanged', source: 'legacy-import' })
  await f.configure('hybrid')
  const request = f.service.beginTransfer({ identity, groupOpenid: 'GROUP_OPENID' })
  await f.service.observeOfficialTransfer({ identity, groupOpenid: 'GROUP_OPENID', code: request.code, context: { reply: async value => replies.push(value) } })
  assert.equal(f.core.ledger.getByIdentity(identity), null)
  const event = f.event('绑定转移 ' + request.code)
  event.message = '[CQ:at,qq=9000000004] /绑定转移 ' + request.code
  await Promise.all([f.service.handleEvent(event), f.service.handleEvent(event), f.service.handleEvent(f.event('绑定转移 ' + request.code))])
  assert.equal(f.core.ledger.getByIdentity(identity).username, 'FirstHero')
  assert.equal(f.core.ledger.secretsOf('FirstHero').passwordHash, 'unchanged')
  assert.equal(replies.length, 1)
})

test('refreshed, expired and private tokens cannot migrate; disabling transfer invalidates outstanding menus', async t => {
  const f = await fixture(t), identity = { provider: 'qq-official', appId: '123', subject: 'EXPIRY' }
  await f.core.ledger.bind({ username: 'ExpiryHero', qq: '123456', passwordHash: 'unchanged', source: 'legacy-import' })
  await f.configure('hybrid')
  const first = f.service.beginTransfer({ identity, groupOpenid: 'GROUP_OPENID' })
  const second = f.service.beginTransfer({ identity, groupOpenid: 'GROUP_OPENID' })
  assert.notEqual(first.code, second.code)
  const context = { reply: async () => {} }
  await assert.rejects(() => f.service.observeOfficialTransfer({ identity, groupOpenid: 'GROUP_OPENID', code: first.code, context }))
  await f.service.handleEvent(f.event('绑定转移 ' + second.code, '123456', 'private'))
  assert.equal(f.calls.includes('get_group_member_info'), false)
  f.service.pending.get('123:EXPIRY').expiresAt = Date.now() - 1
  await f.service.handleEvent(f.event('绑定转移 ' + second.code))
  await assert.rejects(() => f.service.observeOfficialTransfer({ identity, groupOpenid: 'GROUP_OPENID', code: second.code, context }))
  const third = f.service.beginTransfer({ identity, groupOpenid: 'GROUP_OPENID' })
  f.service.configure({ allowTransfer: false }); f.service.configure({ allowTransfer: true })
  await assert.rejects(() => f.service.observeOfficialTransfer({ identity, groupOpenid: 'GROUP_OPENID', code: third.code, context }))
  assert.equal(f.core.ledger.getByIdentity(identity), null)
})

test('an in-flight member lookup cannot complete a replaced transfer menu', async t => {
  const f = await fixture(t), identity = { provider: 'qq-official', appId: '123', subject: 'REPLACED' }
  await f.core.ledger.bind({ username: 'ReplacedHero', qq: '123456', passwordHash: 'unchanged', source: 'legacy-import' })
  await f.configure('hybrid')
  const request = f.service.beginTransfer({ identity, groupOpenid: 'GROUP_OPENID' })
  await f.service.observeOfficialTransfer({ identity, groupOpenid: 'GROUP_OPENID', code: request.code, context: { reply: async () => assert.fail('stale reply') } })
  let release, entered
  const started = new Promise(resolve => { entered = resolve })
  f.service.client = () => ({ getGroupMemberInfo: async () => { entered(); return new Promise(resolve => { release = resolve }) } })
  const incoming = f.service.handleEvent(f.event('绑定转移 ' + request.code))
  await started
  f.service.beginTransfer({ identity, groupOpenid: 'GROUP_OPENID' })
  release({ user_id: 123456, nickname: 'same sender' }); await incoming
  assert.equal(f.core.ledger.getByIdentity(identity), null)
})

test('one-click migration reports a conflict once without overwriting a confirmed identity or password', async t => {
  const f = await fixture(t), identity = { provider: 'qq-official', appId: '123', subject: 'CONFLICT' }, replies = []
  await f.core.ledger.bind({ username: 'ConfirmedHero', qq: '654321', passwordHash: 'original-hash', source: 'legacy-import' })
  await f.core.enrichOfficialIdentity({ identity, qq: '654321', nickname: 'original nickname' })
  await f.configure('hybrid')
  const request = f.service.beginTransfer({ identity, groupOpenid: 'GROUP_OPENID' })
  await f.service.observeOfficialTransfer({ identity, code: request.code, groupOpenid: 'GROUP_OPENID', context: { reply: async value => replies.push(value) } })
  const result = await f.service.handleEvent(f.event('绑定转移 ' + request.code))
  assert.equal(result.completed, false)
  assert.equal(f.core.ledger.getByIdentity(identity).qq, '654321')
  assert.equal(f.core.ledger.secretsOf('ConfirmedHero').passwordHash, 'original-hash')
  assert.equal(replies.length, 1); assert.match(replies[0].text, /绑定转移未完成/)
  assert.equal(f.service.pending.size, 0)
})



test('retired OneBot sessions neither dispatch queued commands nor send late replies', async t => {
  const f = await fixture(t)
  let release, start, calls = 0
  const gate = new Promise(resolve => { release = resolve }), started = new Promise(resolve => { start = resolve })
  const off = f.ctx.qqBind.registerCapability('vote.list', async () => { calls++; start(); await gate; return { rounds: [] } })
  t.after(off)
  const first = f.service.handleEvent(f.event('投票'))
  await started
  const second = f.service.handleEvent(f.event('投票'))
  f.service.events.stop()
  release()
  await Promise.all([first, second])
  assert.equal(calls, 1)
  assert.equal(f.sent.length, 0)
})

test('vote and QQ templates attach to the generic engine, send native images and survive independent engine updates', async t => {
  const f = await fixture(t)
  const votePlugin = await import('../../../vote/index.js'), enginePlugin = await import('../../../qq-render/index.js')
  let voteFork = f.ctx.plugin(votePlugin), engineFork
  await voteFork.await()
  t.after(async () => { await voteFork.dispose(); await engineFork?.dispose() })
  const store = f.ctx.vote.store
  const round = await store.create({ title: '图片投票', options: ['选项 A', '选项 B'], allowUnbound: true, allowProposals: true, baseWeight: 1 }, 'test')
  await f.service.handleEvent(f.event('投票'))
  assert.match(f.sent.at(-1).message, /图片投票/, 'no renderer keeps the existing text response')
  engineFork = f.ctx.plugin(enginePlugin); await engineFork.await()
  await new Promise(resolve => setImmediate(resolve))
  const voteStore = f.ctx.vote.store, transportEvents = f.ctx.onebotBridge.events
  assert.deepEqual(f.ctx.qqRenderer.listTemplates().map(value => value.name).sort(), ['account', 'help', 'home', 'players', 'progress', 'servers', 'vote/results'])
  await f.service.handleEvent(f.event('投票'))
  const message = f.sent.at(-1).message
  assert.ok(Array.isArray(message))
  const file = message.find(value => value.type === 'image').data.file
  assert.equal(Buffer.from(file.slice('base64://'.length), 'base64').subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  await f.service.handleEvent(f.event('投 1'))
  assert.ok(f.sent.at(-1).message.every(segment => segment.type === 'image'))
  assert.equal((await store.read()).votes.length, 1)
  await f.service.handleEvent(f.event('提案 新选项'))
  assert.ok(f.sent.at(-1).message.every(segment => segment.type === 'image'))
  assert.equal((await store.list())[0].options.length, 3)
  f.ctx.qqRenderer.config.enabled = false
  await f.service.handleEvent(f.event('投票'))
  assert.equal(typeof f.sent.at(-1).message, 'string')
  f.ctx.qqRenderer.config.enabled = true
  const originalRender = f.ctx.qqRenderer.render.bind(f.ctx.qqRenderer)
  f.ctx.qqRenderer.render = async () => { throw Error('render-only failure') }
  await store.update(round.id, { maxVotesPerUser: 2 }, 'test')
  await f.service.handleEvent(f.event('投 2'))
  assert.ok(Array.isArray(f.sent.at(-1).message) && f.sent.at(-1).message.length === 1 && f.sent.at(-1).message[0].type === 'image')
  assert.equal((await store.read()).votes.length, 2, 'presentation failure must not execute the vote again')
  await f.service.handleEvent(f.event('服务器列表'))
  assert.ok(Array.isArray(f.sent.at(-1).message) && f.sent.at(-1).message[0].type === 'image')
  f.ctx.qqRenderer.render = originalRender
  const before = f.sent.length
  await f.configure('hybrid'); await f.service.handleEvent(f.event('投票'))
  assert.equal(f.sent.length, before, 'hybrid still suppresses native business replies')
  await f.configure('onebot')
  await engineFork.dispose()
  await f.service.handleEvent(f.event('投票'))
  assert.equal(typeof f.sent.at(-1).message, 'string')
  engineFork = f.ctx.plugin(enginePlugin); await engineFork.await()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.ctx.vote.store, voteStore); assert.equal(f.ctx.onebotBridge.events, transportEvents)
  assert.equal(f.ctx.qqRenderer.listTemplates().length, 7)
  await f.service.handleEvent(f.event('投票'))
  assert.ok(Array.isArray(f.sent.at(-1).message))
  await voteFork.dispose()
  assert.equal(f.ctx.qqRenderer.listTemplates().length, 6, 'vote removal preserves QQ-owned templates')
  voteFork = f.ctx.plugin(votePlugin); await voteFork.await()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.ctx.qqRenderer.listTemplates().length, 7)
  await f.service.handleEvent(f.event('投票'))
  assert.ok(Array.isArray(f.sent.at(-1).message))
  assert.equal((await f.ctx.vote.store.read()).votes.length, 2)
})

test('native OneBot votes share the real store, require no legacy token, deduplicate delivery and suppress hybrid replies', async t => {
  const f = await fixture(t)
  const { VoteStore } = await import('../../../vote/service.js')
  const { registerBot } = await import('../../../vote/bot.js')
  const store = new VoteStore({ dir: path.join(f.directory, 'vote'), identity: async () => null })
  const off = registerBot(f.core, store, async () => null)
  try {
    assert.equal(f.core.config.adapters['legacy-http'].token, '')
    const round = await store.create({ title: '地图 类型', options: ['普通', '专家'], allowUnbound: true, allowProposals: true, maxVotesPerUser: 2, maxProposalsPerUser: 1, baseWeight: 1, weightRules: [] }, 'test')
    const list = f.event('投票')
    for (const socket of f.sockets.clients) socket.send(JSON.stringify(list))
    await until(() => f.sent.some(row => row.message?.includes('地图 类型')))
    assert.match(f.sent.at(-1).message, /地图 类型/)
    const cast = f.event('参与投票1')
    await f.service.handleEvent(cast)
    assert.match(f.sent.at(-1).message, /投票成功/)
    const count = f.sent.length
    await f.service.handleEvent(cast)
    assert.equal(f.sent.length, count)
    assert.equal((await store.read()).votes.length, 1)
    await f.service.handleEvent(f.event('投 1'))
    assert.match(f.sent.at(-1).message, /重复/)
    await f.service.handleEvent(f.event('/投票提案地图 类型 新活动图'))
    assert.match(f.sent.at(-1).message, /提案已提交/)
    assert.equal((await store.list())[0].options.length, 3)
    await store.update(round.id, { allowUnbound: false }, 'test')
    await f.service.handleEvent(f.event('投 2'))
    assert.match(f.sent.at(-1).message, /仅限已绑定/)
    const before = f.sent.length
    await f.configure('hybrid')
    await f.service.handleEvent(f.event('投票'))
    assert.equal(f.sent.length, before)
    await f.configure('onebot')
    off()
    await f.service.handleEvent(f.event('投票'))
    assert.match(f.sent.at(-1).message, /投票功能未启用/)
  } finally { off(); await store.dispose() }
})

test('help uses current OneBot capabilities, cached images, disk reuse, text fallback and hybrid suppression', async t => {
  const f = await fixture(t), enginePlugin = await import('../../../qq-render/index.js')
  let engineFork = f.ctx.plugin(enginePlugin); await engineFork.await()
  t.after(async () => { await engineFork.dispose() })
  await new Promise(resolve => setImmediate(resolve))
  let renders = 0
  const counted = renderer => { const original = renderer.render.bind(renderer); renderer.render = async (...args) => { if (args[0] === 'help') renders++; return original(...args) } }
  counted(f.ctx.qqRenderer)
  const { renderHelp } = await import('../../help-cache.js')
  const { onebotHelp } = await import('../../help.js')
  await renderHelp(f.ctx.qqRenderer, onebotHelp({ bind: f.core, servers: f.ctx.servers }))
  await f.service.handleEvent(f.event('help'))
  const first = f.sent.at(-1).message
  assert.ok(first.every(segment => segment.type === 'image'))
  await f.service.handleEvent(f.event('help'))
  assert.equal(renders, 1)
  await engineFork.dispose(); engineFork = f.ctx.plugin(enginePlugin); await engineFork.await()
  await new Promise(resolve => setImmediate(resolve)); counted(f.ctx.qqRenderer)
  await f.service.handleEvent(f.event('help')); assert.equal(renders, 1, 'reloaded renderer reuses persistent help PNG')
  const off = f.core.registerCapability('vote.cast', async () => ({})); t.after(off)
  await f.service.handleEvent(f.event('help')); assert.equal(renders, 2, 'capability change gets a different image')
  f.ctx.qqRenderer.config.enabled = false
  await f.service.handleEvent(f.event('help'))
  assert.doesNotMatch(f.sent.at(-1).message, /领取密码/)
  assert.match(f.sent.at(-1).message, /注册 角色名/)
  assert.match(f.sent.at(-1).message, /改密码 新密码[^\n]*仅私聊/)
  assert.match(f.sent.at(-1).message, /OneBot 模式/); assert.match(f.sent.at(-1).message, /参与投票 选项/)
  assert.doesNotMatch(f.sent.at(-1).message, /绑定转移|投票提案 内容|\n菜单 ·|\n帮助 ·|\n测试 ·/)
  off(); await f.service.handleEvent(f.event('help'))
  assert.doesNotMatch(f.sent.at(-1).message, /参与投票 选项/)
  const before = f.sent.length; await f.configure('hybrid'); await f.service.handleEvent(f.event('help'))
  assert.equal(f.sent.length, before)
})

test('only help opens OneBot help and all-server online works with images unavailable', async t => {
  const f = await fixture(t)
  for (const command of ['菜单', 'menu', '帮助', '测试', 'ping']) await f.service.handleEvent(f.event(command))
  assert.equal(f.sent.length, 0)
  await f.service.handleEvent(f.event('help'))
  const help = f.sent.at(-1).message
  assert.doesNotMatch(help, /领取密码/)
  assert.match(help, /注册 角色名/)
  assert.match(help, /改密码 新密码[^\n]*仅私聊/)
  assert.doesNotMatch(help, /\n(?:菜单|帮助|测试) ·|在线 服名/)
  const registry = f.ctx.servers
  registry.list = async () => [{ id: 'a', name: '一服' }, { id: 'b', name: '二服' }, { id: 'c', name: '故障服' }, { id: 'd', name: '停用服', enabled: false }]
  registry.getRaw = id => ({ id })
  const calls = []
  f.ctx.tshock.fetchFor = async raw => { calls.push(raw.id); if (raw.id === 'c') throw Error('internal-secret'); return { ok: true, data: { players: [{ nickname: raw.id === 'a' ? '甲' : '乙' }] } } }
  await f.service.handleEvent(f.event('在线 一服'))
  const online = f.sent.at(-1).message
  assert.match(online, /全服在线：2 人/); assert.match(online, /一服/); assert.match(online, /二服/)
  assert.match(online, /故障服.*暂不可用/); assert.doesNotMatch(online, /停用服|internal-secret|请指定/)
  assert.deepEqual(calls.sort(), ['a', 'b', 'c'])
})

test('OneBot progress command queries enabled servers and renders the legacy icon card with text fallback', async t => {
  const f = await fixture(t)
  const rows = [
    { id: 'main', name: '主服' },
    { id: 'build', name: '建筑服' },
    { id: 'disabled', name: '停用服', enabled: false },
  ]
  f.ctx.servers.list = async () => rows
  f.ctx.servers.getRaw = id => rows.find(row => row.id === id)
  const calls = []
  f.ctx.tshock.fetchFor = async (server, endpoint, _params, options) => {
    calls.push({ id: server.id, endpoint, timeoutMs: options.timeoutMs })
    return { ok: true, status: 200, data: {
      progress: {
        DownedBossCount: 1, TotalBossCount: 2, DownedBossPercent: 50, KilledCount: 1, BossProgressPercent: 50,
        Bosses: [{ Name: '史莱姆王', Downed: true }, { Name: '克苏鲁之眼', Downed: false }],
        DownedEventCount: 1, TotalEventCount: 2, DownedEventPercent: 50,
        Events: [{ Name: '哥布林军队', Downed: true }, { Name: '血月', Downed: false }],
      },
    } }
  }

  const enginePlugin = await import('../../../qq-render/index.js')
  const engineFork = f.ctx.plugin(enginePlugin)
  await engineFork.await()
  t.after(() => engineFork.dispose())
  await new Promise(resolve => setImmediate(resolve))
  await f.service.handleEvent(f.event('进度'))
  let message = f.sent.at(-1).message
  assert.ok(Array.isArray(message))
  let png = Buffer.from(message.find(segment => segment.type === 'image').data.file.slice('base64://'.length), 'base64')
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  const sharp = (await import('sharp')).default
  assert.equal((await sharp(png).metadata()).width, 960)
  const templates = f.ctx.qqRenderer.listTemplates().map(value => value.name)
  assert.ok(templates.includes('progress'))
  await f.service.handleEvent(f.event('进度 建筑服'))
  message = f.sent.at(-1).message
  assert.ok(Array.isArray(message))
  await f.service.handleEvent(f.event('进度 2'))
  assert.ok(Array.isArray(f.sent.at(-1).message))
  assert.deepEqual(calls, [
    { id: 'main', endpoint: '/data/world-info/status', timeoutMs: 5000 },
    { id: 'build', endpoint: '/data/world-info/status', timeoutMs: 5000 },
    { id: 'build', endpoint: '/data/world-info/status', timeoutMs: 5000 },
  ])

  f.ctx.qqRenderer.config.enabled = false
  await f.service.handleEvent(f.event('进度'))
  assert.equal(typeof f.sent.at(-1).message, 'string')
  assert.match(f.sent.at(-1).message, /世界进度：主服/)
  f.ctx.qqRenderer.config.enabled = true

  await f.service.handleEvent(f.event('help'))
  assert.ok(Array.isArray(f.sent.at(-1).message), 'renderer-enabled help remains an image reply')
})

test('welcome is opt-in, mentions the joining member once, follows group policy and supports hybrid', async t => {
  const f = await fixture(t)
  const join = time => ({ post_type: 'notice', notice_type: 'group_increase', self_id: 9000000004, group_id: 1234567, user_id: 123456, time })
  await f.service.handleEvent(join(1)); assert.equal(f.sent.length, 0)
  f.service.configure({ behavior: { welcomeEnabled: true, welcomeText: '欢迎！发送 help 查看帮助。' } })
  const request = join(2)
  await Promise.all([f.service.handleEvent(request), f.service.handleEvent(request)])
  assert.equal(f.sent.length, 1)
  assert.deepEqual(f.sent[0].message, [{ type: 'at', data: { qq: '123456' } }, { type: 'text', data: { text: ' 欢迎！发送 help 查看帮助。' } }])
  await f.service.handleEvent({ ...join(3), user_id: 9000000004 })
  await f.service.handleEvent({ ...join(4), self_id: 999999 })
  await f.service.handleEvent({ ...join(5), group_id: 7654321 })
  assert.equal(f.sent.length, 1)
  await f.ctx.qqServe.groups.setEnabled({ mode: 'onebot', id: '1234567', enabled: true })
  await f.configure('hybrid')
  await f.service.handleEvent(join(6)); assert.equal(f.sent.length, 2)
  let release
  f.service.queues.set('123456', new Promise(resolve => { release = resolve }))
  const pending = f.service.handleEvent(join(7))
  f.service.configure({ behavior: { welcomeEnabled: false } }); release()
  await pending; assert.equal(f.sent.length, 2, 'queued welcome respects the latest switch')
  f.service.configure({ behavior: { welcomeEnabled: true } })
  await f.ctx.qqServe.groups.setEnabled({ mode: 'hybrid', id: '1234567', enabled: false })
  await f.service.handleEvent(join(8)); assert.equal(f.sent.length, 2)
})

test('password recall never changes or echoes passwords, handles failure and stays scoped to enabled groups', async t => {
  const f = await fixture(t), changed = [], removed = []
  f.core.changePassword = async value => { changed.push(value) }
  await f.service.handleEvent(f.event('改密码 never-echo-secret'))
  assert.equal(f.calls.includes('delete_msg'), false)
  f.service.configure({ behavior: { recallPasswordEnabled: true } })
  const client = f.service.client(), call = client.call.bind(client)
  let reject = false
  client.call = async (action, params) => { if (action === 'delete_msg') { removed.push(params); if (reject) throw Error('never-echo-secret'); return {} } return call(action, params) }
  f.service.client = () => client
  const request = f.event('/改密码never-echo-secret')
  await f.service.handleEvent(request); await f.service.handleEvent(request)
  assert.deepEqual(removed, [{ message_id: request.message_id }])
  assert.match(JSON.stringify(f.sent.at(-1)), /已撤回/); assert.equal(changed.length, 0)
  reject = true
  await f.service.handleEvent(f.event('password never-echo-secret'))
  assert.match(JSON.stringify(f.sent.at(-1)), /自行撤回/)
  assert.equal(f.sent.at(-1).message[0].type, 'at')
  assert.doesNotMatch(JSON.stringify(f.sent), /never-echo-secret/)
  await f.service.handleEvent(f.event('改密码'))
  await f.service.handleEvent(f.event('这是我的 password never-echo-secret'))
  await f.service.handleEvent({ ...f.event('改密码 never-echo-secret'), group_id: 7654321 })
  assert.equal(removed.length, 2)
  await f.configure('hybrid'); reject = false
  await f.service.handleEvent(f.event('改密码 never-echo-secret'))
  assert.equal(removed.length, 3); assert.equal(changed.length, 0)
  let finish
  client.deleteMessage = () => new Promise(resolve => { finish = resolve })
  const pending = f.service.handleEvent(f.event('改密码 never-echo-secret'))
  await until(() => !!finish)
  f.service.configure({ behavior: { recallPasswordEnabled: false } })
  const before = f.sent.length; finish({}); await pending
  assert.equal(f.sent.length, before, 'disabled feature cannot send a late reply')
})

test('online lottery verifies actual role, draws once, reports partial failure and never runs in hybrid', async t => {
  const f = await fixture(t), queried = []
  f.ctx.servers.list = async () => [{ id: 'a', name: '主服' }, { id: 'b', name: '故障服' }, { id: 'c', enabled: false }]
  f.ctx.servers.getRaw = id => ({ id })
  f.ctx.tshock.fetchFor = async (server, endpoint, params) => {
    queried.push(server.id); assert.equal(endpoint, '/v2/server/status'); assert.deepEqual(params, { players: 'true' })
    if (server.id === 'b') throw Error('private-upstream-error')
    return { ok: true, data: { players: [{ username: 'Winner', nickname: '中奖玩家', state: 10 }, { name: 'inactive', active: false }, { name: 'loading', state: 3 }] } }
  }
  await f.service.handleEvent(f.event('在线抽奖')); assert.equal(queried.length, 0)
  f.service.configure({ behavior: { lotteryEnabled: true } })
  await f.service.handleEvent({ ...f.event('在线抽奖'), sender: { role: 'owner' } })
  assert.equal(queried.length, 0, 'sender role is not trusted')
  assert.match(f.sent.at(-1).message, /身份未通过核验/)
  const client = f.service.client(), call = client.call.bind(client)
  client.call = async (action, params) => action === 'get_group_member_info' ? (assert.equal(params.no_cache, true), { user_id: params.user_id, role: 'admin' }) : call(action, params)
  f.service.client = () => client
  const audit = []; f.core.audit.append = async (...args) => { audit.push(args); throw Error('audit unavailable') }
  const request = f.event('在线抽奖')
  await f.service.handleEvent(request); await f.service.handleEvent(request)
  assert.deepEqual(queried, ['a', 'b']); assert.equal(audit.length, 1)
  assert.match(f.sent.at(-1).message, /中奖玩家：中奖玩家/); assert.match(f.sent.at(-1).message, /本次奖池：1/); assert.match(f.sent.at(-1).message, /未响应、未纳入：故障服/)
  assert.doesNotMatch(f.sent.at(-1).message, /inactive|loading|private-upstream-error/)
  await f.service.handleEvent(f.event('help')); assert.match(f.sent.at(-1).message, /在线抽奖.*仅群主或管理员/)
  await f.configure('hybrid'); await f.service.handleEvent(f.event('在线抽奖')); assert.equal(queried.length, 2)
  await f.configure('onebot'); f.service.configure({ behavior: { lotteryAdminsOnly: false } })
  client.call = async (action, params) => { assert.notEqual(action, 'get_group_member_info'); return call(action, params) }
  await f.service.handleEvent(f.event('在线抽奖')); assert.equal(queried.length, 4)
  f.service.configure({ behavior: { lotteryEnabled: false } })
  await f.service.handleEvent(f.event('help')); assert.doesNotMatch(f.sent.at(-1).message, /在线抽奖/)
})
