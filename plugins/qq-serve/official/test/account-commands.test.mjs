import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import bcrypt from 'bcryptjs'
import { BotManager } from '../service.js'
import { registerAccountCommands } from '../account-commands.js'
import { Ledger } from '../../bind/ledger.js'
import { installOfficialAccounts } from '../../bind/official.js'
import { renderVisualReply } from '../presentation.js'
import { registerDimensionOfficial } from '../../dimensions.js'
import { DimensionCenter, ownerKey } from '../../../dimensions/center.js'

async function fixture(t, config = {}, services = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qq-account-commands-'))
  const handlers = new Map(), sends = []
  let now = 10000, sequence = 0, rejectPrivate = false
  const bot = { on: (name, handler) => handlers.set(name, handler), off: name => handlers.delete(name),
    start: signal => new Promise(resolve => { bot.finish = resolve; signal.addEventListener('abort', resolve, { once: true }) }),
    stop: () => bot.finish?.(), acknowledgeInteraction: async () => {},
    send: async payload => { if (rejectPrivate && payload.target.scope === 'c2c') throw new Error(`rejected sensitive body: ${payload.content || payload.markdown?.content}`); sends.push(payload) } }
  const ledger = new Ledger({ file: path.join(dir, 'bindings.json') }); await ledger.load()
  const raw = { id: 's1', name: '测试服', enabled: true }
  const state = { proof: null, found: false, syncOk: true }
  const core = { ledger, ready: Promise.resolve(), config: { binding: { allowSelfRegister: true }, servers: { s1: { syncCredentials: true } } },
    ctx: { tshock: { fetchFor: async (_server, route) => ({ ok: true, data: route.endsWith('/status') ? { officialAccounts: true } : state.proof || { found: false } }) } },
    gameOps: { enabledServers: async () => [raw], rawOf: () => raw, findAccount: async () => ({ found: state.found }), locateAccount: async () => ({ server: raw }) },
    _ensurePushed: async () => ({ ok: state.syncOk }), audit: { append: async () => {} } }
  installOfficialAccounts(core)
  core.ctx.get = name => services[name] || null
  const manager = new BotManager({ dataDir: dir, createBot: async () => bot, now: () => now }); await manager.load()
  await manager.saveConfig({ expectedRevision: manager.revision, config: { appId: '123', appSecret: 'offline-test-secret', ...config } })
  const dispose = await registerAccountCommands(manager, { getService: name => name === 'qqBind' ? core : services[name] || null, now: () => now, pollMs: 10 })
  const disposeCenter = services.dimensionAccounts ? registerDimensionOfficial(manager, name => services[name] || null) : () => {}
  await manager.start(); await new Promise(resolve => setImmediate(resolve))
  const message = async (content, kind = 'group', senderId = 'alice', id = `msg-${++sequence}`) => {
    now += 1100
    await handlers.get('message')({}, { kind, messageId: id, senderId, groupOpenid: kind === 'group' ? 'group' : undefined, content,
      replyTarget: { scope: kind, targetId: kind === 'group' ? 'group' : senderId, msgId: id } })
    return sends.at(-1)
  }
  const waitFor = async predicate => {
    const deadline = Date.now() + 2000
    while (!predicate() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
    assert.ok(predicate(), 'expected asynchronous binding result')
  }
  const click = async button => {
    now += 1100; const id = `click-${++sequence}`
    await handlers.get('interaction')({}, { id, gatewayEventId: `event-${id}`, type: 11, scene: 'group', chat_type: 1,
      group_openid: 'group', group_member_openid: 'alice', data: { resolved: { button_id: button.id, button_data: button.action.data } } })
    return sends.at(-1)
  }
  t.after(async () => { await manager.dispose(); disposeCenter(); await dispose(); await fs.rm(dir, { recursive: true, force: true }) })
  return { dir, manager, ledger, core, state, bot, sends, message, click, waitFor, rejectPrivate: value => { rejectPrivate = value } }
}
const secretMessage = sends => sends.find(row => row.target.scope === 'c2c' && row.content.includes('初始密码：'))

test('center-enabled official accounts retain statistics, images, navigation and scoped ownership', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'qq-official-center-')), center = new DimensionCenter(directory)
  await center.init(); t.after(async () => { await center.close(); await fs.rm(directory, { recursive: true, force: true }) })
  const owner = { provider: 'qq-official', appId: '123', subject: 'alice' }
  const dimension = { enabled: true, center,
    owned: identity => center.list().filter(a => a.owners.some(o => ownerKey(o) === ownerKey(identity))),
    pending: identity => center.pending(identity), confirm: (id, identity) => center.confirm(id, identity),
    register: (identity, name) => center.create({ name, owner: identity }), bind: (identity, name) => center.bind(center.find(name).id, identity) }
  const f = await fixture(t, { responseMode: 'markdown', keyboardMode: 'custom' }, { dimensionAccounts: dimension })
  await f.ledger.bind({ username: 'CenterHero', identity: owner, qq: '', passwordHash: 'old-secret', source: 'test' })
  const migration = await f.message('我的信息')
  assert.match(migration.markdown.content, /历史绑定角色.*CenterHero.*尚未关联到维度中心/)
  const a = await center.create({ name: 'CenterHero', owner, group: 'vip' })
  const pending = center.request(a.id, 'new-device', '127.0.0.1')
  const info = { server: '中心服', game: { found: true, group: 'obsolete', deaths: 0, fishing_quests: 8 }, onlineMinutes: 1365 }
  f.core.playerInfo = async name => { assert.equal(name, 'CenterHero'); return info }
  const labels = reply => reply.keyboard.content.rows.flatMap(row => row.buttons).map(b => b.render_data.label)
  for (const command of ['我的信息', '账号服务']) {
    const reply = await f.message(command)
    assert.match(reply.markdown.content, /死亡次数：0[\s\S]*钓鱼任务：8[\s\S]*累计游戏时长：1365/)
    for (const label of ['返回账号服务', '主菜单', '确认登录']) assert.ok(labels(reply).includes(label))
  }
  const privateReply = await f.message('我的信息', 'c2c')
  assert.ok(labels(privateReply).includes('修改密码')); assert.ok(!labels(privateReply).includes('领取初始密码'))
  const profiles = []
  f.bot.uploadMedia = async () => ({ file_info: 'center-profile-image' })
  f.manager.renderReply = (value, options) => renderVisualReply(value, { ...options, renderer: { config: { enabled: true }, render: async (_kind, { profile }) => {
    profiles.push(profile); return { images: [Buffer.from('89504e470d0a1a0a', 'hex')] }
  } } })
  const imageReply = await f.message('我的信息')
  assert.equal(profiles.at(-1).game.onlineMinutes, 1365); assert.equal(profiles.at(-1).game.group, 'vip')
  assert.ok(labels(imageReply).includes('主菜单'))
  await f.message('账号服务', 'group', 'bob'); assert.equal(profiles.at(-1).bound, false)
  assert.doesNotMatch(JSON.stringify(profiles), /old-secret|passwordHash|new-device|127\.0\.0\.1|subject/)
  f.manager.renderReply = null
  dimension.policy = { loginMethod: 'password' }
  for (const [command, sender] of [['我的信息', 'alice'], ['账号服务', 'alice'], ['账号服务', 'bob'], ['账户服务说明', 'bob']]) {
    const reply = await f.message(command, 'group', sender)
    assert.doesNotMatch(reply.markdown.content, /允许登录|确认登录|账号来源|仅展示当前|密码操作|游戏资料：已获取/)
    assert.ok(!labels(reply).includes('确认登录'))
  }
  dimension.policy.loginMethod = 'qq'
  const own = await f.message('注册 CenterHero'); assert.match(own.markdown.content, /你已绑定角色CenterHero/)
  await center.create({ name: 'OccupiedHero', owner: { provider: 'onebot', subject: '87654321' } })
  const occupied = await f.message('绑定 OccupiedHero', 'group', 'bob')
  assert.match(occupied.markdown.content, /玩家名“OccupiedHero”已经绑定qq87654321/)
  for (const command of ['注册', '绑定']) assert.match((await f.message(command)).markdown.content, /角色名，例如/)
  assert.match((await f.message('改密码secret123', 'c2c', 'bob')).markdown.content, /已启用的群内.*注册 角色名/)
  await f.message('允许登录 ' + pending.id); assert.equal(center.consume(a.id, 'new-device'), true)
  f.core.playerInfo = async () => { throw Error('offline secret') }
  assert.match((await f.message('我的信息')).markdown.content, /服务器暂不可用/)
  dimension.enabled = false
  const legacy = await f.message('我的信息'); assert.match(legacy.markdown.content, /角色：CenterHero/)
  assert.ok(!labels(legacy).includes('确认登录'))
})

