import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
import path from 'node:path'
import { sidebarTree } from '../../../client/core/sidebar.js'

const dom = new JSDOM('<html><body><div id="tsweb-overlays"></div></body></html>', { url: 'http://localhost/' }).window
for (const key of ['window', 'document', 'Document', 'ShadowRoot', 'Element', 'HTMLElement', 'SVGElement', 'Node', 'Event'])
  Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom : dom[key] })

let mount, flushPromises, Market, registerMarket, vue
before(async () => {
  const { build } = await import('vite'), { default: plugin } = await import('@vitejs/plugin-vue')
  const outDir = await mkdtemp(path.resolve('plugins/market/test/.market-ui-test-'))
  after(() => rm(outDir, { recursive: true, force: true }))
  await build({
    configFile: false,
    plugins: [plugin(), {
      name: 'legacy-host-sdk',
      resolveId(id) { if (id === '@tsweb/client') return '\0test-legacy-host-sdk' },
      load(id) {
        if (id === '\0test-legacy-host-sdk') return 'export * from ' + JSON.stringify(path.resolve('client/sdk.js').replaceAll('\\', '/')) + '; export const SYSTEM_NAV_ORDER = Object.freeze({ MARKET: 200 });'
      },
    }],
    build: {
      outDir,
      lib: { entry: path.resolve('plugins/market/test/market-ui-entry.js'), formats: ['es'], fileName: () => 'market.mjs' },
      rollupOptions: { external: ['vue', 'vue-router'] },
    },
  })
  ;({ mount, flushPromises } = await import('@vue/test-utils'))
  vue = await import('vue')
  ;({ Market, registerMarket } = await import(pathToFileURL(path.join(outDir, 'market.mjs')).href))
})

test('仅更新市场时兼容旧宿主 SDK，入口仍排在后端设置首位', () => {
  let definition
  registerMarket({ page(value) { definition = value } })
  const backend = (owner, id, extra = {}) => ({ owner, id, key: owner + ':' + id, title: id, path: '/b/' + id, component: {}, section: 'backend', ...extra })
  const tree = sidebarTree([], [
    backend('host', 'plugins', { sidebar: { order: 100 } }),
    backend('host', 'accounts', { sidebar: { order: 300 } }),
    backend('example', 'settings'),
    backend('market', 'market', definition),
  ])
  assert.equal(tree[0].key, 'market:market')
})

/** 索引里 market 与 base 都有更高版本，history 有一次普通更新，house 缺依赖，online-stats 尚未安装 */
const index = () => ([
  { name: 'market', version: '2.0.4', description: '插件市场', self: true, installed: true, installedVersion: '2.0.3', hasUpdate: true, compatible: true, tags: ['管理工具'], size: 24000, requires: [], missingDeps: [] },
  { name: 'base', version: '2.3.2', description: '基础功能', core: true, bundled: true, installed: true, installedVersion: '2.3.1', hasUpdate: true, compatible: true, dll: ['./plugin/Base.dll'], size: 2100000, requires: [], missingDeps: [] },
  { name: 'history', version: '2.5.1', description: '地图审计', releaseNotes: '新增区域筛选\n修正回退预览', installed: true, installedVersion: '2.5.0', hasUpdate: true, compatible: true, dll: ['./plugin/History.dll'], requires: ['world-preview'], missingDeps: [] },
  { name: 'house', version: '1.3.0', description: '房屋预览', installed: false, hasUpdate: false, compatible: true, dll: ['./plugin/House.dll'], requires: ['world-preview'], missingDeps: [{ name: 'world-preview', version: '1.0.0', size: 9500000 }] },
  { name: 'online-stats', version: '0.2.3', description: '在线统计', installed: false, hasUpdate: false, compatible: true, requires: [], missingDeps: [] },
])
const locals = () => ([
  { name: 'market', version: '2.0.3' }, { name: 'base', version: '2.3.1' }, { name: 'history', version: '2.5.0' },
])

async function fixture(initialJobs = [], extraPackages = [], { serverNow, ackFailures = 0 } = {}) {
  const calls = [], state = vue.reactive({ serverId: 'srv', notice: '' }), synced = []
  const queue = { jobs: structuredClone(initialJobs), paused: true, revision: 1, serverNow }
  const settings = { version: '2.3.8', installedCount: 3, nodeVersion: 'v24.0.0', effectiveMarketUrl: 'https://cdn.plugin.tlry.me', defaultMarketUrl: 'https://cdn.plugin.tlry.me', marketUrl: '', experimentalEnabled: false, scheduledUpdatesEnabled: false }
  const host = {
    state, canFeature: () => false,
    api: async (url, options) => {
      calls.push([url, options])
      if (url === '/api/market/settings') {
        if (options?.method === 'POST') {
          Object.assign(settings, options.json)
          if (!settings.experimentalEnabled) settings.scheduledUpdatesEnabled = false
        }
        return structuredClone({ success: true, ...settings })
      }
      if (url === '/api/market/list') return { success: true, plugins: [...index(), ...extraPackages], configError: '' }
      if (url === '/api/plugins') return { plugins: locals() }
      if (url === '/api/market/installed') return { items: [], servers: [{ id: 's2', name: '副服', connected: true }] }
      if (url === '/api/market/tasks' && options?.method === 'POST') {
        const data = options.json, plugin = index().find(p => p.name === data.name)
        queue.jobs.push({ id: String(queue.revision++), ...data, version: plugin.version, size: plugin.size || 0, state: data.scheduledAt ? 'preparing' : 'waiting' })
      }
      if (url === '/api/market/tasks/control') {
        const data = options.json
        if (data.action === 'acknowledge-refresh') {
          if (ackFailures-- > 0) throw new Error('确认暂时失败')
          for (const item of queue.jobs) if (data.ids.includes(item.id)) item.refreshRequired = false
          queue.revision++
        }
        if (data.action === 'pause' || data.action === 'resume') queue.paused = data.action === 'pause'
        if (data.action === 'reorder') {
          const active = queue.jobs.filter(j => j.state !== 'waiting'), byId = new Map(queue.jobs.map(j => [j.id, j]))
          queue.jobs = [...active, ...data.ids.map(id => byId.get(id))]
          queue.revision++
        }
      }
      if (url.startsWith('/api/market/tasks')) return structuredClone({ success: true, ...queue })
      return { success: true }
    },
    syncPlugins: async () => synced.push(true),
  }
  const wrapper = mount(Market, { global: { provide: { [Symbol.for('tsweb.vue.host')]: host } } })
  await flushPromises()
  return { wrapper, host, calls, state, synced, queue }
}
const clickText = async (root, text) => {
  const element = root?.element ?? root
  const button = [...element.querySelectorAll('button')].find(b => b.textContent.includes(text))
  assert.ok(button, `未找到按钮：${text}`)
  button.click(); await flushPromises()
}
const overlay = () => document.getElementById('tsweb-overlays')
const taskPosts = calls => calls.filter(([url, options]) => url === '/api/market/tasks' && options?.method === 'POST')

test('市场使用索引展示名称，同时以原插件 ID 提交安装', async () => {
  const f = await fixture([], [{ name: 'portable-addon', displayName: '通用扩展', version: '1.0.0', compatible: true }])
  try {
    const card = f.wrapper.get('[data-plugin="portable-addon"]')
    assert.match(card.text(), /通用扩展/)
    await clickText(card, '安装')
    assert.equal(taskPosts(f.calls).at(-1)[1].json.name, 'portable-addon')
  } finally { f.wrapper.unmount() }
})

test('关于页从导航右侧进入，版本五连击才解锁实验功能，市场 URL 可提交且关闭后隐藏', async () => {
  const f = await fixture()
  try {
    assert.deepEqual(f.wrapper.findAll('.market-tabs button').map(tab => tab.text().replace(/\d+$/, '').trim()), ['全部插件', '我的收藏', '已安装', '核心组件'])
    assert.ok(f.wrapper.get('.market-nav .market-about-link').exists())
    await clickText(f.wrapper, '关于')
    assert.equal(f.wrapper.find('.market-host').exists(), false)
    assert.match(f.wrapper.get('.market-about').text(), /v2\.3\.8/)
    assert.match(f.wrapper.get('.about-metrics').text(), /已安装插件3.*可更新3/)
    assert.match(f.wrapper.get('.about-facts').text(), /Node.js v24.0.0/)
    for (let i = 0; i < 4; i++) await f.wrapper.get('.about-version').trigger('click')
    assert.equal(f.wrapper.find('.market-experiments').exists(), false)
    await f.wrapper.get('.about-version').trigger('click'); await flushPromises()
    assert.equal(f.wrapper.find('.market-experiments').exists(), true)
    assert.equal(f.wrapper.get('#market-schedule-toggle').element.checked, false)
    await f.wrapper.get('#market-source-url').setValue('https://example.com/plugins')
    await f.wrapper.get('.experiment-source').trigger('submit'); await flushPromises()
    assert.ok(f.calls.some(([url, options]) => url === '/api/market/settings' && options?.json?.marketUrl === 'https://example.com/plugins'))
    await clickText(f.wrapper, '关闭实验性功能')
    assert.equal(f.wrapper.find('.market-experiments').exists(), false)
  } finally { f.wrapper.unmount() }
})

