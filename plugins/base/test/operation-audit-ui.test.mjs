import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { JSDOM } from 'jsdom'
const dom = new JSDOM('<html><body><div id="tsweb-overlays"></div></body></html>', { url: 'http://localhost/' }).window
for (const key of ['window', 'document', 'Document', 'ShadowRoot', 'Element', 'HTMLElement', 'SVGElement', 'Node', 'Event'])
  Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom : dom[key] })
let mount, flushPromises, reactive, Audit
before(async () => {
  const { build } = await import('vite'), { default: vue } = await import('@vitejs/plugin-vue')
  await build({ configFile: false, plugins: [vue()], resolve: { alias: { '@tsweb/client': path.resolve('client/sdk.js') } }, build: {
    outDir: `tmp/operation-audit-ui-${process.pid}`, emptyOutDir: true,
    lib: { entry: path.resolve('plugins/base/test/audit-ui-entry.js'), formats: ['es'], fileName: () => 'view.mjs' },
    rollupOptions: { external: ['vue', 'vue-router'] },
  } })
  ;({ mount, flushPromises } = await import('@vue/test-utils'))
  ;({ reactive } = await import('vue'))
  Audit = (await import(`../../../tmp/operation-audit-ui-${process.pid}/view.mjs`)).default
})
const response = () => ({ rows: [{ id: '1', ts: '2026-11-07T04:00:00Z', source: 'panel', event: 'base.change', actor: 'root', serverId: '', level: 'info', details: { outcome: '成功响应' } }],
  total: 80, stats: { byLevel: { info: 80, warn: 0, error: 0 }, recentAlerts: 0 }, choices: {
    sources: ['panel'], events: ['base.change'], servers: ['a'], categories: [
      { name: '玩家管理', actions: ['封禁玩家', '解封玩家'] },
      { name: '反作弊与风控', actions: ['更新反作弊配置'] },
      { name: '玩法与界面', actions: ['更新状态面板'] },
    ],
  },
  captureEnabled: true, warnings: [], invalidLines: 0 })
function fixture({ allowed = true, api = async () => response() } = {}) {
  const calls = [], state = reactive({ allowed })
  const host = { state, canFeature: () => state.allowed, api: async (url, options) => { calls.push([url, options]); return api(url, options) } }
  const wrapper = mount(Audit, { attachTo: document.body, global: { provide: { [Symbol.for('tsweb.vue.host')]: host } } })
  return { wrapper, calls, state }
}
async function choose(f, label, value) {
  await f.wrapper.get('[aria-label="' + label + '"]').trigger('click')
  await flushPromises()
  const option = document.querySelector('.audit-menu [role="option"][data-value="' + value + '"]')
  assert.ok(option, label + ' - ' + value)
  option.click()
  await flushPromises()
}
test('non-superadmin sees an explicit restriction, no audit data and no requests', async () => {
  const f = fixture({ allowed: false })
  try { await flushPromises(); assert.equal(f.calls.length, 0); assert.match(f.wrapper.text(), /仅限 superadmin/); assert.equal(f.wrapper.find('table').exists(), false) }
  finally { f.wrapper.unmount() }
})
test('query, global filtering, paging, reset and detail are functional; selected server does not scope the global audit', async () => {
  const f = fixture()
  try {
    await flushPromises(); assert.equal(f.wrapper.findAll('tbody tr').length, 1)
    await f.wrapper.get('[aria-label="审计关键词"]').setValue('bob')
    await choose(f, '审计来源', 'panel')
    await f.wrapper.get('form').trigger('submit'); await flushPromises()
    let url = new URL(f.calls.at(-1)[0], 'http://localhost')
    assert.equal(url.searchParams.get('q'), 'bob'); assert.equal(url.searchParams.get('source'), 'panel')
    assert.equal(url.searchParams.has('serverId'), false)
    await f.wrapper.findAll('button').find(button => button.text() === '下一页').trigger('click'); await flushPromises()
    assert.equal(new URL(f.calls.at(-1)[0], 'http://localhost').searchParams.get('page'), '2')
    await f.wrapper.get('[aria-label="查看审计详情 base.change"]').trigger('click'); await flushPromises()
    assert.match(document.querySelector('[role="dialog"]').textContent, /成功响应/)
    await f.wrapper.findAll('button').find(button => button.text() === '重置').trigger('click'); await flushPromises()
    url = new URL(f.calls.at(-1)[0], 'http://localhost'); assert.equal(url.searchParams.get('page'), '1'); assert.equal(url.searchParams.has('q'), false)
    f.state.allowed = false; await flushPromises()
    assert.equal(f.wrapper.find('table').exists(), false); assert.equal(document.querySelector('[role="dialog"]'), null)
  } finally { f.wrapper.unmount() }
})

