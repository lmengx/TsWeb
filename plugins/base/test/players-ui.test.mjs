import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { JSDOM } from 'jsdom'
const dom = new JSDOM('<html><body><div id="tsweb-overlays"></div></body></html>', { url: 'http://localhost/' }).window
for (const key of ['window', 'document', 'Document', 'ShadowRoot', 'Element', 'HTMLElement', 'SVGElement', 'Node', 'Event', 'history', 'location'])
  Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom : dom[key] })
let mount, flushPromises, reactive, createRouter, createMemoryHistory, Players, Detail, DuplicateIps
before(async () => {
  const { build } = await import('vite'), { default: vue } = await import('@vitejs/plugin-vue')
  await build({ configFile: false, logLevel: 'error', plugins: [vue()], resolve: { alias: { '@tsweb/client': path.resolve('client/sdk.js') } }, build: {
    outDir: `tmp/players-ui-${process.pid}`, emptyOutDir: true,
    lib: { entry: path.resolve('plugins/base/test/players-ui-entry.js'), formats: ['es'], fileName: () => 'view.mjs' },
    rollupOptions: { external: ['vue', 'vue-router'] },
  } })
  ;({ mount, flushPromises } = await import('@vue/test-utils'))
  ;({ reactive } = await import('vue'))
  ;({ createRouter, createMemoryHistory } = await import('vue-router'))
  ;({ default: Players, Detail, DuplicateIps } = await import(`../../../tmp/players-ui-${process.pid}/view.mjs`))
})
test('player detail displays each device and recognizes a ban on a non-primary UUID', async t => {
  t.mock.method(globalThis, 'fetch', async () => ({ json: async () => ({ list: [], dict: {} }) }))
  const state = reactive({ serverId: 'managed', disposing: [] })
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/s/players/:username', component: Detail }] })
  await router.push('/s/players/Alice')
  const host = { state, registry: { pages: [] }, leaveGuards: new Set(), canAction: () => false, canFeature: () => false,
    async api(url) {
      if (url === '/api/base/bans/list')
        return { bans: [{ identifier: 'uuid:OLDER-DEVICE', ticket: 1, permanent: true, startMs: 1000 }] }
      if (url.includes('/by-name/detail')) {
        const devices = state.serverId === 'managed' ? { uuid: 'latest-device', uuids: ['older-device', 'latest-device'] }
          : state.serverId === 'local' ? { uuid: 'local-device' } : { devicesAvailable: false, uuids: [], uuid: '' }
        return { document: { exists: false, account: { id: 7, username: 'Alice', ...devices } } }
      }
      return { users: [], total: 0 }
    } }
  const wrapper = mount({ template: '<router-view />' }, { global: { plugins: [router], provide: { [Symbol.for('tsweb.vue.host')]: host } } })
  t.after(() => wrapper.unmount())
  await flushPromises()
  assert.equal(wrapper.findAll('.uuid-box').length, 2)
  assert.equal(wrapper.find('.ban-status-badge').exists(), true)
  state.serverId = 'local'
  await flushPromises()
  assert.equal(wrapper.findAll('.uuid-box').length, 1)
  assert.equal(wrapper.find('.ban-status-badge').exists(), false)
  state.serverId = 'unavailable'
  await flushPromises()
  assert.equal(wrapper.findAll('.uuid-box').length, 0)
  assert.match(wrapper.text(), /维度设备清单暂不可用/)
})

test('association view reads both game and legacy group fields and shows incomplete mappings', async t => {
  const state = reactive({ serverId: 'duplicateips' })
  const host = { state, api: async () => ({ [state.serverId]: [{ accounts: [{ username: 'Alice' }, { username: 'Bob' }] }], unmappedAccounts: 1 }) }
  const wrapper = mount(DuplicateIps, { global: { provide: { [Symbol.for('tsweb.vue.host')]: host } } })
  t.after(() => wrapper.unmount())
  for (const key of ['duplicateips', 'groups']) {
    state.serverId = key
    await flushPromises()
    assert.deepEqual(wrapper.findAll('.badge').map(a => a.text()), ['Alice', 'Bob'])
    assert.match(wrapper.text(), /1 个账号缺少维度设备映射/)
  }
})

