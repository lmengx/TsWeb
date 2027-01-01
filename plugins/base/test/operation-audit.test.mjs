import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import express from 'express'
import { Context } from '@deepseek-ai/cordis'
import { apply as applyAccounts } from '../../accounts/index.js'
import { apply as applyBase } from '../index.js'
import contract from '../access.js'
import { OperationAudit, redactAudit } from '../operation-audit.js'
import { auditFields, describeAudit } from '../audit-actions.js'

async function directory(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'base-operation-audit-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
async function seed(root, name, value, json = false) {
  const file = path.join(root, name)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, json ? JSON.stringify(value) : value.map(row => typeof row === 'string' ? row : JSON.stringify(row)).join('\n') + '\n')
  return file
}

test('reads existing plugin, rotated, central, archived and vote audits without rewriting originals', async t => {
  const dir = await directory(t), store = new OperationAudit(dir)
  const originals = []
  for (const [name, row] of [
    ['qq-serve/audit.jsonl', { t: '2026-11-07T02:00:00Z', action: 'qqbind.bind', actor: 'alice', serverId: 'a' }],
    ['status-panel/audit.jsonl.1', { t: '2026-11-07T01:00:00Z', action: 'status.save', actor: 'bob', serverId: 'b' }],
    ['base/audit/audit-2026-11-07.jsonl', { ts: '2026-11-07T03:00:00Z', event: 'base.change', actor: 'root' }],
    ['logs/audit-2026-11-06.1.jsonl', { ts: '2026-11-06T03:00:00Z', event: 'old.change', actor: 'old' }],
    ['base/audit-archive/audit-2026-11-05.jsonl', { ts: '2026-11-05T03:00:00Z', event: 'old.archive' }],
  ]) { const file = await seed(dir, name, [row]); originals.push([file, await readFile(file, 'utf8')]) }
  await seed(dir, 'vote/votes.json', { audit: [{ at: Date.parse('2026-11-07T04:00:00Z'), action: 'vote.cast', actor: 'player' }], rounds: [] }, true)
  const data = await store.query({ pageSize: '2' })
  assert.equal(data.total, 6)
  assert.deepEqual(data.rows.map(row => row.event), ['vote.cast', 'base.change'])
  assert.deepEqual(data.choices.sources, ['legacy', 'panel', 'qq-serve', 'status-panel', 'vote'])
  assert.equal((await store.query({ page: '2', pageSize: '2' })).rows[0].actor, 'alice')
  assert.equal((await store.query({ source: 'legacy' })).total, 2)
  assert.equal((await store.query({ actor: 'alice', serverId: 'a', event: 'qqbind.bind', q: 'bind', timeFrom: '2026-11-07T01:59:59Z', timeTo: '2026-11-07T02:00:00Z' })).total, 1)
  assert.equal((await store.query({ serverId: 'b' })).total, 1)
  for (const [file, before] of originals) assert.equal(await readFile(file, 'utf8'), before)
})

test('Chinese actions group historical IDs before filtering, counting and paging without inventing details', async t => {
  const dir = await directory(t), store = new OperationAudit(dir)
  const file = await seed(dir, 'base/audit/audit-2026-11-07.jsonl', [
    { event: 'anti-cheat.post.anticheat.proj.config', actor: 'alice', serverId: 'a' },
    { event: 'anti-cheat.post.anticheat.item.config', actor: 'alice', serverId: 'b' },
    { event: 'anti-cheat.post.anticheat.check.anomaly' },
    { event: 'base.get.base.players.ban', target: '小明' },
    { event: 'base.get.base.players.unban' },
    { event: 'base.post.base.players.session.action' },
    { event: 'base.post.base.players.manage', operation: 'clear' },
    { event: 'status-panel.post.status.panel.config' },
    { event: 'future.plugin.action' },
  ])
  const original = await readFile(file, 'utf8')
  await seed(dir, 'logs/audit-2026-10-01.jsonl', [
    { event: 'user.ban', detail: { player: '小明' } }, { event: 'other.old', title: '旧版操作' },
  ])
  await seed(dir, 'status-panel/audit.jsonl', [{ action: 'status-panel.config.set', changed: ['panels', 'enabled'], enabled: true }])
  const result = await store.query({ action: '更新反作弊配置', pageSize: '1' })
  assert.equal(result.total, 2)
  assert.equal(result.rows.length, 1)
  assert.equal(result.choices.actions.filter(title => title === '更新反作弊配置').length, 1)
  assert.deepEqual(result.choices.categories.map(group => group.name), ['玩家管理', '反作弊与风控', '玩法与界面', '其他'])
  const players = await store.query({ category: '玩家管理', pageSize: '2' })
  assert.equal(players.total, 5)
  assert.equal(players.rows.length, 2)
  assert.ok(players.rows.every(row => row.category === '玩家管理'))
  assert.deepEqual(players.choices.categories, result.choices.categories)
  assert.equal((await store.query({ category: '玩家管理', action: '封禁玩家' })).total, 2)
  assert.equal((await store.query({ category: '反作弊与风控', action: '封禁玩家' })).total, 0)
  assert.equal((await store.query({ category: '其他' })).total, 2)
  assert.equal((await store.query({ q: '更新反作弊配置', actor: 'alice', serverId: 'a' })).rows[0].summary, '弹幕规则')
  assert.equal((await store.query({ q: '物品规则' })).total, 1)
  assert.equal((await store.query({ event: 'anti-cheat.post.anticheat.item.config' })).total, 1)
  assert.equal((await store.query({ action: '封禁玩家', q: '小明' })).total, 2)
  assert.equal((await store.query({ action: '解封玩家' })).rows[0].summary, '')
  assert.equal((await store.query({ action: '更新状态面板' })).total, 2)
  assert.equal((await store.query({ q: '面板内容' })).rows[0].summary, '面板内容、开启面板')
  for (const name of ['管理玩家会话', '清空玩家角色', '旧版操作', 'future.plugin.action']) assert.ok(result.choices.actions.includes(name))
  assert.equal(await readFile(file, 'utf8'), original)
})

