import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { BotManager } from '../service.js'
import { GroupService } from '../../groups.js'
import { registerIdentityCommand } from '../../bind/identity/official-command.js'

const OPENID = 'A'.repeat(32), SENDER = 'B'.repeat(32)
const groupMessage = (id, content = 'ping') => ({ kind: 'group', groupOpenid: OPENID, senderId: SENDER,
  messageId: `message-${id}`, content, replyTarget: { scope: 'group', targetId: OPENID, msgId: `message-${id}` } })
const numericEvent = (id, content = 'ping') => ({ post_type: 'message', message_type: 'group', group_id: 1234567,
  self_id: 55555, user_id: 10001, message_id: id, message: [{ type: 'text', data: { text: content } }] })
const tick = () => new Promise(resolve => setTimeout(resolve, 8))

async function fixture(t, mode = 'official', extraBot = {}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'qq-official-groups-'))
  const handlers = new Map(), sent = [], acks = []
  const bot = { on: (name, fn) => handlers.set(name, fn), off: name => handlers.delete(name),
    start: signal => new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })), stop() {},
    send: async value => sent.push(value), acknowledgeInteraction: async (...args) => acks.push(args), ...extraBot }
  const bridge = { config: { enabled: true, botQq: '55555' }, mode: 'hybrid', handleEvent: async () => ({ ok: true }) }
  const serve = { config: { mode }, adapters: new Map([['onebot', bridge]]) }
  const groups = new GroupService({ dataDir, getMode: () => serve.config.mode, getAppId: () => '123', getOnebot: () => null })
  await groups.load(); serve.groups = groups
  const manager = new BotManager({ dataDir, createBot: async () => bot })
  await manager.load(); manager.groupPolicy = groups
  await manager.saveConfig({ expectedRevision: manager.revision, config: { appId: '123', appSecret: 'test-only', welcomeEnabled: true, autoApprove: true } })
  await manager.start(); await tick(); handlers.get('ready')?.()
  let detach
  t.after(async () => { detach?.(); await manager.dispose(); await groups.dispose(); await rm(dataDir, { recursive: true, force: true }) })
  return { groups, manager, bot, bridge, serve, sent, acks, dataDir,
    emit: async (name, ...args) => { await handlers.get(name)?.(...args) },
    attachIdentity: async () => { detach = await registerIdentityCommand(manager, { dataDir, getService: name => name === 'qqServe' ? serve : null,
      identitySettings: { value: { commands: {}, collab: { observation: true, assistQq: true, awaitMs: 50, groupConfirmations: 5 } } } }) } }
}

test('official messages update raw owner/name preview even with replies disabled and business capacity exhausted', async t => {
  const f = await fixture(t)
  f.manager.config.replyEnabled = false
  for (let i = 0; i < 4; i++) f.manager.current.pending.add(Promise.resolve())
  await f.emit('rawEvent', { eventType: 'GROUP_MESSAGE_CREATE', data: { id: 'owner-message', group_openid: OPENID,
    content: '这是需要识别的群', author: { username: '群主本人', member_role: 'owner' } } })
  await f.emit('message', {}, { ...groupMessage(1, '归一化消息'), messageId: 'owner-message' })
  assert.equal(f.groups.snapshot().groups[0].preview.text, '这是需要识别的群')
  assert.equal(f.groups.snapshot().groups[0].owner, '群主本人')
  assert.equal(f.sent.length, 0)
})

test('official disabled groups suppress commands, welcome, buttons and approval; enabled groups and private chats work', async t => {
  let listed = 0, approved = 0
  const f = await fixture(t, 'official', { listJoinRequests: async () => { listed++; return { list: [{ member_openid: SENDER, join_request_id: 'j1' }] } },
    approveJoinRequest: async () => { approved++ } })
  await f.emit('rawEvent', { eventType: 'GROUP_ADD_ROBOT', data: { group_openid: OPENID, timestamp: Math.floor(Date.now() / 1000), op_member_openid: SENDER } })
  await f.emit('message', {}, groupMessage(1))
  await f.manager.approvePending(f.manager.current)
  assert.equal(f.sent.length, 0); assert.equal(listed, 0)
  assert.equal(f.groups.snapshot().groups[0].owner, '', '邀请者不能被冒充为群主')
  await f.groups.setEnabled({ mode: 'official', id: OPENID, enabled: true })
  await f.emit('message', {}, groupMessage(2)); assert.match(f.sent[0].content, /pong/i)
  await f.manager.approvePending(f.manager.current); assert.equal(approved, 1)
  await f.groups.setEnabled({ mode: 'official', id: OPENID, enabled: false })
  const before = f.sent.length
  await f.emit('message', {}, { kind: 'c2c', senderId: SENDER, messageId: 'private', content: 'ping', replyTarget: { scope: 'c2c', targetId: SENDER, msgId: 'private' } })
  assert.equal(f.sent.length, before + 1)
  await f.emit('interaction', {}, { id: 'disabled-button', gatewayEventId: 'gateway-button', chat_type: 1,
    group_openid: OPENID, group_member_openid: SENDER, data: { resolved: { button_id: 'unused', button_data: 'unused' } } })
  assert.equal(f.acks.at(-1)[1], 4)
  assert.equal(f.sent.length, before + 1)
})