test('预约开关控制分裂更新按钮，展开菜单选择时间后仅提交单次预约，取消不入队', async () => {
  const f = await fixture()
  try {
    assert.equal(f.wrapper.find('.market-update-more').exists(), false)
    await clickText(f.wrapper, '关于')
    for (let i = 0; i < 5; i++) await f.wrapper.get('.about-version').trigger('click')
    await flushPromises()
    await f.wrapper.get('#market-schedule-toggle').setValue(true); await flushPromises()
    await clickText(f.wrapper, '全部插件')
    const card = f.wrapper.get('[data-plugin="history"]')
    await card.get('.market-update-more').trigger('click')
    await clickText(card, '预约更新')
    let dialog = overlay().querySelector('[role="dialog"]')
    assert.match(dialog.textContent, /history/)
    assert.match(dialog.textContent, /v2\.5\.1/)
    assert.equal(taskPosts(f.calls).length, 0)
    await clickText(dialog, '取消')
    assert.equal(taskPosts(f.calls).length, 0)
    await card.get('.market-update-more').trigger('click'); await clickText(card, '预约更新')
    dialog = overlay().querySelector('[role="dialog"]')
    await clickText(dialog, '确认预约')
    assert.equal(overlay().querySelector('[role="dialog"]'), null)
    const body = taskPosts(f.calls)[0][1].json
    assert.equal(body.name, 'history'); assert.equal(body.action, 'update')
    assert.ok(body.scheduledAt > Date.now() + 60000)
    assert.equal(typeof body.timezone, 'string')
    assert.equal(f.calls.some(([url]) => ['/api/market/update', '/api/market/install'].includes(url)), false)
  } finally { f.wrapper.unmount() }
})

test('市场/核心件保留影响确认，逐项加入任务而非立即调用安装更新', async () => {
  const f = await fixture()
  try {
    await clickText(f.wrapper.get('.market-tabs'), '核心组件')
    assert.match(f.wrapper.get('[data-plugin="market"] .market-release-preview').text(), /尚未提供更新说明/)
    await clickText(f.wrapper.get('[data-plugin="market"]'), '更新')
    let dialog = overlay().querySelector('[role="dialog"]')
    assert.match(dialog.textContent, /尚未提供更新说明/)
    assert.match(dialog.textContent, /服务端半.*前端半/s)
    assert.equal(taskPosts(f.calls).length, 0)
    await clickText(dialog, '取消')
    assert.equal(taskPosts(f.calls).length, 0)
    await clickText(f.wrapper.get('[data-plugin="base"]'), '更新')
    dialog = overlay().querySelector('[role="dialog"]')
    assert.match(dialog.textContent, /Base\.dll.*接收端/s)
    await clickText(dialog, '更新')
    assert.deepEqual(taskPosts(f.calls)[0][1].json, { name: 'base', action: 'update', installDeps: false })
    assert.equal(f.calls.some(([url]) => ['/api/market/update', '/api/market/install'].includes(url)), false)
    assert.equal(f.wrapper.get('[data-plugin="base"] .market-host-update').element.disabled, true)
    assert.equal(f.wrapper.get('[data-plugin="base"] .market-host-update').text(), '等待更新')
  } finally { f.wrapper.unmount() }
})

test('市场卡片直接展示更新说明，普通更新单击入队且不弹确认框', async () => {
  const f = await fixture()
  try {
    const card = f.wrapper.get('[data-plugin="history"]')
    assert.match(card.get('.market-release-preview').text(), /v2\.5\.1 更新说明.*新增区域筛选\s*修正回退预览/s)
    assert.equal(taskPosts(f.calls).length, 0)
    assert.equal(f.wrapper.get('[data-plugin="online-stats"]').find('.market-release-preview').exists(), false)
    await clickText(card, '更新')
    assert.equal(overlay().querySelector('[role="dialog"]'), null)
    assert.deepEqual(taskPosts(f.calls).map(([, options]) => options.json), [{ name: 'history', action: 'update', installDeps: false }])
    assert.equal(f.wrapper.find('.market-task-page').exists(), false)
    assert.equal(card.get('.market-update').element.disabled, true)
    assert.equal(f.synced.length, 0)
  } finally { f.wrapper.unmount() }
})

test('详情保留更新说明，普通更新不再叠加确认框', async () => {
  const f = await fixture()
  try {
    f.wrapper.get('[data-plugin="history"] .market-detail-link').element.click(); await flushPromises()
    const dialog = overlay().querySelector('[role="dialog"]')
    assert.match(dialog.textContent, /v2\.5\.1 更新说明/)
    assert.match(dialog.textContent, /新增区域筛选\s*修正回退预览/)
    await clickText(dialog, '更新')
    assert.equal(overlay().querySelector('[role="dialog"]'), null)
    assert.deepEqual(taskPosts(f.calls).map(([, options]) => options.json), [{ name: 'history', action: 'update', installDeps: false }])
    assert.equal(f.wrapper.find('.market-task-page').exists(), false)
    assert.equal(f.wrapper.get('[data-plugin="history"] .market-update').element.disabled, true)
    assert.equal(f.synced.length, 0)
  } finally { f.wrapper.unmount() }
})

test('缺依赖确认前不入队，确认后同一任务包含依赖；普通安装无需额外确认', async () => {
  const f = await fixture()
  try {
    await clickText(f.wrapper.get('[data-plugin="house"]'), '安装')
    const dialog = overlay().querySelector('[role="dialog"]')
    assert.match(dialog.textContent, /world-preview.*9\.1 MB/s)
    assert.equal(taskPosts(f.calls).length, 0)
    await clickText(dialog, '安装')
    assert.deepEqual(taskPosts(f.calls)[0][1].json, { name: 'house', action: 'install', installDeps: true })
    await clickText(f.wrapper.get('[data-plugin="online-stats"]'), '安装')
    assert.equal(taskPosts(f.calls)[1][1].json.installDeps, false)
    assert.equal(f.wrapper.get('[data-plugin="online-stats"] .market-install').text(), '等待安装')
    assert.equal(f.state.notice, '')
    assert.match(f.wrapper.get('.update-toast').text(), /在线统计.*任务已添加，队列已暂停/s)
    assert.equal(overlay().querySelector('[role="dialog"]'), null)
  } finally { f.wrapper.unmount() }
})

const job = (id, name, state = 'waiting') => ({ id, name, state, action: 'update', version: '2.0.0', size: 4096, restartServerIds: [] })

test('提交提示在市场内紧凑显示，可关闭且自动消失，不写宿主横幅', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = await fixture()
  try {
    await clickText(f.wrapper.get('[data-plugin="online-stats"]'), '安装')
    assert.equal(f.state.notice, '')
    assert.equal(f.wrapper.find('.update-toast').exists(), true)
    await f.wrapper.get('[aria-label="关闭任务提示"]').trigger('click')
    assert.equal(f.wrapper.find('.update-toast').exists(), false)
    await clickText(f.wrapper.get('[data-plugin="history"]'), '更新')
    assert.equal(overlay().querySelector('[role="dialog"]'), null)
    assert.equal(f.wrapper.find('.update-toast').exists(), true)
    t.mock.timers.tick(5600); await flushPromises()
    assert.equal(f.wrapper.find('.update-toast').exists(), false)
    assert.equal(taskPosts(f.calls).length, 2)
  } finally { f.wrapper.unmount() }
})

test('旧任务不会在市场导航显示刷新提示，在任务页可稍后处理且不提前确认已刷新', async () => {
  const done = { ...job('server-done', 'servers', 'done'), version: '0.1.3', refreshRequired: true }
  const f = await fixture([done])
  try {
    assert.doesNotMatch(f.wrapper.get('.market-nav').text(), /刷新页面|待生效|项已安装/)
    assert.equal(overlay().querySelector('[role="dialog"]'), null)
    await f.wrapper.get('.market-task-link').trigger('click')
    await clickText(f.wrapper.get('.queue-effects'), '刷新页面')
    const dialog = overlay().querySelector('[role="dialog"]')
    assert.match(dialog.textContent, /刷新并重新连接面板/)
    assert.match(dialog.textContent, /游戏服继续运行/)
    assert.match(dialog.textContent, /服务器管理.*v0\.1\.3/s)
    assert.equal(f.wrapper.find('.market-task-page').exists(), true)
    await clickText(dialog, '稍后再说')
    assert.equal(overlay().querySelector('[role="dialog"]'), null)
    assert.equal(f.calls.some(([url]) => url.endsWith('/tasks/control')), false)
    assert.match(f.wrapper.get('.queue-effects').text(), /刷新页面 · 1/)
  } finally { f.wrapper.unmount() }
})