test('bulk anti-cheat detail searches beyond first page and filters by change kind',async()=>{
  const data=response()
  data.rows[0].event='anti-cheat.post.anticheat.item.config'
  data.rows[0].details.changes=Array.from({length:125},(_,i)=>({field:'item.'+i,kind:'set',label:'物品 '+i,before:1,after:2}))
  data.rows[0].details.changes.push({field:'item.75',kind:'remove',label:'坠落之星',before:500})
  const f=fixture({api:async()=>data})
  try {
    await flushPromises()
    await f.wrapper.get('.audit-open button').trigger('click')
    await flushPromises()
    const rows=()=>document.querySelectorAll('.audit-change')
    assert.equal(rows().length,60)
    document.querySelector('.change-more').click()
    await flushPromises()
    assert.equal(rows().length,120)
    const input=document.querySelector('.change-filter input')
    input.value='坠落之星'
    input.dispatchEvent(new Event('input'))
    await flushPromises()
    assert.equal(rows().length,1)
    assert.match(rows()[0].textContent,/500已删除/)
    Array.from(document.querySelectorAll('.change-filter button')).find(b=>b.textContent==='修改').click()
    await flushPromises()
    assert.equal(rows().length,0)
  } finally { f.wrapper.unmount() }
})

test('field comparison preserves false and zero values, missing before and withdrawal of permission', async () => {
  const data = response()
  Object.assign(data.rows[0].details, { state: 'confirmed', evidenceLabel: '已确认', changes: [
    { field: 'enabled', label: '启用状态', before: false, after: true },
    { field: 'width', label: '间距', after: 0 },
    { field: 'member', label: '成员', kind: 'remove', before: 'Alice' },
  ] })
  const f = fixture({ api: async url => url.endsWith('/stats') ? { frequency: [{ days: 7, entries: [
    { plugin: 'base', action: '测试记录', serverId: 'A', total: 2, activeDays: 1, failed: 0, partial: 0, pending: 0, missing: 0 },
  ] }] } : data })
  try {
    await flushPromises()
    await choose(f, '变更情况', 'changed')
    assert.equal(new URL(f.calls.at(-1)[0], 'http://localhost').searchParams.get('change'), 'changed')
    await f.wrapper.get('.audit-open button').trigger('click')
    await flushPromises()
    const changes = document.querySelector('.audit-diff').textContent
    assert.match(changes, /启用状态关闭开启/)
    assert.match(changes, /间距原值未知0/)
    assert.match(changes, /成员Alice已删除/)
    const tabs = document.querySelectorAll('.audit-tabs [role=tab]')
    assert.equal(tabs.length, 2)
    tabs[1].click()
    await flushPromises()
    assert.equal(document.querySelector('.audit-diff'), null)
    assert.equal(JSON.parse(document.querySelector('.audit-json pre').textContent).changes[0].before, false)
    assert.equal(tabs[1].getAttribute('aria-selected'), 'true')
    tabs[0].click()
    await flushPromises()
    assert.ok(document.querySelector('.audit-diff'))
    await f.wrapper.get('.audit-reset').trigger('click')
    await flushPromises()
    await f.wrapper.get('.audit-rank').trigger('click')
    await flushPromises()
    assert.match(document.querySelector('.audit-rank-row').textContent, /测试记录.*2 次/)
    f.state.allowed = false
    await flushPromises()
    assert.equal(document.querySelector('[role="dialog"]'), null)
  } finally { f.wrapper.unmount() }
})
test('the list and filter lead with the business action, keeping technical IDs in details', async () => {
  const data = response()
  data.choices.actions = ['封禁玩家', '解封玩家', '更新状态面板', '更新反作弊配置']
  Object.assign(data.rows[0], { title: '封禁玩家', summary: '限时 2 小时 · 违规', target: '小明' })
  const f = fixture({ api: async () => data })
  try {
    await flushPromises()
    assert.equal(f.wrapper.get('tbody strong').text(), '封禁玩家')
    assert.match(f.wrapper.get('tbody').text(), /小明.*限时 2 小时/)
    assert.doesNotMatch(f.wrapper.get('tbody').text(), /面板操作|base\.change/)
    await choose(f, '审计动作', '封禁玩家')
    await f.wrapper.get('form').trigger('submit'); await flushPromises()
    assert.equal(new URL(f.calls.at(-1)[0], 'http://localhost').searchParams.get('action'), '封禁玩家')
    await f.wrapper.get('[aria-label="查看审计详情 封禁玩家"]').trigger('click'); await flushPromises()
    assert.match(document.querySelector('[role="dialog"]').textContent, /封禁玩家.*小明.*限时 2 小时.*base\.change/)
  } finally { f.wrapper.unmount() }
})

