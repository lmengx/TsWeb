import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { BotManager } from '../service.js'
import { parseCommand } from '../commands.js'

const tick = () => new Promise(resolve => setImmediate(resolve))
const secret = 'test-only-secret-not-a-real-credential'
class FakeBot {
  handlers = new Map(); sent = []; starts = 0; stops = 0
  on(event, handler) { const set = this.handlers.get(event) || new Set(); set.add(handler); this.handlers.set(event, set) }
  off(event, handler) { this.handlers.get(event)?.delete(handler) }
  async emit(event, ...args) { await Promise.all([...(this.handlers.get(event) || [])].map(fn => fn(...args))) }
  start(signal) {
    this.starts++
    return new Promise((resolve, reject) => { this.finish = resolve; this.fail = reject; signal.addEventListener('abort', resolve, { once: true }) })
  }
  stop() { this.stops++; this.finish?.() }
  async sendText(target, text) { this.sent.push({ target, text }) }
  async send({ target, content }) { this.sent.push({ target, text: content }) }
}
async function fixture(t, options = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tsweb-qq-official-'))
  const bots = []
  const manager = new BotManager({ dataDir, createBot: async () => { const b = new FakeBot(); bots.push(b); return b }, ...options })
  t.after(async () => { await manager.dispose(); await fs.rm(dataDir, { recursive: true, force: true }) })
  await manager.load()
  const save = config => manager.saveConfig({ expectedRevision: manager.revision, config })
  const configured = async config => save({ appId: '1234567890', appSecret: secret, ...config })
  const start = async () => { await manager.start(); await tick(); return bots.at(-1) }
  return { manager, bots, save, configured, start, dataDir }
}
const message = (id = '1', content = 'ping', sender = 'test-openid-1234567890') => ({ kind: 'c2c', messageId: id,
  content, senderId: sender, replyTarget: { scope: 'c2c', targetId: sender, msgId: id } })

test('group-info returns the exact official event group OpenID and guides private requests', async t => {
  const { manager, configured, start } = await fixture(t)
  await configured(); const bot = await start(); await bot.emit('ready')
  const event = { ...message('group-1', '群信息'), kind: 'group', groupOpenid: 'EXACT_GROUP_OPENID', replyTarget: {scope:'group',targetId:'EXACT_GROUP_OPENID',msgId:'group-1'} }
  await bot.emit('message', {}, event); await tick()
  assert.match(bot.sent.at(-1).text, /group_openid：EXACT_GROUP_OPENID/)
  await bot.emit('message', {}, message('private-2', '群信息')); await tick()
  assert.match(bot.sent.at(-1).text, /目标 QQ 群/)
})