test('historical plugin actions retain local event IDs and only use their own source format', async t => {
  const dir = await directory(t), store = new OperationAudit(dir)
  await seed(dir, 'personal-permissions/audit.jsonl', [
    { action: 'grant', params: { player: '阿林', permission: 'example.use' } },
    { action: 'revoke-batch', result: { success: 1, failed: 0 } },
  ])
  await seed(dir, 'account-attributes/audit.jsonl', [{ operation: 'attributes.view', total: 35 }])
  await seed(dir, 'qq-bind/audit.jsonl', [{ action: 'qqbind.official', username: '阿林' }])
  await seed(dir, 'unrelated/audit.jsonl', [{ action: 'grant' }, { operation: 'attributes.view' }])
  await seed(dir, 'status-panel/audit.jsonl', [
    { action: 'status-panel.push.manual', okCount: 1, total: 2 },
    { action: 'status-panel.config.import', enabled: false, panels: ['a'] },
  ])
  await seed(dir, 'logs/audit-2026-09-01.jsonl', [
    { event: 'server.update', title: '修改服务器', detail: { name: '一服', changedKeys: { 0: 'name', 1: 'port' } } },
  ])
  const grants = await store.query({ event: 'grant', action: '授予个人权限', q: '阿林' })
  assert.equal(grants.total, 1)
  assert.equal(grants.rows[0].summary, 'example.use')
  assert.equal(grants.rows[0].target, '阿林')
  assert.equal((await store.query({ action: '查看账号属性' })).total, 1)
  assert.equal((await store.query({ action: '批量撤销个人权限' })).rows[0].summary, '成功 1 项 · 失败 0 项')
  assert.equal((await store.query({ action: '绑定 QQ 官方机器人账号' })).rows[0].target, '阿林')
  assert.equal((await store.query({ action: '修改服务器', q: '一服' })).rows[0].summary, '名称、端口')
  assert.equal((await store.query({ action: '下发状态面板配置' })).rows[0].summary, '下发成功 1 / 2')
  assert.equal((await store.query({ action: '导入状态面板配置' })).rows[0].summary, '面板已关闭 · 1 个面板')
  assert.equal((await store.query({ action: '更新状态面板' })).total, 0)
})