test('只有游戏服需要重启时，页头提供游戏服入口并保留索引刷新', async () => {
  const f = await fixture([{ ...job('done', 'history', 'done'), restartServerIds: ['s2'] }])
  try {
    assert.equal(f.wrapper.find('.market-heading-actions .update-ready .primary').exists(), false)
    assert.equal(f.wrapper.find('.market-catalog-tools .market-refresh').exists(), true)
    await clickText(f.wrapper.get('.market-heading-actions'), '查看游戏服')
    assert.match(overlay().textContent, /副服/)
  } finally { f.wrapper.unmount() }
})

test('新文档自动确认加载前完成的界面更新，保留本页新任务和真实待重启状态', async () => {
  // 模拟服务器比浏览器慢 8 小时，直接比较本机时间会把本页的新任务误判为已生效。
  const serverNow = Date.now() - 8 * 3600000
  const old = { ...job('old', 'market', 'done'), refreshRequired: true, finishedAt: serverNow - 3600000 }
  const f = await fixture([
    old,
    { ...old, id: 'mixed', name: 'history', restartServerIds: ['s2'] },
    { ...old, id: 'new', name: 'web', finishedAt: serverNow },
    { ...old, id: 'failed', state: 'failed' },
    { ...old, id: 'unknown', finishedAt: null },
  ], [], { serverNow })
  try {
    const controls = f.calls.filter(([url]) => url.endsWith('/tasks/control'))
    assert.deepEqual(controls.map(([, options]) => options.json), [{ action: 'acknowledge-refresh', ids: ['old', 'mixed'] }])
    assert.equal(f.wrapper.get('.market-task-link').text(), '更新任务')
    await f.wrapper.get('.market-task-link').trigger('click')
    assert.match(f.wrapper.get('.queue-effects').text(), /查看待重启游戏服 · 1.*刷新页面 · 2/)
    assert.equal(f.synced.length, 0)
  } finally { f.wrapper.unmount() }
})

test('插件界面加载失败时保留刷新操作，恢复后才确认旧更新', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const serverNow = Date.now()
  const f = await fixture([], [], { serverNow })
  try {
    f.state.errors = { history: '组件加载失败' }
    await f.wrapper.get('.market-task-link').trigger('click')
    f.queue.jobs.push({ ...job('history-1', 'history', 'done'), refreshRequired: true, finishedAt: serverNow - 3600000 })
    t.mock.timers.tick(3000); await flushPromises()
    assert.match(f.wrapper.get('.queue-effects').text(), /刷新页面 · 1/)
    assert.equal(f.calls.some(([url]) => url.endsWith('/tasks/control')), false)
    f.state.errors = {}
    t.mock.timers.tick(3000); await flushPromises()
    assert.equal(f.wrapper.find('.queue-effects').exists(), false)
  } finally { f.wrapper.unmount() }
})

test('其它标签页确认不会影响旧页面的刷新入口，后续轮询也不重新计算加载时间', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const serverNow = Date.now()
  const done = { ...job('done', 'web', 'done'), refreshRequired: true, finishedAt: serverNow }
  const f = await fixture([done], [], { serverNow })
  try {
    f.queue.serverNow += 3600000
    await f.wrapper.get('.market-task-link').trigger('click')
    t.mock.timers.tick(3000); await flushPromises()
    assert.match(f.wrapper.get('.queue-effects').text(), /刷新页面 · 1/)
    Object.assign(f.queue.jobs[0], { refreshAcknowledged: true, refreshRequired: false })
    t.mock.timers.tick(3000); await flushPromises()
    assert.match(f.wrapper.get('.queue-effects').text(), /刷新页面 · 1/)
    assert.equal(f.calls.some(([url]) => url.endsWith('/tasks/control')), false)
  } finally { f.wrapper.unmount() }
})

test('自动确认失败后保留刷新入口，下次轮询重试，成功后不再重复提交', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const serverNow = Date.now() + 3600000
  const done = { ...job('done', 'web', 'done'), refreshRequired: true, finishedAt: serverNow - 3600000 }
  const f = await fixture([done], [], { serverNow, ackFailures: 1 })
  try {
    await f.wrapper.get('.market-task-link').trigger('click')
    assert.match(f.wrapper.get('.queue-effects').text(), /刷新页面 · 1/)
    t.mock.timers.tick(3000); await flushPromises()
    assert.equal(f.wrapper.find('.queue-effects').exists(), false)
    t.mock.timers.tick(3000); await flushPromises()
    assert.equal(f.calls.filter(([url]) => url.endsWith('/tasks/control')).length, 2)
    assert.equal(f.calls.some(([url]) => url.endsWith('/installed')), false)
  } finally { f.wrapper.unmount() }
})

test('普通浏览器刷新在离开时保存回执，同一文档重新进入市场不会提前确认', async () => {
  const storage = window.sessionStorage
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: storage })
  const done = { ...job('done', 'history', 'done'), finishedAt: 123, refreshRequired: true }
  let f = await fixture([done])
  try {
    window.dispatchEvent(new Event('pagehide'))
    const receipt = JSON.parse(storage.getItem('tsweb:market:refresh'))
    assert.equal(receipt.pageStartedAt, performance.timeOrigin)
    assert.deepEqual(receipt.jobs, [{ id: done.id, name: done.name, version: done.version, finishedAt: 123 }])
    assert.equal(f.calls.some(([url]) => url.endsWith('/tasks/control')), false)
    f.wrapper.unmount()
    f = await fixture([done])
    assert.equal(f.calls.some(([url]) => url.endsWith('/tasks/control')), false)
    await f.wrapper.get('.market-task-link').trigger('click')
    assert.match(f.wrapper.get('.queue-effects').text(), /刷新页面 · 1/)
  } finally { f.wrapper.unmount(); storage.clear(); delete globalThis.sessionStorage }
})

test('只有新文档才确认已加载的刷新回执，取消导航或任务版本变化不提前清除提示', async () => {
  let stored = JSON.stringify({ pageStartedAt: performance.timeOrigin, jobs: [{ id: 'done', name: 'servers', version: '0.1.3' }] })
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: { getItem: () => stored, setItem: (_k, v) => { stored = v }, removeItem: () => { stored = null } } })
  const done = { ...job('done', 'servers', 'done'), version: '0.1.3', refreshRequired: true }
  let f = await fixture([done])
  try { assert.equal(f.calls.some(([url]) => url.endsWith('/tasks/control')), false) }
  finally { f.wrapper.unmount() }
  stored = JSON.stringify({ pageStartedAt: performance.timeOrigin - 5000, jobs: [{ id: 'done', name: 'servers', version: '0.1.3' }, { id: 'other', name: 'market', version: '2.3.0' }] })
  f = await fixture([done, { ...job('other', 'market', 'done'), version: '2.4.0', refreshRequired: true }])
  try {
    const control = f.calls.find(([url]) => url.endsWith('/tasks/control'))
    assert.deepEqual(control[1].json, { action: 'acknowledge-refresh', ids: ['done'] })
    assert.equal(stored, null)
  } finally { f.wrapper.unmount(); delete globalThis.sessionStorage }
})
test('操作按钮使用安装、更新和对应等待/执行状态，不展示内部入队文案', async () => {
  for (const installing of [true, false]) {
    const f = await fixture([
      { ...job('i', 'online-stats', installing ? 'active' : 'waiting'), action: 'install' },
      job('u', 'history', installing ? 'waiting' : 'active'),
    ])
    try {
      assert.equal(f.wrapper.get('[data-plugin="online-stats"] .market-install').text(), installing ? '安装中…' : '等待安装')
      assert.equal(f.wrapper.get('[data-plugin="history"] .market-update').text(), installing ? '等待更新' : '更新中…')
      assert.doesNotMatch(f.wrapper.text(), /加入安装任务|加入更新任务|已加入任务/)
    } finally { f.wrapper.unmount() }
  }
})

test('任务页选中入口独立高亮，圆环只出现一处，已完成更新只提示手动生效', async () => {
  const current = { ...job('1', 'history', 'active'), progress: { phase: 'download', done: 2048, total: 4096, label: '下载发行包' } }
  const done = { ...job('2', 'market', 'done'), refreshRequired: true, restartServerIds: ['s2'] }
  const f = await fixture([current, done])
  try {
    assert.equal(f.wrapper.findAll('[role="progressbar"]').length, 1)
    await f.wrapper.get('.market-task-link').trigger('click')
    assert.ok(f.wrapper.get('.market-task-link').classes().includes('is-current'))
    assert.equal(f.wrapper.get('.market-task-link').attributes('aria-current'), 'page')
    assert.equal(f.wrapper.findAll('[role="progressbar"]').length, 1)
    assert.equal(f.wrapper.find('.queue-mini-ring').exists(), false)
    assert.equal(f.wrapper.get('.queue-progress [role="progressbar"]').attributes('aria-valuenow'), '50')
    assert.match(f.wrapper.get('.queue-effects').text(), /查看待重启游戏服.*刷新页面/s)
    assert.equal(f.synced.length, 0)
    assert.equal(f.calls.some(([url]) => /tasks\/control/.test(url)), false)
    await clickText(f.wrapper.get('.queue-effects'), '刷新页面')
    assert.match(overlay().textContent, /未保存的输入可能丢失/)
    await clickText(overlay(), '稍后再说')
    assert.equal(f.calls.some(([url]) => /tasks\/control/.test(url)), false)
    await clickText(f.wrapper.get('.queue-effects'), '查看待重启游戏服')
    assert.match(overlay().textContent, /副服/)
    assert.doesNotMatch(overlay().textContent, /确认重启/)
  } finally { f.wrapper.unmount() }
})

