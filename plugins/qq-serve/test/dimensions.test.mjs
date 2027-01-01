import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { DimensionCenter, ownerKey } from '../../dimensions/center.js'
import { dimensionCommand, dimensionProfile, registerDimensionOfficial, notifyDimensionLogin } from '../dimensions.js'
import { Context } from '@deepseek-ai/cordis'
import express from 'express'
import { apply as applyOnebot, inject as onebotInject } from '../onebot/index.js'

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qq-dimension-'))
  const center = new DimensionCenter(dir); await center.init()
  t.after(async () => { await center.close(); await fs.rm(dir, { force: true, recursive: true }) })
  return { center, service: {
    enabled: true, center, register: (owner, name) => center.create({ name, owner }),
    bind: (owner, name) => center.bind(center.find(name).id, owner),
    owned: owner => center.list().filter(a => a.owners.some(o => ownerKey(o) === ownerKey(owner))),
    password: (owner, id, password) => center.update(id, { owner, password }, { ownerRequired: true }),
    pending: owner => center.pending(owner), confirm: (id, owner) => center.confirm(id, owner),
  } }
}
const owner = { provider: 'onebot', subject: '12345678' }

test('password mode suppresses QQ login hints and rejects confirmation commands and callbacks', async t => {
  const { center, service } = await fixture(t)
  service.policy = { loginMethod: 'password' }
  for (const command of ['注册', '绑定']) {
    const name = command + '密码玩家'
    if (command === '绑定') await center.create({ name })
    assert.doesNotMatch(await dimensionCommand(service, owner, command, [name]), /允许登录|确认登录|QQ 端确认/)
  }
  const a = center.find('注册密码玩家'), request = center.request(a.id, 'device', '')
  assert.match(await dimensionCommand(service, owner, '允许登录', [request.id]), /密码登录/)
  assert.equal(center.pending(owner).length, 1)
  const profile = await dimensionProfile({ playerInfo: async () => ({ game: { found: true } }) }, service, owner)
  assert.equal(profile.qqLogin, false); assert.equal(profile.pendingLogins, 1)
  const commands = new Map(), actions = new Map()
  const manager = { commands, config: { appId: '12345' }, registerCommand(record) { commands.set(record.name, record); return () => {} }, registerAction(record) { actions.set(record.name, record); return () => {} } }
  t.after(registerDimensionOfficial(manager, () => service))
  const context = { args: [request.id], message: { kind: 'group', senderId: 'openid' } }
  assert.match(await commands.get('login-requests').run(context), /密码登录/)
  assert.match(await actions.get('dimension-approve').run(context), /密码登录/)
  assert.equal(center.pending(owner).length, 1)
})

test('OneBot private approvals pass webhook and scene gates only while center accounts are enabled', async t => {
  const { center, service } = await fixture(t), ctx = new Context(), app = express(), sends = []
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qq-center-bridge-'))
  ctx.provide('webServer', { app }); ctx.provide('auth', { access: { policyApp: () => app } })
  ctx.provide('paths', { dataOf: () => dir }); ctx.provide('servers', {}); ctx.provide('tshock', {})
  ctx.provide('qqBind', { registerAdapter() { return () => {} } }); ctx.provide('dimensionAccounts', service)
  const fork = await ctx.plugin({ name: 'qq-center-webhook', inject: onebotInject, apply: applyOnebot })
  t.after(async () => { await fork.dispose(); await fs.rm(dir, { recursive: true, force: true }) })
  const bridge = ctx.get('onebotBridge'); bridge.configure({ enabled: true, mode: 'onebot' })
  bridge.client = () => ({ sendMessage: async (target, text) => sends.push({ target, text }) })
  const a = await center.create({ name: '私聊确认玩家', owner }), pending = center.request(a.id, 'new-device', '')
  const event = { post_type: 'message', message_type: 'private', user_id: owner.subject, message_id: 1, raw_message: '允许登录 ' + pending.id }
  await bridge.handleEvent(event)
  assert.equal(center.consume(a.id, 'new-device'), true); assert.equal(sends.length, 1)
  assert.equal(sends[0].target.user_id, owner.subject); assert.match(sends[0].text, /已允许/)
  for (const [index, command] of ['改密码', '修改密码'].entries()) {
    const password = `CompactSecret${index}!`
    await bridge.handleEvent({ ...event, message_id: 10 + index, raw_message: command + password })
    assert.ok(await center.password(a.name, password))
    assert.match(sends.at(-1).text, /中心密码已更新/)
    assert.equal(JSON.stringify(sends).includes(password), false)
  }
  const sentBeforeDisable = sends.length
  service.enabled = false
  assert.deepEqual(await bridge.handleEvent({ ...event, message_id: 2 }), { ok: true, ignored: true })
  assert.equal(sends.length, sentBeforeDisable)
})

