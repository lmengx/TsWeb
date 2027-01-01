import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createBot } from '../engine/sdk.js'
import { BotManager } from '../service.js'

const { WebSocketServer } = createRequire(import.meta.url)('../node_modules/ws')
async function until(predicate) {
  const deadline = Date.now() + 4000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Local protocol test timed out')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

for (const scenario of ['group', 'c2c', 'group-unmentioned']) test(`${scenario}: triple delivery, early click and reusable business menu traverse real SDK`, async t => {
  const kind = scenario === 'c2c' ? 'c2c' : 'group'
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await new Promise(resolve => server.once('listening', resolve))
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'qq-navigation-'))
  const savedFetch = globalThis.fetch, sends = [], acks = []
  let socket, sequence = 0, releaseFirstResponse
  const dispatch = (type, data, id) => socket.send(JSON.stringify({ op: 0, t: type, s: ++sequence, id, d: data }))
  globalThis.fetch = async (url, init = {}) => {
    const pathname = new URL(url).pathname, body = init.body ? JSON.parse(init.body) : undefined
    if (pathname.endsWith('getAppAccessToken')) return Response.json({ access_token: 'offline-token', expires_in: 7200 })
    if (pathname === '/gateway') return Response.json({ url: `ws://127.0.0.1:${server.address().port}` })
    if (pathname.startsWith('/interactions/')) { acks.push({ pathname, ...body }); return new Response(null, { status: 204 }) }
    if (pathname.endsWith('/messages')) {
      sends.push(body)
      // Model QQ displaying the message while this client's POST response is
      // still in flight. Its already visible buttons must not be rejected.
      if (sends.length === 1) await new Promise(resolve => { releaseFirstResponse = resolve })
      return Response.json({ id: `reply-${sends.length}` })
    }
    throw new Error(`Unexpected route ${pathname}`)
  }
  server.on('connection', ws => {
    socket = ws
    ws.on('message', data => {
      const event = JSON.parse(String(data))
      if (event.op === 1) ws.send(JSON.stringify({ op: 11 }))
      if (event.op === 2) dispatch('READY', { session_id: 'test-session', user: { id: 'bot' } }, 'ready')
    })
    ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 1000 } }))
  })
  const manager = new BotManager({ dataDir: directory, createBot })
  t.after(async () => {
    releaseFirstResponse?.()
    await manager.dispose()
    for (const client of server.clients) client.terminate()
    await new Promise(resolve => server.close(resolve))
    globalThis.fetch = savedFetch
    await fs.rm(directory, { recursive: true, force: true })
  })
  await manager.load()
  await manager.saveConfig({ expectedRevision: manager.revision, config: { appId: '123', appSecret: 'offline-secret',
    responseMode: 'markdown', keyboardMode: 'custom' } })
  await manager.start(); await until(() => manager.status().connected)
  const message = (id, content) => dispatch(kind === 'group' ? (scenario === 'group-unmentioned' ? 'GROUP_MESSAGE_CREATE' : 'GROUP_AT_MESSAGE_CREATE') : 'C2C_MESSAGE_CREATE', {
    id, content, timestamp: new Date().toISOString(),
    ...(kind === 'group' ? { group_openid: 'group', author: { member_openid: 'user' } } : { author: { user_openid: 'user' } }),
  }, `envelope-${id}`)
  const click = (button, id) => dispatch('INTERACTION_CREATE', {
    id, type: 11, scene: kind, chat_type: kind === 'group' ? 1 : 2,
    ...(kind === 'group' ? { group_openid: 'group', group_member_openid: 'user' } : { user_openid: 'user' }),
    data: { resolved: { button_id: button.id, button_data: button.action.data } },
  }, `envelope-${id}`)
  message('menu-input', '菜单'); message('menu-input', '菜单'); message('menu-input', '菜单')
  await until(() => sends.length === 1)
  assert.equal(sends[0].msg_seq, 1)
  const menu = sends[0].keyboard.content.rows
  click(menu[0].buttons[0], 'help')
  await until(() => manager.status().interactionsHandled === 1)
  assert.equal(acks[0].code, 0)
  assert.match(sends[1].markdown.content, /使用帮助/)
  assert.equal(menu.flatMap(row => row.buttons).some(button => /演示|测试|输入内容|分页/.test(button.render_data.label)), false)
  releaseFirstResponse()
  await until(() => manager.status().repliesSent === 2)
  // A replay of this same click must never send another card.
  click(menu[0].buttons[0], 'help')
  // A fresh click on the original menu remains valid after Help.
  click(menu[0].buttons[0], 'help-repeat')
  await until(() => manager.status().interactionsHandled === 2)
  assert.match(sends[2].markdown.content, /使用帮助/)
  click(sends[2].keyboard.content.rows[0].buttons[0], 'back')
  await until(() => manager.status().interactionsHandled === 3)
  assert.match(sends[3].markdown.content, /TSWeb 机器人/)
  // A help card also remains usable after returning to the menu.
  click(sends[1].keyboard.content.rows[0].buttons[1], 'help-status')
  await until(() => manager.status().interactionsHandled === 4)
  assert.match(sends[4].markdown.content, /机器人状态/)
  message('unknown-input', '今天天气不错')
  // A later ACK confirms the preceding ignored message crossed the decoder.
  click(menu[0].buttons[0], 'help-again')
  await until(() => manager.status().interactionsHandled === 5)
  assert.equal(sends.length, 6)
  assert.match(sends[5].markdown.content, /使用帮助/)
  assert.equal(manager.status().fullGroupMessagesReceived, scenario === 'group-unmentioned' ? 2 : 0)
  assert.equal(manager.commands.has('markdown'), false)
  assert.equal(manager.commands.has('demo'), false)
  assert.equal(manager.commands.has('echo'), false)
  assert.ok(sends.every(body => body.msg_type === 2 && body.msg_seq === 1))
  assert.ok(acks.every(ack => ack.code === 0))
  assert.equal(manager.status().interactionsFailed, 0)
  assert.equal(manager.status().lastError, '')
  const diagnostics = manager.logs().filter(entry => entry.type === 'transport' && entry.phase === 'request')
  assert.equal(diagnostics.length, sends.length)
  assert.equal(diagnostics.filter(entry => entry.referenceFingerprint === diagnostics[0].referenceFingerprint).length, 1)
  assert.ok(diagnostics.every(entry => entry.msgSeq === 1 && entry.markdownChars > 0))
  assert.equal(/offline-token|offline-secret|tsw:|这是加粗文字/.test(JSON.stringify(manager.logs())), false)
})