const playerRows = [{ ID: 1, Username: 'Alice', IsOnline: true }, { ID: 2, Username: 'Bob', IsOnline: false }]
async function fixture({ allowed = true, api, unverifiedApi } = {}) {
  const calls = [], state = reactive({ serverId: 'a', allowed })
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/s/players', component: {} }, { path: '/s/players/:username', component: {} }] })
  await router.push('/s/players')
  const host = { state, canAction: id => !id.startsWith('dimensions.') && state.allowed,
    canFeature: id => id === 'base:player-detail' || state.allowed,
    api: async (url, options) => {
      calls.push([url, options, state.serverId])
      if (url === '/api/base/players/unverified') return unverifiedApi ? unverifiedApi(state.serverId) : { players: [] }
      if (url.includes('/lookup')) return { qq: { Alice: '123456' } }
      return api ? api(url, options, state.serverId) : { users: playerRows, total: 201, onlineCount: 1 }
    },
  }
  const wrapper = mount(Players, { attachTo: document.body, global: { plugins: [router], provide: { [Symbol.for('tsweb.vue.host')]: host } } })
  await flushPromises()
  return { wrapper, calls, state, router }
}
const button = (f, text) => f.wrapper.findAll('button').find(node => node.text() === text)
const lastList = f => new URL(f.calls.filter(([url]) => url.includes('/players/list')).at(-1)[0], 'http://localhost')

const pendingSessions = [
  { index: 3, nickname: '未注册角色', ip: '203.0.113.3', uuid: 'new', hasAccount: false, accountName: null, state: 2, stateText: '正在接收角色信息', group: 'guest' },
  { index: 8, nickname: '待验证角色', ip: '198.51.100.8', uuid: 'existing', hasAccount: true, accountName: '待验证角色', state: 10, stateText: '已进入世界', group: 'guest' },
]

test('pending sessions remain separate from account filters and open real session details', async () => {
  const f = await fixture({ unverifiedApi: () => ({ players: pendingSessions }) })
  try {
    assert.equal(f.wrapper.findAll('.unverified-item').length, 2)
    assert.match(f.wrapper.find('.unverified-section').text(), /未注册/)
    assert.match(f.wrapper.find('.unverified-section').text(), /待验证/)
    await f.wrapper.findAll('.filter-option input')[1].setValue(true); await flushPromises()
    assert.equal(f.wrapper.findAll('.unverified-item').length, 2)
    await f.wrapper.findAll('.unverified-item')[1].trigger('click'); await flushPromises()
    const dialog = document.querySelector('[role="dialog"]')
    assert.match(dialog.textContent, /198\.51\.100\.8/)
    assert.match(dialog.textContent, /existing/)
    assert.equal(f.router.currentRoute.value.path, '/s/players')
    dialog.querySelector('.base-dialog-close').click(); await flushPromises()
  } finally { f.wrapper.unmount() }
})

test('an empty pending list stays visible and failure is not displayed as no pending players', async () => {
  let fail = false
  const f = await fixture({ unverifiedApi: () => { if (fail) throw new Error('preview unavailable'); return { players: [] } } })
  try {
    assert.match(f.wrapper.find('.unverified-section').text(), /当前没有未登录或待验证/)
    fail = true
    await button(f, '刷新').trigger('click'); await flushPromises()
    assert.match(f.wrapper.find('.unverified-section [role="alert"]').text(), /preview unavailable/)
    assert.doesNotMatch(f.wrapper.find('.unverified-section').text(), /当前没有未登录或待验证/)
    fail = false
    await button(f, '刷新').trigger('click'); await flushPromises()
    assert.equal(f.wrapper.find('.unverified-section [role="alert"]').exists(), false)
  } finally { f.wrapper.unmount() }
})

test('pending sessions poll every ten seconds, retain last success on error, then disappear after login', async t => {
  let tick, reply = { players: pendingSessions }, fail = false
  t.mock.method(globalThis, 'setInterval', (callback, ms) => { assert.equal(ms, 10000); tick = callback; return 0 })
  const f = await fixture({ unverifiedApi: () => { if (fail) throw new Error('poll unavailable'); return reply } })
  try {
    const initial = f.calls.filter(([url]) => url === '/api/base/players/unverified').length
    fail = true; tick(); await flushPromises()
    assert.equal(f.wrapper.findAll('.unverified-item').length, 2)
    assert.match(f.wrapper.find('.unverified-section').text(), /上次成功加载/)
    fail = false; reply = { players: [] }; tick(); await flushPromises()
    assert.equal(f.wrapper.findAll('.unverified-item').length, 0)
    assert.equal(f.calls.filter(([url]) => url === '/api/base/players/unverified').length, initial + 2)
  } finally { f.wrapper.unmount() }
})

