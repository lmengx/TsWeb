import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { BotManager } from '../service.js'
import { registerServerCommands } from '../server-commands.js'
import { normalizeReply } from '../messages.js'

async function fixture(t, extra = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'qq-server-commands-'))
  const handlers = new Map(), sends = [], calls = [], acks = []
  let now = 10000, sequence = 0
  const bot = { on: (name, fn) => handlers.set(name, fn), off: name => handlers.delete(name),
    start: signal => new Promise(resolve => { bot.finish = resolve; signal.addEventListener('abort', resolve, { once: true }) }),
    stop: () => bot.finish?.(), send: async payload => { sends.push(payload) },
    acknowledgeInteraction: async (id, code) => { acks.push({ id, code }) },
  }
  const state = { servers: [{ id: 'a', name: '本机测试', enabled: true, connected: true, host: 'private-host', port: 1234, token: 'private-rest-token', note: 'private-note' }],
    status: { status: '200', playercount: 0, maxplayers: 16, world: '测试世界', uptime: '1.02:03:04', serverversion: '1.4.5.8', token: 'private-rest-token' },
    players: [], ...extra,
  }
  const services = {
    servers: { list: async () => state.servers, getRaw: id => state.servers.find(server => server.id === id) },
    tshock: { fetchFor: async (server, endpoint, params, options) => {
      calls.push({ id: server.id, endpoint, params, options })
      if (state.failure) throw state.failure
      if (state.response) return state.response
      return { ok: true, status: 200, data: endpoint === '/v2/server/status' ? state.status : { status: '200', players: state.players } }
    } },
  }
  const manager = new BotManager({ dataDir: directory, createBot: async () => bot, now: () => now })
  await manager.load(); registerServerCommands(manager, { getService: name => services[name] })
  await manager.saveConfig({ expectedRevision: manager.revision, config: { appId: '123', appSecret: 'offline-test-secret', responseMode: 'markdown', keyboardMode: 'custom' } })
  await manager.start(); await new Promise(resolve => setImmediate(resolve))
  const message = async content => {
    now += 1100; const id = `message-${++sequence}`
    await handlers.get('message')({}, { kind: 'group', messageId: id, senderId: 'user', groupOpenid: 'group', content,
      replyTarget: { scope: 'group', targetId: 'group', msgId: id } })
    return sends.at(-1)
  }
  const click = async button => {
    now += 100; const id = `click-${++sequence}`
    await handlers.get('interaction')({}, { id, gatewayEventId: `event-${id}`, type: 11, scene: 'group', chat_type: 1,
      group_openid: 'group', group_member_openid: 'user', data: { resolved: { button_data: button.action.data, button_id: button.id } } })
    return sends.at(-1)
  }
  t.after(async () => { await manager.dispose(); await fs.rm(directory, { recursive: true, force: true }) })
  return { manager, state, services, sends, calls, acks, message, click }
}
const buttons = reply => reply.keyboard.content.rows.flatMap(row => row.buttons)
const findButton = (reply, label) => buttons(reply).find(button => button.render_data.label === label)

test('online returns every enabled server without a server picker', async t => {
  const f = await fixture(t, { servers: [{ id: 'a', name: '一服', enabled: true }, { id: 'b', name: '二服', enabled: true }, { id: 'c', name: '停用', enabled: false }] })
  const reply = await f.message('在线')
  assert.match(reply.markdown.content, /一服/); assert.match(reply.markdown.content, /二服/)
  assert.doesNotMatch(reply.markdown.content, /停用|请选择/)
  assert.deepEqual(f.calls.map(call => call.id).sort(), ['a', 'b'])
  assert.deepEqual(buttons(reply).map(button => button.render_data.label), ['刷新在线', '服务器列表', '主菜单'])
})

test('main menu opens real server list without publishing addresses, credentials, notes or disabled servers', async t => {
  const f = await fixture(t)
  f.state.servers.push({ id: 'disabled', name: 'disabled-private-server', enabled: false })
  const menu = await f.message('<@!9000000007> /menu')
  const list = await f.click(findButton(menu, '服务器列表'))
  assert.match(list.markdown.content, /本机测试/)
  assert.equal(/private-host|private-rest-token|private-note|1234|disabled-private-server/.test(JSON.stringify(list)), false)
  assert.equal(f.calls.length, 0)
  assert.deepEqual(f.acks.map(ack => ack.code), [0])
})
test('status and online buttons query real service endpoints and preserve zero players', async t => {
  const f = await fixture(t)
  const list = await f.message('/servers')
  const status = await f.click(findButton(list, '1. 本机测试'))
  assert.match(status.markdown.content, /当前在线：0 \/ 16/)
  assert.match(status.markdown.content, /测试世界/)
  assert.equal(JSON.stringify(status).includes('private-rest-token'), false)
  const online = await f.click(findButton(status, '全服在线'))
  assert.match(online.markdown.content, /当前没有在线玩家/)
  assert.deepEqual(f.calls.map(call => call.endpoint), ['/v2/server/status', '/v2/players/list'])
  assert.ok(f.calls.every(call => call.options.timeoutMs === 5000))
})
test('server list pages remain within five keyboard rows and buttons retain stable server IDs', async t => {
  const f = await fixture(t, { servers: Array.from({ length: 9 }, (_, index) => ({ id: `server-${index}`, name: `服${index}`, enabled: true })) })
  const first = await f.message('服务器')
  assert.equal(first.keyboard.content.rows.length, 5)
  assert.match(first.markdown.content, /1\/3/)
  const second = await f.click(findButton(first, '下一页'))
  assert.match(second.markdown.content, /2\/3/)
  const choice = findButton(second, '5. 服4')
  f.state.servers.reverse()
  await f.click(choice)
  assert.equal(f.calls.at(-1).id, 'server-4')
})
test('online players paginate, refresh with current data and publish display names only', async t => {
  const f = await fixture(t, { players: Array.from({ length: 300 }, (_, index) => ({ nickname: `玩家${index}`, username: 'private-account', ip: 'private-ip', uuid: 'private-uuid', group: 'superadmin' })) })
  const first = await f.message('在线')
  assert.ok(findButton(first, '下一页'))
  const second = await f.click(findButton(first, '下一页'))
  assert.match(second.markdown.content, /全服在线：300 人/)
  assert.equal(/private-account|private-ip|private-uuid|superadmin/.test(JSON.stringify(second)), false)
  f.state.players = [{ nickname: '新玩家' }]
  const refreshed = await f.click(findButton(second, '刷新在线'))
  assert.match(refreshed.markdown.content, /1\/1/)
  assert.match(refreshed.markdown.content, /新玩家/)
  assert.equal(findButton(refreshed, '下一页'), undefined)
})
test('online ignores stale server arguments and always returns all servers', async t => {
  const f = await fixture(t)
  f.state.servers.push({ id: 'b', name: '维度副服 7778', enabled: true })
  const reply = await f.message('/online 维度副服 7778')
  assert.match(reply.markdown.content, /本机测试/); assert.match(reply.markdown.content, /维度副服 7778/)
  assert.deepEqual(f.calls.map(call => call.id).sort(), ['a', 'b'])
  await f.message('/server 2'); assert.equal(f.calls.at(-1).id, 'b')
})

