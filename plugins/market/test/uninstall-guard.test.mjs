/**
 * 反向依赖保护与启用门回归（宿主注册表）：
 * - 已被安装插件依赖的插件不能被卸载——否则依赖方的 cordis inject 永远等不到服务；
 * - 缺少依赖时直接启用要给出可执行错误，而不是停在 waiting；
 * - 依赖声明本身要有硬校验（非法名/自引用/重复）。
 *
 * 这里直接构造 PluginRegistryService，不跑真实插件加载。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, mkdir, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { PluginRegistryService, normalizeRequires } from '../../../src/registry.js'
import { MarketService } from '../index.js'

async function registry(entries) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tsweb-registry-guard-'))
  const pluginsDir = path.join(dir, 'plugins')
  const dataDir = path.join(dir, 'data')
  await mkdir(pluginsDir, { recursive: true })
  await mkdir(dataDir, { recursive: true })
  const ctx = new Context()
  const reg = new PluginRegistryService(ctx, {
    pluginsDir,
    dataDir,
    file: path.join(dataDir, 'plugins.json'),
  })
  reg.entries = entries.map((e) => ({ dlls: [], servers: {}, ...e }))
  return { reg, dir, pluginsDir, svc: new MarketService(ctx, { dataDir: path.join(dataDir, 'market') }) }
}

test('市场卸载被拒时保留分服意图、登记文件和发送队列，任务锁在注册表调用之前生效', async t => {
  const entry = name => ({
    name, source: 'market', enabled: true, version: '1.0.0', dlls: [{ glob: './plugin/*.dll' }],
    servers: { s1: 'loaded' }, sync: { s1: { manual: false, excluded: false, phase: 'synced' } },
  })
  const { reg, dir, pluginsDir, svc } = await registry([
    entry('world-preview'), entry('base'), { ...entry('history'), requires: ['world-preview'] },
  ])
  t.after(async () => { await reg.sync.stop(); await rm(dir, { recursive: true, force: true }) })
  for (const item of reg.entries) await mkdir(path.join(pluginsDir, item.name))
  reg.servers = { servers: [{ id: 's1' }], getRaw: () => ({ id: 's1' }) }
  reg.loader = { loaded: new Map(), scan: async () => [] }
  const sent = [], send = (...args) => sent.push(args)
  reg.push = { session: () => 'online', send, install: send, unload: send }
  await reg.persist()
  const before = structuredClone(reg.entries), disk = await readFile(reg.file, 'utf8')
  const uninstall = t.mock.method(reg, 'uninstall')
  const undeploy = t.mock.method(reg, 'undeploy')
  svc.taskQueue = { assertPluginMutable() { throw new Error('任务锁') } }
  await assert.rejects(svc.uninstall('history'), /任务锁/)
  assert.equal(uninstall.mock.callCount(), 0)
  svc.taskQueue = null
  await assert.rejects(svc.uninstall('world-preview'), err => err.status === 409 && /history/.test(err.message))
  await assert.rejects(svc.uninstall('base'), { status: 403 })
  await reg.sync.tail
  assert.equal(uninstall.mock.callCount(), 2)
  assert.equal(undeploy.mock.callCount(), 0)
  assert.deepEqual(reg.entries, before)
  assert.equal(await readFile(reg.file, 'utf8'), disk)
  assert.deepEqual(sent, [])
})

test('市场只提交一次卸载，在线服和离线重连服各撤下一次，确认前不声称已撤下', async t => {
  const name = 'world-preview'
  const { reg, dir, pluginsDir, svc } = await registry([
    { name, source: 'market', enabled: false, dlls: [{ glob: './plugin/*.dll' }], servers: { s1: 'loaded', s2: 'loaded' } },
    { name: 'plain', source: 'market', enabled: false },
  ])
  t.after(async () => { await reg.sync.stop(); await rm(dir, { recursive: true, force: true }) })
  for (const item of reg.entries) await mkdir(path.join(pluginsDir, item.name))
  reg.servers = { servers: [{ id: 's1' }, { id: 's2' }] }
  reg.loader = { loaded: new Map(), scan: async () => [] }
  const sessions = new Set(['s1']), unloaded = []
  reg.push = { session: id => sessions.has(id) ? id : null, send() {}, unload: id => unloaded.push(id) }
  const uninstall = t.mock.method(reg, 'uninstall')
  const undeploy = t.mock.method(reg, 'undeploy')
  assert.deepEqual(await svc.uninstall(name), { name, undeployed: [] })
  await reg.sync.tail
  assert.equal(uninstall.mock.callCount(), 1)
  assert.equal(undeploy.mock.callCount(), 0)
  for (const id of ['s1', 's2']) {
    assert.ok(reg.get(name).removing)
    assert.equal(reg.get(name).sync[id].excluded, true)
    sessions.add(id)
    await reg.sync.report({ serverId: id, sessionId: id, protocol: 2, plugins: [{ name, runningHash: 'old', installedHash: 'old' }] })
    await reg.sync.tail
    const task = reg.get(name).sync[id].task
    assert.equal(task.operation, 'unload')
    await reg.sync.ack({ serverId: id, sessionId: id, pluginName: name, taskId: task.id, operation: 'unload', ok: true })
  }
  assert.deepEqual(unloaded, ['s1', 's2'])
  assert.equal(reg.get(name), null)
  assert.deepEqual(await svc.uninstall('plain'), { name: 'plain', undeployed: [] })
  await assert.rejects(svc.uninstall('plain'), { status: 404 })
  assert.deepEqual(unloaded, ['s1', 's2'])
})

test('被已安装插件依赖时拒绝卸载，并点名依赖方', async () => {
  const { reg, dir, pluginsDir } = await registry([
    { name: 'world-preview', version: '1.0.0', source: 'market', enabled: false, requires: [] },
    { name: 'history', version: '2.6.0', source: 'market', enabled: true, requires: ['world-preview'] },
  ])
  await mkdir(path.join(pluginsDir, 'world-preview'), { recursive: true })
  await mkdir(path.join(pluginsDir, 'history'), { recursive: true })
  try {
    await assert.rejects(
      reg.uninstall('world-preview'),
      (err) => {
        assert.equal(err.status, 409)
        assert.match(err.message, /被以下已安装插件依赖/)
        assert.match(err.message, /history@2\.6\.0/)
        return true
      },
    )
    assert.ok(reg.get('world-preview'), '拒绝后登记必须保留')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('没有依赖方时可以正常卸载', async () => {
  const { reg, dir, pluginsDir } = await registry([
    { name: 'world-preview', version: '1.0.0', source: 'market', enabled: false, requires: [] },
  ])
  await mkdir(path.join(pluginsDir, 'world-preview'), { recursive: true })
  try {
    await reg.uninstall('world-preview')
    assert.equal(reg.get('world-preview'), null)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('依赖方自身被卸载后，依赖恢复可卸载', async () => {
  const { reg, dir, pluginsDir } = await registry([
    { name: 'world-preview', version: '1.0.0', source: 'market', enabled: false, requires: [] },
    { name: 'history', version: '2.6.0', source: 'market', enabled: false, requires: ['world-preview'] },
  ])
  await mkdir(path.join(pluginsDir, 'world-preview'), { recursive: true })
  await mkdir(path.join(pluginsDir, 'history'), { recursive: true })
  try {
    await assert.rejects(reg.uninstall('world-preview'), (err) => err.status === 409)
    await reg.uninstall('history')
    await reg.uninstall('world-preview')
    assert.equal(reg.get('world-preview'), null)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('带 DLL 的依赖方卸载后处于 removing 过渡态，不再挡住依赖的卸载', async () => {
  // 实测场景：house 有 House.dll，uninstall 会保留 removing 登记等各服务器确认撤下；
  // 若仍把这种过渡登记算作依赖方，"先卸 house 再卸 world-preview"会被自己的过渡态挡住。
  const { reg, dir, pluginsDir } = await registry([
    { name: 'world-preview', version: '1.0.0', source: 'market', enabled: false, requires: [] },
    { name: 'house', version: '1.3.0', source: 'market', enabled: false, removing: true, requires: ['world-preview'], dlls: ['./plugin/House.dll'] },
  ])
  await mkdir(path.join(pluginsDir, 'world-preview'), { recursive: true })
  await mkdir(path.join(pluginsDir, 'house'), { recursive: true })
  try {
    await reg.uninstall('world-preview')
    assert.equal(reg.get('world-preview'), null)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('缺少依赖时直接启用要报 409，而不是停在 waiting', async () => {
  const { reg, dir, pluginsDir } = await registry([
    { name: 'house', version: '1.3.0', source: 'market', enabled: false, requires: ['world-preview'] },
  ])
  // loader 不应被调用：依赖检查发生在加载之前
  reg.loader = { loaded: new Map(), enable: async () => { throw new Error('不应走到 loader.enable') } }
  await mkdir(path.join(pluginsDir, 'house'), { recursive: true })
  try {
    await assert.rejects(
      reg.enable('house'),
      (err) => {
        assert.equal(err.status, 409)
        assert.match(err.message, /缺少依赖：world-preview/)
        assert.match(err.message, /插件市场/)
        return true
      },
    )
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('依赖已安装（目录存在）时启用不受依赖检查阻止', async () => {
  const { reg, dir, pluginsDir } = await registry([
    { name: 'world-preview', version: '1.0.0', source: 'market', enabled: true, requires: [] },
    { name: 'house', version: '1.3.0', source: 'market', enabled: false, requires: ['world-preview'] },
  ])
  reg.loader = { loaded: new Map(), enable: async () => ({ state: 'ready' }) }
  await mkdir(path.join(pluginsDir, 'world-preview'), { recursive: true })
  await mkdir(path.join(pluginsDir, 'house'), { recursive: true })
  try {
    const entry = await reg.enable('house')
    assert.equal(entry.enabled, true)
    assert.equal(entry.status, 'enabled')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('tsweb.requires 硬校验：非法名/自引用报 422，重复静默去重', () => {
  assert.deepEqual(normalizeRequires('house', ['world-preview', 'world-preview']), ['world-preview'])
  assert.deepEqual(normalizeRequires('house', undefined), [])
  assert.throws(() => normalizeRequires('house', 'world-preview'), (err) => err.status === 422)
  assert.throws(() => normalizeRequires('house', ['../evil']), (err) => err.status === 422 && /非法插件名/.test(err.message))
  assert.throws(() => normalizeRequires('house', ['house']), /不能依赖自身/)
})
