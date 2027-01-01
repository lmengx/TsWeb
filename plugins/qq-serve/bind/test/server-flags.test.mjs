import { test } from 'node:test'
import assert from 'node:assert/strict'
import { defaultConfig, normalizeConfig, redactConfig, serverFlags, setByPath } from '../config.js'

test('凭据开关缺省关闭，逐服独立，可切换且不会连带开启踢重复', () => {
  const cfg = defaultConfig()
  assert.deepEqual(serverFlags(cfg, 's1'), { syncCredentials: false, kickDuplicate: false })
  setByPath(cfg, 'servers.s1.syncCredentials', true)
  assert.deepEqual(serverFlags(cfg, 's1'), { syncCredentials: true, kickDuplicate: false })
  assert.equal(serverFlags(cfg, 's2').syncCredentials, false)
  setByPath(cfg, 'servers.s1.kickDuplicate', true)
  setByPath(cfg, 'servers.s1.syncCredentials', false)
  assert.deepEqual(serverFlags(cfg, 's1'), { syncCredentials: false, kickDuplicate: true })
})

test('旧开关不转换为新开关；仅显式新值生效', () => {
  for (const a of [false, true]) for (const u of [false, true]) {
    const cfg = normalizeConfig({ servers: { s1: { syncAccounts: a, syncUuid: u, kickDuplicate: true } } })
    assert.deepEqual(cfg.servers.s1, { syncCredentials: false, kickDuplicate: true })
  }
  assert.equal(serverFlags({ servers: { s1: { syncAccounts: true, syncUuid: true, syncCredentials: false } } }, 's1').syncCredentials, false)
  assert.deepEqual(normalizeConfig({ servers: 'oops' }).servers, {})
})

test('旧字段和未知字段不可再写，布尔开关拒绝其他类型', () => {
  const cfg = defaultConfig()
  for (const key of ['syncAccounts', 'syncUuid', 'syncQQAccounts', 'bogus'])
    assert.throws(() => setByPath(cfg, `servers.s1.${key}`, true), e => e.status === 400)
  for (const value of ['true', 0, 1, null, undefined, {}, []])
    assert.throws(() => setByPath(cfg, 'servers.s1.syncCredentials', value), e => e.status === 400)
})

test('归一化及脱敏保留新开关；事件与重连推送固定启用', () => {
  const cfg = defaultConfig()
  setByPath(cfg, 'servers.s1.syncCredentials', true)
  assert.equal(normalizeConfig(cfg).servers.s1.syncCredentials, true)
  assert.equal(redactConfig(cfg).servers.s1.syncCredentials, true)
  const { snapshot } = normalizeConfig({ snapshot: { pushOnChange: false, pushOnServerConnect: false } })
  assert.equal(snapshot.pushOnChange, true)
  assert.equal(snapshot.pushOnServerConnect, true)
  assert.throws(() => setByPath(cfg, 'snapshot.pushOnChange', false), e => e.status === 400)
  assert.throws(() => setByPath(cfg, 'snapshot.pushOnServerConnect', false), e => e.status === 400)
})
