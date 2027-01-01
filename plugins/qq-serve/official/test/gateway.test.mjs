import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createBot } from '../engine/sdk.js'
import { BotManager } from '../service.js'
import { GroupService } from '../../groups.js'

const require = createRequire(import.meta.url)
const { WebSocketServer } = require('../node_modules/ws')
async function until(predicate, description) {
  const deadline = Date.now() + 4000
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timeout waiting for ${description}`)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

test('real SDK message dispatch retains raw owner data for live group previews before authorization', async t => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await new Promise(resolve => server.once('listening', resolve))
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'qq-group-sdk-'))
  const originalFetch = globalThis.fetch, outgoing = []
  globalThis.fetch = async (url, init = {}) => {
    const pathname = new URL(url).pathname
    if (pathname.endsWith('getAppAccessToken')) return Response.json({ access_token: 'offline-group-token', expires_in: 7200 })
    if (pathname === '/gateway') return Response.json({ url: `ws://127.0.0.1:${server.address().port}` })
    if (pathname === '/v2/groups/test-group/info') return Response.json({ group_name: '真实协议测试群', group_member_num: 9 })
    outgoing.push({ pathname, init }); throw new Error(`Unexpected offline request ${pathname}`)
  }
  server.on('connection', socket => {
    socket.on('message', bytes => {
      const payload = JSON.parse(String(bytes))
      if (payload.op === 1) { socket.send(JSON.stringify({ op: 11 })); return }
      if (payload.op !== 2) return
      socket.send(JSON.stringify({ op: 0, s: 1, t: 'READY', d: { session_id: 'offline-groups', user: { id: 'bot' } } }))
      socket.send(JSON.stringify({ op: 0, s: 2, t: 'GROUP_AT_MESSAGE_CREATE', d: {
        id: 'group-message', group_openid: 'test-group', content: '<@!123> 请认准这个群', timestamp: new Date().toISOString(),
        author: { member_openid: 'test-member', username: '明确的群主', member_role: 'owner' },
      } }))
    })
    socket.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 1000 } }))
  })
  const groups = new GroupService({ dataDir, getMode: () => 'official', getAppId: () => '123', getOnebot: () => null })
  await groups.load()
  const manager = new BotManager({ dataDir, createBot }); manager.groupPolicy = groups
  t.after(async () => {
    await manager.dispose(); await groups.dispose()
    for (const socket of server.clients) socket.terminate()
    await new Promise(resolve => server.close(resolve))
    globalThis.fetch = originalFetch; await fs.rm(dataDir, { recursive: true, force: true })
  })
  await manager.load(); await manager.saveConfig({ expectedRevision: manager.revision, config: { appId: '123', appSecret: 'offline-only' } })
  await manager.start()
  await until(() => groups.snapshot().groups[0]?.infoState === 'available', 'group preview and metadata from SDK')
  const row = groups.snapshot().groups[0]
  assert.equal(row.preview.text, '请认准这个群'); assert.equal(row.preview.author, '明确的群主')
  assert.equal(row.owner, '明确的群主'); assert.equal(row.count, 9); assert.equal(row.name, '真实协议测试群')
  assert.equal(row.enabled, false); assert.deepEqual(outgoing, [])
})