test('only approved context is retained for shared endpoints and configuration changes', () => {
  const describe = (event, body, response, query = {}) => {
    const fields = auditFields(event, { body, query }, response)
    assert.doesNotMatch(JSON.stringify(fields), /never-save/)
    return describeAudit(event, fields)
  }
  const session = 'base.post.base.players.session.action'
  assert.equal(describe(session, { action: 'ban', identifierKind: 'ip', sessionId: 'never-save' }).title, '封禁玩家')
  assert.equal(describe(session, { action: 'kick', message: 'never-save' }).title, '踢出玩家')
  assert.equal(describe('dimensions.player-sessions.action', { action: 'ban' }).title, '封禁玩家')
  assert.equal(describe('base.post.base.players.command', { cmd: 'never-save' }).title, '执行玩家管理命令')
  assert.deepEqual(describe('base.post.base.players.command', { give: { player: 'Bob', items: [{ id: 5, amount: 10, cmd: 'never-save' }] } }),
    { title: '给予玩家物品', summary: '#5 × 10' })
  assert.deepEqual(describe('anti-cheat.post.anticheat.enable', { itemEnabled: false, projEnabled: true, token: 'never-save' }),
    { title: '更新反作弊配置', summary: '检测开关 · 物品关闭 · 弹幕开启' })
  assert.equal(describe('anti-cheat.post.anticheat.presets.apply', { kind: 'proj', config: { key: 'never-save' } }).summary, '应用预设 · 弹幕')
  assert.equal(describe('anti-cheat.post.anticheat.item.config', { workspace: 'never-save' }, null, { plans: '1' }).summary, '物品规则方案')
  assert.equal(describe('anti-cheat.post.anticheat.proj.config', { 伤害上限: 6000, config: 'never-save' }).summary, '弹幕规则 · 伤害上限 6000')
  assert.deepEqual(describe('anti-cheat.post.anticheat.bugfix.set',
    { enabled: true, chestFix: false, minionLimit: true, password: 'never-save' }).parameters,
    ['防护总开关开启', '宝箱修复关闭', '召唤物限制开启'])
  assert.deepEqual(describe('status-panel.post.status.panel.config', { config: 'never-save' },
    { changed: ['enabled', 'panels', 'never-save'], config: { enabled: false, panels: 'never-save' } }),
    { title: '更新状态面板', summary: '关闭面板、面板内容' })
})

test('sensitive fields and bearer/URL credentials are redacted recursively before searching and returning records', async t => {
  const dir = await directory(t), store = new OperationAudit(dir)
  const secret = 'do-not-expose-this-value'
  const row = { t: '2026-11-07', action: 'test.secret', actor: 'alice', password: secret,
    nested: [{ accessToken: secret, apiKey: secret, passwordHash: secret, command: '/password bob ' + secret }],
    detail: 'Bearer ' + secret, url: 'https://user:' + secret + '@localhost/?token=' + secret }
  const file = await seed(dir, 'test/audit.jsonl', [row])
  const data = await store.query({})
  assert.equal(data.total, 1)
  assert.ok(!JSON.stringify(data).includes(secret))
  assert.equal((await store.query({ q: secret })).total, 0)
  assert.ok((await readFile(file, 'utf8')).includes(secret), 'read-time redaction does not mutate historical evidence')
  assert.equal(redactAudit({ config: { password: secret } }).config, '[已隐藏]')
})

test('malformed data is reported and valid records remain queryable; invalid filters fail explicitly', async t => {
  const dir = await directory(t), store = new OperationAudit(dir)
  await seed(dir, 'test/audit.jsonl', ['{broken', { t: '2026-11-07', action: 'valid' }, 'null', { at: 1e99, action: 'bad.date' },
    { ts: { toString: null }, action: { toString: null }, actor: { toString: null }, target: { toString: null }, serverId: { toString: null } },
    { t: '2026-11-07', action: 'valid.after.invalid.fields' }])
  await seed(dir, 'vote/votes.json', ['not json'])
  const data = await store.query({})
  assert.equal(data.total, 4)
  assert.equal(data.invalidLines, 2)
  assert.ok(data.warnings.some(value => value.includes('vote')))
  assert.equal(data.rows.find(row => row.event === 'bad.date').ts, null)
  assert.ok(data.rows.some(row => row.event === 'valid.after.invalid.fields'))
  assert.ok(!data.warnings.some(value => value.startsWith('test：')))
  assert.equal(data.rows.find(row => row.event === '未分类').actor, '未记录')
  for (const query of [{ page: '0' }, { page: '1001' }, { pageSize: '101' }, { actor: ['a'] }, { timeFrom: 'bad' }, { timeFrom: '2026-11-08', timeTo: '2026-11-07' }, { level: 'other' }])
    await assert.rejects(store.query(query), error => error.status === 400)
})

test('audit appends are serialized and flush before querying, including concurrent operations', async t => {
  const dir = await directory(t), store = new OperationAudit(dir)
  await Promise.all(Array.from({ length: 40 }, (_, index) => store.append({ ts: new Date().toISOString(), event: 'change.' + index, actor: 'root', token: 'private-value' })))
  const data = await store.query({ pageSize: '100' })
  assert.equal(data.total, 40)
  assert.equal(new Set(data.rows.map(row => row.event)).size, 40)
  const name = (await readdir(store.dir))[0]
  assert.ok(!(await readFile(path.join(store.dir, name), 'utf8')).includes('private-value'))
})