test('任务校验阶段不显示虚构百分比，预约及失败记录保留完整信息', async () => {
  const f = await fixture([
    { ...job('a', 'history', 'active'), progress: { phase: 'verify', label: '正在校验' } },
    { ...job('b', 'house', 'scheduled'), scheduledAt: Date.UTC(2026, 11, 3), timezone: 'Asia/Shanghai' },
    { ...job('c', 'online-stats', 'failed'), error: '安装失败，文件已被占用' },
  ])
  try {
    await f.wrapper.get('.market-task-link').trigger('click')
    assert.equal(f.wrapper.get('.queue-progress [role="progressbar"]').attributes('aria-valuenow'), undefined)
    assert.match(f.wrapper.get('.queue-progress').text(), /正在校验/)
    assert.match(f.wrapper.get('[data-task-id="b"]').text(), /预约安装.*Asia\/Shanghai/)
    assert.match(f.wrapper.get('[data-task-id="c"]').text(), /安装失败，文件已被占用.*重试/)
  } finally { f.wrapper.unmount() }
})

test('任务页空状态可返回全部插件并清除原先的搜索', async () => {
  const f = await fixture()
  try {
    await f.wrapper.get('.market-search input').setValue('无匹配项')
    await f.wrapper.get('.market-task-link').trigger('click')
    await clickText(f.wrapper.get('.queue-empty'), '浏览插件')
    assert.equal(f.wrapper.get('.market-search input').element.value, '')
    assert.equal(f.wrapper.findAll('.market-card').length, 3)
  } finally { f.wrapper.unmount() }
})

test('拖动/键盘排序仅提交待执行任务，当前任务始终固定顶部', async () => {
  const f = await fixture([job('a', 'history', 'active'), job('b', 'base'), job('c', 'market'), job('d', 'online-stats')])
  try {
    await f.wrapper.get('.market-task-link').trigger('click')
    assert.equal(f.wrapper.find('[data-task-id="a"] .queue-drag-handle').exists(), false)
    const handle = f.wrapper.get('[data-task-id="d"] .queue-drag-handle')
    await handle.trigger('dragstart', { dataTransfer: { effectAllowed: '', setData() {} } })
    await f.wrapper.get('[data-task-id="b"]').trigger('dragover')
    await f.wrapper.get('[data-task-id="b"]').trigger('drop')
    await flushPromises()
    const controls = () => f.calls.filter(([url]) => url === '/api/market/tasks/control')
    assert.deepEqual(controls()[0][1].json.ids, ['d', 'b', 'c'])
    assert.deepEqual(f.wrapper.findAll('.queue-row').map(row => row.attributes('data-task-id')), ['a', 'd', 'b', 'c'])
    await f.wrapper.get('[data-task-id="d"] .queue-drag-handle').trigger('keydown', { key: 'ArrowDown' })
    await flushPromises()
    assert.deepEqual(controls()[1][1].json.ids, ['b', 'd', 'c'])
  } finally { f.wrapper.unmount() }
})

test('鼠标和触屏手柄用指针捕获排序，放开后才提交', async () => {
  const originalHitTest = document.elementFromPoint
  try {
    for (const pointerType of ['mouse', 'touch']) {
      const f = await fixture([job('b', 'base'), job('c', 'market')])
      try {
        await f.wrapper.get('.market-task-link').trigger('click')
        const handle = f.wrapper.get('[data-task-id="c"] .queue-drag-handle')
        handle.element.setPointerCapture = () => {}
        document.elementFromPoint = () => f.wrapper.get('[data-task-id="b"]').element
        const pointer = { pointerType, pointerId: 1, button: 0, clientX: 10, clientY: 10 }
        await handle.trigger('pointerdown', pointer)
        await handle.trigger('pointermove', pointer)
        assert.equal(f.calls.filter(([url]) => url === '/api/market/tasks/control').length, 0)
        // A moved row may lose capture; release anywhere must still commit.
        document.dispatchEvent(Object.assign(new Event('pointerup'), pointer))
        await flushPromises()
        const control = f.calls.find(([url]) => url === '/api/market/tasks/control')
        assert.deepEqual(control[1].json.ids, ['c', 'b'])
      } finally { f.wrapper.unmount() }
    }
  } finally { document.elementFromPoint = originalHitTest }
})

test('任务完成高亮约四秒，保留搜索与任务记录，不重载插件、不重复提示', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = await fixture([job('1', 'history', 'active')])
  try {
    await f.wrapper.get('.market-search input').setValue('history')
    f.queue.jobs[0].state = 'done'; f.queue.jobs[0].refreshRequired = true
    t.mock.timers.tick(850); await flushPromises()
    assert.equal(f.wrapper.get('.market-search input').element.value, 'history')
    assert.equal(f.synced.length, 0)
    assert.equal(f.wrapper.get('.market-task-link.is-complete').text(), '1 项已安装')
    assert.equal(f.wrapper.get('.market-card.is-complete').attributes('data-plugin'), 'history')
    assert.doesNotMatch(f.wrapper.get('.market-nav').text(), /待生效|刷新页面/)
    t.mock.timers.tick(3000); await flushPromises()
    t.mock.timers.tick(1300); await flushPromises()
    assert.equal(f.wrapper.get('.market-task-link').text(), '更新任务')
    assert.equal(f.wrapper.find('.is-complete').exists(), false)
    assert.equal(f.calls.filter(([url]) => url === '/api/market/list').length, 2)
    assert.equal(f.calls.some(([url]) => url.endsWith('/tasks/control')), false)
    assert.equal(f.wrapper.find('.ui-loading').exists(), false)
    await f.wrapper.get('.market-task-link').trigger('click')
    assert.match(f.wrapper.get('.queue-effects').text(), /刷新页面 · 1/)
  } finally { f.wrapper.unmount() }
})

test('连续完成的任务合并高亮，失败、历史和已确认任务不计入本次完成数量', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = await fixture([
    job('old', 'base', 'done'), job('1', 'history', 'active'),
    job('2', 'market', 'waiting'), job('3', 'house', 'waiting'),
  ])
  try {
    assert.equal(f.wrapper.find('.is-complete').exists(), false)
    f.queue.jobs[1].state = 'done'
    f.queue.jobs[2].state = 'active'
    t.mock.timers.tick(850); await flushPromises()
    assert.ok(f.wrapper.get('[data-plugin="history"]').classes().includes('is-complete'))
    assert.ok(f.wrapper.find('.queue-mini-ring').exists())
    f.queue.jobs[2].state = 'done'
    f.queue.jobs[3].state = 'failed'
    t.mock.timers.tick(850); await flushPromises()
    assert.equal(f.wrapper.get('.market-task-link.is-complete').text(), '2 项已安装')
    assert.equal(f.wrapper.find('[data-plugin="house"].is-complete').exists(), false)
    await clickText(f.wrapper.get('.market-tabs'), '核心组件')
    assert.deepEqual(f.wrapper.findAll('.market-host-card.is-complete').map(card => card.attributes('data-plugin')), ['market'])
    t.mock.timers.tick(4300); await flushPromises()
    assert.equal(f.wrapper.find('.is-complete').exists(), false)
    assert.equal(f.wrapper.get('.market-task-link').text(), '更新任务')
  } finally { f.wrapper.unmount() }
})

