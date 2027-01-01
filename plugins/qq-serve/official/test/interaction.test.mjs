import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { BotManager } from '../service.js'
import { ui, normalizeReply, outbound, richPermissionRejected } from '../messages.js'
import { InteractionStore, interactionMessage } from '../interactions.js'
import { acknowledgeInteraction } from '../engine/interaction-ack.js'
import { renderVisualReply } from '../presentation.js'

class Bot {
  handlers = new Map(); sent = []; acks = []; trace = []
  on(name, fn) { this.handlers.set(name, fn) }
  off(name, fn) { if (this.handlers.get(name) === fn) this.handlers.delete(name) }
  emit(name, ...args) { return this.handlers.get(name)?.(...args) }
  start(signal) { return new Promise(resolve => { this.finish = resolve; signal.addEventListener('abort', resolve, { once: true }) }) }
  stop() { this.finish?.() }
  async send(value) { this.trace.push('send'); if (this.sendError) throw this.sendError; this.sent.push(value) }
  async sendText(target, text) { this.trace.push('text'); this.sent.push({ target, content: text, msgType: 0 }) }
  async acknowledgeInteraction(id, code) { this.trace.push(`ack:${code}`); if (this.ackError) throw this.ackError; this.acks.push({ id, code }) }
}
const msg = (content = 'menu', extra = {}) => ({ kind: 'c2c', messageId: 'm1', senderId: 'alice', content,
  replyTarget: { scope: 'c2c', targetId: 'alice', msgId: 'm1' }, ...extra })
const click = (data, extra = {}) => ({ id: 'i1', gatewayEventId: extra.id ? `gateway-${extra.id}` : 'gateway-event-1', type: 11, scene: 'c2c', chat_type: 2, user_openid: 'alice',
  data: { resolved: { button_data: data, button_id: 'b0_0' } }, ...extra })
async function fixture(t, config = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qq-interaction-')); let now = 10000
  const bot = new Bot(), manager = new BotManager({ dataDir: dir, now: () => now, createBot: async () => bot })
  t.after(async () => { await manager.dispose(); await fs.rm(dir, { recursive: true, force: true }) })
  await manager.load(); await manager.saveConfig({ expectedRevision: manager.revision,
    config: { appId: '123', appSecret: 'fake-only-secret', responseMode: 'markdown', keyboardMode: 'custom', ...config } })
  await manager.start(); await new Promise(resolve => setImmediate(resolve)); await bot.emit('ready')
  return { bot, manager, advance: (ms = 1001) => { now += ms } }
}