test('new installation has no credentials and refuses to connect', async t => {
  const { manager, dataDir } = await fixture(t)
  assert.equal(manager.status().state, 'unconfigured')
  assert.equal(manager.publicConfig().hasSecret, false)
  assert.equal(manager.publicConfig().autoConnect, false)
  await assert.rejects(manager.start(), { status: 400 })
  assert.deepEqual(await fs.readdir(dataDir), [])
})
test('stores credentials outside plugin, never returns secret, preserves omitted secret', async t => {
  const { manager, configured, save, dataDir } = await fixture(t)
  const view = await configured()
  assert.equal(view.hasSecret, true)
  assert.equal('appSecret' in view, false)
  assert.equal(JSON.stringify(view).includes(secret), false)
  await save({ replyEnabled: false })
  const stored = JSON.parse(await fs.readFile(path.join(dataDir, 'official-config.json'), 'utf8'))
  assert.equal(stored.config.appSecret, secret)
  assert.equal(stored.config.replyEnabled, false)
  assert.equal(JSON.stringify(manager.logs()).includes(secret), false)
})
test('rejects stale writes, wrong field types and mismatched AppID/secret', async t => {
  const { manager, configured, save } = await fixture(t)
  const old = manager.revision
  await configured()
  await assert.rejects(manager.saveConfig({ expectedRevision: old, config: {} }), { status: 409 })
  await assert.rejects(save({ replyEnabled: 'true' }), { status: 400 })
  await assert.rejects(save({ appId: 'abc' }), { status: 400 })
  await assert.rejects(save({ appSecret: '' }), { status: 400 })
  await assert.rejects(save({ appId: '999' }), { status: 400 })
  await assert.rejects(manager.saveConfig({ expectedRevision: manager.revision, config: {}, clearSecret: 'yes' }), { status: 400 })
})
test('failed disk write leaves existing config and connection intact', async t => {
  let broken = false
  const { manager, configured, start, save } = await fixture(t, { writeConfig: async (file, text) => {
    if (broken) throw new Error('disk write failed')
    await fs.writeFile(file, text)
  } })
  await configured(); const bot = await start(); await bot.emit('ready')
  const revision = manager.revision; broken = true
  await assert.rejects(save({ replyEnabled: false }), /disk write failed/)
  assert.equal(manager.revision, revision)
  assert.equal(manager.config.replyEnabled, true)
  assert.equal(manager.status().connected, true)
  assert.equal(bot.stops, 0)
})
test('corrupted configuration is preserved and does not become empty config', async t => {
  const { manager, dataDir } = await fixture(t)
  const file = path.join(dataDir, 'official-config.json'); await fs.writeFile(file, '{broken')
  await assert.rejects(manager.load(), /已保留原文件/)
  assert.equal(await fs.readFile(file, 'utf8'), '{broken')
})
test('concurrent starts produce a single connection and stop removes handlers', async t => {
  const { manager, configured, bots } = await fixture(t)
  await configured(); await Promise.all([manager.start(), manager.start(), manager.start()]); await tick()
  assert.equal(bots.length, 1); assert.equal(bots[0].starts, 1)
  await bots[0].emit('ready'); assert.equal(manager.status().connected, true)
  await manager.stop()
  assert.equal(manager.status().state, 'stopped')
  assert.equal([...bots[0].handlers.values()].every(set => !set.size), true)
  await bots[0].emit('message', {}, message()); assert.equal(bots[0].sent.length, 0)
})
test('ping receives a passive reply; duplicate and unknown messages do not reply', async t => {
  const { manager, configured, start } = await fixture(t)
  await configured(); const bot = await start(); await bot.emit('ready')
  await bot.emit('message', {}, message('1', '/ping'))
  await bot.emit('message', {}, message('1', '/ping'))
  await bot.emit('message', {}, message('2', 'unknown'))
  assert.equal(bot.sent.length, 1); assert.match(bot.sent[0].text, /pong/)
  assert.equal(bot.sent[0].target.msgId, '1')
  assert.equal(manager.status().messagesReceived, 2); assert.equal(manager.status().repliesSent, 1)
})
test('receiving works with replies disabled and previews hidden by default', async t => {
  const { manager, configured, start } = await fixture(t)
  await configured({ replyEnabled: false }); const bot = await start()
  await bot.emit('message', {}, message('1', 'private text'))
  assert.equal(bot.sent.length, 0)
  assert.equal(JSON.stringify(manager.logs()).includes('private text'), false)
  assert.equal(JSON.stringify(manager.logs()).includes('test-openid-1234567890'), false)
})
test('enabled previews and errors redact secret and authentication headers', async t => {
  const { manager, configured, start } = await fixture(t)
  await configured({ messagePreview: true }); const bot = await start()
  await bot.emit('message', {}, message('1', secret))
  await bot.emit('error', new Error(`bad ${secret}; QQBot sensitive-access-token`))
  const publicText = JSON.stringify([manager.logs(), manager.status(), manager.publicConfig()])
  assert.equal(publicText.includes(secret), false); assert.equal(publicText.includes('sensitive-access-token'), false)
})
test('same-target rate limiting does not block a different user', async t => {
  let now = 10000
  const { configured, start } = await fixture(t, { now: () => now })
  await configured(); const bot = await start()
  await bot.emit('message', {}, message('1'))
  await bot.emit('message', {}, message('2'))
  await bot.emit('message', {}, message('3', 'ping', 'other-user'))
  assert.equal(bot.sent.length, 2)
  now += 1001; await bot.emit('message', {}, message('4'))
  assert.equal(bot.sent.length, 3)
})
test('registered command is removable and pending response is cancelled on stop', async t => {
  const { manager, configured, start } = await fixture(t)
  let release
  const off = manager.registerCommand({ name: 'delayed', description: 'test', run: () => new Promise(r => { release = r }) })
  await configured(); const bot = await start()
  const response = bot.emit('message', {}, message('1', 'delayed'))
  await tick()
  const stopped = manager.stop(); await tick(); release('late response')
  await Promise.all([response, stopped])
  assert.equal(bot.sent.length, 0)
  off(); assert.equal(manager.status().commands.some(c => c.name === 'delayed'), false)
})
test('configuration replacement ignores late callbacks from the old connection', async t => {
  const { manager, configured, save, start, bots } = await fixture(t)
  await configured(); const oldBot = await start()
  const oldReady = [...oldBot.handlers.get('ready')][0]
  await save({ messagePreview: true }); await tick()
  assert.equal(bots.length, 2)
  oldReady(); assert.equal(manager.status().state, 'connecting')
  await bots[1].emit('ready'); assert.equal(manager.status().connected, true)
})
test('SDK startup failures become visible without claiming online', async t => {
  const { manager, configured, start } = await fixture(t)
  await configured(); const bot = await start()
  bot.fail(new Error('platform denied')); await tick()
  assert.equal(manager.status().state, 'error'); assert.match(manager.status().lastError, /platform denied/)
  assert.equal(manager.status().connected, false)
})
test('disconnect and resume reflect actual connection status', async t => {
  const { manager, configured, start } = await fixture(t)
  await configured(); const bot = await start(); await bot.emit('ready')
  await bot.emit('disconnected', { code: 1006, willReconnect: true })
  assert.equal(manager.status().state, 'reconnecting')
  await bot.emit('resumed'); assert.equal(manager.status().connected, true)
  assert.equal(manager.status().reconnects, 1)
})
test('disposal during lazy SDK loading cannot leave a live connection', async t => {
  let complete
  const bot = new FakeBot()
  const { manager, configured } = await fixture(t, { createBot: () => new Promise(resolve => { complete = resolve }) })
  await configured()
  const started = manager.start(); await tick()
  const disposed = manager.dispose(); complete(bot)
  await assert.rejects(started, { status: 503 }); await disposed
  assert.equal(bot.starts, 0); assert.equal(bot.stops, 1)
})
test('clearing credentials stops the bot and disables automatic connection', async t => {
  const { manager, configured, start } = await fixture(t)
  await configured(); const bot = await start()
  await manager.saveConfig({ expectedRevision: manager.revision, config: {}, clearSecret: true })
  assert.equal(manager.publicConfig().hasSecret, false)
  assert.equal(manager.publicConfig().autoConnect, false)
  assert.equal(manager.status().state, 'unconfigured'); assert.equal(bot.stops, 1)
})
test('log memory is bounded and command parsing handles mentions and slash prefix', async t => {
  const { manager } = await fixture(t)
  for (let i = 0; i < 400; i++) manager.log('event', String(i))
  assert.equal(manager.logs().length, 200)
  assert.deepEqual(parseCommand(' <@!12345> /PING  argument '), { name: 'ping', args: ['argument'] })
})

