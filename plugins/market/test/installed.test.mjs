/**
 * 「已安装」页签后端回归：`GET /api/market/installed` 与它背后的四个动作。
 *
 * 锁定四件事：
 *   1. 汇总接口一次给出：登记版本、市场版本、可更新、每台服的下发状态、门禁结论（可更新/可卸载）；
 *   2. `web` 的"已装版本"必须取**前端投放记录**，不能取登记版本（两者在登记里恒等）；
 *   3. 可更新置顶排序；
 *   4. 分服下发是"逐台"，一台失败不影响其它台；无 DLL 的插件直接拒绝。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { MarketService } from '../index.js'
import { PluginRegistryService } from '../../../src/registry.js'
import { releaseHash } from '../../../src/plugin-sync.js'

const index = () => ({
  schema: 2,
  updated: '2026-10-31T06:19:24.000Z',
  packages: [
    { name: 'history', version: '2.6.0', url: 'packages/history-2.6.0.tgz', releaseNotes: '修复历史记录查询', requires: [] },
    { name: 'anti-cheat', version: '2.1.10', url: 'packages/anti-cheat-2.1.10.tgz', requires: [] },
    { name: 'boss-limit', version: '1.0.3', url: 'packages/boss-limit-1.0.3.tgz', requires: [] },
    { name: 'web', version: '2.0.3', url: 'packages/web-2.0.3.tgz' },
    { name: 'market', version: '2.1.6', url: 'packages/market-2.1.6.tgz' },
  ],
})

/** 登记表条目：history 可更新、boss-limit 已禁用、web 前端版本落后、market 自身版本落后 */
const entries = () => ([
  { name: 'history', version: '2.5.0', packageHash: 'hash-history-2.5.0', enabled: true, requestedEnabled: true, backendState: 'ready', status: 'enabled',
    source: 'market', dlls: [{ glob: './plugin/*.dll' }], requires: [], servers: { s1: 'loaded', s2: 'pending' }, sync: {} },
  // anti-cheat：版本与索引一致，但登记哈希与索引 sha256 不同（同版本重发）→ 两个接口都必须说可更新
  { name: 'anti-cheat', version: '2.1.10', packageHash: 'sha-old', enabled: true, requestedEnabled: true, backendState: 'ready', status: 'enabled',
    source: 'market', dlls: [{ glob: './plugin/*.dll' }], requires: [], servers: { s1: 'loaded' }, sync: {} },
  { name: 'boss-limit', version: '1.0.3', packageHash: 'hash-boss-1.0.3', enabled: false, requestedEnabled: false, backendState: 'disabled', status: 'disabled',
    source: 'market', dlls: [{ glob: './plugin/*.dll' }], requires: [], servers: {}, sync: {} },
  { name: 'web', version: '2.0.1', packageHash: 'sha-web-old', enabled: true, requestedEnabled: true, backendState: 'ready', status: 'enabled',
    source: 'builtin', dlls: [], requires: [], servers: {}, sync: {} },
  { name: 'market', version: '2.1.5', packageHash: 'sha-market', enabled: true, requestedEnabled: true, backendState: 'ready', status: 'enabled',
    source: 'local', dlls: [], requires: [], sync: {}, servers: {} },
  { name: 'apm', version: '1.2.3', packageHash: 'hash-apm-1.2.3', enabled: true, requestedEnabled: true, backendState: 'ready', status: 'enabled',
    source: 'market', dlls: [], requires: [], servers: {}, sync: {} },
])

async function service({ deployFails = [] } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tsweb-market-installed-'))
  const ctx = new Context()
  const list = entries()
  const calls = { enable: [], disable: [], deploy: [], undeploy: [] }
  ctx.provide('plugins', {
    // market 的 list() 用 entries（拿 packageHash）与 dirExists（判依赖），installedOverview 用 list()
    entries: list,
    dirExists: async () => true,
    list: async () => list.map((e) => ({ ...e })),
    enable: async (name) => { calls.enable.push(name); return list.find((e) => e.name === name) },
    disable: async (name) => { calls.disable.push(name); return list.find((e) => e.name === name) },
    deploy: async (name, serverId) => {
      calls.deploy.push([name, serverId])
      if (deployFails.includes(serverId)) throw Object.assign(new Error(`服务器 ${serverId} 无下行通道（未连接），无法下发`), { status: 409 })
      return { name, serverId, state: 'loaded' }
    },
    undeploy: async (name, serverId) => { calls.undeploy.push([name, serverId]); return { name, serverId } },
  })
  ctx.provide('servers', {
    list: async () => ([
      { id: 's1', name: '主服', host: '127.0.0.1', port: 7878, connected: true, enabled: true },
      { id: 's2', name: '维度副服', host: '127.0.0.2', port: 7879, connected: true, enabled: true },
      { id: 's3', name: '测试服', host: '127.0.0.3', port: 7880, connected: false, enabled: true },
    ]),
  })
  const svc = new MarketService(ctx, { dataDir: path.join(dir, 'market') })
  svc.fetchIndex = async () => index()
  // 前端 bundle 已投放 2.0.1，落后于市场 2.0.3
  svc.config.hostUi = { version: '2.0.1', sha256: 'x', appliedAt: '2026-10-30T00:00:00.000Z' }
  return { svc, dir, calls }
}