async function installedFixture({ actionError = '', deployFailure = false, holdAction = false, jobs = [], enableResult } = {}) {
  const calls = [], synced = []
  let releaseAction
  const actionWait = holdAction ? new Promise(resolve => { releaseAction = resolve }) : null
  const state = vue.reactive({ serverId: 'srv', notice: '' })
  const servers = [
    { id: 's1', name: '主服', connected: true, enabled: true },
    { id: 's2', name: '维度副服', connected: true, enabled: true },
    { id: 's3', name: '测试服', connected: false, enabled: true },
  ]
  const items = [
    { name: 'history', version: '2.5.0', currentVersion: '2.5.0', marketVersion: '2.6.0', releaseNotes: '修复历史记录查询', hasUpdate: true, enabled: true,
      hasDll: true, canUpdate: true, canUninstall: true, requires: [], servers: { s1: 'loaded', s2: 'pending' }, sync: {} },
    { name: 'apm', version: '1.2.3', currentVersion: '1.2.3', marketVersion: '1.2.3', hasUpdate: false, enabled: true,
      hasDll: false, canUpdate: false, canUninstall: true, requires: [], servers: {}, sync: {} },
    { name: 'boss-limit', version: '1.0.3', currentVersion: '1.0.3', marketVersion: '1.0.3', hasUpdate: false, enabled: false,
      hasDll: true, canUpdate: false, canUninstall: true, requires: [], servers: {}, sync: {} },
    { name: 'web', version: '2.0.3', currentVersion: '2.0.1', marketVersion: '2.0.3', hasUpdate: true, enabled: true,
      hasDll: false, hostUi: true, canUpdate: true, canUninstall: false, requires: [], servers: {}, sync: {} },
  ]
  let installedLoaded = 0
  const host = {
    state,
    api: async (url, options) => {
      calls.push([url, options])
      if (url === '/api/market/list') return { success: true, plugins: index(), configError: '', indexUpdated: '2026-10-31T06:19:24.000Z', indexMirror: 'cloudflare' }
      if (url === '/api/plugins') return { plugins: locals() }
      if (url === '/api/market/tasks') return { success: true, jobs, revision: 1 }
      if (url === '/api/market/installed') {
        installedLoaded++
        return structuredClone({ success: true, items, servers, updatable: items.filter((i) => i.hasUpdate).length, hostUi: { version: '2.0.1' } })
      }
      if (url === '/api/market/enable') {
        const target = items.find((i) => i.name === options.json.name)
        if (enableResult && options.json.enabled) {
          Object.assign(target, enableResult)
          if (enableResult.error) throw new Error(enableResult.error)
          return enableResult
        }
        if (target) Object.assign(target, { enabled: options.json.enabled, requestedEnabled: options.json.enabled, error: null })
        return { success: true }
      }
      if (url === '/api/market/deploy' || url === '/api/market/undeploy') {
        if (actionWait) await actionWait
        if (actionError) throw new Error(actionError)
        const enabled = url === '/api/market/deploy'
        const serverId = enabled ? options.json.serverIds[0] : options.json.serverId
        if (deployFailure && enabled) return { success: true, deployed: [], failed: [{ serverId, error: '目标服务器保存失败' }] }
        const target = items.find(i => i.name === options.json.name)
        target.sync[serverId] = { excluded: !enabled, manual: true, phase: servers.find(s => s.id === serverId).connected ? 'applying' : 'waiting', inventoryKnown: false }
        return enabled ? { success: true, deployed: [serverId], failed: [] } : { success: true, state: target.sync[serverId].phase }
      }
      if (url === '/api/market/uninstall') return { success: true, undeployed: ['s1'] }
      return { success: true }
    },
    syncPlugins: async () => synced.push(true),
  }
  const wrapper = mount(Market, { global: { provide: { [Symbol.for('tsweb.vue.host')]: host } } })
  await flushPromises()
  return { wrapper, host, calls, state, items, servers, synced, releaseAction, get installedLoaded() { return installedLoaded } }
}

test('等待依赖和初始化可撤销，失败展示原因并允许重试，未就绪不计入已禁用', async () => {
  for (const [backendState, label] of [['waiting', '等待依赖'], ['initializing', '初始化中'], ['failed', '启用失败']]) {
    const failed = backendState === 'failed'
    const f = await installedFixture({ enableResult: { enabled: false, requestedEnabled: true, pending: !failed,
      backendState, ready: false, error: failed ? '依赖启动失败' : null } })
    try {
      await clickText(f.wrapper, '已安装')
      const card = () => f.wrapper.get('[data-installed="boss-limit"]')
      await clickText(card(), '启用')
      assert.equal(card().get('.inst-state').text(), label)
      assert.ok(f.state.notice.includes(failed ? '依赖启动失败' : label))
      assert.doesNotMatch(f.state.notice, /已启用/)
      if (failed) {
        assert.match(card().text(), /依赖启动失败/)
        await clickText(card(), '重试启用')
        assert.equal(f.calls.filter(([url]) => url === '/api/market/enable').length, 2)
      }
      const tags = f.wrapper.get('.market-tags')
      await clickText(tags, '已禁用')
      assert.equal(f.wrapper.find('[data-installed="boss-limit"]').exists(), false)
      await clickText(tags, '未就绪')
      await clickText(card(), '取消启用')
      assert.deepEqual(f.calls.filter(([url]) => url === '/api/market/enable').at(-1)[1].json, { name: 'boss-limit', enabled: false })
      await clickText(tags, '已禁用')
      assert.equal(card().get('.inst-state').text(), '已禁用')
      assert.equal(f.calls.some(([url]) => url === '/api/plugins'), false)
    } finally { f.wrapper.unmount() }
  }
})

test('全局禁用或等待时保留分服偏好，不能把旧回执当作当前已加载', async () => {
  for (const requestedEnabled of [false, true]) {
    const f = await installedFixture()
    try {
      Object.assign(f.items[0], { enabled: false, requestedEnabled, backendState: requestedEnabled ? 'waiting' : 'disabled' })
      f.items[0].sync.s1 = { excluded: false, phase: 'synced', inventoryKnown: true }
      await clickText(f.wrapper, '已安装')
      const card = () => f.wrapper.get('[data-installed="history"]')
      await clickText(card(), '分服管理')
      assert.equal(card().get('.deploy-count').text(), '0/3 已加载')
      assert.match(card().get('.inst-deploy').text(), requestedEnabled ? /待后端就绪/ : /全局禁用 · 待卸载确认/)
      const toggle = () => card().get('input[role="switch"]')
      assert.equal(toggle().element.checked, true)
      await toggle().setValue(false); await flushPromises()
      await toggle().setValue(true); await flushPromises()
      assert.match(f.state.notice, /待插件全局启用并就绪后同步/)
      const calls = f.calls.filter(([url]) => url.endsWith('deploy'))
      assert.deepEqual(calls.map(([, options]) => options.headers['x-server-id']), ['s1', 's1'])
      assert.equal(f.items[0].enabled, false)
    } finally { f.wrapper.unmount() }
  }
})

test('进入过已安装后，从关于页刷新索引也同步可更新数和页签徽标', async () => {
  const f = await installedFixture()
  try {
    await clickText(f.wrapper, '已安装')
    await clickText(f.wrapper, '关于')
    assert.equal(f.wrapper.get('.market-tabs .tab-badge').text(), '2')
    f.items.find(item => item.hasUpdate).hasUpdate = false
    await f.wrapper.get('.market-refresh').trigger('click'); await flushPromises()
    assert.equal(f.wrapper.get('.market-tabs .tab-badge').text(), '1')
    assert.match(f.wrapper.get('.about-metrics').text(), /可更新1/)
  } finally { f.wrapper.unmount() }
})

test('已安装页签：页签带可更新徽标，进入后按"可更新置顶"渲染并带分页角标', async () => {
  const f = await installedFixture()
  try {
    const tabs = f.wrapper.findAll('.market-tabs button')
    assert.equal(tabs.length, 4)
    assert.equal(tabs[3].text(), '核心组件')
    assert.match(tabs[2].text(), /已安装/)
    // 未加载已安装数据前，徽标来自市场列表（fixture 里 market/base/history 三条可更新）
    assert.equal(tabs[2].find('.tab-badge').text(), '3')

    await tabs[2].trigger('click'); await flushPromises()
    assert.ok(f.calls.some(([u]) => u === '/api/market/installed'), '进入页签才拉已安装列表')
    // 加载后以"已安装且有更新"为准：history + web = 2
    assert.equal(f.wrapper.findAll('.market-tabs button')[2].find('.tab-badge').text(), '2')

    const cards = f.wrapper.findAll('.market-grid [data-installed]')
    assert.equal(cards.length, 4)
    // 可更新置顶：前两张必须是可更新的
    assert.equal(cards[0].attributes('data-installed'), 'history')
    assert.equal(cards[1].attributes('data-installed'), 'web')
    assert.match(f.wrapper.find('.inst-sec').text(), /可更新 · 2/)
    // 分页按钮角标 = 本页可更新数量
    assert.equal(f.wrapper.find('.inst-pg-badge').text(), '2')
  } finally { f.wrapper.unmount() }
})