test('linked plugin and archive directories are not followed and linked write targets are refused', async t => {
  const dir = await directory(t), outside = await directory(t)
  await seed(outside, 'audit.jsonl', [{ t: '2026-11-07', action: 'outside' }])
  await symlink(outside, path.join(dir, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
  const store = new OperationAudit(dir)
  assert.equal((await store.query({})).total, 0)
  await symlink(outside, path.join(dir, 'base'), process.platform === 'win32' ? 'junction' : 'dir')
  await store.append({ ts: new Date().toISOString(), event: 'must.not.write' })
  assert.match(store.lastWriteError, /落盘失败.*1 条未确认写入.*勿重复/)
  assert.equal(store.writeFailures, 1)
  assert.deepEqual(await readdir(outside), ['audit.jsonl'])
})

async function host(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'base-operation-audit-host-')), ctx = new Context(), raw = express()
  raw.use(express.json())
  ctx.webServer = { app: raw }
  ctx.paths = { dataDir: dir, dataOf: name => path.join(dir, name) }
  ctx.terminal = { register() {} }
  ctx.logger = { info() {}, warn() {}, error() {} }
  await applyAccounts(ctx)
  ctx.servers = { list: async () => [{ id: 'a', name: '测试服' }], getRaw: id => id === 'a' ? { id: 'a' } : null }
  ctx.auth.serverExists = id => id === 'a'
  ctx.tshock = { fetchFor: async () => ({ status: 200, ok: true, data: { ok: true } }) }
  // This contract is mounted BEFORE Base, as accounts/servers are in real deployments.
  const other = ctx.auth.access.policyApp(raw, { owner: 'audit-sample', version: 2,
    modules: [{ id: 'audit-sample.manage', permission: 'audit-sample.manage', roles: ['admin'], scope: 'global', requires: ['audit-sample.change'] }],
    actions: [{ id: 'audit-sample.change', module: 'audit-sample.manage', method: 'POST', path: '/api/audit-sample/change', scope: 'global' }], features: [] }, ctx)
  other.post('/api/audit-sample/change', (req, res) => res.json({ success: req.body?.fail !== true }))
  applyBase(ctx)
  for (const [name, role] of [['root', 'superadmin'], ['manager', 'admin'], ['limited', 'subadmin']]) await ctx.auth.createAccount(name, 'test-password', role)
  const tokens = Object.fromEntries(await Promise.all(['root', 'manager', 'limited'].map(async name => [name, await ctx.auth.issueToken(await ctx.auth.getAccount(name))])))
  const server = raw.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  t.after(async () => {
    await request('/api/base/audit/logs')
    await new Promise(resolve => server.close(resolve))
    ctx.auth.access.requestObservers.clear()
    await ctx.dispose?.()
    await rm(dir, { recursive: true, force: true })
  })
  const request = async (url, user = 'root', method = 'GET', body, extra = {}) => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + url, { method,
      headers: { ...(tokens[user] ? { Authorization: 'Bearer ' + tokens[user] } : {}), 'Content-Type': 'application/json', ...extra },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    return { status: response.status, data: await response.json() }
  }
  return { dir, ctx, tokens, request }
}