test('category restricts available actions, and switching categories clears an incompatible action', async () => {
  const f = fixture()
  try {
    await flushPromises()
    assert.equal(f.wrapper.find('select').exists(), false)
    await choose(f, '审计分类', '玩家管理')
    await f.wrapper.get('[aria-label="审计动作"]').trigger('click')
    await flushPromises()
    const menu = document.querySelector('.audit-menu')
    assert.match(menu.textContent, /解封玩家/)
    assert.doesNotMatch(menu.textContent, /更新反作弊配置/)
    const input = menu.querySelector('input')
    input.value = '解封'
    input.dispatchEvent(new Event('input'))
    await flushPromises()
    assert.equal(menu.querySelectorAll('[role="option"]').length, 1)
    menu.querySelector('[role="option"]').click()
    await flushPromises()
    const params = () => new URL(f.calls.at(-1)[0], 'http://localhost').searchParams
    assert.equal(params().get('action'), '解封玩家')
    assert.equal(params().get('category'), '玩家管理')
    await choose(f, '审计分类', '玩法与界面')
    assert.equal(params().has('action'), false)
    await choose(f, '审计动作', '更新状态面板')
    assert.equal(params().get('action'), '更新状态面板')
    await choose(f, '审计每页条数', '50')
    assert.equal(params().get('pageSize'), '50')
  } finally { f.wrapper.unmount() }
})
test('action filters combine with actor and time and can be individually removed', async () => {
  const f = fixture()
  const params = () => new URL(f.calls.at(-1)[0], 'http://localhost').searchParams
  const click = async text => {
    await f.wrapper.findAll('button').find(b => b.text() === text).trigger('click')
    await flushPromises()
  }
  try {
    await flushPromises()
    await choose(f, '审计动作', '封禁玩家')
    await click('仅看异常')
    await click('root')
    await choose(f, '时间范围', 'day')
    await flushPromises()
    assert.equal(params().get('level'), 'alerts')
    assert.equal(params().get('actor'), 'root')
    assert.equal(params().get('action'), '封禁玩家')
    assert.ok(Math.abs(Date.parse(params().get('timeFrom')) - (Date.now() - 86400000)) < 3000)
    await f.wrapper.get('[title="移除筛选 封禁玩家"]').trigger('click')
    await flushPromises()
    assert.equal(params().has('action'), false)
    assert.equal(params().get('actor'), 'root')
    await click('重置')
    assert.deepEqual([...params().keys()], ['page', 'pageSize'])
    await choose(f, '时间范围', 'custom')
    await f.wrapper.get('[aria-label="审计开始时间"]').setValue('2026-12-12T12:00')
    await f.wrapper.get('[aria-label="审计结束时间"]').setValue('2026-12-11T11:00')
    await f.wrapper.get('form').trigger('submit')
    assert.match(f.wrapper.text(), /开始时间不能晚于结束时间/)
    await f.wrapper.get('[aria-label="审计结束时间"]').setValue('2026-12-12T13:00')
    await f.wrapper.get('form').trigger('submit')
    await flushPromises()
    assert.equal(Date.parse(params().get('timeTo')) - Date.parse(params().get('timeFrom')), 3659999)
  } finally { f.wrapper.unmount() }
})

test('read failures expose retry; partial data and unavailable capture show explicit warnings', async () => {
  let fail = true
  const f = fixture({ api: async () => { if (fail) throw new Error('磁盘读取失败'); return { ...response(), invalidLines: 2, captureEnabled: false, writeError: '审计落盘失败', warnings: ['vote：读取失败'] } } })
  try {
    await flushPromises(); assert.match(f.wrapper.text(), /磁盘读取失败/)
    fail = false
    await f.wrapper.findAll('button').find(button => button.text() === '重试').trigger('click'); await flushPromises()
    for (const text of ['当前账户核心尚未支持集中采集', '审计落盘失败', 'vote：读取失败', '跳过 2 条']) assert.ok(f.wrapper.text().includes(text))
    assert.ok(f.wrapper.text().includes('通过市场热更新配套账户核心'))
    assert.ok(!f.wrapper.text().includes('重启面板'))
  } finally { f.wrapper.unmount() }
})