test('main menu has two requested rows and unbound account menu opens help and transfer', async t => {
  let issued = 0
  const f = await fixture(t, { responseMode: 'markdown', keyboardMode: 'custom' }, { onebotBridge: { beginTransfer: () => ({ code: '.'.repeat(19) + (issued++ ? '/' : '|') }) } })
  f.manager.registerCommand({ name: 'servers', run: () => '服务器列表' })
  f.manager.registerCommand({ name: 'online', run: () => '在线玩家' })
  const menu = await f.message('菜单')
  const labels = reply => reply.keyboard.content.rows.map(row => row.buttons.map(button => button.render_data.label))
  const button = (reply, label) => reply.keyboard.content.rows.flatMap(row => row.buttons).find(item => item.render_data.label === label)
  assert.deepEqual(labels(menu), [['服务器列表', '在线玩家'], ['账号服务', '使用帮助']])
  const account = await f.click(button(menu, '账号服务'))
  assert.match(account.markdown.content, /# 账号服务/)
  assert.match(account.markdown.content, /绑定状态：未绑定/)
  assert.match(account.markdown.content, /游戏账号：尚未关联/)
  assert.deepEqual(labels(account), [['注册新账号', '绑定已有角色'], ['绑定转移', '账户服务说明'], ['主菜单']])
  for (const [label, command] of [['注册新账号', '/注册 '], ['绑定已有角色', '/绑定 ']]) {
    assert.equal(button(account, label).action.data, command)
    assert.equal(button(account, label).action.enter, false)
  }
  const help = await f.click(button(account, '账户服务说明'))
  assert.match(help.markdown.content, /还没有进入游戏服.*注册新账号/)
  assert.match(help.markdown.content, /已有你的角色.*绑定已有角色/)
  assert.match(help.markdown.content, /输入框中补全角色名/)
  assert.match(help.markdown.content, /旧版机器人账号.*绑定转移.*一键转移.*直接发送/)
  await f.click(button(help, '返回账号服务'))
  assert.ok(button(account, '绑定转移')); assert.equal(button(account, '领取初始密码'), undefined)
  const transfer = await f.click(button(account, '绑定转移'))
  assert.match(transfer.markdown.content, /# 绑定转移/)
  assert.equal(button(transfer, '一键转移').action.enter, true)
  assert.equal(button(transfer, '一键转移').action.type, 2)
  const refreshed = await f.click(button(transfer, '更新转移入口'))
  assert.notEqual(button(refreshed, '一键转移').action.data, button(transfer, '一键转移').action.data)
  const returned = await f.click(button(refreshed, '返回账号服务'))
  assert.match(returned.markdown.content, /# 账号服务/)
  assert.ok(f.sends.every(reply => !reply.keyboard || reply.keyboard.content.rows.length <= 5))
})

test('bound account menu shows own profile with private password actions and no registration choices', async t => {
  const f = await fixture(t, { responseMode: 'markdown', keyboardMode: 'custom' })
  await f.message('注册 Hero')
  f.core.playerInfo = async () => ({ server: '测试服', game: { found: true, deaths: 2 }, onlineMinutes: 15 })
  const account = await f.message('账号服务', 'c2c')
  assert.match(account.markdown.content, /# 账号服务/)
  assert.doesNotMatch(account.markdown.content, /绑定状态：已绑定|绑定身份|账号来源|游戏资料：已获取|仅展示当前|密码操作/)
  assert.match(account.markdown.content, /角色：Hero/)
  assert.match(account.markdown.content, /死亡次数：2/)
  const buttons = account.keyboard.content.rows.flatMap(row => row.buttons)
  assert.ok(buttons.some(item => item.render_data.label === '领取初始密码'))
  assert.ok(buttons.some(item => item.render_data.label === '修改密码' && item.action.enter === false))
  assert.equal(buttons.some(item => /注册新账号|绑定已有角色|绑定转移|账户服务说明/.test(item.render_data.label)), false)
  const group = await f.message('账号服务')
  assert.match(group.markdown.content, /角色：Hero/)
  assert.doesNotMatch(group.markdown.content, /初始密码|passwordHash/)
  assert.equal(group.keyboard.content.rows.flatMap(row => row.buttons).some(item => /密码/.test(item.render_data.label)), false)
  const other = await f.message('账号服务', 'group', 'bob')
  assert.doesNotMatch(other.markdown.content, /Hero/)
  assert.ok(other.keyboard.content.rows.flatMap(row => row.buttons).some(item => item.render_data.label === '注册新账号'))
})

test('account service distinguishes a pending game verification from an unbound account', async t => {
  const f = await fixture(t, { responseMode: 'markdown', keyboardMode: 'custom' })
  f.state.found = true
  await f.message('绑定 PendingHero')
  const account = await f.message('账号服务')
  assert.match(account.markdown.content, /绑定状态：等待游戏内验证/)
  assert.doesNotMatch(account.markdown.content, /qqbind [a-f0-9]{24}/)
  await f.message('取消绑定')
  assert.match((await f.message('账号服务')).markdown.content, /绑定状态：未绑定/)
})

test('account images receive only the current QQ user public profile and retain native navigation', async t => {
  const f = await fixture(t, { responseMode: 'markdown', keyboardMode: 'custom' })
  await f.message('注册 OwnHero')
  f.core.playerInfo = async () => ({ server: '测试服', game: { found: true, deaths: 2, group: 'default' }, onlineMinutes: 15 })
  const profiles = []
  f.bot.uploadMedia = async () => ({ file_info: 'isolated-account-image' })
  f.manager.renderReply = (value, options) => renderVisualReply(value, { ...options, renderer: {
    config: { enabled: true }, render: async (kind, { profile }) => {
      assert.equal(kind, 'account'); profiles.push(profile)
      return { images: [Buffer.from('89504e470d0a1a0a', 'hex')] }
    },
  } })
  const own = await f.message('账号服务')
  assert.match(own.markdown.content, /已绑定.*OwnHero/)
  assert.equal(profiles[0].username, 'OwnHero')
  assert.equal(profiles[0].game.deaths, 2)
  assert.equal(profiles[0].game.onlineMinutes, 15)
  assert.equal(profiles[0].game.server, '测试服')
  const other = await f.message('账号服务', 'group', 'bob')
  assert.deepEqual(profiles[1], { bound: false, pending: false })
  assert.doesNotMatch(other.markdown.content, /OwnHero/)
  assert.doesNotMatch(JSON.stringify(profiles), /password|hash|subject|DEMO|星野/i)
  assert.deepEqual(f.sends.slice(-4).map(reply => reply.msgType), [7, 2, 7, 2])
  assert.ok(other.keyboard.content.rows.flatMap(row => row.buttons).some(button => button.render_data.label === '主菜单'))
})

test('transfer submenu embeds a fresh auto-send command; the token message is forwarded once without a confirmation command', async t => {
  let sequence = 0
  const observations = [], bridge = {
    beginTransfer: () => ({ code: '.'.repeat(14) + '-_|\\/' + (sequence++ ? '/' : '.') }),
    observeOfficialTransfer: async input => { observations.push(input); await input.context.reply({ text: '绑定转移成功', buttons: [] }) },
  }
  const f = await fixture(t, { responseMode: 'markdown', keyboardMode: 'custom' }, { onebotBridge: bridge })
  await f.message('菜单')
  assert.ok(f.sends.at(-1).keyboard.content.rows.flatMap(row => row.buttons).some(item => item.render_data.label === '账号服务'))
  const first = await f.message('绑定转移')
  assert.doesNotMatch(first.markdown.content, /点击下方按钮/)
  assert.match(first.markdown.content, /角色和密码保持不变/)
  assert.match(first.markdown.content, /5 分钟内有效/)
  const action = first.keyboard.content.rows[0].buttons[0].action
  assert.equal(action.type, 2); assert.equal(action.enter, true); assert.equal(action.reply, true)
  assert.match(action.data, /^\/绑定转移 [.\-_|\\/]{20}$/)
  assert.ok(action.data.includes('\\/'), 'button command preserves a literal backslash and slash')
  const second = await f.message('绑定转移')
  assert.notEqual(second.keyboard.content.rows[0].buttons[0].action.data, action.data)
  const before = f.sends.length
  const sentCommand = second.keyboard.content.rows[0].buttons[0].action.data
  await f.message(` <@${'A1B2'.repeat(8)}> ${sentCommand}`)
  assert.equal(observations.length, 1)
  assert.equal(observations[0].code, sentCommand.split(' ')[1])
  assert.equal(observations[0].identity.subject, 'alice'); assert.equal(observations[0].groupOpenid, 'group')
  assert.equal(f.sends.length, before + 1); assert.match(f.sends.at(-1).content, /绑定转移成功/)
  assert.equal(f.manager.commands.has('confirmenrichment'), false)
})

test('transfer submenu requires custom buttons and rejects private messages without creating a request', async t => {
  let requests = 0
  const f = await fixture(t, {}, { onebotBridge: { beginTransfer: () => { requests++; return { code: '.'.repeat(20) } } } })
  await f.message('绑定转移'); assert.match(f.sends.at(-1).content, /启用 Markdown/)
  await f.message('绑定转移', 'c2c'); assert.match(f.sends.at(-1).content, /请在群内/)
  assert.equal(requests, 0)
})

test('group registration replies publicly and sends password only to the same user in an independent C2C request', async t => {
  const f = await fixture(t)
  await f.message('<@!123> /注册 Hero')
  const dm = secretMessage(f.sends), group = f.sends.find(row => row.target.scope === 'group')
  assert.ok(dm); assert.match(group.content, /注册成功/); assert.match(group.content, /已私信发送/)
  assert.deepEqual(dm.target, { scope: 'c2c', targetId: 'alice' })
  assert.equal(dm.extra.event_id, undefined); assert.equal(dm.target.msgId, undefined)
  const password = /初始密码：([^\n]+)/.exec(dm.content)[1]
  assert.match(password, /^[a-z0-9]{6}$/); assert.match(password, /[a-z]/); assert.match(password, /[0-9]/)
  assert.equal(group.content, '注册成功\n角色：Hero\n初始密码已私信发送，请查看机器人私聊。')
  assert.equal(dm.content, `账号注册\n角色名：Hero\n初始密码：${password}\n请妥善保管，不要转发到群里。`)
  assert.equal(await bcrypt.compare(password, f.ledger.secretsOf('Hero').passwordHash), true)
  assert.equal(group.content.includes(password), false)
  assert.equal(JSON.stringify(f.manager.logs()).includes(password), false)
  assert.equal((await fs.readFile(path.join(f.dir, 'official-credential-delivery.json'), 'utf8')).includes(password), false)
})
test('failed private push keeps encrypted password, blocks group disclosure and other users, then allows passive C2C claim once', async t => {
  const f = await fixture(t); f.rejectPrivate(true)
  await f.message('注册 Hero')
  assert.match(f.sends.at(-1).content, /注册成功/); assert.match(f.sends.at(-1).content, /未送达/)
  await f.message('领取密码')
  assert.match(f.sends.at(-1).content, /请在私聊领取/)
  f.rejectPrivate(false)
  await f.message('领取密码', 'c2c', 'bob')
  assert.match(f.sends.at(-1).content, /没有可领取/)
  f.rejectPrivate(false)
  await f.message('领取密码', 'c2c')
  const dm = secretMessage(f.sends); assert.ok(dm); assert.ok(dm.target.msgId)
  const password = /初始密码：([^\n]+)/.exec(dm.content)[1]
  assert.equal(JSON.stringify(f.manager.logs()).includes(password), false)
  const before = f.sends.length
  await f.message('领取密码', 'c2c')
  assert.equal(f.sends.length, before + 1); assert.match(f.sends.at(-1).content, /没有可领取/)
})
test('duplicate registration never creates or privately delivers a second credential', async t => {
  const f = await fixture(t)
  await f.message('注册 Hero', 'group', 'alice', 'same-message')
  const first = f.sends.length
  await f.message('注册 Hero', 'group', 'alice', 'same-message')
  assert.equal(f.sends.length, first)
  await f.message('注册 Hero')
  assert.equal(f.ledger.size, 1)
  assert.equal(f.sends.filter(row => row.target.scope === 'c2c').length, 1)
  assert.match(f.sends.at(-1).content, /已经绑定/)
})
test('group binding waits for exact authenticated game proof, then emits sequence 2 result and private password', async t => {
  const f = await fixture(t); f.state.found = true
  await f.message('绑定 Hero')
  const instruction = f.sends.at(-1)
  assert.match(instruction.content, /qqbind [0-9a-f]{24}/)
  assert.equal(f.ledger.size, 0); assert.equal(secretMessage(f.sends), undefined)
  f.state.proof = { found: true, username: 'Hero', uuid: 'abcdef' }
  await f.waitFor(() => f.sends.some(row => row.target.scope === 'group' && row.content.includes('绑定成功')))
  const group = f.sends.at(-1)
  assert.equal(group.target.msgId, instruction.target.msgId)
  assert.equal(group.extra.msg_seq, 2); assert.equal(instruction.extra.msg_seq, 1)
  assert.equal(secretMessage(f.sends).target.targetId, 'alice')
  assert.equal(f.ledger.secretsOf('Hero').uuid, 'abcdef')
  await new Promise(resolve => setTimeout(resolve, 35))
  assert.equal(f.sends.filter(row => row.content.includes('绑定成功')).length, 1)
})
test('wrong account game proof cannot bind or rotate a password', async t => {
  const f = await fixture(t)
  await f.message('绑定 Hero')
  f.state.proof = { found: true, username: 'Victim', uuid: 'abcdef' }
  await f.waitFor(() => f.sends.some(row => row.content.includes('不一致')))
  assert.equal(f.ledger.size, 0); assert.equal(secretMessage(f.sends), undefined)
})
test('cancellation and disconnect stop background binding before mutation', async t => {
  const f = await fixture(t)
  await f.message('绑定 Hero')
  await f.message('取消绑定')
  f.state.proof = { found: true, username: 'Hero', uuid: 'abcdef' }
  await new Promise(resolve => setTimeout(resolve, 40)); assert.equal(f.ledger.size, 0)
  f.state.proof = null
  await f.message('绑定 Hero')
  await f.manager.stop()
  f.state.proof = { found: true, username: 'Hero', uuid: 'abcdef' }
  await new Promise(resolve => setTimeout(resolve, 40)); assert.equal(f.ledger.size, 0)
})
test('partial game synchronization stays in operator logs and does not add user-facing boilerplate', async t => {
  const f = await fixture(t); f.state.syncOk = false
  await f.message('注册 Hero')
  assert.equal(f.ledger.size, 1); assert.ok(secretMessage(f.sends))
  assert.equal(f.sends.at(-1).content.split('\n').length, 3)
  assert.doesNotMatch(f.sends.at(-1).content, /同步|哈希|本服|凭据/)
  assert.ok(f.manager.logs().some(row => row.type === 'account' && row.sync === 'pending'))
})
test('registration succeeds and privately delivers credentials with every replica offline', async t => {
  const f = await fixture(t)
  f.core.ctx.tshock.fetchFor = async () => { throw new Error('ECONNREFUSED') }
  f.core.gameOps.findAccount = async () => { throw new Error('must not look up local accounts') }
  f.core._ensurePushed = async () => { throw new Error('replica offline') }
  await f.message('注册 Hero')
  assert.equal(f.ledger.size, 1); assert.ok(secretMessage(f.sends))
  assert.match(f.sends.at(-1).content, /注册成功/)
  assert.doesNotMatch(f.sends.at(-1).content, /同步|哈希|本服|凭据/)
})
test('my profile is discoverable from menu and isolated by the actual requesting QQ identity', async t => {
  const f = await fixture(t)
  await f.message('菜单')
  // Plain-text mode has no keyboard; inspect the same menu business reply.
  const menu = await f.manager.commands.get('menu').run({ commands: f.manager.status().commands })
  assert.ok(menu.buttons.flat().some(button => button.label === '账号服务' && button.action === 'account'))
  assert.equal(menu.buttons.flat().some(button => /演示|测试|输入内容|分页/.test(button.label)), false)
  await f.message('我的信息'); assert.match(f.sends.at(-1).content, /尚未绑定/)
  await f.message('注册 Hero')
  f.core.playerInfo = async () => ({ server: '测试服', game: { found: true, group: 'default', deaths: 2, fishing_quests: 4 }, onlineMinutes: 15 })
  await f.message('我的信息 Victim')
  assert.match(f.sends.at(-1).content, /角色：Hero/)
  assert.match(f.sends.at(-1).content, /死亡次数：2/)
  assert.match(f.sends.at(-1).content, /15 分钟/)
  assert.doesNotMatch(f.sends.at(-1).content, /初始密码|passwordHash|subject|Victim/)
  await f.message('我的信息', 'group', 'bob'); assert.match(f.sends.at(-1).content, /尚未绑定/)
  f.core.playerInfo = async () => { throw new Error('offline') }
  await f.message('me', 'c2c'); assert.match(f.sends.at(-1).content, /角色：Hero/)
  assert.match(f.sends.at(-1).content, /服务器暂不可用/)
})
test('private credential card includes a command button that opens the password input without auto-sending', async t => {
  const f = await fixture(t, { responseMode: 'markdown', keyboardMode: 'custom' })
  await f.message('注册 Hero')
  const dm = f.sends.find(row => row.target.scope === 'c2c'), group = f.sends.find(row => row.target.scope === 'group')
  assert.equal(dm.msgType, 2); assert.match(dm.markdown.content, /账号注册/)
  assert.match(dm.markdown.content, /初始密码：`[a-z0-9]{6}`/)
  const button = dm.keyboard.content.rows[0].buttons[0]
  assert.equal(button.render_data.label, '修改密码')
  assert.equal(button.action.type, 2); assert.equal(button.action.data, '/改密码 ')
  assert.equal(button.action.enter, false)
  assert.equal(dm.target.msgId, undefined); assert.equal(dm.extra.event_id, undefined)
  assert.equal(group.markdown.content.split('\n\n').length, 3)
  assert.equal(group.keyboard, undefined)
})
test('private password command needs no old password, never runs in groups and hides input from message previews', async t => {
  const f = await fixture(t, { messagePreview: true })
  await f.message('注册 Hero')
  const old = f.ledger.secretsOf('Hero').passwordHash
  await f.message('改密码 newpass6')
  assert.match(f.sends.at(-1).content, /私聊改密码/)
  assert.equal(f.ledger.secretsOf('Hero').passwordHash, old)
  await f.message('改密码 newpass6', 'c2c', 'bob')
  assert.match(f.sends.at(-1).content, /没有绑定/)
  await f.message('改密码 newpass6', 'c2c', 'alice', 'reset-once')
  const changed = f.ledger.secretsOf('Hero').passwordHash
  assert.equal(await bcrypt.compare('newpass6', changed), true)
  assert.match(f.sends.at(-1).content, /密码修改成功/)
  assert.doesNotMatch(f.sends.at(-1).content, /newpass6/)
  const count = f.sends.length
  await f.message('改密码 newpass6', 'c2c', 'alice', 'reset-once')
  assert.equal(f.sends.length, count)
  assert.equal(f.ledger.secretsOf('Hero').passwordHash, changed)
  assert.doesNotMatch(JSON.stringify(f.manager.logs()), /newpass6/)
})
test('changing password invalidates and clears a previously undelivered initial password', async t => {
  const f = await fixture(t)
  f.rejectPrivate(true); await f.message('注册 Hero'); f.rejectPrivate(false)
  await f.message('改密码 freshp6', 'c2c')
  assert.match(f.sends.at(-1).content, /密码修改成功/)
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.dir, 'official-credential-delivery.json'), 'utf8')).rows, {})
  await f.message('领取密码', 'c2c')
  assert.match(f.sends.at(-1).content, /没有可领取/)
  assert.equal(secretMessage(f.sends), undefined)
})
test('password help opens the input box and invalid new passwords do not change credentials', async t => {
  const f = await fixture(t, { responseMode: 'markdown', keyboardMode: 'custom' })
  await f.message('注册 Hero')
  const before = f.ledger.secretsOf('Hero').passwordHash
  await f.message('改密码', 'c2c')
  assert.equal(f.sends.at(-1).keyboard.content.rows[0].buttons[0].action.data, '/改密码 ')
  await f.message('修改密码 short', 'c2c')
  assert.match(f.sends.at(-1).markdown.content, /至少 6 位/)
  assert.equal(f.ledger.secretsOf('Hero').passwordHash, before)
  await f.message('改密码 freshp6 other', 'c2c')
  assert.match(f.sends.at(-1).markdown.content, /不含空格/)
  assert.equal(f.ledger.secretsOf('Hero').passwordHash, before)
})
test('private rich-message rejection falls back once without logging any credential text', async t => {
  const f = await fixture(t, { responseMode: 'markdown', keyboardMode: 'custom' })
  const send = f.bot.send.bind(f.bot)
  f.bot.send = async payload => {
    if (payload.target.scope === 'c2c' && payload.msgType === 2)
      throw Object.assign(new Error('markdown permission rejected ' + payload.markdown.content), { httpStatus: 403, bizCode: 304037 })
    return send(payload)
  }
  await f.message('注册 Hero')
  const dm = secretMessage(f.sends)
  assert.ok(dm)
  const password = /初始密码：([^\n]+)/.exec(dm.content)[1]
  assert.doesNotMatch(JSON.stringify(f.manager.logs()), new RegExp(password))
  assert.equal(f.manager.status().richFallbacks, 1)
})