test('real JWT/API gates restrict all audit endpoints and feature discovery to superadmin, including forged grants', async t => {
  const f = await host(t)
  for (const route of ['logs', 'stats', 'events']) {
    const url = '/api/base/audit/' + route
    assert.equal((await f.request(url, 'missing')).status, 401)
    for (const role of ['manager', 'limited']) assert.equal((await f.request(url, role, 'GET', undefined, { 'x-user-role': 'superadmin', 'x-server-id': 'a' })).status, 403)
    assert.equal((await f.request(url)).status, 200)
  }
  for (const [user, expected] of [['root', true], ['manager', false], ['limited', false]]) {
    const context = await f.request('/api/ui/context', user, 'POST', {})
    assert.equal(context.data.features['base:audit'], expected)
  }
  assert.ok(!f.ctx.auth.access.catalog().modules.some(module => module.id === 'base.audit'))
  for (const role of ['admin', 'subadmin']) {
    const forged = { usergroup: role, globalPermissions: ['base.audit.view', '*'], serverPermissions: { a: ['base.audit.view'] } }
    assert.equal(f.ctx.auth.access.context(forged, 'a').features['base:audit'], false)
    for (const action of contract.actions.filter(action => action.module === 'base.audit')) assert.equal(f.ctx.auth.access.authorize(forged, f.ctx.auth.access.action(action.id)), false)
    assert.throws(() => f.ctx.auth.access.validateGrants({ globalPermissions: ['base.audit.view'] }, role), /授权/)
    assert.throws(() => f.ctx.auth.access.validateGrants({ serverPermissions: { a: ['base.audit.view'] } }, role), /授权/)
  }
  const update = await f.request('/api/auth/accounts/manager', 'root', 'PUT', { role: 'admin', globalPermissions: ['base.audit.view'], serverPermissions: {} })
  assert.equal(update.status, 400)
  await f.ctx.auth.persistPresets({ forged: { id: 'forged', name: '非法预设', permissionVersion: 2, role: 'admin', globalPermissions: ['base.audit.view'], serverPermissions: {} } })
  assert.equal((await f.request('/api/auth/accounts/manager', 'root', 'PUT', { role: 'admin', presetId: 'forged' })).status, 400)
  f.ctx.auth.access.policyApp(f.ctx.webServer.app, { owner: 'audit-dependency', version: 2,
    modules: [{ id: 'audit-dependency.manage', permission: 'audit-dependency.manage', roles: ['admin'], scope: 'global', requires: ['base.audit.logs'] }], actions: [], features: [] })
  assert.equal((await f.request('/api/base/audit/logs', 'manager')).status, 403)
})

test('captures earlier-mounted modules, failures, legacy GET writes and login without secrets; reads do not self-audit', async t => {
  const f = await host(t)
  assert.equal((await f.request('/api/audit-sample/change', 'manager', 'POST', { password: 'never-store-this', token: 'nor-this' })).status, 200)
  await f.request('/api/audit-sample/change', 'manager', 'POST', { fail: true })
  await f.request('/api/audit-sample/change', 'limited', 'POST', {})
  await f.request('/api/base/players/kick?player=bob&token=never-store-this', 'manager', 'GET', undefined, { 'x-server-id': 'a' })
  await f.request('/api/auth/login', 'missing', 'POST', { username: 'root', password: 'wrong-private-password' })
  const first = await f.request('/api/base/audit/logs')
  assert.equal(first.data.captureEnabled, true)
  const changes = first.data.rows.filter(row => row.event === 'audit-sample.change')
  assert.equal(changes.length, 3)
  assert.deepEqual(changes.map(row => row.details.outcome).sort(), ['失败响应', '失败响应', '成功响应'])
  assert.ok(first.data.rows.some(row => row.event === 'base.get.base.players.kick' && row.target === 'bob'))
  assert.ok(first.data.rows.some(row => row.event === 'accounts.post.auth.login'))
  const raw = JSON.stringify(first.data)
  for (const secret of ['never-store-this', 'nor-this', 'wrong-private-password', f.tokens.manager]) assert.ok(!raw.includes(secret))
  await f.request('/api/base/audit/stats')
  await f.request('/api/base/audit/events')
  assert.equal((await f.request('/api/base/audit/logs')).data.total, first.data.total)
})

test('real player routes record ban duration, reason and unban ticket, retaining failure outcomes', async t => {
  const f = await host(t), headers = { 'x-server-id': 'a' }
  await f.request('/api/base/players/ban?player=alice&reason=spam', 'manager', 'GET', undefined, headers)
  await f.request('/api/base/players/timed-ban', 'manager', 'POST', { player: 'bob', reason: '违规', durationSeconds: 7200 }, headers)
  await f.request('/api/base/players/unban?ticket=456&fullDelete=true', 'manager', 'GET', undefined, headers)
  const query = async action => (await f.request('/api/base/audit/logs?action=' + encodeURIComponent(action))).data
  const bans = await query('封禁玩家')
  assert.equal(bans.total, 2)
  assert.equal(bans.rows.find(row => row.target === 'alice').summary, '永久封禁 · spam')
  const timed = bans.rows.find(row => row.target === 'bob')
  assert.equal(timed.summary, '限时 2 小时 · 违规')
  assert.equal(timed.details.outcome, '失败响应') // the fake game did not confirm expiration
  const alerts = (await f.request('/api/base/audit/logs?level=alerts')).data
  assert.ok(alerts.rows.some(row => row.id === timed.id))
  assert.equal(alerts.stats.byLevel.info, 0)
  const unban = (await query('解封玩家')).rows[0]
  assert.equal(unban.actor, 'manager')
  assert.equal(unban.summary, '封禁票号 #456')
  assert.equal((await f.request('/api/base/audit/logs?q=%23456')).data.total, 1)
})