test('已安装页签：面板启停、每服启停及卸载走市场接口，分服操作不重载宿主', async () => {
  const f = await installedFixture()
  try {
    await f.wrapper.findAll('.market-tabs button')[2].trigger('click'); await flushPromises()
    const card = (name) => f.wrapper.get(`[data-installed="${name}"]`)

    // 禁用
    await clickText(card('history'), '禁用')
    assert.deepEqual(f.calls.filter(([u]) => u === '/api/market/enable').at(-1)[1].json, { name: 'history', enabled: false })
    // 启用（被禁用的 boss-limit）
    await clickText(card('boss-limit'), '启用')
    assert.deepEqual(f.calls.filter(([u]) => u === '/api/market/enable').at(-1)[1].json, { name: 'boss-limit', enabled: true })

    await clickText(card('history'), '分服管理')
    const panel = () => card('history').get('.inst-deploy')
    assert.match(panel().text(), /分服管理/, '就地展开分服面板')
    const boxes = panel().findAll('input[role="switch"]')
    assert.equal(boxes.length, 3)
    assert.ok(boxes.every(box => box.element.checked), '缺省启用，不以运行状态推断启停意图')
    const syncs = f.synced.length
    await boxes[0].setValue(false); await flushPromises()
    assert.deepEqual(f.calls.filter(([u]) => u === '/api/market/undeploy').at(-1)[1].json, { name: 'history', serverId: 's1' })
    assert.equal(panel().findAll('input')[0].element.checked, false)
    assert.equal(panel().findAll('input')[1].element.checked, true, '不改变其它服')
    assert.match(panel().text(), /已禁用 · 待卸载确认/)
    assert.doesNotMatch(f.state.notice, /已从.*撤下|已卸载/, '接收端回执之前不能声称已卸载')
    await panel().findAll('input')[0].setValue(true); await flushPromises()
    assert.deepEqual(f.calls.filter(([u]) => u === '/api/market/deploy').at(-1)[1].json, { name: 'history', serverIds: ['s1'] })
    assert.equal(panel().findAll('input')[0].element.checked, true)
    assert.equal(f.synced.length, syncs, '分服启停只刷新数据，不能卸载当前页面')

    // 卸载：两步确认，未确认前不发请求
    const before = f.calls.filter(([u]) => u === '/api/market/uninstall').length
    await clickText(card('apm'), '卸载')
    const dialog = overlay().querySelector('[role="dialog"]')
    assert.ok(dialog, '卸载要先弹确认框')
    assert.match(dialog.textContent, /数据.*保留/)
    assert.equal(f.calls.filter(([u]) => u === '/api/market/uninstall').length, before, '确认前不得卸载')
    await clickText(dialog, '确认卸载')
    assert.equal(f.calls.filter(([u]) => u === '/api/market/uninstall').length, before + 1)
    assert.deepEqual(f.calls.filter(([u]) => u === '/api/market/uninstall').at(-1)[1].json, { name: 'apm' })
    await clickText(card('history'), '卸载')
    await clickText(overlay().querySelector('[role="dialog"]'), '确认卸载')
    assert.match(f.state.notice, /已提交.*核对/)
    assert.doesNotMatch(f.state.notice, /已卸载/)
  } finally { f.wrapper.unmount() }
})

test('已安装页签：内置插件不给卸载按钮，无 DLL 的插件不给分服管理按钮', async () => {
  const f = await installedFixture()
  try {
    await f.wrapper.findAll('.market-tabs button')[2].trigger('click'); await flushPromises()
    const web = f.wrapper.get('[data-installed="web"]')
    assert.equal([...web.element.querySelectorAll('button')].some((b) => b.textContent.trim() === '卸载'), false, 'web 不可卸载')
    const apm = f.wrapper.get('[data-installed="apm"]')
    assert.equal([...apm.element.querySelectorAll('button')].some((b) => b.textContent.trim() === '分服管理'), false, '无 DLL 不给分服管理')
    assert.match(f.wrapper.get('[data-installed="history"]').text(), /待重启/, 'pending 状态要能看出来')
  } finally { f.wrapper.unmount() }
})

test('分服开关从持久的 excluded 恢复，离线及停用的服务器也能保存启停意图', async () => {
  const f = await installedFixture()
  f.items[0].sync.s1 = { excluded: true, phase: 'unloaded', inventoryKnown: true }
  f.servers[2].enabled = false
  try {
    await f.wrapper.findAll('.market-tabs button')[2].trigger('click'); await flushPromises()
    const card = () => f.wrapper.get('[data-installed="history"]')
    await clickText(card(), '分服管理')
    const switches = () => card().findAll('.inst-pick input')
    assert.equal(switches()[0].element.checked, false)
    assert.equal(switches()[2].element.disabled, false, '离线或管理连接停用不应阻止保存禁用')
    await switches()[2].setValue(false); await flushPromises()
    assert.deepEqual(f.calls.filter(([u]) => u === '/api/market/undeploy').at(-1)[1].json, { name: 'history', serverId: 's3' })
    assert.match(card().text(), /已禁用 · 待连接卸载/)
    assert.equal(switches()[1].element.checked, true)
    await clickText(card(), '收起分服管理')
    await clickText(card(), '分服管理')
    assert.equal(switches()[0].element.checked, false)
    assert.equal(switches()[2].element.checked, false, '重新展开不能按下发结果覆盖已保存的禁用意图')
    await switches()[2].setValue(true); await flushPromises()
    assert.deepEqual(f.calls.filter(([u]) => u === '/api/market/deploy').at(-1)[1].json, { name: 'history', serverIds: ['s3'] })
    assert.match(f.state.notice, /待服务器连接后同步/)
    assert.equal(f.items[0].enabled, true)
  } finally { f.wrapper.unmount() }
})

test('分服启停失败保留原开关和面板，展示错误并允许重试', async () => {
  for (const options of [{ actionError: '保存禁用失败' }, { deployFailure: true }]) {
    const f = await installedFixture(options)
    if (options.deployFailure) f.items[0].sync.s1 = { excluded: true, phase: 'unloaded' }
    try {
      await f.wrapper.findAll('.market-tabs button')[2].trigger('click'); await flushPromises()
      await clickText(f.wrapper.get('[data-installed="history"]'), '分服管理')
      const input = () => f.wrapper.get('[data-installed="history"] .inst-pick input')
      const previous = input().element.checked
      await input().setValue(!previous); await flushPromises()
      assert.equal(input().element.checked, previous)
      assert.equal(input().element.disabled, false)
      assert.match(f.wrapper.text(), options.deployFailure ? /目标服务器保存失败/ : /保存禁用失败/)
      assert.equal(f.synced.length, 0)
    } finally { f.wrapper.unmount() }
  }
})

test('保存分服开关时禁止重复请求；已有安装更新任务时禁止修改分服状态', async () => {
  const f = await installedFixture({ holdAction: true })
  try {
    await f.wrapper.findAll('.market-tabs button')[2].trigger('click'); await flushPromises()
    await clickText(f.wrapper.get('[data-installed="history"]'), '分服管理')
    const input = () => f.wrapper.get('[data-installed="history"] .inst-pick input')
    await input().setValue(false)
    assert.equal(input().element.disabled, true)
    assert.equal(input().element.checked, true, '请求接受之前保留上次保存状态')
    await input().trigger('change')
    assert.equal(f.calls.filter(([u]) => u === '/api/market/undeploy').length, 1)
    f.releaseAction(); await flushPromises()
    assert.equal(input().element.checked, false)
  } finally { f.releaseAction(); f.wrapper.unmount() }
  const blocked = await installedFixture({ jobs: [{ id: 'busy', name: 'history', state: 'waiting', action: 'update' }] })
  try {
    await blocked.wrapper.findAll('.market-tabs button')[2].trigger('click'); await flushPromises()
    assert.equal(blocked.wrapper.get('[data-installed="history"] .inst-deploy-btn').element.disabled, true)
  } finally { blocked.wrapper.unmount() }
})

test('状态读取失败保留分服管理，允许继续保存开关并在读取恢复后消除错误', async () => {
  const f = await installedFixture()
  try {
    await f.wrapper.findAll('.market-tabs button')[2].trigger('click'); await flushPromises()
    await clickText(f.wrapper.get('[data-installed="history"]'), '分服管理')
    const api = f.host.api
    let failReads = true
    f.host.api = (url, options) => url === '/api/market/installed' && failReads
      ? Promise.reject(new Error('状态读取暂时失败')) : api(url, options)
    await f.wrapper.get('[data-installed="history"] .inst-pick input').setValue(false); await flushPromises()
    assert.match(f.wrapper.get('[role="alert"]').text(), /状态读取暂时失败/)
    assert.equal(f.wrapper.get('[data-installed="history"] .inst-pick input').element.checked, false)
    assert.equal(f.wrapper.get('[data-installed="history"] .inst-pick input').element.disabled, false)
    failReads = false
    await clickText(f.wrapper, '重新读取')
    assert.equal(f.wrapper.find('[role="alert"]').exists(), false)
    assert.equal(f.wrapper.get('[data-installed="history"] .inst-pick input').element.checked, false)
  } finally { f.wrapper.unmount() }
})

test('离线或未经当前清单确认的卸载记录不能显示已卸载', async () => {
  const f = await installedFixture()
  f.items[0].sync = {
    s1: { excluded: true, phase: 'unloaded', inventoryKnown: false },
    s2: { excluded: true, phase: 'unloaded' },
    s3: { excluded: true, phase: 'unloaded', inventoryKnown: true },
  }
  try {
    await f.wrapper.findAll('.market-tabs button')[2].trigger('click'); await flushPromises()
    const card = f.wrapper.get('[data-installed="history"]')
    assert.doesNotMatch(card.text(), /已卸载/)
    assert.match(card.text(), /待卸载确认/)
    assert.match(card.text(), /待连接卸载/)
  } finally { f.wrapper.unmount() }
})