test('server switches clear pending details and reject a slow previous-server response', async () => {
  let resolveOld, count = 0
  const f = await fixture({ unverifiedApi: serverId => {
    if (serverId === 'a' && ++count === 2) return new Promise(resolve => { resolveOld = resolve })
    return { players: serverId === 'a' ? pendingSessions : [{ ...pendingSessions[0], nickname: 'B服角色' }] }
  } })
  try {
    await f.wrapper.find('.unverified-item').trigger('click'); await flushPromises()
    await button(f, '刷新').trigger('click'); await flushPromises()
    f.state.serverId = 'b'; await flushPromises()
    assert.equal(document.querySelector('[role="dialog"]'), null)
    assert.match(f.wrapper.find('.unverified-section').text(), /B服角色/)
    resolveOld({ players: pendingSessions }); await flushPromises()
    assert.doesNotMatch(f.wrapper.find('.unverified-section').text(), /待验证角色/)
    assert.equal(f.wrapper.find('.unverified-section').attributes('aria-busy'), 'false')
  } finally { f.wrapper.unmount() }
})

test('compact filters start collapsed and compose all three filters with page reset', async () => {
  const f = await fixture()
  try {
    assert.equal(f.wrapper.find('details').attributes('open'), undefined)
    assert.equal(f.wrapper.findAll('.filter-option').length, 3)
    assert.equal(f.wrapper.find('.col-select').exists(), false)
    await button(f, '下一页').trigger('click'); await flushPromises()
    assert.equal(lastList(f).searchParams.get('page'), '2')
    for (const input of f.wrapper.findAll('.filter-option input')) await input.setValue(true)
    await flushPromises()
    const query = lastList(f).searchParams
    for (const key of ['hasCharacter', 'onlineOnly', 'qqOnly']) assert.equal(query.get(key), 'true')
    assert.equal(query.get('page'), '1')
    assert.equal(f.wrapper.find('.filter-count').text(), '3')
    await button(f, '清除筛选').trigger('click'); await flushPromises()
    assert.equal(lastList(f).searchParams.has('qqOnly'), false)
    assert.equal(f.wrapper.find('.filter-count').exists(), false)
  } finally { f.wrapper.unmount() }
})

test('QQ filter is disabled without permission and is cleared when access disappears', async () => {
  const f = await fixture()
  try {
    await f.wrapper.findAll('.filter-option input')[2].setValue(true); await flushPromises()
    f.state.allowed = false; await flushPromises()
    assert.equal(f.wrapper.findAll('.filter-option input')[2].element.disabled, true)
    assert.equal(lastList(f).searchParams.has('qqOnly'), false)
  } finally { f.wrapper.unmount() }
})

test('batch selection explains its purpose, supports partial select and clears on exit or server change', async () => {
  const f = await fixture()
  try {
    await button(f, '批量操作').trigger('click')
    assert.match(f.wrapper.find('.batch-bar').text(), /勾选左侧复选框/)
    await f.wrapper.find('tbody .col-select input').setValue(true)
    assert.match(f.wrapper.find('.batch-bar').text(), /已选 1 人/)
    assert.equal(f.wrapper.find('thead input').element.indeterminate, true)
    assert.equal(f.router.currentRoute.value.path, '/s/players')
    await button(f, '退出多选').trigger('click')
    assert.equal(f.wrapper.find('.col-select').exists(), false)
    await button(f, '批量操作').trigger('click')
    await f.wrapper.find('thead input').setValue(true)
    assert.match(f.wrapper.find('.batch-bar').text(), /已选 2 人/)
    f.state.serverId = 'b'; await flushPromises()
    assert.equal(f.wrapper.find('.col-select').exists(), false)
    assert.equal(f.calls.filter(([url]) => url.includes('/players/list')).at(-1)[2], 'b')
  } finally { f.wrapper.unmount() }
})

test('slower previous filter response cannot overwrite the current online result', async () => {
  let resolveOld, count = 0
  const f = await fixture({ api: async () => ++count === 1
    ? new Promise(resolve => { resolveOld = resolve })
    : { users: [{ ID: 5, Username: 'CurrentOnline', IsOnline: true }], total: 1, onlineCount: 1 } })
  try {
    await f.wrapper.findAll('.filter-option input')[1].setValue(true); await flushPromises()
    assert.match(f.wrapper.text(), /CurrentOnline/)
    resolveOld({ users: [{ ID: 1, Username: 'OldOffline', IsOnline: false }], total: 1 })
    await flushPromises()
    assert.doesNotMatch(f.wrapper.text(), /OldOffline/)
    assert.match(f.wrapper.text(), /CurrentOnline/)
  } finally { f.wrapper.unmount() }
})