test('configuration endpoints expose searchable settings without copying the submitted or returned config', async t => {
  const f = await host(t), headers = { 'x-server-id': 'a' }
  const mount = contract => f.ctx.auth.access.policyApp(f.ctx.webServer.app, contract, f.ctx)
  const status = mount((await import('../../status-panel/access.js')).default)
  const anti = mount((await import('../../anti-cheat/access.js')).default)
  status.post('/api/status-panel/config', (req, res) => res.json({ ok: true, changed: ['enabled', 'panels'], config: req.body.config }))
  anti.post('/api/anticheat/bugfix/set', (req, res) => res.json({ status: '200', config: req.body }))
  assert.equal((await f.request('/api/status-panel/config', 'manager', 'POST',
    { config: { enabled: true, panels: { content: 'never-save' } } }, headers)).status, 200)
  assert.equal((await f.request('/api/anticheat/bugfix/set', 'manager', 'POST',
    { enabled: true, chestFix: false, minionLimit: true, extra: 'never-save' }, headers)).status, 200)
  const result = (await f.request('/api/base/audit/logs')).data
  assert.equal(result.rows.find(row => row.title === '更新状态面板').summary, '开启面板、面板内容')
  assert.doesNotMatch(JSON.stringify(result), /never-save/)
  const filtered = (await f.request('/api/base/audit/logs?q=' + encodeURIComponent('宝箱修复关闭'))).data
  assert.equal(filtered.total, 1)
  assert.equal(filtered.rows[0].title, '更新反作弊配置')
  assert.equal(filtered.rows[0].actor, 'manager')
})

test('request observers dispose cleanly and cannot break authorization or business responses', async t => {
  const f = await host(t)
  const remove = f.ctx.auth.access.observeRequests(() => { throw new Error('observer-test') })
  assert.equal((await f.request('/api/audit-sample/change', 'manager', 'POST', {})).status, 200)
  remove()
  const count = f.ctx.auth.access.requestObservers.size
  const detach = f.ctx.auth.access.observeRequests(() => {})
  assert.equal(f.ctx.auth.access.requestObservers.size, count + 1)
  detach(); assert.equal(f.ctx.auth.access.requestObservers.size, count)
})

test('plugin evidence is correlated before filtering and counts; secret paths, oversized payloads and replay stay out', async t => {
  const dir = await directory(t), store = new OperationAudit(dir)
  const { createAuditService } = await import('../audit-events.js')
  const service = createAuditService(store)
  const entry = { event: 'status-panel.config.set', actor: 'tester', serverId: 'a', operationId: 'shared', origin: 'terminal' }
  await service.record({ ...entry, eventId: 'start', state: 'pending' })
  const changes = [
    ...service.compare({ spacerWidth: 60, enabled: false }, { spacerWidth: 35, enabled: false }, { spacerWidth: '间距', enabled: '开关' }),
    { field: 'admin.password', label: '凭据', after: 'avoid-raw' },
    { field: 'nested', label: '对象', after: { text: 'avoid-raw' } },
    { field: 'title', label: '内容', after: 'token=avoid-raw' },
  ]
  for (let i = 0; i < 2; i++) await service.record({ ...entry, state: 'confirmed', eventId: 'end', changes })
  await store.append({ ...entry, schema: 2, linked: true, ts: new Date().toISOString(), companion: true })
  const page = await store.query({ change: 'changed', pageSize: '1', q: '间距' }, undefined, true)
  assert.equal(page.total, 1)
  assert.equal(page.rows[0].details.timeline.length, 3)
  assert.equal(page.rows[0].details.state, 'confirmed')
  assert.equal(page.rows[0].details.changes[0].before, 60)
  assert.equal(page.rows[0].details.changes[0].after, 35)
  assert.equal(page.stats.frequency[0].entries[0].total, 1)
  assert.equal((await store.query({ change: 'pending' })).total, 0)
  assert.equal((await store.query({ serverId: 'b' })).total, 0)
  await assert.rejects(store.query({ change: 'bad' }), /变更筛选/)
  for (const { file } of (await store.files()).files) assert.doesNotMatch(await readFile(file, 'utf8'), /avoid-raw/)
})

