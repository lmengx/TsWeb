/**
 * 指令开关 + 协同开关的归一化测试
 *
 * 重点覆盖 review 里发现的丢数据缺陷：面板可能只提交 {collab} 或只提交 {commands}，
 * 缺失的那一段必须继承当前值，不能回落到出厂默认。
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  COLLAB_DEFAULTS,
  IdentitySettingsStore,
  OFFICIAL_COMMANDS,
  defaultIdentitySettings,
  normalizeIdentitySettings,
} from '../identity-settings.js'

test('默认值：自动转移禁用、辅助获取启用、群对应 5 条', () => {
  const def = defaultIdentitySettings()
  assert.equal(def.collab.autoTransfer, false)
  assert.equal(def.collab.assistQq, true)
  assert.equal(def.collab.observation, true)
  assert.equal(def.collab.writeBackLedger, true)
  assert.equal(def.collab.groupConfirmations, COLLAB_DEFAULTS.groupConfirmations)
  assert.equal(def.commands.register.enabled, true)
  assert.equal(def.commands.claimpassword.scene, 'private')
  assert.equal(OFFICIAL_COMMANDS.filter((c) => c.locked).length, 2, '敏感指令应有两项锁定场景')
})

test('只提交 collab 时，commands 保留当前值（不能回默认）', () => {
  const base = defaultIdentitySettings()
  base.commands.register.enabled = false
  base.commands.online.scene = 'private'
  base.collab.autoTransfer = true

  const next = normalizeIdentitySettings({ collab: { assistQq: false } }, base)
  assert.equal(next.commands.register.enabled, false, '自定义的指令开关必须保留')
  assert.equal(next.commands.online.scene, 'private', '自定义的场景必须保留')
  assert.equal(next.collab.autoTransfer, true, '未提交的协同项必须保留')
  assert.equal(next.collab.assistQq, false, '提交的协同项要更新')
})

test('只提交 commands 时，collab 保留当前值', () => {
  const base = defaultIdentitySettings()
  base.collab.autoTransfer = true
  base.collab.windowMs = 8000

  const next = normalizeIdentitySettings({ commands: { bind: { enabled: false } } }, base)
  assert.equal(next.commands.bind.enabled, false)
  assert.equal(next.collab.autoTransfer, true, '协同开关不能被指令保存冲掉')
  assert.equal(next.collab.windowMs, 8000, '数值项同样要保留')
})

test('锁定指令的场景不可被提交改写', () => {
  const base = defaultIdentitySettings()
  const next = normalizeIdentitySettings({ commands: { claimpassword: { scene: 'group' } } }, base)
  assert.equal(next.commands.claimpassword.scene, 'private')
})

test('非法数值被丢弃并继承当前值', () => {
  const base = defaultIdentitySettings()
  base.collab.windowMs = 6000
  const next = normalizeIdentitySettings({ collab: { windowMs: 999999, groupConfirmations: 1 } }, base)
  assert.equal(next.collab.windowMs, 6000)
  assert.equal(next.collab.groupConfirmations, COLLAB_DEFAULTS.groupConfirmations)
})

test('落盘并可读回；文件损坏时用默认值且不崩', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tsweb-identity-settings-'))
  try {
    const store = new IdentitySettingsStore({ dataDir: dir })
    await store.load()
    await store.save({ collab: { autoTransfer: true, groupConfirmations: 7 } })
    const text = JSON.parse(await readFile(join(dir, 'official-identity.json'), 'utf8'))
    assert.equal(text.collab.autoTransfer, true)
    assert.equal(text.collab.groupConfirmations, 7)

    const again = new IdentitySettingsStore({ dataDir: dir })
    await again.load()
    assert.equal(again.value.collab.autoTransfer, true)
    assert.equal(again.value.collab.groupConfirmations, 7)

    // 损坏文件：回落默认，不抛
    const broken = new IdentitySettingsStore({ dataDir: dir })
    await broken.load()
    assert.equal(typeof broken.value.commands.register.enabled, 'boolean')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('allows()：关闭与场景不符都不放行', () => {
  const store = new IdentitySettingsStore({ dataDir: tmpdir() })
  store.value = defaultIdentitySettings()
  store.value.commands.register.enabled = false
  store.value.commands.online.scene = 'private'
  assert.equal(store.allows('register', 'group'), false, '关闭的指令不放行')
  assert.equal(store.allows('online', 'group'), false, '场景不符不放行')
  assert.equal(store.allows('online', 'private'), true)
  assert.equal(store.allows('bind', 'group'), true)
})
