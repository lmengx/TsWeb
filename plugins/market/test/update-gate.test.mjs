import test from 'node:test'
import assert from 'node:assert/strict'
import { BUILTIN, NO_UNINSTALL, UPDATABLE_BUILTIN, canUpdate, canUninstall, uninstallRefusal } from '../../../src/plugin-gates.js'

test('base stays uninstall-protected but can be updated through the market', () => {
  const entry = { name: 'base', source: 'builtin' }
  assert.ok(BUILTIN.has('base'), 'base 仍应是自带插件（卸载保护不变）')
  assert.ok(UPDATABLE_BUILTIN.has('base'))
  assert.equal(canUpdate('base', entry), true, 'Base.dll 是游戏服核心件，必须能单独更新')
  assert.equal(canUninstall('base', entry), false)
  assert.match(uninstallRefusal('base', entry), /自带插件不可卸载/)
})

test('builtin plugins except web allow updates while retaining uninstall protection', () => {
  for (const name of ['accounts', 'servers', 'data-items', 'data-projectiles', 'future-builtin']) {
    assert.equal(canUpdate(name, { name, source: 'builtin' }), true)
    assert.equal(canUninstall(name, { name, source: 'builtin' }), false)
  }
})

test('web only supports frontend delivery and retains uninstall protection', () => {
  for (const source of ['builtin', 'market', 'local', undefined]) {
    assert.equal(canUpdate('web', { source }), false)
    assert.equal(canUninstall('web', { source }), false)
  }
  assert.equal(UPDATABLE_BUILTIN.has('web'), false)
})

test('the market itself keeps self-updating while staying uninstallable-blocked', () => {
  const entry = { name: 'market', source: 'local' }
  assert.equal(canUpdate('market', entry), true, '自举更新是市场唯一的升级通道')
  assert.equal(canUninstall('market', entry), false)
  assert.ok(NO_UNINSTALL.has('market'))
  assert.match(uninstallRefusal('market', entry), /插件管理入口/)
})

test('business plugins are unaffected by the builtin gates', () => {
  for (const source of ['market', 'local', 'upload', undefined]) {
    const entry = { name: 'history', source }
    assert.equal(canUpdate('history', entry), true)
    assert.equal(canUninstall('history', entry), true)
  }
})