test('compact password commands use the sensitive handler without message previews', async t => {
  let now = 10000
  const { manager, configured, start } = await fixture(t, { now: () => now })
  const received = []
  manager.registerCommand({ name: 'password', aliases: ['改密码', '修改密码'], sensitive: true,
    run: context => { received.push(context.args); return '密码修改成功' } })
  await configured({ messagePreview: true }); const bot = await start()
  for (const [index, name] of ['改密码', '修改密码'].entries()) {
    now += 5000
    const password = `CompactSecret${index}!`
    await bot.emit('message', {}, message(`compact-${index}`, `${name}${password}`))
    await tick()
    assert.deepEqual(received.at(-1), [password])
    assert.equal(JSON.stringify(manager.logs()).includes(password), false)
    assert.equal(JSON.stringify(bot.sent).includes(password), false)
  }
})

test('platform OpenID address prefixes preserve transfer codes and argument mentions', () => {
  const openId = 'A1B2'.repeat(8), code = '.-_|\\/'.repeat(3) + '._'
  assert.equal(code.length, 20)
  for (const mention of [`<@${openId}>`, `<@!${openId}>`, '<@12345>', '<@!12345>', '<@bot_id-123>']) {
    assert.deepEqual(parseCommand(` ${mention} /绑定转移 ${code}`), { name: '绑定转移', args: [code] })
  }
  assert.deepEqual(parseCommand(`<@${openId}> <@!12345> /PING argument`), { name: 'ping', args: ['argument'] })
  assert.deepEqual(parseCommand(`/ping <@${openId}>`), { name: 'ping', args: [`<@${openId}>`] })
  assert.deepEqual(parseCommand(`hello <@${openId}> /ping`), { name: 'hello', args: [`<@${openId}>`, '/ping'] })
})

/**
 * 回归：模式域 applyMode 每次都会把 canonical official 推下来。
 * 如果 canonical 为空就当成"清空凭据"，只在「官方机器人」页保存过凭据的部署
 * 会被任意一次切模式/重载无声断开，而且磁盘上的旧凭据还在，现象是"配好的机器人自己变回等待配置"。
 */
test('empty canonical config keeps saved credentials and stays connected', async t => {
  const { manager, configured, start } = await fixture(t)
  await configured(); const bot = await start(); await bot.emit('ready')
  assert.equal(manager.status().connected, true)
  await manager.applyCanonicalConfig({ appId: '', appSecret: '' })
  assert.equal(manager.config.appId, '1234567890')
  assert.equal(manager.config.appSecret, secret)
  assert.equal(manager.status().connected, true, '空 canonical 不得断开连接')
  // 有值时才以 canonical 为准（另一处保存凭据仍然生效）
  await manager.applyCanonicalConfig({ appId: '2234567890', appSecret: 'rotated-secret-value' })
  assert.equal(manager.config.appId, '2234567890')
  assert.equal(manager.config.appSecret, 'rotated-secret-value')
  assert.equal(JSON.stringify(manager.logs()).includes('rotated-secret-value'), false)
})