/**
 * 幽灵徽标回归：「市场列表」与「已安装汇总」对同一个插件必须给出**相同**的 hasUpdate。
 *
 * 之前两处各写一套规则：list() 把"版本相同但 packageHash 与索引 sha256 不一致"也算更新，
 * 汇总只比版本。于是页签徽标显示 1、点进去变 0；宿主区说「1 项可更新」而三张卡都写着已是最新。
 */
test('list() 与 installedOverview() 的可更新判定必须一致（同版本换内容、web 投放记录）', async () => {
  const { svc, dir } = await service()
  // 让 anti-cheat 的登记哈希与索引 sha256 不一致（模拟"同版本重发"），web 走投放记录
  svc.fetchIndex = async () => ({ schema: 2, updated: '2026-10-31T06:19:24.000Z', packages: [
    { name: 'history', version: '2.6.0', url: 'p/history-2.6.0.tgz', sha256: 'h-history' },
    { name: 'anti-cheat', version: '2.1.10', url: 'p/anti-cheat.tgz', sha256: 'sha-new' },
    { name: 'web', version: '2.0.3', url: 'p/web-2.0.3.tgz', sha256: 'sha-web' },
    { name: 'market', version: '2.1.5', url: 'p/market.tgz', sha256: 'sha-market' },
  ] })
  try {
    const list = await svc.list(true)
    const overview = await svc.installedOverview()
    const byOverview = new Map(overview.items.map((i) => [i.name, i]))

    for (const item of list) {
      const other = byOverview.get(item.name)
      if (!other) continue
      assert.equal(other.hasUpdate, item.hasUpdate, `${item.name}: 两个接口的可更新判定必须一致`)
      assert.equal(other.marketVersion, item.version, `${item.name}: 市场版本要一致`)
    }

    // anti-cheat：版本相同但登记哈希 ≠ 索引 sha256 → 两个接口都要说"可更新"
    assert.equal(list.find((i) => i.name === 'anti-cheat').hasUpdate, true, '同版本换内容算更新')
    assert.equal(byOverview.get('anti-cheat').hasUpdate, true)

    // web：投放记录 2.0.1 < 市场 2.0.3 → 可更新
    assert.equal(byOverview.get('web').hasUpdate, true)

    // market：登记 2.1.5 = 市场 2.1.5 且哈希一致 → 都不算更新
    assert.equal(byOverview.get('market').hasUpdate, false, '版本与哈希都一致时不能报可更新')
    assert.equal(list.find((i) => i.name === 'market').hasUpdate, false)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

for (const changed of [false, true]) test('web 投放记录决定前端版本，同版本哈希变更=' + changed, async () => {
  const { svc, dir } = await service()
  // 登记表中 web 的 packageHash 与索引 sha256 故意不同，但投放记录已经是 2.0.3
  svc.config.hostUi = { version: '2.0.3', sha256: 'x', appliedAt: '2026-10-31T00:00:00.000Z' }
  svc.fetchIndex = async () => ({ schema: 2, updated: '2026-10-31T06:19:24.000Z', packages: [
    { name: 'web', version: '2.0.3', url: 'p/web.tgz', sha256: changed ? 'sha-different' : 'x' },
  ] })
  try {
    const list = await svc.list(true)
    assert.equal(list.find((i) => i.name === 'web').installedVersion, '2.0.3')
    assert.equal(list.find((i) => i.name === 'web').hasUpdate, changed)
    const overview = await svc.installedOverview()
    assert.equal(overview.items.find((i) => i.name === 'web').currentVersion, '2.0.3')
    assert.equal(overview.items.find((i) => i.name === 'web').hasUpdate, changed)
    assert.equal(overview.updatable, changed ? 1 : 0)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('等待各服确认撤下时，两份列表都不提供更新，安装和更新也不会先变更依赖', async t => {
  const { svc, dir } = await service()
  t.after(() => rm(dir, { recursive: true, force: true }))
  Object.assign(svc.ctx.plugins.entries.find(item => item.name === 'history'), {
    removing: true, enabled: false, requestedEnabled: false, backendState: 'disabled',
  })
  const catalog = (await svc.list()).find(item => item.name === 'history')
  const installed = (await svc.installedOverview()).items.find(item => item.name === 'history')
  for (const item of [catalog, installed]) {
    assert.equal(item.removing, true)
    assert.equal(item.hasUpdate, false)
  }
  const dependencies = t.mock.method(svc, 'resolveDependencies', () => assert.fail('不得先安装依赖'))
  const download = t.mock.method(svc, 'fetchPackage', () => assert.fail('不得下载'))
  await assert.rejects(svc.runInstall('history'), { status: 409 })
  await assert.rejects(svc.runUpdate('history'), { status: 409 })
  await assert.rejects(svc.ensureDependencies([{ name: 'history' }], 'consumer'), { status: 409 })
  assert.equal(dependencies.mock.callCount(), 0)
  assert.equal(download.mock.callCount(), 0)
})

test('较旧的投放记录不覆盖随后安装的 Web 包版本', async () => {
  const { svc, dir } = await service()
  try {
    Object.assign(svc.ctx.plugins.entries.find(e => e.name === 'web'), { version: '2.0.3', packageHash: 'new' })
    svc.fetchIndex = async () => ({ packages: [{ name: 'web', version: '2.0.3', sha256: 'new' }] })
    const item = (await svc.list()).find(e => e.name === 'web')
    assert.equal(item.installedVersion, '2.0.3')
    assert.equal(item.hasUpdate, false)
    const overview = (await svc.installedOverview()).items.find(e => e.name === 'web')
    assert.equal(overview.currentVersion, '2.0.3')
    assert.equal(overview.hasUpdate, false)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('汇总接口：一次给出登记/市场版本、可更新、分服状态与门禁结论', async () => {
  const { svc, dir } = await service()
  try {
    const view = await svc.installedOverview()
    const byName = new Map(view.items.map((i) => [i.name, i]))

    assert.equal(view.servers.length, 3)
    assert.deepEqual(view.servers.map((s) => s.name), ['主服', '维度副服', '测试服'])
    assert.equal(view.servers.find((s) => s.id === 's3').connected, false)

    const history = byName.get('history')
    assert.equal(history.currentVersion, '2.5.0')
    assert.equal(history.marketVersion, '2.6.0')
    assert.equal(history.releaseNotes, '修复历史记录查询')
    assert.equal(history.hasUpdate, true)
    assert.equal(history.canUpdate, true)
    assert.deepEqual(history.servers, { s1: 'loaded', s2: 'pending' }, '每台服的下发状态要原样带出')
    assert.equal(history.hasDll, true)

    const anti = byName.get('anti-cheat')
    assert.equal(anti.hasUpdate, false, '版本相同不算可更新')
    assert.equal(anti.canUpdate, false)

    const boss = byName.get('boss-limit')
    assert.equal(boss.enabled, false)
    assert.equal(boss.canUninstall, true, 'market 装的可卸载')

    // web：已装版本取投放记录（2.0.1），所以对市场 2.0.3 是可更新
    const web = byName.get('web')
    assert.equal(web.currentVersion, '2.0.1', 'Web 显示有效前端版本')
    assert.equal(web.hasUpdate, true)
    assert.equal(web.hostUi, true)
    assert.equal(web.canUninstall, false, '内置插件不可卸载')
    assert.equal(web.canUpdate, true, 'web 可更新（走前端投放通道）')

    // market 自身：登记版本落后市场 → 可更新，但不可卸载
    const market = byName.get('market')
    assert.equal(market.self, true)
    assert.equal(market.hasUpdate, true)
    assert.equal(market.canUninstall, false)

    assert.equal(view.updatable, view.items.filter((i) => i.hasUpdate).length)
    assert.ok(view.updatable >= 3)
    assert.equal(view.indexUpdated, '2026-10-31T06:19:24.000Z')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('可更新置顶：前几条必须都是可更新的，其余按"启用优先 + 名称"排', async () => {
  const { svc, dir } = await service()
  try {
    const view = await svc.installedOverview()
    const flags = view.items.map((i) => i.hasUpdate)
    const firstFalse = flags.indexOf(false)
    assert.ok(firstFalse > 0, '至少要有一条可更新被置顶')
    assert.equal(flags.slice(firstFalse).some(Boolean), false, '可更新必须全部排在前面')
    const rest = view.items.slice(firstFalse)
    const sorted = [...rest].sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    assert.deepEqual(rest.map((i) => i.name), sorted.map((i) => i.name), '其余按启用状态与名称排')
    assert.equal(rest.at(-1).enabled, false, '被禁用的排在最后')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('启用 / 禁用走注册表动作', async () => {
  const { svc, dir, calls } = await service()
  try {
    await svc.setEnabled('boss-limit', true)
    await svc.setEnabled('history', false)
    assert.deepEqual(calls.enable, ['boss-limit'])
    assert.deepEqual(calls.disable, ['history'])
    await assert.rejects(svc.setEnabled('not-installed', true), /未安装/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

/**
 * 面板自身依赖的插件不能从界面停用：registry 对"禁用"没有门禁，
 * 一旦停掉 market/web/accounts/servers，当前这个页面连回话的通道都没了。
 */
test('拒绝停用面板自身依赖的插件（market / web / accounts / servers）', async () => {
  const { svc, dir, calls } = await service()
  try {
    for (const name of ['market', 'web']) {
      await assert.rejects(svc.setEnabled(name, false), /面板运行所依赖/, `${name} 不允许停用`)
    }
    assert.deepEqual(calls.disable, [], '拒绝时不得真的调用禁用')
    // 启用不受限（这些插件本来就在跑，走的是幂等分支）
    await svc.setEnabled('web', true)
    assert.deepEqual(calls.enable, ['web'])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('ctx.servers 不可用时汇总接口仍能工作（服务器列降级为空）', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tsweb-market-noservers-'))
  const ctx = new Context()
  const list = entries()
  ctx.provide('plugins', { list: async () => list.map((e) => ({ ...e })), enable: async () => null, disable: async () => null, deploy: async () => null, undeploy: async () => null })
  // 故意不 provide 'servers'
  const svc = new MarketService(ctx, { dataDir: path.join(dir, 'market') })
  svc.fetchIndex = async () => index()
  try {
    const view = await svc.installedOverview()
    assert.equal(view.servers.length, 0, '没有 servers 服务时降级为空，不能 500')
    assert.ok(view.items.length > 0, '插件列表仍然要出来')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('分服下发逐台进行：一台失败不吞掉其它台，且按台回报', async () => {
  const { svc, dir, calls } = await service({ deployFails: ['s2'] })
  try {
    const result = await svc.deployToServers('history', ['s1', 's2', 's3', 's1'])
    assert.deepEqual(calls.deploy, [['history', 's1'], ['history', 's2'], ['history', 's3']], '重复的 serverId 只下一次')
    assert.deepEqual(result.deployed, ['s1', 's3'])
    assert.equal(result.failed.length, 1)
    assert.equal(result.failed[0].serverId, 's2')
    assert.match(result.failed[0].error, /未连接/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('无 DLL 的插件拒绝下发；空目标拒绝下发', async () => {
  const { svc, dir } = await service()
  try {
    await assert.rejects(svc.deployToServers('apm', ['s1']), /没有游戏服半/)
    await assert.rejects(svc.deployToServers('history', []), /至少一台/)
    await assert.rejects(svc.deployToServers('history', null), /至少一台/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('撤下需要 serverId', async () => {
  const { svc, dir, calls } = await service()
  try {
    await assert.rejects(svc.undeployFromServer('history', ''), /缺少 serverId/)
    await svc.undeployFromServer('history', 's2')
    assert.deepEqual(calls.undeploy, [['history', 's2']])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('市场分服启停通过真实注册表持久化，离线重连撤下、回执确认及重新启用互不影响其它服', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tsweb-market-scope-'))
  const hosts = []
  t.after(async () => {
    for (const registry of hosts) { await registry.sync.stop(); await registry._persistTail }
    await rm(dir, { recursive: true, force: true })
  })
  const pluginsDir = path.join(dir, 'plugins'), dataDir = path.join(dir, 'data')
  await mkdir(path.join(pluginsDir, 'business', 'plugin'), { recursive: true })
  await writeFile(path.join(pluginsDir, 'business', 'package.json'), JSON.stringify({
    name: 'business', version: '1.0.0', tsweb: { dll: ['./plugin/*.dll'] },
  }))
  await writeFile(path.join(pluginsDir, 'business', 'plugin', 'Business.dll'), 'isolated transport fixture')
  const servers = [{ id: 's1', name: '主服', enabled: true }, { id: 's2', name: '副服', enabled: true }]
  const sessions = new Map([['s1', 'one'], ['s2', 'two']])
  const calls = []
  function host() {
    const ctx = new Context()
    ctx.provide('paths', { pluginsDir, dataDir })
    ctx.provide('servers', {
      servers, getRaw: id => servers.find(s => s.id === id),
      list: async () => servers.map(s => ({ ...s, connected: sessions.has(s.id) })),
    })
    const registry = new PluginRegistryService(ctx)
    registry.loader = { loaded: new Map([['business', { state: 'ready' }]]), scan: async () => [] }
    registry.servers = ctx.servers
    registry.push = {
      session: id => sessions.get(id) || null,
      send: (id, event) => calls.push({ id, event }),
      install: (id, payload) => calls.push({ id, event: 'install', payload }),
      unload: (id, name, payload) => calls.push({ id, event: 'unload', name, payload }),
    }
    const svc = new MarketService(ctx, { dataDir: path.join(dataDir, 'market') })
    svc.fetchIndex = async () => ({ packages: [] })
    hosts.push(registry)
    return { registry, svc }
  }
  let { registry, svc } = host()
  registry.entries = [{ name: 'business', version: '1.0.0', enabled: true, source: 'market', dlls: [{ glob: './plugin/*.dll' }] }]
  const hash = releaseHash(await registry._collectDlls(registry.get('business')))
  const report = async (id, plugins) => {
    await registry.sync.report({ serverId: id, sessionId: sessions.get(id), protocol: 2, plugins })
    await new Promise(resolve => setImmediate(resolve))
    await registry.sync.tail
  }
  const runtime = [{ name: 'business', runningHash: hash, installedHash: hash }]
  await report('s1', runtime); await report('s2', runtime)
  sessions.delete('s1')
  const disabled = await svc.undeployFromServer('business', 's1')
  assert.equal(disabled.enabled, false)
  assert.equal(disabled.state, 'waiting', '离线时只保存禁用意图，不能返回已卸载')
  assert.equal(calls.some(c => c.event === 'unload'), false)
  let saved = JSON.parse(await readFile(registry.file, 'utf8')).plugins[0]
  assert.equal(saved.sync.s1.excluded, true)
  assert.equal(saved.enabled, true, '分服禁用不修改宿主后端开关')
  assert.equal(saved.sync.s2.phase, 'synced')
  await registry.sync.stop()

  ;({ registry, svc } = host())
  await registry.load()
  sessions.set('s1', 'reconnected')
  await report('s1', runtime)
  const entry = registry.get('business')
  assert.equal(entry.sync.s1.task.operation, 'unload')
  assert.equal(entry.sync.s1.phase, 'applying')
  assert.equal(calls.filter(c => c.event === 'unload').length, 1)
  assert.equal(calls.find(c => c.event === 'unload').id, 's1')
  assert.equal((await svc.installedOverview()).items[0].sync.s1.excluded, true)
  const ack = async (id, hashes) => {
    const task = entry.sync[id].task
    await registry.sync.ack({ serverId: id, sessionId: sessions.get(id), pluginName: 'business',
      taskId: task.id, operation: task.operation, ok: true, ...hashes })
  }
  await ack('s1', { runningHash: null, installedHash: null })
  assert.equal(entry.sync.s1.phase, 'unloaded')
  // 新版本的 DLL 也不能把明确禁用的服务器重新装回去。
  await writeFile(path.join(pluginsDir, 'business', 'plugin', 'Business.dll'), 'updated fixture bytes')
  await registry.sync.tick()
  assert.equal(calls.filter(c => c.id === 's1' && c.event === 'install').length, 0)
  const enabled = await svc.deployToServers('business', ['s1'])
  assert.deepEqual(enabled.failed, [])
  assert.deepEqual(enabled.deployed, ['s1'])
  assert.equal(entry.sync.s1.excluded, false)
  assert.equal(entry.sync.s1.task.operation, 'install')
  const newHash = entry.sync.s1.task.hash
  assert.notEqual(newHash, hash)
  await ack('s1', { runningHash: newHash, installedHash: newHash })
  assert.equal(entry.sync.s1.phase, 'synced')
  assert.equal(calls.some(c => c.id === 's2' && c.event === 'unload'), false)
  saved = JSON.parse(await readFile(registry.file, 'utf8')).plugins[0]
  assert.equal(saved.sync.s1.excluded, false)
  await assert.rejects(svc.undeployFromServer('business', 'unknown'), /服务器不存在/)
})