test('duration audit records the previous and new expiry without changing the ban reason', async t => {
  const f = await host(t)
  f.ctx.tshock.postFor = async () => ({ ok: true, status: 200, data: {
    mode: 'extend', permanent: false, endMs: 1798761600000,
    auditTickets: [{ ticket: 47, kind: 'ip', previousUntil: '2026-12-31 22:00', until: '2027-01-01' }],
  } })
  const result = await f.request('/api/base/bans/duration', 'manager', 'POST',
    { tickets: [47], startMs: 1000, endMs: 1798754400000, mode: 'extend', permanent: false, durationSeconds: 7200 }, { 'x-server-id': 'a' })
  assert.equal(result.status, 200)
  const { data } = await f.request('/api/base/audit/logs?action=' + encodeURIComponent('调整封禁时长'))
  assert.equal(data.total, 1)
  assert.equal(data.rows[0].summary, '延长 2 小时')
  const changes = data.rows[0].details.changes
  assert.equal(changes.length, 1)
  assert.equal(changes[0].before, '2026-12-31 22:00')
  assert.equal(changes[0].after, '2027-01-01')
})

test('the game acknowledges partial ticket writes even when the HTTP response failed', async t => {
  const f = await host(t)
  f.ctx.tshock.fetchFor = async () => ({ ok: false, status: 500, data: { error: 'partial',
    reason: '违规', auditTickets: [{ ticket: 47, created: false, kind: 'acc', previousUntil: '永久', until: '2027-01-01', previousReason: '旧原因' }] } })
  await f.request('/api/base/players/timed-ban', 'manager', 'POST', { player: 'A', durationSeconds: 50 }, { 'x-server-id': 'a' })
  const { data } = await f.request('/api/base/audit/logs?change=partial')
  assert.equal(data.total, 1)
  assert.equal(data.rows[0].details.changes[0].before, '永久')
  assert.equal(data.rows[0].details.changes[1].after, '违规')
  assert.equal(data.rows[0].details.outcome, '失败响应')
  assert.equal(data.rows[0].level, 'warn')
})