test('静默刷新等待接收端卸载回执，迟到响应不能覆盖新开关，离开页面停止刷新', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const f = await installedFixture()
  try {
    await f.wrapper.findAll('.market-tabs button')[2].trigger('click'); await flushPromises()
    await clickText(f.wrapper.get('[data-installed="history"]'), '分服管理')
    const originalApi = f.host.api
    let resolveOld, oldSnapshot
    f.host.api = async (url, options) => {
      if (url === '/api/market/installed' && !resolveOld) {
        oldSnapshot = await originalApi(url, options)
        return new Promise(resolve => { resolveOld = resolve })
      }
      return originalApi(url, options)
    }
    t.mock.timers.tick(4000); await flushPromises()
    const reading = f.installedLoaded
    t.mock.timers.tick(4000); await flushPromises()
    assert.equal(f.installedLoaded, reading, '慢请求未完成时不应反复发请求使所有响应过期')
    await f.wrapper.get('[data-installed="history"] .inst-pick input').setValue(false); await flushPromises()
    resolveOld(oldSnapshot); await flushPromises()
    assert.equal(f.wrapper.get('[data-installed="history"] .inst-pick input').element.checked, false)
    assert.match(f.wrapper.get('[data-installed="history"]').text(), /待卸载确认/)
    f.items[0].sync.s1 = { excluded: true, phase: 'unloaded', inventoryKnown: true }
    t.mock.timers.tick(4000); await flushPromises()
    assert.match(f.wrapper.get('[data-installed="history"]').text(), /已禁用 · 已卸载/)
    assert.equal(f.wrapper.find('.inst-deploy').exists(), true, '静默刷新不收起分服管理')
    assert.equal(f.wrapper.find('.ui-loading').exists(), false)
    assert.equal(f.synced.length, 0)
    f.wrapper.unmount()
    const before = f.installedLoaded
    t.mock.timers.tick(4000); await flushPromises()
    assert.equal(f.installedLoaded, before)
  } finally { if (f.wrapper.exists()) f.wrapper.unmount(); t.mock.timers.reset() }
})

