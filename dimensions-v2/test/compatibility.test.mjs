import test from 'node:test'
import assert from 'node:assert/strict'
import access from '../panel/access.js'
import previous from '../../plugins/dimensions/access.js'
import { Workflows } from '../../plugins/automation/workflows.js'
import { defaults, validateConfig } from '../../plugins/dimensions/config.js'
import { applyPolicy, readPolicy } from '../policy.mjs'

test('旧面板的方法和路径均有对应动作，未重复注册', () => {
  const routes = access.actions.map((a) => a.method + ' ' + a.path)
  assert.equal(new Set(routes).size, routes.length)
  for (const row of previous.actions) assert.ok(routes.includes(row.method + ' ' + row.path), row.path)
  assert.equal(access.modules[0].grantable, true)
  assert.notEqual(access.modules[0].superadminOnly, true)
})
test('自动化只在维度服务已启用时提供共享角色动作', async () => {
  const ctx = {
    emit: (_, add) => {
      add({ id: 'dimensions.characters' })
      add({ id: 'dimensions.other' })
    },
    plugins: { list: async () => [{ name: 'dimensions-v2', enabled: true, version: '2.0.2' }] },
  }
  assert.deepEqual(await Workflows.prototype.catalog.call({ ctx }), [
    { id: 'dimensions.characters', providerVersion: '2.0.2' },
  ])
  ctx.plugins.list = async () => [{ name: 'dimensions-v2', enabled: false }]
  assert.deepEqual(await Workflows.prototype.catalog.call({ ctx }), [])
})
test('高级设置保留本服角色及桥接绑定，快速分流不改变地图与登录策略', () => {
  const raw = defaults()
  raw.enabled = raw.identity.enabled = true
  raw.fallbackId = 'a'
  raw.targets = [
    {
      id: 'a',
      name: '开荒',
      command: 'kh',
      host: '127.0.0.1',
      port: 7778,
      entry: true,
      hidden: false,
      enabled: true,
      serverId: 'one',
      allowDirect: true,
      backupUsers: true,
    },
  ]
  const base = validateConfig(raw)
  Object.assign(base.targets[0], { sscMode: 'local', bridgeKey: 'fixture' })
  const settings = validateConfig(raw)
  settings.captchaEnabled = true
  settings.targets[0].command = 'play'
  const policy = { ...readPolicy(base), advanced: { settings }, chatRate: 5 }
  const updated = applyPolicy(base, policy)
  assert.equal(updated.targets[0].sscMode, 'local')
  assert.equal(updated.targets[0].bridgeKey, 'fixture')
  assert.equal(updated.targets[0].command, 'play')
  assert.equal(updated.identity.chatRate, 5)
  assert.equal(updated.captchaEnabled, true)
  assert.equal(base.captchaEnabled, false)
  settings.targets[0].port++
  const changed = applyPolicy(base, policy)
  assert.equal(changed.targets[0].port, 7779)
  assert.equal(changed.targets[0].bridgeKey, 'fixture')
  assert.equal(base.targets[0].port, 7778)
  settings.targets[0].serverId = 'other'
  assert.throws(() => applyPolicy(base, policy), /配对/)
})

test('多默认服按保存顺序足人分流，保留 serverId 和绑定', () => {
  const config = defaults()
  config.identity.enabled = config.enabled = true
  config.fallbackId = 'a'
  config.targets = ['a', 'b'].map((id, i) => ({
    id,
    serverId: 'server-' + i,
    name: id,
    command: id,
    enabled: true,
    hidden: false,
    entry: true,
    distributionValue: 10,
    port: 7800 + i,
    host: '127.0.0.1',
  }))
  const base = validateConfig(config)
  const settings = structuredClone(base)
  settings.targets.reverse()
  const desired = { ...readPolicy(settings), advanced: { settings } }
  const updated = applyPolicy(base, desired)
  assert.deepEqual(
    updated.targets.map((t) => t.serverId),
    ['server-1', 'server-0'],
  )
  assert.deepEqual(
    base.targets.map((t) => t.id),
    ['a', 'b'],
  )
  assert.deepEqual(applyPolicy(base, { ...readPolicy(updated), advanced: { settings } }), updated)
})
