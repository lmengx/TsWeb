/**
 * 依赖机制回归（市场侧）：
 *   - 缺依赖时 install/update 必须先报 409（前端据此弹窗），且**不开始下载目标包**；
 *   - 管理员确认后带 installDeps=true 重试：依赖先装、目标后装，顺序固定；
 *   - 已装但被禁用的依赖要自动启用；
 *   - list() 要给前端带 requires / missingDeps。
 *
 * 这里不下载真实 tgz：覆盖 fetchIndex / fetchPackage，聚焦"依赖解析与顺序"这一层。
 * 真实包的下载与哈希校验由 update-gate / market-ui / 端到端验证覆盖。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { MarketService } from '../index.js'

const tmp = () => mkdtemp(path.join(os.tmpdir(), 'tsweb-market-deps-'))

function index() {
  return {
    schema: 2,
    packages: [
      { name: 'world-preview', version: '1.0.0', size: 9_500_000, url: 'packages/world-preview-1.0.0.tgz', requires: [] },
      { name: 'history', version: '2.6.0', size: 700_000, url: 'packages/history-2.6.0.tgz', requires: ['world-preview'], releaseNotes: '新增地图筛选\n修复记录时间显示' },
      { name: 'house', version: '1.3.0', size: 120_000, url: 'packages/house-1.3.0.tgz', requires: ['world-preview'], dll: ['./plugin/House.dll'] },
    ],
  }
}

async function service({ installed = [], entries = [] } = {}) {
  const dir = await tmp()
  const ctx = new Context()
  const names = new Set(installed)
  const calls = { installed: [], enabled: [], updated: [] }
  const pluginEntries = entries.map(e => ({ ...e }))
  ctx.provide('plugins', {
    entries: pluginEntries,
    dirExists: async (name) => names.has(name),
    installFromTgz: async (buf) => {
      const name = buf.toString('utf8')
      calls.installed.push(name)
      names.add(name)
      pluginEntries.push({ name, version: '1.0.0', enabled: true })
      return { name, version: '1.0.0', status: 'enabled' }
    },
    updateFromTgz: async (name) => {
      calls.updated.push(name)
      return { name, from: '1.0.0', to: '1.1.0' }
    },
    enable: async (name) => {
      calls.enabled.push(name)
      const entry = pluginEntries.find(e => e.name === name)
      if (entry) entry.enabled = true
      return entry
    },
  })
  const svc = new MarketService(ctx, { dataDir: dir })
  svc.fetchIndex = async () => index()
  svc.fetchPackage = async (entry) => ({ buf: Buffer.from(entry.name, 'utf8'), from: 'test', size: entry.size || 0 })
  return { svc, calls, dir, entries: pluginEntries }
}

test('依赖已请求启用、自动启用或新安装后尚未就绪时不下载目标包，也不把依赖记为成功', async () => {
  for (const mode of ['existing', 'enable', 'install']) {
    const dep = { name: 'world-preview', version: '1.0.0', enabled: mode === 'existing', status: 'waiting' }
    const { svc, dir, calls } = await service(mode === 'install' ? {} : { installed: [dep.name], entries: [dep] })
    const downloads = []
    svc.fetchPackage = async entry => { downloads.push(entry.name); return { buf: Buffer.from(entry.name), from: 'test' } }
    if (mode === 'install') svc.ctx.plugins.installFromTgz = async () =>
      ({ ...dep, enabled: true, status: 'failed', error: '初始化异常' })
    try {
      await assert.rejects(svc.install('history', { installDeps: true }), err => err.status === 409 &&
        /world-preview/.test(err.message) && err.message.includes(mode === 'install' ? '初始化异常' : 'waiting'))
      assert.deepEqual(downloads, mode === 'install' ? [dep.name] : [])
      assert.deepEqual(calls.enabled, mode === 'enable' ? [dep.name] : [])
    } finally { await rm(dir, { recursive: true, force: true }) }
  }
})

test('缺依赖时安装被拒（409 + 依赖清单），且没有下载任何包', async () => {
  const { svc, calls, dir } = await service()
  try {
    await assert.rejects(
      svc.install('history'),
      (err) => {
        assert.equal(err.code, 'missing-deps')
        assert.equal(err.status, 409)
        assert.deepEqual(err.deps.map(d => d.name), ['world-preview'])
        assert.match(err.message, /需要先下载/)
        return true
      },
    )
    assert.deepEqual(calls.installed, [], '确认前不得安装依赖或目标')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('确认后按"依赖在前、目标在后"安装', async () => {
  const { svc, calls, dir } = await service()
  try {
    const result = await svc.install('history', { installDeps: true })
    assert.deepEqual(calls.installed, ['world-preview', 'history'])
    assert.deepEqual(result.dependencies, [{ name: 'world-preview', version: '1.0.0', action: 'installed' }])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('无依赖的插件照旧一键安装', async () => {
  const { svc, calls, dir } = await service()
  try {
    await svc.install('world-preview')
    assert.deepEqual(calls.installed, ['world-preview'])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('更新时新版本新增依赖同样先确认再补装', async () => {
  const { svc, calls, dir } = await service({
    installed: ['world-preview', 'house'],
    entries: [{ name: 'world-preview', version: '1.0.0', enabled: true }, { name: 'house', version: '1.2.2', enabled: true }],
  })
  try {
    // world-preview 已装：更新 house 不应再要求依赖
    await svc.update('house', {})
    assert.deepEqual(calls.updated, ['house'])
  } finally { await rm(dir, { recursive: true, force: true }) }

  const g = await service({
    installed: ['history'],
    entries: [{ name: 'history', version: '2.5.0', enabled: true }],
  })
  try {
    await assert.rejects(g.svc.update('history', {}), (err) => err.code === 'missing-deps')
    assert.deepEqual(g.calls.updated, [])
    await g.svc.update('history', { installDeps: true })
    assert.deepEqual(g.calls.installed, ['world-preview'])
    assert.deepEqual(g.calls.updated, ['history'])
  } finally { await rm(g.dir, { recursive: true, force: true }) }
})

test('依赖已装但被禁用时自动启用，而不是重装', async () => {
  const { svc, calls, dir } = await service({
    installed: ['world-preview', 'history'],
    entries: [
      { name: 'world-preview', version: '1.0.0', enabled: false },
      { name: 'history', version: '2.5.0', enabled: true },
    ],
  })
  try {
    const result = await svc.update('history', { installDeps: true })
    assert.deepEqual(calls.installed, [], '已装依赖不能重装')
    assert.deepEqual(calls.enabled, ['world-preview'])
    assert.deepEqual(result.dependencies, [{ name: 'world-preview', version: '1.0.0', action: 'enabled' }])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('list() 提供 requires 与 missingDeps 供前端弹窗', async () => {
  const { svc, dir } = await service({
    installed: ['world-preview'],
    entries: [{ name: 'world-preview', version: '1.0.0', enabled: true }],
  })
  try {
    const rows = await svc.list()
    const house = rows.find(r => r.name === 'house')
    assert.deepEqual(house.requires, ['world-preview'])
    assert.deepEqual(house.missingDeps, [])
    const history = rows.find(r => r.name === 'history')
    assert.deepEqual(history.missingDeps, [])
    assert.equal(history.releaseNotes, '新增地图筛选\n修复记录时间显示')
  } finally { await rm(dir, { recursive: true, force: true }) }

  const g = await service()
  try {
    const rows = await g.svc.list()
    const history = rows.find(r => r.name === 'history')
    assert.deepEqual(history.missingDeps, [{ name: 'world-preview', version: '1.0.0', size: 9_500_000 }])
  } finally { await rm(g.dir, { recursive: true, force: true }) }
})

test('市场索引缺依赖条目时明确报错，不静默跳过', async () => {
  const { svc, dir } = await service()
  svc.fetchIndex = async () => ({ packages: [{ name: 'history', version: '2.6.0', requires: ['missing-plugin'] }] })
  try {
    await assert.rejects(svc.install('history', { installDeps: true }), /市场索引缺少依赖条目/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})