test('menu sends native Markdown and all three button action shapes are explicit', async t => {
  const { bot, manager } = await fixture(t)
  manager.registerCommand({ name: 'links', run: () => ui.card({ title: 'Links', buttons: [[
    ui.button.link('官网', 'https://example.com'), ui.button.command('填写', '/echo ', { enter: false }), ui.button.callback('菜单', 'menu'),
  ]] }) })
  await bot.emit('message', {}, msg('links'))
  const reply = bot.sent[0]
  assert.equal(reply.msgType, 2); assert.match(reply.markdown.content, /# Links/)
  const buttons = reply.keyboard.content.rows[0].buttons
  assert.deepEqual(buttons.map(x => x.action.type), [0, 2, 1])
  assert.equal(buttons[1].action.enter, false)
  assert.deepEqual(buttons[2].action.permission, { type: 0, specify_user_ids: ['alice'] })
  assert.match(buttons[2].action.data, /^tsw:/)
  assert.equal(JSON.stringify(reply).includes('fake-only-secret'), false)
})

test('menu aliases send one native card in groups and private chats even with image replies enabled', async t => {
  const { bot, manager, advance } = await fixture(t)
  let renders = 0, uploads = 0
  bot.uploadMedia = async () => { uploads++; return { file_info: 'unexpected-image' } }
  manager.renderReply = (value, options) => renderVisualReply(value, { ...options, renderer: { config: { enabled: true }, render: async () => { renders++; return { images: [Buffer.from('89504e470d0a1a0a', 'hex')] } } } })
  for (const kind of ['group', 'c2c']) for (const alias of ['菜单', 'menu', '开始']) {
    advance(5000)
    const before = bot.sent.length
    await bot.emit('message', {}, msg(alias, { kind, messageId: `${kind}-${alias}`, ...(kind === 'group' ? { groupOpenid: 'group-a', replyTarget: { scope: 'group', targetId: 'group-a', msgId: `${kind}-${alias}` } } : {}) }))
    assert.equal(bot.sent.length, before + 1, `${kind} ${alias} must produce exactly one message`)
    assert.equal(bot.sent.at(-1).msgType, 2)
    assert.match(bot.sent.at(-1).markdown.content, /查服务器、看在线，或管理自己的游戏账号/)
    assert.ok(bot.sent.at(-1).keyboard)
    assert.equal(bot.sent.at(-1).extra.msg_seq, 1)
  }
  assert.equal(renders, 0)
  assert.equal(uploads, 0)
  const button = bot.sent.at(-1).keyboard.content.rows.at(-1).buttons.at(-1)
  const before = bot.sent.length
  await bot.emit('interaction', {}, click(button.action.data, { data: { resolved: { button_id: button.id, button_data: button.action.data } } }))
  assert.equal(bot.acks.at(-1).code, 0)
  assert.equal(bot.sent.length, before + 1)
  assert.match(bot.sent.at(-1).markdown.content, /使用帮助/)
  assert.equal(bot.sent.at(-1).extra.msg_seq, 1)
  assert.equal(manager.status().repliesSent, 7)
  advance(5000)
  await bot.emit('interaction', {}, click('tsweb:menu', { id: 'return-menu' }))
  assert.equal(bot.sent.length, before + 2)
  assert.match(bot.sent.at(-1).markdown.content, /TSWeb 机器人/)
  assert.ok(bot.sent.at(-1).keyboard)
  assert.equal(renders, 0)
})

for (const config of [
  { responseMode: 'text', keyboardMode: 'none' },
  { responseMode: 'markdown', keyboardMode: 'none' },
  { responseMode: 'template', markdownTemplateId: 'approved-md', keyboardMode: 'custom' },
  { responseMode: 'template', markdownTemplateId: 'approved-md', keyboardMode: 'template', keyboardTemplateId: 'approved-kb' },
]) test(`menu remains one reply in ${config.responseMode}/${config.keyboardMode} mode`, async t => {
  const { bot, manager } = await fixture(t, config)
  manager.renderReply = (value, options) => renderVisualReply(value, { ...options, renderer: { config: { enabled: true }, render: async () => { throw new Error('menu must not request an image') } } })
  await bot.emit('message', {}, msg('菜单'))
  assert.equal(bot.sent.length, 1)
  const reply = bot.sent[0]
  assert.equal(reply.msgType, config.responseMode === 'text' ? 0 : 2)
  assert.match(reply.content || reply.markdown.content || reply.markdown.params[0].values[0], /TSWeb 机器人/)
  if (config.keyboardMode === 'custom') assert.ok(reply.keyboard.content.rows.length)
  if (config.keyboardMode === 'template') assert.deepEqual(reply.keyboard, { id: 'approved-kb' })
})

test('image follow-up preserves approved template parameters and event authorization', async t => {
  const { bot, manager } = await fixture(t, { responseMode: 'template', markdownTemplateId: 'approved-md', keyboardMode: 'custom' })
  bot.uploadMedia = async () => ({ file_info: 'test-file' })
  manager.registerCommand({ name: 'image-card', run: () => ({ text: '完整备用文字', markdown: '按钮说明', templateParams: { content: '模板正文' }, images: [Buffer.from('89504e470d0a1a0a', 'hex')], buttons: [[ui.button.callback('返回主菜单', 'menu')]] }) })
  await bot.emit('message', {}, msg('image-card', { replyTarget: { scope: 'c2c', targetId: 'alice', eventId: 'event-image' } }))
  assert.deepEqual(bot.sent.map(value => value.extra.event_id), ['event-image', 'event-image'])
  assert.deepEqual(bot.sent[1].markdown.params, [{ key: 'content', values: ['模板正文'] }])
})

test('optional visual failure preserves complete account text and buttons without leaking upstream details', async t => {
  const { bot, manager } = await fixture(t)
  let failures = 0
  manager.renderReply = (value, options) => renderVisualReply(value, { ...options, onError: () => { failures++ }, renderer: { config: { enabled: true }, render: async () => { throw new Error('private-rest-token') } } })
  manager.registerCommand({ name: 'visual-account', run: () => ui.card({ title: '账号服务', lines: ['绑定状态：已绑定', '角色：Alice'], visual: { kind: 'account', profile: { bound: true, username: 'Alice' } }, buttons: [[ui.button.callback('主菜单', 'menu')]] }) })
  await bot.emit('message', {}, msg('visual-account'))
  assert.equal(failures, 1)
  assert.equal(bot.sent.length, 1)
  assert.match(bot.sent[0].markdown.content, /绑定状态：已绑定.*\n\n角色：Alice/)
  assert.ok(bot.sent[0].keyboard)
  assert.doesNotMatch(JSON.stringify(bot.sent), /private-rest-token/)
})
test('callback ACK uses interaction ID and reply uses the distinct gateway envelope event ID', async t => {
  const { bot, manager } = await fixture(t)
  await bot.emit('message', {}, msg())
  const data = bot.sent[0].keyboard.content.rows[0].buttons[0].action.data
  await bot.emit('interaction', {}, click(data))
  assert.deepEqual(bot.acks, [{ id: 'i1', code: 0 }])
  assert.equal(bot.sent[1].extra.event_id, 'gateway-event-1')
  assert.equal(bot.sent[1].target.msgId, undefined)
  assert.equal(bot.trace.indexOf('ack:0') < bot.trace.lastIndexOf('send'), true)
  assert.equal(manager.status().interactionsHandled, 1)
  assert.match(bot.sent[1].markdown.content, /使用帮助/)
})
test('missing gateway envelope ID fails the click instead of pretending that its interaction ID can authorize a reply', async t => {
  const { bot, manager } = await fixture(t)
  await bot.emit('interaction', {}, click('tsweb:menu', { gatewayEventId: undefined }))
  assert.deepEqual(bot.acks, [{ id: 'i1', code: 1 }])
  assert.equal(bot.sent.length, 0); assert.equal(manager.status().interactionsHandled, 0)
})
test('a rejected follow-up reply is counted as failed rather than successfully handled', async t => {
  const { bot, manager } = await fixture(t)
  bot.sendError = new Error('event_id rejected')
  await bot.emit('interaction', {}, click('tsweb:menu'))
  assert.equal(manager.status().interactionsHandled, 0)
  assert.equal(manager.status().interactionsFailed, 1)
  assert.match(manager.status().lastError, /按钮 menu.*失败/)
})
test('duplicate interaction events never execute twice', async t => {
  const { bot, manager } = await fixture(t)
  await bot.emit('message', {}, msg())
  const event = click(bot.sent[0].keyboard.content.rows[0].buttons[0].action.data)
  await Promise.all([bot.emit('interaction', {}, event), bot.emit('interaction', {}, event)])
  assert.equal(bot.acks.length, 1); assert.equal(manager.status().interactionsHandled, 1)
})
test('redelivery with a new click ID and the same gateway envelope never replies twice', async t => {
  const { bot, manager, advance } = await fixture(t)
  await bot.emit('interaction', {}, click('tsweb:status'))
  advance(5000)
  await bot.emit('interaction', {}, click('tsweb:status', { id: 'redelivery', gatewayEventId: 'gateway-event-1' }))
  assert.deepEqual(bot.acks.map(x => x.code), [0, 3])
  assert.equal(bot.sent.length, 1); assert.equal(manager.status().interactionsSuppressed, 1)
})
test('original menu and help cards remain reusable after navigation', async t => {
  const { bot, manager, advance } = await fixture(t)
  await bot.emit('message', {}, msg())
  const oldButtons = bot.sent[0].keyboard.content.rows[0].buttons
  await bot.emit('interaction', {}, click(oldButtons[0].action.data))
  advance(5000)
  await bot.emit('interaction', {}, click(oldButtons[0].action.data, { id: 'second' }))
  const statusButton = bot.sent[1].keyboard.content.rows[0].buttons[1]
  await bot.emit('interaction', {}, click(statusButton.action.data, { id: 'third', data: { resolved: { button_data: statusButton.action.data, button_id: statusButton.id } } }))
  assert.deepEqual(bot.acks.map(x => x.code), [0, 0, 0])
  assert.equal(bot.sent.length, 4); assert.equal(manager.status().interactionsHandled, 3)
  assert.match(bot.sent[3].markdown.content, /机器人状态/)
  const back = bot.sent[1].keyboard.content.rows[0].buttons[0]
  await bot.emit('interaction', {}, click(back.action.data, { id: 'new-card', data: { resolved: { button_data: back.action.data, button_id: back.id } } }))
  assert.equal(bot.sent.length, 5); assert.equal(manager.status().interactionsHandled, 4)
  assert.match(bot.sent[4].markdown.content, /TSWeb 机器人/)
})
test('single-flight guard covers callbacks lasting longer than the one-second rate limit', async t => {
  const { bot, manager, advance } = await fixture(t)
  let complete, executed = 0
  manager.registerAction({ name: 'slow', templateAction: true, run: () => { executed++; return new Promise(resolve => { complete = resolve }) } })
  const first = bot.emit('interaction', {}, click('tsweb:slow'))
  await new Promise(resolve => setImmediate(resolve)); advance(5000)
  await bot.emit('interaction', {}, click('tsweb:status', { id: 'second' }))
  assert.deepEqual(bot.acks.map(x => x.code), [0, 0]); assert.equal(executed, 1)
  assert.equal(manager.status().interactionsSuppressed, 1)
  complete(ui.card({ title: '完成', buttons: [[ui.button.callback('菜单', 'menu')]] }))
  await first
  assert.equal(bot.sent.length, 1); assert.equal(manager.current.interactionFlights.size, 0)
})
test('failed delivery preserves the previously active card and releases its processing lock', async t => {
  const { bot, manager, advance } = await fixture(t)
  await bot.emit('message', {}, msg())
  const token = bot.sent[0].keyboard.content.rows[0].buttons[0].action.data
  bot.sendError = new Error('temporary send failure')
  await bot.emit('interaction', {}, click(token))
  assert.equal(manager.current.interactionFlights.size, 0)
  bot.sendError = null; advance(5000)
  await bot.emit('interaction', {}, click(token, { id: 'retry' }))
  assert.deepEqual(bot.acks.map(x => x.code), [0, 0]); assert.equal(bot.sent.length, 2)
  assert.equal(manager.status().interactionsFailed, 1); assert.equal(manager.status().interactionsHandled, 1)
})
test('sending a new menu leaves earlier navigation valid until its TTL', async t => {
  const { bot, manager, advance } = await fixture(t)
  await bot.emit('message', {}, msg()); const old = bot.sent[0].keyboard.content.rows[0].buttons[0].action.data
  advance(); await bot.emit('message', {}, msg('menu', { messageId: 'new-menu' }))
  await bot.emit('interaction', {}, click(old))
  assert.equal(bot.acks[0].code, 0); assert.equal(manager.status().interactionsHandled, 1)
  const current = bot.sent[1].keyboard.content.rows[0].buttons[0].action.data
  await bot.emit('interaction', {}, click(current, { id: 'current' }))
  assert.equal(bot.acks[1].code, 0); assert.equal(bot.sent.length, 4)
})
test('different users keep independent active cards and processing locks', async t => {
  const { bot, manager, advance } = await fixture(t)
  await bot.emit('message', {}, msg())
  const alice = bot.sent[0].keyboard.content.rows[0].buttons[0].action.data
  await bot.emit('message', {}, msg('menu', { messageId: 'bob-menu', senderId: 'bob', replyTarget: { scope: 'c2c', targetId: 'bob', msgId: 'bob-menu' } }))
  const bob = bot.sent[1].keyboard.content.rows[0].buttons[0].action.data
  await bot.emit('interaction', {}, click(alice)); advance()
  await bot.emit('interaction', {}, click(bob, { id: 'bob-click', user_openid: 'bob' }))
  assert.deepEqual(bot.acks.map(x => x.code), [0, 0])
  assert.equal(manager.status().interactionsHandled, 2)
})
test('failed ACK releases the card claim without retiring its existing buttons', async t => {
  const { bot, manager, advance } = await fixture(t)
  await bot.emit('message', {}, msg())
  const token = bot.sent[0].keyboard.content.rows[0].buttons[0].action.data
  bot.ackError = new Error('ACK unavailable')
  await bot.emit('interaction', {}, click(token))
  assert.equal(manager.current.interactionFlights.size, 0)
  bot.ackError = null; advance(5000)
  await bot.emit('interaction', {}, click(token, { id: 'ack-retry' }))
  assert.equal(bot.sent.length, 2); assert.equal(manager.status().interactionsHandled, 1)
})
test('forged, other-owner and other-chat callbacks are refused server-side', async t => {
  const { bot, manager } = await fixture(t)
  await bot.emit('message', {}, msg())
  const token = bot.sent[0].keyboard.content.rows[0].buttons[0].action.data
  await bot.emit('interaction', {}, click('tsw:forged'))
  await bot.emit('interaction', {}, click(token, { id: 'i2', user_openid: 'bob' }))
  await bot.emit('interaction', {}, click(token, { id: 'i3', scene: 'group', chat_type: 1, group_openid: 'group', group_member_openid: 'alice' }))
  assert.deepEqual(bot.acks.map(x => x.code), [4, 4, 4]); assert.equal(bot.sent.length, 1)
  assert.equal(manager.status().interactionsHandled, 0)
})
test('missing real actor and contradictory scene cannot fall back to an untrusted user_id', async t => {
  const { bot } = await fixture(t)
  await bot.emit('interaction', {}, click('tsweb:menu', { user_openid: undefined, data: { resolved: { button_data: 'tsweb:menu', user_id: 'alice' } } }))
  await bot.emit('interaction', {}, click('tsweb:menu', { id: 'i2', chat_type: 1 }))
  assert.deepEqual(bot.acks.map(x => x.code), [4, 4]); assert.equal(bot.sent.length, 0)
})
test('group callbacks reply only to their issued group', async t => {
  const { bot } = await fixture(t)
  await bot.emit('message', {}, msg('menu', { kind: 'group', groupOpenid: 'g1', replyTarget: { scope: 'group', targetId: 'g1', msgId: 'm1' } }))
  const token = bot.sent[0].keyboard.content.rows[0].buttons[0].action.data
  await bot.emit('interaction', {}, click(token, { scene: 'group', chat_type: 1, group_openid: 'g2', group_member_openid: 'alice' }))
  await bot.emit('interaction', {}, click(token, { id: 'i2', scene: 'group', chat_type: 1, group_openid: 'g1', group_member_openid: 'alice' }))
  assert.deepEqual(bot.acks.map(x => x.code), [4, 0]); assert.equal(bot.sent[1].target.targetId, 'g1')
})
test('expiry and unregister invalidate previously minted buttons', async t => {
  const { bot, manager, advance } = await fixture(t)
  const off = manager.registerAction({ name: 'private', run: () => 'should not run' })
  manager.registerCommand({ name: 'custom', run: () => ui.card({ title: 'Custom', buttons: [[ui.button.callback('操作', 'private')]] }) })
  await bot.emit('message', {}, msg('custom'))
  const data = bot.sent[0].keyboard.content.rows[0].buttons[0].action.data
  off(); manager.registerAction({ name: 'private', run: () => 'different handler' })
  await bot.emit('interaction', {}, click(data))
  advance(300001)
  await bot.emit('interaction', {}, click(data, { id: 'i2' }))
  assert.deepEqual(bot.acks.map(x => x.code), [4, 4]); assert.equal(bot.sent.length, 1)
})
test('one-shot callback is not executed twice under distinct event IDs', async t => {
  const { bot, manager, advance } = await fixture(t); let executed = 0
  manager.registerAction({ name: 'once', run: () => { executed++; return 'done' } })
  manager.registerCommand({ name: 'custom', run: () => ui.card({ title: 'Custom', buttons: [[ui.button.callback('提交', 'once', [], { once: true })]] }) })
  await bot.emit('message', {}, msg('custom'))
  const data = bot.sent[0].keyboard.content.rows[0].buttons[0].action.data
  await bot.emit('interaction', {}, click(data)); advance()
  await bot.emit('interaction', {}, click(data, { id: 'i2' }))
  assert.equal(executed, 1); assert.deepEqual(bot.acks.map(x => x.code), [0, 3])
})
test('fixed template callbacks expose only explicitly public actions without arguments', async t => {
  const { bot, manager, advance } = await fixture(t, { responseMode: 'template', markdownTemplateId: 'approved_md', keyboardMode: 'template', keyboardTemplateId: 'approved_kb' })
  let privateRuns = 0
  manager.registerAction({ name: 'private', run: () => { privateRuns++ } })
  await bot.emit('interaction', {}, click('tsweb:private'))
  advance(); await bot.emit('interaction', {}, click('tsweb:menu', { id: 'i2' }))
  assert.equal(privateRuns, 0); assert.deepEqual(bot.acks.map(x => x.code), [4, 0])
  assert.deepEqual(bot.sent[0].keyboard, { id: 'approved_kb' })
  assert.equal(bot.sent[0].markdown.custom_template_id, 'approved_md')
  assert.equal(bot.sent[0].markdown.params[0].key, 'content')
})
test('a new click after a completed reply needs no cooldown; disabled replies refuse execution', async t => {
  const { bot, manager, advance } = await fixture(t)
  await bot.emit('interaction', {}, click('tsweb:menu'))
  await bot.emit('interaction', {}, click('tsweb:status', { id: 'i2' }))
  manager.config.replyEnabled = false; advance()
  await bot.emit('interaction', {}, click('tsweb:menu', { id: 'i3' }))
  assert.deepEqual(bot.acks.map(x => x.code), [0, 0, 4])
  assert.equal(manager.status().interactionsHandled, 2)
})
test('failed ACK and busy business slots never execute a handler', async t => {
  const { bot, manager } = await fixture(t)
  bot.ackError = new Error('ACK failed')
  await bot.emit('interaction', {}, click('tsweb:menu'))
  assert.equal(bot.sent.length, 0); assert.match(manager.status().lastError, /ACK failed/)
  bot.ackError = null
  for (let i = 0; i < 4; i++) manager.current.pending.add(Promise.resolve())
  await bot.emit('interaction', {}, click('tsweb:menu', { id: 'i2' }))
  assert.equal(bot.acks[0].code, 2); assert.equal(bot.sent.length, 0)
})
test('stopping during action cancels its late reply and clears tokens', async t => {
  const { bot, manager } = await fixture(t); let release
  manager.registerAction({ name: 'wait', templateAction: true, run: () => new Promise(resolve => { release = resolve }) })
  const pending = bot.emit('interaction', {}, click('tsweb:wait'))
  await new Promise(resolve => setImmediate(resolve))
  const session = manager.current; const stop = manager.stop(); release('late reply')
  await Promise.all([pending, stop])
  assert.equal(bot.sent.length, 0); assert.equal(session.interactions.tokens.size, 0)
})
test('rich permission rejection falls back once and revokes unsent buttons', async t => {
  const { bot, manager } = await fixture(t)
  const original = bot.send.bind(bot); let attempts = 0
  bot.send = async payload => { if (!attempts++) throw Object.assign(new Error('markdown no permission'), { httpStatus: 403 }); return original(payload) }
  await bot.emit('message', {}, msg())
  assert.equal(attempts, 2); assert.equal(bot.sent[0].msgType, 0)
  assert.match(bot.sent[0].content, /TSWeb 机器人\n查服务器、看在线/)
  assert.doesNotMatch(bot.sent[0].content, /发送“菜单”可随时返回|下方按钮/)
  assert.equal(manager.current.interactions.tokens.size, 0)
  assert.equal(manager.status().richFallbacks, 1)
})
test('timeouts, rate limits and audit errors are not automatically retried', async t => {
  const { bot, manager } = await fixture(t); let attempts = 0
  bot.send = async () => { attempts++; throw Object.assign(new Error('markdown request timeout'), { httpStatus: 0 }) }
  await bot.emit('message', {}, msg()); assert.equal(attempts, 1)
  assert.equal(manager.status().repliesSent, 0)
  assert.equal(richPermissionRejected({ httpStatus: 429, message: 'markdown not allowed' }), false)
  assert.equal(richPermissionRejected({ httpStatus: 400, message: 'markdown waiting for audit' }), false)
  for (const bizCode of [50056, 304014, 304036, 304037]) assert.equal(richPermissionRejected({ httpStatus: 400, bizCode }), true)
  assert.equal(richPermissionRejected({ httpStatus: 400, bizCode: 50054 }), false)
})
test('a visible card stays usable when its HTTP response is lost, without resending', async t => {
  const { bot, manager } = await fixture(t)
  const send = bot.send.bind(bot); let visible
  bot.send = async payload => { visible = payload; throw Object.assign(new Error('response timeout'), { httpStatus: 0 }) }
  await bot.emit('message', {}, msg())
  assert.equal(manager.status().repliesSent, 0)
  assert.ok(manager.current.interactions.tokens.size > 0)
  bot.send = send
  const button = visible.keyboard.content.rows[0].buttons[0]
  await bot.emit('interaction', {}, click(button.action.data, { data: { resolved: { button_data: button.action.data, button_id: button.id } } }))
  assert.equal(bot.acks[0].code, 0)
  assert.equal(bot.sent.length, 1)
  assert.match(bot.sent[0].markdown.content, /使用帮助/)
})
test('wrong button identity records a specific rejection reason without leaking the capability', async t => {
  const { bot, manager } = await fixture(t)
  await bot.emit('message', {}, msg())
  const token = bot.sent[0].keyboard.content.rows[0].buttons[0].action.data
  await bot.emit('interaction', {}, click(token, { data: { resolved: { button_data: token, button_id: 'wrong-id' } } }))
  assert.equal(bot.acks[0].code, 4)
  const entry = manager.logs().find(entry => entry.reason === 'button-id-mismatch')
  assert.equal(entry.expectedButton, 'b0_0')
  assert.equal(entry.buttonId, 'wrong-id')
  assert.equal(entry.tokenFingerprint.length, 12)
  assert.equal(JSON.stringify(manager.logs()).includes(token), false)
})
test('text mode keeps the menu usable without rich permissions or tokens', async t => {
  const { bot, manager } = await fixture(t, { responseMode: 'text', keyboardMode: 'none' })
  await bot.emit('message', {}, msg())
  assert.equal(bot.sent[0].msgType, 0)
  assert.match(bot.sent[0].content, /TSWeb 机器人\n查服务器、看在线/)
  assert.doesNotMatch(bot.sent[0].content, /发送“菜单”可随时返回|下方按钮/)
  assert.equal(manager.current.interactions.tokens.size, 0)
})
test('help has no demo pagination; plugin replies still escape user input', async t => {
  const { bot, manager, advance } = await fixture(t)
  manager.registerCommand({ name: 'input', run: ({ args, ui }) => ui.card({ title: 'Input', lines: [ui.escapeMarkdown(args.join(' '))] }) })
  await bot.emit('message', {}, msg('help 2'))
  assert.match(bot.sent[0].markdown.content, /使用帮助/)
  assert.deepEqual(bot.sent[0].keyboard.content.rows.flatMap(row => row.buttons).map(button => button.render_data.label), ['主菜单', '机器人状态'])
  advance(); await bot.emit('message', {}, msg('input [evil](https://example.com)', { messageId: 'm2' }))
  assert.match(bot.sent[1].markdown.content, /\\\[evil\\\]/)
})
test('rich configuration validates dependencies, and old configs gain safe defaults', async t => {
  const { manager } = await fixture(t)
  const save = config => manager.saveConfig({ expectedRevision: manager.revision, config })
  await assert.rejects(save({ responseMode: 'invalid' }), { status: 400 })
  await assert.rejects(save({ responseMode: 'template', markdownTemplateId: '' }), { status: 400 })
  await assert.rejects(save({ keyboardMode: 'template', keyboardTemplateId: '' }), { status: 400 })
  await assert.rejects(save({ responseMode: 'text' }), { status: 400 })
  await assert.rejects(save({ markdownTemplateId: '../../anything' }), { status: 400 })
  assert.equal(manager.publicConfig().fallbackToText, true)
})
test('template parameters and button geometry are validated without raw payload escape hatches', () => {
  const reply = normalizeReply({ text: 'fallback', markdown: '# title', templateParams: { title: 'Title', lines: ['a', 'b'] } })
  assert.deepEqual(outbound(reply, { responseMode: 'template', markdownTemplateId: 'id', markdownTemplateKey: 'content' }).markdown.params,
    [{ key: 'title', values: ['Title'] }, { key: 'lines', values: ['a', 'b'] }])
  assert.throws(() => normalizeReply({ markdown: '# only' }), /纯文本/)
  assert.throws(() => normalizeReply({ text: 'x', buttons: Array(6).fill([ui.button.command('A', '/menu')]) }), /5 行/)
  assert.throws(() => normalizeReply({ text: 'x', buttons: [[ui.button.link('X', 'javascript:alert(1)')]] }), /HTTPS/)
  assert.throws(() => normalizeReply({ text: 'x', buttons: [[ui.button.callback('X', 'menu', [42])]] }), /参数/)
})
test('callback token store remains bounded and TTL is enforced', () => {
  let now = 0; const record = { name: 'a' }; const store = new InteractionStore(() => now, () => record)
  let token
  for (let i = 0; i < 1001; i++) token = store.keyboard([[ui.button.callback('A', 'a')]], msg()).issued[0]
  assert.equal(store.tokens.size, 1000)
  now = 300001
  assert.equal(store.resolveEvent(click(token), interactionMessage(click(token))).code, 4)
  assert.equal(store.tokens.size, 0)
})
test('invalid keyboard issues no partial tokens', () => {
  const record = { name: 'ok' }, store = new InteractionStore(() => 0, name => name === 'ok' ? record : undefined)
  assert.throws(() => store.keyboard([[ui.button.callback('OK', 'ok'), ui.button.callback('Missing', 'missing')]], msg()), /不存在/)
  assert.equal(store.tokens.size, 0)
})
test('ACK accepts official empty and JSON success bodies and reports actual HTTP failures', async () => {
  const bot = { api: { getToken: async () => 'fake-token' } }; const calls = []
  const request = async (url, init) => { calls.push({ url, init }); return new Response(null, { status: 204 }) }
  await acknowledgeInteraction(bot, 'event/id', 0, request)
  assert.match(calls[0].url, /event%2Fid$/); assert.equal(JSON.parse(calls[0].init.body).code, 0)
  await acknowledgeInteraction(bot, 'id', 4, async () => new Response('{}', { status: 200 }))
  await assert.rejects(acknowledgeInteraction(bot, 'id', 0, async () => new Response('{}', { status: 403 })), /HTTP 403/)
})
test('real SDK encodes native Markdown, template IDs and passive event replies without network access', async t => {
  const { createBot } = await import('../engine/sdk.js')
  const originalFetch = globalThis.fetch, requests = []
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), body: JSON.parse(init.body) })
    return new Response(JSON.stringify(String(url).includes('getAppAccessToken')
      ? { access_token: 'fake-access-token', expires_in: 7200 } : { id: 'fake-message' }), { status: 200 })
  }
  const bot = createBot({ appId: '123', appSecret: 'test-only' })
  t.after(() => { bot.stop(); globalThis.fetch = originalFetch })
  await bot.send({ target: { scope: 'group', targetId: 'g1' }, msgType: 2,
    markdown: { content: '# Native' }, keyboard: { id: 'approved-kb' }, extra: { event_id: 'event-1' } })
  const request = requests.at(-1)
  assert.equal(request.url, 'https://api.bot.qq.com/v2/groups/g1/messages')
  assert.equal(request.body.event_id, 'event-1'); assert.equal(request.body.msg_id, undefined)
  assert.equal(request.body.msg_type, 2); assert.equal(request.body.msg_seq, 1)
  assert.deepEqual(request.body.keyboard, { id: 'approved-kb' })
  await bot.send({ target: { scope: 'c2c', targetId: 'alice', msgId: 'incoming' }, msgType: 2,
    markdown: { custom_template_id: 'approved-md', params: [{ key: 'body', values: ['Hello'] }] } })
  assert.equal(requests.at(-1).body.markdown.custom_template_id, 'approved-md')
  assert.equal(requests.at(-1).body.msg_id, 'incoming')
})