test('unknown, ambiguous and disabled targets never reach a TShock endpoint', async t => {
  const f = await fixture(t, { servers: [{ id: 'a', name: '同名', enabled: true }, { id: 'b', name: '同名', enabled: true }, { id: 'c', name: '停用', enabled: false }] })
  for (const input of ['server ../../rawcmd', 'server 同名', 'server c']) {
    const reply = await f.message(input)
    assert.match(reply.markdown.content, /同名|未找到/)
  }
  assert.equal(f.calls.length, 0)
})
test('a server removed after rendering is rechecked before a callback query', async t => {
  const f = await fixture(t)
  const list = await f.message('服务器')
  const button = findButton(list, '1. 本机测试')
  f.state.servers[0].enabled = false
  await f.click(button)
  assert.equal(f.calls.length, 0)
  assert.match(f.sends.at(-1).markdown.content, /暂无启用的服务器/)
})
test('missing optional services report a usable card and can recover without restarting the bot', async t => {
  const f = await fixture(t)
  const registry = f.services.servers; delete f.services.servers
  const missing = await f.message('服务器')
  assert.match(missing.markdown.content, /启用 servers/)
  f.services.servers = registry
  assert.match((await f.message('服务器')).markdown.content, /本机测试/)
})
test('timeouts, REST authentication errors and malformed payloads do not leak errors or fabricate zero players', async t => {
  const f = await fixture(t)
  f.state.failure = Object.assign(new Error('http://private-host?token=private-rest-token'), { type: 'timeout' })
  let reply = await f.message('服状态')
  assert.match(reply.markdown.content, /查询超时/)
  f.state.failure = null; f.state.response = { ok: false, status: 401, data: { error: 'private-rest-token' } }
  reply = await f.message('服状态'); assert.match(reply.markdown.content, /鉴权失败/)
  f.state.response = { ok: true, status: 200, data: { status: '200' } }
  reply = await f.message('在线'); assert.match(reply.markdown.content, /暂不可用，在线人数未知/)
  assert.equal(/private-host|private-rest-token/.test(JSON.stringify(f.sends) + JSON.stringify(f.manager.logs())), false)
  assert.equal(f.manager.status().lastError, '')
})
test('dynamic names are escaped and replies remain within the structured-message size limits', async t => {
  const f = await fixture(t, { players: Array.from({ length: 10 }, () => ({ nickname: '[x](https://example.com) **bold**'.repeat(8) })) })
  f.state.servers[0].name = '**服** [link](https://example.com)'
  const reply = await f.message('在线')
  assert.match(reply.markdown.content, /\\\*\\\*服/)
  assert.doesNotThrow(() => normalizeReply({ text: reply.markdown.content, markdown: reply.markdown.content }))
  assert.ok(reply.markdown.content.length < 1800)
})
test('unregistering business commands removes their actions and aliases without changing the transport', async t => {
  const f = await fixture(t)
  const second = new BotManager({ dataDir: f.manager.dataDir, createBot: async () => null })
  const off = registerServerCommands(second, { getService: name => f.services[name] })
  assert.ok(second.commands.has('在线')); off()
  assert.equal(second.commands.has('servers'), false)
  assert.equal(second.commands.has('在线'), false)
  assert.equal(second.actions.has('server-picker'), false)
})

test('renderer failure preserves live text queries and navigation without exposing the cause', async t => {
  const f = await fixture(t, { players: [{ nickname: '仍可查询的玩家' }] })
  f.services.qqRenderer = { config: { enabled: true }, render: async () => { throw new Error('private-rest-token') } }
  const servers = await f.message('服务器')
  assert.match(servers.markdown.content, /本机测试/)
  assert.ok(findButton(servers, '主菜单'))
  const online = await f.message('在线')
  assert.match(online.markdown.content, /仍可查询的玩家/)
  assert.ok(findButton(online, '刷新在线'))
  assert.doesNotMatch(JSON.stringify(f.sends) + JSON.stringify(f.manager.logs()), /private-rest-token/)
})