test('QQ central registration has no default password, binding claims only free accounts, and passwords stay private', async t => {
  const { center, service } = await fixture(t)
  assert.match(await dimensionCommand(service, owner, '注册', ['玩家一']), /没有默认密码/)
  assert.equal(center.find('玩家一').passwordHash, null)
  await assert.rejects(dimensionCommand(service, owner, '改密码', ['secret-value']), { status: 403 })
  await dimensionCommand(service, owner, '改密码', ['secret-value'], { privateMessage: true })
  assert.ok(await center.password('玩家一', 'secret-value'))
  await center.create({ name: '自动玩家' })
  await dimensionCommand(service, owner, '绑定', ['自动玩家'])
  await assert.rejects(dimensionCommand(service, { provider: 'onebot', subject: '87654321' }, '绑定', ['自动玩家']), { status: 409 })
  await assert.rejects(dimensionCommand(service, owner, '改密码', ['another-secret'], { privateMessage: true }), { status: 400 })
})

test('QQ approval chooses one request and rejects an unrelated owner or a different official app', async t => {
  const { center, service } = await fixture(t), a = await center.create({ name: '玩家一', owner })
  const first = center.request(a.id, 'device-a', '127.0.0.1'), second = center.request(a.id, 'device-b', '127.0.0.2')
  assert.match(await dimensionCommand(service, owner, '允许登录', []), /存在多个请求/)
  assert.equal(center.consume(a.id, 'device-a'), false)
  await dimensionCommand(service, owner, '允许登录', [second.id])
  assert.equal(center.consume(a.id, 'device-b'), true); assert.equal(center.consume(a.id, 'device-a'), false)
  assert.throws(() => service.confirm(first.id, { provider: 'onebot', subject: '87654321' }), { status: 403 })
  const official = { provider: 'qq-official', subject: 'openid', appId: '12345' }, b = await center.create({ name: '官方玩家', owner: official }), request = center.request(b.id, 'official-device', '')
  assert.throws(() => service.confirm(request.id, { ...official, appId: '98765' }), { status: 403 })
  service.confirm(request.id, official); assert.equal(center.consume(b.id, 'official-device'), true)
})

test('official center wrappers retain command/scene gates and confirmation buttons validate the actual sender', async t => {
  const { center, service } = await fixture(t), commands = new Map(), actions = new Map()
  const original = async () => 'legacy-handler'
  for (const name of ['register', 'bind', 'password', 'me', 'account', 'transfer', 'cancelbind', 'claimpassword']) commands.set(name, { run: original })
  const manager = { commands, config: { appId: '12345' }, groupAllowed: () => true,
    registerCommand(record) { commands.set(record.name, record); return () => commands.delete(record.name) },
    registerAction(record) { actions.set(record.name, record); return () => actions.delete(record.name) },
  }
  const settings = { value: { commands: { register: { enabled: false, scene: 'both' } } } }
  const dispose = registerDimensionOfficial(manager, () => service, settings); t.after(dispose)
  const context = { args: ['玩家一'], message: { kind: 'group', senderId: 'openid' } }
  assert.match(await commands.get('register').run(context), /关闭/); assert.equal(center.list().length, 0)
  settings.value.commands.register = { enabled: true, scene: 'private' }
  assert.match(await commands.get('register').run(context), /当前场景/)
  context.message.kind = 'c2c'
  await commands.get('register').run(context)
  const a = center.find('玩家一'), request = center.request(a.id, 'device', '')
  const action = actions.get('dimension-approve')
  assert.match(await action.run({ ...context, args: [request.id], message: { ...context.message, senderId: 'attacker' } }), /只能确认自己/)
  assert.equal(center.consume(a.id, 'device'), false)
  assert.match(await action.run({ ...context, args: [request.id] }), /已允许/)
  assert.equal(center.consume(a.id, 'device'), true)
  service.enabled = false; assert.equal(await commands.get('register').run(context), 'legacy-handler')
})