test('selection remains visible and can be cleared when filters return an empty page', async () => {
  const f = await fixture({ api: async url => new URL(url, 'http://localhost').searchParams.has('onlineOnly')
    ? { users: [], total: 0, onlineCount: 0 } : { users: playerRows, total: 2, onlineCount: 1 } })
  try {
    await button(f, '批量操作').trigger('click')
    await f.wrapper.find('tbody .col-select input').setValue(true)
    await f.wrapper.findAll('.filter-option input')[1].setValue(true); await flushPromises()
    assert.match(f.wrapper.text(), /当前没有在线玩家/)
    assert.match(f.wrapper.find('.batch-bar').text(), /已选 1 人/)
    await button(f, '清除选择').trigger('click')
    assert.match(f.wrapper.find('.batch-bar').text(), /已选 0 人/)
  } finally { f.wrapper.unmount() }
})

test('create and batch dialogs use the same accessible group and duration menus', async () => {
  const f = await fixture({ api: url => url === '/api/base/groups/list'
    ? { groups: [{ GroupName: 'vip' }] }
    : { users: playerRows, total: 2, onlineCount: 1, management: { version: 1, managed: false, shared: false } } })
  async function choose(label, value) {
    await flushPromises()
    const trigger = f.wrapper.get('[role="combobox"][aria-label="' + label + '"]')
    await trigger.trigger('click')
    const menu = document.getElementById(trigger.attributes('aria-controls'))
    const option = menu.querySelector('[role="option"][data-value="' + value + '"]')
    assert.ok(option, label)
    option.click()
    await flushPromises()
    assert.equal(trigger.attributes('aria-expanded'), 'false')
    assert.equal(trigger.text(), option.textContent.trim())
  }
  try {
    await f.wrapper.get('.create-user-btn').trigger('click')
    await choose('权限组', 'vip')
    await choose('权限组', '')
    await f.wrapper.get('.modal-close').trigger('click')
    await button(f, '批量操作').trigger('click')
    await f.wrapper.get('tbody .col-select input').setValue(true)
    await button(f, '改组').trigger('click')
    await choose('目标用户组', 'vip')
    await f.wrapper.get('.modal-close').trigger('click')
    await button(f, '封禁').trigger('click')
    await choose('封禁时长', 'permanent')
    await choose('封禁时长', '600')
  } finally { f.wrapper.unmount() }
})

test('creation and clear-all use an explicit preview, credentials and server, and respect shared mode', async () => {
  let managed = false
  const f = await fixture({ api: (url, options) => {
    if (url === '/api/base/groups/list') return { groups: [{ GroupName: 'default' }] }
    if (options.json?.action === 'preview') return { count: 42, online: 0 }
    if (options.json?.action === 'clearAll') return { archive: 'test_backup', rowsAffected: 42 }
    return { users: playerRows, total: 2, management: { version: 1, managed, shared: managed } }
  } })
  const original = globalThis.confirm
  globalThis.confirm = () => true
  try {
    await f.wrapper.find('.create-user-btn').trigger('click')
    const inputs = f.wrapper.findAll('.modal-dialog input')
    await inputs[0].setValue('NewPlayer')
    await inputs[1].setValue('sample')
    await button(f, '确认创建').trigger('click')
    await flushPromises()
    assert.equal(f.calls.find(([, opts]) => opts?.json?.action === 'create')[1].json.player, 'NewPlayer')
    await f.wrapper.find('.modal-close').trigger('click')
    await f.wrapper.find('.clear-all-data-btn').trigger('click')
    await flushPromises()
    const admin = f.wrapper.findAll('.modal-dialog input')
    await admin[0].setValue('operator')
    await admin[1].setValue('test')
    await button(f, '确认清空全部角色').trigger('click')
    await flushPromises()
    assert.match(f.wrapper.text(), /test_backup/)
    assert.deepEqual(f.calls.find(([, opts]) => opts?.json?.action === 'clearAll')[1].json,
      { username: 'operator', password: 'test', expected: 42, confirmed: true, action: 'clearAll', serverId: 'a' })
    managed = true
    f.state.serverId = 'b'
    await flushPromises()
    assert.equal(f.wrapper.find('.create-user-btn').element.disabled, true)
    assert.equal(f.wrapper.find('.clear-all-data-btn').element.disabled, true)
  } finally { globalThis.confirm = original; f.wrapper.unmount() }
})