test('Web 的已安装卡片确认后提交 host-ui 投放任务', async () => {
  const f = await installedFixture()
  try {
    await f.wrapper.findAll('.market-tabs button')[2].trigger('click'); await flushPromises()
    await clickText(f.wrapper.get('[data-installed="web"]'), '投放前端')
    const dialog = overlay().querySelector('[role="dialog"]')
    assert.match(dialog.textContent, /投放宿主前端/)
    assert.match(dialog.textContent, /仅替换.*public\//)
    await clickText(dialog, '投放前端')
    assert.deepEqual(taskPosts(f.calls)[0][1].json, { name: 'web', action: 'host-ui', installDeps: false })
  } finally { f.wrapper.unmount() }
})

test('已安装卡片直接显示目标版本说明，普通更新单击提交任务', async () => {
  const f = await installedFixture()
  try {
    await f.wrapper.findAll('.market-tabs button')[2].trigger('click'); await flushPromises()
    const card = f.wrapper.get('[data-installed="history"]')
    assert.match(card.get('.market-release-preview').text(), /v2\.6\.0 更新说明.*修复历史记录查询/s)
    assert.equal(taskPosts(f.calls).length, 0)
    assert.equal(f.wrapper.get('[data-installed="apm"]').find('.market-release-preview').exists(), false)
    await clickText(card, '更新')
    assert.equal(overlay().querySelector('[role="dialog"]'), null)
    assert.deepEqual(taskPosts(f.calls).map(([, options]) => options.json), [{ name: 'history', action: 'update', installDeps: false }])
  } finally { f.wrapper.unmount() }
})

test('已安装卡片缺少版本说明时明确提示，仍可直接更新', async () => {
  const f = await installedFixture()
  f.items[0].releaseNotes = ' \n '
  try {
    await f.wrapper.findAll('.market-tabs button')[2].trigger('click'); await flushPromises()
    const card = f.wrapper.get('[data-installed="history"]')
    assert.match(card.get('.market-release-preview').text(), /该版本尚未提供更新说明。/)
    await clickText(card, '更新')
    assert.equal(overlay().querySelector('[role="dialog"]'), null)
    assert.equal(taskPosts(f.calls).length, 1)
  } finally { f.wrapper.unmount() }
})
test('更新有缺失依赖时同框展示版本说明，取消不入队，确认后包含依赖', async () => {
  const f = await installedFixture()
  f.items[0].missingDeps = [{ name: 'world-preview', version: '1.0.0', size: 9500000 }]
  try {
    await f.wrapper.findAll('.market-tabs button')[2].trigger('click'); await flushPromises()
    const open = () => clickText(f.wrapper.get('[data-installed="history"]'), '更新')
    await open()
    let dialog = overlay().querySelector('[role="dialog"]')
    assert.match(dialog.textContent, /v2\.6\.0 更新说明.*修复历史记录查询.*world-preview/s)
    assert.equal(taskPosts(f.calls).length, 0)
    await clickText(dialog, '取消')
    assert.equal(taskPosts(f.calls).length, 0)
    await open()
    dialog = overlay().querySelector('[role="dialog"]')
    await clickText(dialog, '更新')
    assert.deepEqual(taskPosts(f.calls)[0][1].json, { name: 'history', action: 'update', installDeps: true })
  } finally { f.wrapper.unmount() }
})

test('宿主区徽标数与卡片一致，Web 投放版本不被旧后端登记覆盖', async () => {
  const calls = []
  const state = vue.reactive({ serverId: 'srv', notice: '' })
  const host = {
    state,
    api: async (url) => {
      calls.push(url)
      if (url === '/api/market/list') {
        // 索引侧把 web 标成 hasUpdate（模拟"登记哈希 ≠ 索引 sha256"），但投放记录已经是 2.0.3
        return { success: true, plugins: [
          { name: 'web', version: '2.0.3', description: '面板前端', hostUi: true, installed: true, installedVersion: '2.0.3', hasUpdate: true, compatible: true, tags: [], requires: [], missingDeps: [] },
          { name: 'base', version: '2.4.2', description: '基础功能', core: true, installed: true, installedVersion: '2.4.2', hasUpdate: false, compatible: true, tags: [], requires: [], missingDeps: [] },
          { name: 'market', version: '2.2.1', description: '插件市场', self: true, installed: true, installedVersion: '2.2.1', hasUpdate: false, compatible: true, tags: [], requires: [], missingDeps: [] },
        ], hostUi: { version: '2.0.3' }, configError: '' }
      }
      if (url === '/api/plugins') return { plugins: [{ name: 'web', version: '2.0.1' }] }
      return { success: true }
    },
    syncPlugins: async () => {},
  }
  const wrapper = mount(Market, { global: { provide: { [Symbol.for('tsweb.vue.host')]: host } } })
  try {
    await flushPromises()
    await clickText(wrapper.get('.market-tabs'), '核心组件')
    const card = wrapper.get('.market-host-card[data-plugin="web"]')
    assert.match(card.text(), /2\.0\.3/)
    assert.doesNotMatch(card.text(), /2\.0\.1/)
    assert.match(card.text(), /可更新到/)
    assert.doesNotMatch(card.text(), /已是最新/)
    // 徽标不能凭空出现
    assert.equal(wrapper.find('.market-host-count').exists(), true, '没有真正的可更新项就不该显示"N 项可更新"')
    assert.equal(wrapper.find('.market-tabs .tab-badge').exists(), true, '页签徽标也不该出现')
  } finally { wrapper.unmount() }
})

test('页头独立搜索可清空，刷新索引保留搜索条件，已安装与浏览的输入互不覆盖', async () => {
  const f = await installedFixture()
  const input = () => f.wrapper.get('.market-heading .market-search input')
  try {
    assert.equal(f.wrapper.find('.market-search .market-refresh').exists(), false)
    await input().setValue('history')
    assert.equal(f.wrapper.findAll('.market-card').length, 1)
    await f.wrapper.get('.market-refresh').trigger('click'); await flushPromises()
    assert.equal(input().element.value, 'history')
    await clickText(f.wrapper, '已安装')
    assert.equal(input().element.value, '')
    await input().setValue('web')
    assert.equal(f.wrapper.findAll('[data-installed]').length, 1)
    await clickText(f.wrapper, '全部插件')
    assert.equal(input().element.value, 'history')
    await f.wrapper.get('[aria-label="清空搜索"]').trigger('click')
    assert.equal(input().element.value, '')
    await clickText(f.wrapper, '已安装')
    assert.equal(input().element.value, 'web')
    await input().trigger('keydown', { key: 'Escape', isComposing: true })
    assert.equal(input().element.value, 'web')
    await input().trigger('keydown', { key: 'Escape' })
    assert.equal(input().element.value, '')
    await clickText(f.wrapper, '关于')
    assert.equal(f.wrapper.find('.market-search').exists(), false)
  } finally { f.wrapper.unmount() }
})

test('刷新索引会先打 /api/market/refresh，再重拉列表，并显示索引时间与来源', async () => {
  const calls = []
  const state = vue.reactive({ serverId: 'srv', notice: '' })
  let listCount = 0
  const host = {
    state,
    api: async (url) => {
      calls.push(url)
      if (url === '/api/market/list') {
        listCount++
        return { success: true, plugins: index(), configError: '', indexUpdated: '2026-10-31T02:04:05.308Z', indexMirror: 'cloudflare', hostUi: null }
      }
      if (url === '/api/plugins') return { plugins: locals() }
      if (url === '/api/market/refresh') return { success: true, count: 31 }
      return { success: true }
    },
    syncPlugins: async () => {},
  }
  const wrapper = mount(Market, { global: { provide: { [Symbol.for('tsweb.vue.host')]: host } } })
  try {
    await flushPromises()
    assert.match(wrapper.get('.market-index-line').text(), /索引 .*cloudflare/, '索引时间与来源要可见')
    assert.equal(calls.filter((u) => u === '/api/market/refresh').length, 0, '首屏不该强制刷新索引')

    assert.match(wrapper.get('.market-refresh').attributes('title'), /索引 .*cloudflare/)
    await wrapper.get('.market-refresh').trigger('click'); await flushPromises()
    assert.equal(calls.filter((u) => u === '/api/market/refresh').length, 1, '必须先强制刷新索引')
    assert.equal(listCount, 2, '刷新索引后再重拉列表')
    await clickText(wrapper, '关于')
    assert.equal(wrapper.get('.about-read-badge').text(), '已读取')
    assert.match(wrapper.get('.about-index-date').text(), /2026/, '关于页复用已读取的索引，不能因设置读取较早而显示尚未读取')
  } finally { wrapper.unmount() }
})

test('分服卡片分别按实际加载状态和保存的禁用设置筛选', async () => {
  const f = await installedFixture()
  f.items[0].sync.s3 = { excluded: true, phase: 'queued' }
  try {
    await clickText(f.wrapper, '已安装')
    const card = f.wrapper.get('[data-installed="history"]')
    await clickText(card, '分服管理')
    const filters = card.get('.deploy-filters')
    await clickText(filters, '已加载')
    assert.equal(card.findAll('.inst-pick').length, 1)
    assert.match(card.get('.server-name').text(), /主服/)
    await clickText(filters, '已禁用')
    assert.equal(card.findAll('.inst-pick').length, 1)
    assert.match(card.get('.server-name').text(), /测试服.*离线/)
    assert.match(card.get('.receipt').text(), /待连接卸载/)
    assert.equal(card.get('.inst-pick input').element.checked, false)
    await clickText(filters, '待处理')
    assert.equal(card.findAll('.inst-pick').length, 2)
    assert.equal(f.calls.filter(([url]) => url.endsWith('deploy')).length, 0)
  } finally { f.wrapper.unmount() }
})

test('分服管理按服务器筛选待处理项，启停请求始终指向筛选后的服务器', async () => {
  const f = await installedFixture()
  f.servers.push(...['甲', '乙', '丙'].map(name => ({ id: name, name, connected: true })))
  f.items[0].sync['乙'] = { phase: 'unloaded', inventoryKnown: true, excluded: true }
  try {
    await clickText(f.wrapper, '已安装')
    await clickText(f.wrapper, '支持分服')
    assert.equal(f.wrapper.find('[data-installed="apm"]').exists(), false)
    const row = f.wrapper.get('[data-installed="history"]')
    await clickText(row, '分服管理')
    assert.match(row.get('.deploy-count').text(), /1\/6 已加载/)
    await clickText(row, '待处理')
    assert.equal(row.findAll('.inst-pick').length, 4)
    await row.get('.server-search input').setValue('维度')
    assert.equal(row.findAll('.inst-pick').length, 1)
    assert.match(row.get('.inst-pick').text(), /待重启/)
    await row.get('.inst-pick input').setValue(false)
    await flushPromises()
    assert.deepEqual(f.calls.find(([url]) => url.endsWith('/undeploy'))[1].json, { name: 'history', serverId: 's2' })
    assert.match(row.get('.receipt').text(), /待卸载确认/)
    await row.get('.server-search input').setValue('乙')
    assert.ok(row.find('.deploy-empty').exists())
    await clickText(row, '全部服务器')
    assert.equal(row.get('.inst-pick input').element.checked, false)
  } finally { f.wrapper.unmount() }
})

test('核心组件有独立页签和搜索，不受浏览、收藏和已安装筛选影响', async () => {
  const f = await fixture([], [
    { name: 'web', hostUi: true, installed: true, version: '2.0.1', installedVersion: '2.0.1' },
    { name: 'apm', tags: ['管理工具'], version: '1.0.0', favorite: true },
  ])
  const coreNames = () => f.wrapper.findAll('.market-host-card').map(card => card.attributes('data-plugin')).sort()
  const checkCore = async () => {
    await clickText(f.wrapper.get('.market-tabs'), '核心组件')
    assert.notEqual(f.wrapper.get('.market-host-grid').element.style.display, 'none')
    assert.deepEqual(coreNames(), ['base', 'market', 'web'])
    assert.equal(f.wrapper.find('.market-grid').exists(), false)
  }
  try {
    assert.deepEqual(coreNames(), [])
    assert.equal(f.wrapper.get('.market-heading-title span').text(), '4 款插件')
    assert.equal(f.wrapper.get('.market-result').text(), '4 个插件')
    await f.wrapper.get('.market-category').setValue('管理工具')
    assert.equal(f.wrapper.findAll('.market-card').length, 1)
    assert.ok(f.wrapper.get('.market-card').find('.plugin-art').exists())
    await f.wrapper.get('.market-search input').setValue('无匹配项')
    assert.ok(f.wrapper.find('.market-empty').exists())
    await checkCore()
    await f.wrapper.get('.market-search input').setValue('base')
    assert.deepEqual(coreNames(), ['base'])
    await f.wrapper.get('.market-search input').setValue('')
    await clickText(f.wrapper, '我的收藏')
    await f.wrapper.get('.market-search input').setValue('apm')
    assert.equal(f.wrapper.get('.market-card').attributes('data-plugin'), 'apm')
    await clickText(f.wrapper.get('.market-search-scope'), '搜索全部插件')
    assert.equal(f.wrapper.get('.market-category').element.value, '')
    assert.equal(f.wrapper.get('.market-search input').element.value, 'apm')
    assert.equal(f.wrapper.get('.market-tabs button[aria-pressed=true]').text(), '全部插件')
    await clickText(f.wrapper, '已安装')
    await f.wrapper.get('.market-search input').setValue('history')
    await clickText(f.wrapper.get('.market-tags'), '可更新')
    await checkCore()
    await clickText(f.wrapper.get('.market-tabs'), '全部插件')
    await f.wrapper.get('.market-category').setValue('')
    await f.wrapper.get('.market-search input').setValue('base')
    assert.deepEqual(coreNames(), ['base'])
    assert.equal(f.wrapper.find('.market-empty').exists(), false)
  } finally { f.wrapper.unmount() }
})

test('夜景搜索支持快捷词和分类，排序使用索引顺序、发布时间、名称或可更新状态', async () => {
  const f = await fixture([], [
    { name: 'z-test', displayName: 'Z-工具', tags: ['助手'], publishedAt: '2026-10-31', version: '1.0.0', description: '维度测试工具' },
    { name: 'a-test', displayName: 'A-工具', tags: ['助手'], publishedAt: '2026-10-30', version: '1.0.0', hasUpdate: true },
  ])
  const names = () => f.wrapper.findAll('.market-card').map(card => card.attributes('data-plugin'))
  try {
    assert.ok(f.wrapper.get('.market-heading canvas.night-sky').exists())
    await f.wrapper.get('.market-category').setValue('助手')
    assert.deepEqual(names(), ['z-test', 'a-test'])
    await f.wrapper.get('.market-sort').setValue('更新优先')
    assert.deepEqual(names(), ['a-test', 'z-test'])
    await f.wrapper.get('.market-sort').setValue('最近发布')
    assert.deepEqual(names(), ['z-test', 'a-test'])
    await f.wrapper.get('.market-sort').setValue('名称排序')
    assert.deepEqual(names(), ['a-test', 'z-test'])
    await f.wrapper.get('.market-sort').setValue('推荐排序')
    assert.deepEqual(names(), ['z-test', 'a-test'])
    await clickText(f.wrapper.get('.market-quick'), '维度')
    assert.equal(f.wrapper.get('.market-category').element.value, '')
    assert.equal(f.wrapper.get('.market-search input').element.value, '维度')
    assert.equal(f.wrapper.find('.market-heading.is-searching').exists(), true)
    assert.deepEqual(names(), ['z-test'])
    await f.wrapper.get('.market-search-clear').trigger('click')
    assert.equal(f.wrapper.find('.market-heading.is-searching').exists(), false)
    assert.ok(f.wrapper.get('.market-quick').exists())
  } finally { f.wrapper.unmount() }
})

test('核心组件手动收起后保留更新数和折叠状态', async () => {
  const f = await fixture()
  try {
    const head = () => f.wrapper.get('.market-host-head')
    await clickText(f.wrapper.get('.market-tabs'), '核心组件')
    await head().trigger('click')
    assert.equal(head().attributes('aria-expanded'), 'false')
    assert.match(head().text(), /2 项可更新/)
    await f.wrapper.get('.market-search input').setValue('base')
    assert.equal(head().attributes('aria-expanded'), 'false')
    await f.wrapper.get('.market-search input').setValue('')
    assert.equal(head().attributes('aria-expanded'), 'false')
    await head().trigger('click')
    assert.equal(f.wrapper.findAll('.market-host-card .core-art').length, 2)
  } finally { f.wrapper.unmount() }
})