test('disabled hybrid business still learns mappings from both event orders without member writes', async t => {
  const f = await fixture(t, 'hybrid'); await f.attachIdentity()
  f.groups.observeNumeric(numericEvent(1))
  for (let i = 1; i <= 5; i++) {
    const content = `不同的识别消息-${i}`
    if (i % 2) { await f.bridge.handleEvent(numericEvent(i, content)); await f.emit('message', {}, groupMessage(i, content)) }
    else { const pending = f.emit('message', {}, groupMessage(i, content)); await f.bridge.handleEvent(numericEvent(i, content)); await pending }
  }
  assert.equal(f.groups.groupOf(OPENID), '1234567')
  assert.equal(f.groups.allowsOfficial(OPENID), false); assert.equal(f.sent.length, 0)
  assert.equal((await readdir(f.dataDir)).includes('identity-subjects.json'), false)
  await f.groups.setEnabled({ mode: 'hybrid', id: '1234567', enabled: true })
  await f.bridge.handleEvent(numericEvent(6)); await f.emit('message', {}, groupMessage(6, '<@!123> ping'))
  assert.match(f.sent.at(-1).content, /pong/i)
  await f.groups.deleteMappings({ id: OPENID }); assert.equal(f.groups.allowsOfficial(OPENID), false)
  assert.equal(f.groups.allowsNumeric('1234567'), true)
})

test('a group disabled during a command or rendering cannot receive its late reply', async t => {
  const f = await fixture(t); f.groups.observeOfficial(OPENID)
  await f.groups.setEnabled({ mode: 'official', id: OPENID, enabled: true })
  let finish
  f.manager.registerCommand({ name: 'slow', description: 'test', run: () => new Promise(resolve => { finish = resolve }) })
  const pending = f.emit('message', {}, groupMessage(1, 'slow'))
  await tick(); await f.groups.setEnabled({ mode: 'official', id: OPENID, enabled: false })
  finish('不该发出的回复'); await pending
  assert.equal(f.sent.length, 0)
})

test('disabling a group during identity resolution prevents the delayed account command from starting', async t => {
  const f = await fixture(t)
  let runs = 0
  f.manager.registerCommand({ name: 'bind', description: 'test', run: async () => { runs++; return '绑定成功' } })
  await f.attachIdentity()
  f.groups.observeOfficial(OPENID); await f.groups.setEnabled({ mode: 'official', id: OPENID, enabled: true })
  const pending = f.emit('message', {}, groupMessage(1, 'bind Player'))
  await tick(); await f.groups.setEnabled({ mode: 'official', id: OPENID, enabled: false })
  await pending; assert.equal(runs, 0); assert.equal(f.sent.length, 0)
})

test('unavailable official group info marks queued groups denied without repeated API requests', async t => {
  let calls = 0
  const f = await fixture(t, 'official', { getGroupInfo: async () => { calls++; throw Object.assign(new Error('whitelist required'), { bizCode: 11253 }) } })
  await f.emit('rawEvent', { eventType: 'GROUP_MESSAGE_CREATE', data: { group_openid: OPENID, content: 'a' } })
  await f.emit('rawEvent', { eventType: 'GROUP_MESSAGE_CREATE', data: { group_openid: 'C'.repeat(32), content: 'b' } })
  await tick()
  assert.equal(calls, 1)
  assert.equal(f.groups.snapshot().groups.filter(row => row.infoState === 'denied').length, 2)
  assert.equal(f.manager.current.groupInfoQueue.size, 0)
})