test('stable rule keys ignore reordering; changes describe just the modified item', async () => {
  const { project } = await import('../../anti-cheat/audit.js')
  const { compareFields } = await import('../audit-events.js')
  const rules = list => project('item', { 限制列表: [{ 进度: '始终', 限制物品: list }] })
  const a = rules([{ id: 2, stack: 4 }, { id: 3, stack: 6 }])
  const b = rules([{ id: 3, stack: 6 }, { id: 2, stack: 8 }])
  const changes = compareFields(a.result, b.result, b.labels)
  assert.equal(changes.length, 1)
  assert.match(changes[0].label, /#2/)
  assert.equal(changes[0].after, 8)
})

test('panel edits describe text length and spacing without storing panel text', async () => {
  const { panelChanges } = await import('../../status-panel/index.js')
  const { compareFields } = await import('../audit-events.js')
  const config = text => ({ enabled: true, panels: { default: [{ text }] }, panelSpacers: {} })
  const changes = panelChanges(config('aaaa'), config('bbbb'), { compare: compareFields })
  assert.equal(changes.length, 1)
  assert.match(changes[0].label, /正文已修改/)
  assert.doesNotMatch(JSON.stringify(changes), /aaaa|bbbb/)
})

test('authorized player patch projects only confirmed paths and coalesces repeated slot edits', async t => {
  const f = await host(t)
  const document = stack => ({ stats: { maxMana: 20 }, inventory: [{ netID: 1, stack }], account: { uuid: 'hidden-id' } })
  const calls = []
  f.ctx.tshock.fetchFor = async (server, path) => {
    calls.push(server.id)
    return { status: 200, ok: true, data: { document: document(path.endsWith('detail') ? 3 : 7), applied: 2 } }
  }
  const body = { ops: [{ op: 'replace', path: '/inventory/0', value: { stack: 6 } }, { op: 'replace', path: '/inventory/0/stack', value: 7 }] }
  const url = '/api/base/players/Alice'
  await f.request(url, 'missing', 'PATCH', body, { 'x-server-id': 'a' })
  assert.equal(calls.length, 0)
  await f.request(url, 'root', 'PATCH', body, { 'x-server-id': 'a' })
  assert.deepEqual(calls, ['a', 'a'])
  const { data } = await f.request('/api/base/audit/logs?change=changed')
  assert.equal(data.total, 1)
  assert.deepEqual(data.rows[0].details.changes.map(c => [c.before, c.after]), [[3, 7]])
  assert.doesNotMatch(JSON.stringify(data), /hidden-id/)
})

test('old plugin change maps stay searchable without being mistaken for field receipts', async t => {
  const store = new OperationAudit(await directory(t))
  await store.append({ ts: new Date().toISOString(), event: 'plugin.config', state: 'confirmed',
    changes: { displayName: '旧版区块', password: 'should-not-leak' } })
  const data = await store.query({ change: 'missing', q: '旧版区块' })
  assert.equal(data.total, 1)
  assert.equal(data.rows[0].details.legacyChanges.displayName, '旧版区块')
  assert.equal(data.rows[0].details.changes, undefined)
  assert.doesNotMatch(JSON.stringify(data), /should-not-leak/)
  assert.equal((await store.query({ change: 'changed' })).total, 0)
})

test('plugin projections suppress hidden text and compare keyed rows, preserving zero and false', async () => {
  const { createAuditService } = await import('../audit-events.js')
  const service = createAuditService({}), req = { headers: { 'x-server-id': 'a' } }
  const hook = service.request(req, 'shopui.config.save')
  const old = { note: 'private-before', enabled: false, slots: [{ id: 2, price: 0 }, { id: 4, price: 5 }] }
  const next = { note: 'private-change', enabled: true, slots: [{ id: 4, price: 5 }, { id: 2, price: 3 }] }
  req.operationAudit.canRead = (key, id) => id === 'a' && key === 'shopui.config.read'
  await req.operationAudit.watch({
    read: () => old, permission: 'shopui.config.read', select: (row, add) => {
      add.fields(row, { enabled: '启用' })
      add('note', '备注', row.note, true)
      add.list(row.slots, 'slots', '槽位', 'id', { price: '价格' })
    }
  })
  hook.result(next, false)
  const result = hook.finish()
  assert.equal(result.changes.length, 3)
  assert.equal(result.changes[0].before, false)
  assert.equal(result.changes[2].before, 0)
  assert.equal(result.changes[2].field, 'slots.2.price')
  assert.doesNotMatch(JSON.stringify(result), /private-/)
})

test('a plugin without read access cannot fetch previous values or invent a successful change', async () => {
  const { createAuditService } = await import('../audit-events.js')
  let calls = 0
  for (const failed of [false, true]) {
    const req = { headers: { 'x-server-id': 'b' } }
    const hook = createAuditService({}).request(req, 'shopui.config.save')
    req.operationAudit.canRead = () => false
    await req.operationAudit.watch({ permission: 'shopui.config.read', read() { calls++; return {} },
      select: (row, add) => add('price', '价格', row.price) })
    hook.result({ price: 100 }, failed)
    const result = hook.finish()
    if (failed) assert.equal(result, undefined)
    else assert.equal(result.state, 'event')
  }
  assert.equal(calls, 0)
})

test('real anti-cheat saves link administrator, server and item changes, failed revision never claims a change', async t => {
  const { ctx, request } = await host(t)
  const { apply } = await import('../../anti-cheat/index.js')
  let live = { 启用:true, 自动扫描:true, 扫描间隔:4, 实时审查手持物品:true, 没收违禁物品:true, 限制列表:[] }
  ctx.provide('itemData', { load: async () => ({ dict: { 75:{chinese:'坠落之星'} } }) })
  ctx.tshock.fetchFor = async () => ({ ok:true, status:200, data:{status:200,config:live} })
  ctx.tshock.postFor = async (_, url) => {
    live = JSON.parse(new URL(url, 'http://localhost').searchParams.get('config'))
    return { ok:true, status:200, data:{status:200} }
  }
  await apply(ctx)
  const endpoint='/api/anticheat/item-config?plans=1', headers={'x-server-id':'a'}
  const current=await request(endpoint,'manager','GET',undefined,headers)
  assert.equal(current.status,200)
  const { revision,workspace }=current.data
  workspace.plans=[{name:'测试方案',cover:75,enabled:true,rules:[
    {target:75,stage:'史莱姆王',limit:500,action:'记录',duration:1440,command:''}
  ]}]
  const save=()=>request(endpoint,'manager','POST',{revision,workspace},headers)
  const result=await save()
  assert.equal(result.status,200,JSON.stringify(result.data).slice(0,180))
  assert.equal((await save()).status,409)
  const logs=await request('/api/base/audit/logs?actor=manager&serverId=a&change=changed&q='+encodeURIComponent('坠落之星'))
  assert.equal(logs.data.total,1)
  const row=logs.data.rows[0]
  assert.equal(row.details.state,'confirmed')
  assert.ok(row.details.changes.some(c=>c.label.includes('测试方案')&&c.after?.toString().includes('500')))
  assert.equal((await request('/api/base/audit/logs?actor=manager&serverId=a&change=failed')).data.total,1)
})