for (const kind of ['c2c', 'group']) test(`real ${kind} WebSocket callback preserves event ID and suppresses repeated gateway deliveries`, async t => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await new Promise(resolve => server.once('listening', resolve))
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'qq-gateway-'))
  const originalFetch = globalThis.fetch, requests = []
  let socket, sequence = 0, callbackData, now = 10000
  const dispatch = (type, data, id) => socket.send(JSON.stringify({ op: 0, s: ++sequence, t: type, id, d: data }))
  globalThis.fetch = async (url, init = {}) => {
    const pathname = new URL(url).pathname, body = init.body ? JSON.parse(init.body) : undefined
    requests.push({ pathname, method: init.method, body })
    if (pathname.endsWith('getAppAccessToken')) return Response.json({ access_token: 'offline-test-token', expires_in: 7200 })
    if (pathname === '/gateway') return Response.json({ url: `ws://127.0.0.1:${server.address().port}` })
    if (pathname.startsWith('/interactions/')) return new Response(null, { status: 204 })
    if (pathname === `/v2/${kind === 'group' ? 'groups/test-group' : 'users/test-user'}/messages`) {
      if (body.event_id && body.event_id !== 'gateway-envelope-event-id') return Response.json({ code: 400, message: 'event_id invalid' }, { status: 400 })
      if (requests.filter(x => x.pathname === pathname).length === 1) {
        const data = body.keyboard.content.rows[0].buttons[0].action.data
        callbackData = data
        setTimeout(() => dispatch('INTERACTION_CREATE', {
          id: 'click-id', type: 11, scene: kind, chat_type: kind === 'group' ? 1 : 2, version: 1,
          ...(kind === 'group' ? { group_openid: 'test-group', group_member_openid: 'test-user' } : { user_openid: 'test-user' }),
          data: { type: 11, resolved: { button_data: data, button_id: 'b0_0' } },
        }, 'gateway-envelope-event-id'), 20)
      } else if (body.event_id === 'gateway-envelope-event-id') {
        // Replayed gateway deliveries may contain a changed inner click ID.
        // A genuinely new click on reusable navigation has a new envelope ID.
        setTimeout(() => {
          now += 5000
          for (const [id, envelope] of [['repeat-click-1', 'gateway-envelope-event-id'], ['repeat-click-2', 'gateway-envelope-event-id']]) dispatch('INTERACTION_CREATE', {
            id, type: 11, scene: kind, chat_type: kind === 'group' ? 1 : 2, version: 1,
            ...(kind === 'group' ? { group_openid: 'test-group', group_member_openid: 'test-user' } : { user_openid: 'test-user' }),
            data: { type: 11, resolved: { button_data: callbackData, button_id: 'b0_0' } },
          }, envelope)
        }, 20)
      }
      return Response.json({ id: `outgoing-${requests.length}` })
    }
    throw new Error(`Unexpected offline request ${pathname}`)
  }
  server.on('connection', ws => {
    socket = ws
    ws.on('message', bytes => {
      const payload = JSON.parse(String(bytes))
      if (payload.op === 1) { ws.send(JSON.stringify({ op: 11 })); return }
      if (payload.op !== 2) return
      assert.equal(payload.d.intents, (1 << 25) | (1 << 26))
      dispatch('READY', { session_id: 'offline-session', user: { id: 'bot' } }, 'ready-id')
      setTimeout(() => dispatch(kind === 'group' ? 'GROUP_AT_MESSAGE_CREATE' : 'C2C_MESSAGE_CREATE', {
        id: 'user-message-id', content: 'menu', timestamp: new Date().toISOString(),
        ...(kind === 'group' ? { group_openid: 'test-group', author: { member_openid: 'test-user' } } : { author: { user_openid: 'test-user' } }),
      }, 'message-envelope-id'), 10)
    })
    ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 1000 } }))
  })
  const manager = new BotManager({ dataDir, createBot, now: () => now })
  t.after(async () => {
    await manager.dispose()
    for (const client of server.clients) client.terminate()
    await new Promise(resolve => server.close(resolve))
    globalThis.fetch = originalFetch
    await fs.rm(dataDir, { recursive: true, force: true })
  })
  await manager.load()
  await manager.saveConfig({ expectedRevision: manager.revision, config: { appId: '123', appSecret: 'offline-only',
    responseMode: 'markdown', keyboardMode: 'custom' } })
  await manager.start()
  await until(() => (manager.status().interactionsHandled === 1 && manager.status().interactionsSuppressed === 2) || manager.status().interactionsFailed > 0, 'callback follow-up and duplicate suppression')
  assert.equal(manager.status().lastError, '')
  assert.equal(manager.status().interactionsHandled, 1)
  assert.equal(manager.status().repliesSent, 2)
  const ack = requests.find(x => x.pathname === '/interactions/click-id')
  assert.deepEqual(ack.body, { code: 0 })
  assert.deepEqual(requests.filter(x => x.pathname.startsWith('/interactions/')).map(x => x.body.code), [0, 3, 3])
  assert.equal(requests.filter(x => x.pathname.endsWith('/messages')).length, 2)
  const reply = requests.filter(x => x.pathname.endsWith('/messages')).at(-1)
  assert.equal(reply.body.event_id, 'gateway-envelope-event-id')
  assert.equal(reply.body.msg_id, undefined)
  assert.match(reply.body.markdown.content, /使用帮助/)
  assert.deepEqual(reply.body.keyboard.content.rows.flatMap(row => row.buttons).map(button => button.render_data.label), ['主菜单', '机器人状态'])
})