test('login notifications use only selected enabled groups and do not retry uncertain platform sends', async () => {
  const sends = [], bridge = { config: { enabled: true }, mode: 'onebot', client: () => ({ sendGroupMessage: async (id, body) => { sends.push({ id, body }); throw new Error('uncertain delivery') } }) }
  const serve = { adapters: new Map([['onebot', bridge]]), groups: { allowsNumeric: id => id === '10001' } }
  const result = await notifyDimensionLogin({ get: () => serve }, { id: 'request-id', name: '玩家一', ip: '127.0.0.1', owners: [owner], groups: ['onebot:10001', 'onebot:10002'] })
  assert.equal(sends.length, 1); assert.equal(sends[0].body[0].data.qq, owner.subject); assert.equal(result.accepted, 0)
})

test('center feedback identifies repeated and occupied names and explains incomplete commands', async t => {
  const { center, service } = await fixture(t)
  await center.create({ name: '星夜', owner })
  const other = { provider: 'onebot', subject: '87654321' }
  for (const command of ['注册', 'register', '绑定', 'bind']) {
    await assert.rejects(dimensionCommand(service, owner, command, ['星夜']), { publicMessage: '你已绑定角色星夜' })
    await assert.rejects(dimensionCommand(service, other, command, ['星夜']), { publicMessage: '玩家名“星夜”已经绑定qq12345678' })
    await assert.rejects(dimensionCommand(service, other, command, []), /角色名，例如/)
  }
  for (const args of [[], ['secret123']]) await assert.rejects(dimensionCommand(service, other, '改密码', args, { privateMessage: true }), /已启用的群内.*注册 角色名.*绑定 角色名/)
  await assert.rejects(dimensionCommand(service, other, '改密码', ['secret123'], { privateMessage: true, legacyBindingName: '历史玩家' }), /历史绑定角色“历史玩家”.*无需重新注册/)
  const official = { provider: 'qq-official', appId: '12345', subject: 'private-openid' }
  await center.create({ name: '官方角色', owner: official })
  await assert.rejects(dimensionCommand(service, other, '绑定', ['官方角色']), error => error.status === 409 && /其他 QQ 平台身份/.test(error.publicMessage) && !error.publicMessage.includes(official.subject))
  assert.equal(await dimensionCommand(service, owner, '我的信息', []), null, 'profile presentation must use the normal account renderer')
})

test('center profiles preserve public game fields, history dates, offline identity and migration status', async t => {
  const { center, service } = await fixture(t)
  const a = await center.create({ name: '星夜', owner, group: 'vip' })
  const record = { username: '星夜', boundAt: '2026-01-01', passwordHash: 'hidden', uuid: 'hidden' }
  const bind = { ledger: { getByQq: () => record }, playerInfo: async name => {
    assert.equal(name, '星夜'); return { server: '生存服', game: { found: true, deaths: 0, fishing_quests: 8, group: 'obsolete' }, onlineMinutes: 1365 }
  } }
  center.request(a.id, 'new-device', '127.0.0.1')
  const profile = await dimensionProfile(bind, service, owner)
  assert.equal(profile.boundAt, record.boundAt); assert.equal(profile.pendingLogins, 1)
  assert.deepEqual(profile.game, { server: '生存服', found: true, group: 'vip', deaths: 0, fishingQuests: 8, onlineMinutes: 1365 })
  assert.doesNotMatch(JSON.stringify(profile), /passwordHash|uuid|hidden|127\.0\.0\.1/)
  bind.playerInfo = async () => { throw Error('offline secret') }
  assert.equal((await dimensionProfile(bind, service, owner)).game, null)
  const unimported = await dimensionProfile(bind, service, { provider: 'onebot', subject: '33333333' })
  assert.equal(unimported.bound, false); assert.equal(unimported.migrationRequired, true)
  bind.ledger.getByQq = () => null
  assert.equal((await dimensionProfile(bind, service, { provider: 'onebot', subject: '33333333' })).migrationRequired, false)
  const centralOnly = await dimensionProfile(bind, service, owner)
  assert.equal(centralOnly.bound, true); assert.equal(centralOnly.username, '星夜')
  assert.equal(centralOnly.boundAt, undefined)
})
