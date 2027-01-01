import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<html><body><div id="tsweb-overlays"></div></body></html>', { url: 'http://localhost/' }).window
for (const key of ['window', 'document', 'Document', 'ShadowRoot', 'Element', 'HTMLElement', 'SVGElement', 'Node', 'Event', 'history', 'location'])
  Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom : dom[key] })
const item = { id: 9, chinese: '木材', english: 'Wood' }
const platform = { id: 19, chinese: '木制平台', english: 'Wood Platform' }
const previousFetch = globalThis.fetch
globalThis.fetch = async () => ({ json: async () => ({ list: [item, platform], dict: { 9: item, 19: platform } }) })
after(() => { globalThis.fetch = previousFetch; dom.close() })

let mount, flushPromises, reactive, createRouter, createMemoryHistory, RouterView, views
before(async () => {
  const { build } = await import('vite'), { default: vue } = await import('@vitejs/plugin-vue')
  await build({ configFile: false, logLevel: 'error', plugins: [vue()], resolve: { alias: { '@tsweb/client': path.resolve('client/sdk.js') } }, build: {
    outDir: `tmp/item-selection-ui-${process.pid}`, emptyOutDir: true,
    lib: { entry: path.resolve('plugins/base/test/item-selection-ui-entry.js'), formats: ['es'], fileName: () => 'views.mjs' },
    rollupOptions: { external: ['vue', 'vue-router'] },
  } })
  ;({ mount, flushPromises } = await import('@vue/test-utils'))
  ;({ reactive } = await import('vue'))
  ;({ createRouter, createMemoryHistory, RouterView } = await import('vue-router'))
  views = await import(`../../../tmp/item-selection-ui-${process.pid}/views.mjs`)
})

async function fixture(kind, config = {}) {
  const calls = [], errors = []
  const host = {
    state: reactive({ serverId: 'alpha', disposing: [] }), registry: { pages: [] }, leaveGuards: new Set(),
    canFeature: () => false, canAction: () => true,
    api: async (url, options = {}) => {
      calls.push([url, options])
      if (url === '/api/base/players/ban-scope?player=Alice' && config.scope) return config.scope()
      if (url.startsWith('/api/base/players/ban?') && config.ban) return config.ban(url)
      if (url.startsWith('/api/base/players/list')) return { users: [{ Username: 'Alice', IsOnline: true }] }
      if (url === '/api/base/players/timed-ban') return { permanent: false, endDateTicks: '640000000000000000', bansReplaced: [42] }
      if (url.startsWith('/api/base/players/ban?')) return { permanent: true }
      if (url === '/api/base/players/by-name/detail?player=Alice') return { management: config.management, supportsTimedBan: config.timed, document: {
        account: { id: 1, username: 'Alice', group: 'default', knownIPs: config.ips || [] }, exists: true,
        stats: { maxHealth: 100, maxMana: 20 }, inventory: [],
      } }
      if (url === '/api/base/players/manage') return { rowsAffected: 1, archive: 'tsweb_ssc_preview' }
      if (url === '/api/base/players/command') return config.command ? config.command(options) : { results: options.json.give.items.map(row => ({ ...row, status: 'success', message: '已给予' })) }
      if (url === '/api/base/bans/list') return { bans: config.bans || [] }
      if (url.startsWith('/api/base/players/unban?') && config.unban) return config.unban(url)
      if (url.startsWith('/api/online-stats/')) return { days: [], hours: [] }
      throw new Error(`Unexpected request: ${url}`)
    },
  }
  const global = { provide: { [Symbol.for('tsweb.vue.host')]: host }, config: { errorHandler: error => errors.push(error.message) } }
  let wrapper
  if (kind === 'give' || kind === 'ban' || kind === 'clear') {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/s/players/:username', component: views.PlayerDetail }] })
    await router.push('/s/players/Alice')
    wrapper = mount(RouterView, { attachTo: document.body, global: { ...global, plugins: [router] } })
    await flushPromises()
    if (kind !== 'clear') await wrapper.find(kind === 'ban' ? '.ban-btn' : '.give-btn').trigger('click')
  } else {
    wrapper = mount(views.ItemEditModal, { props: { show: true, mode: 'edit', slotIndex: 4 }, attachTo: document.body, global })
  }
  await flushPromises()
  if (kind === 'ban' || kind === 'clear') return { wrapper, calls, errors, host }
  const root = () => kind === 'give' ? document.querySelector('[aria-label="给予物品"]') : wrapper.element
  if (kind === 'give') return { wrapper, root, calls, errors, host }
  const search = () => root().querySelector('input[placeholder="搜索物品（名称或ID）..."]')
  const input = search()
  input.value = '木材'
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('focus'))
  await flushPromises()
  return { wrapper, root, search, calls, errors }
}

for (const kind of ['edit']) {
  test(`${kind}: item search blur keeps the option clickable and submits the selected item`, async () => {
    const f = await fixture(kind)
    try {
      f.search().dispatchEvent(new Event('blur'))
      assert.ok(f.root().querySelector('.item-option'), 'blur must allow the following option click')
      f.root().querySelector('.item-option').click()
      await flushPromises()
      assert.equal(f.search().value, '木材')
      assert.equal(f.root().querySelector('.item-dropdown'), null)
      f.root().querySelector('.submit-btn').click()
      await flushPromises()
      assert.deepEqual(f.wrapper.emitted('submit'), [[{ itemId: 9, stack: 1, prefix: 0, slotIndex: 4 }]])
      await new Promise(resolve => setTimeout(resolve, 180))
      assert.deepEqual(f.errors, [])
    } finally { f.wrapper.unmount() }
  })

  test(`${kind}: item search blur closes the dropdown after its delay without selecting an item`, async () => {
    const f = await fixture(kind)
    try {
      f.search().dispatchEvent(new Event('blur'))
      await new Promise(resolve => setTimeout(resolve, 180))
      await flushPromises()
      assert.equal(f.root().querySelector('.item-dropdown'), null)
      assert.deepEqual(f.errors, [])
      assert.equal(f.calls.some(([url]) => url === '/api/base/players/command'), false)
      assert.equal(f.wrapper.emitted('submit'), undefined)
    } finally { f.wrapper.unmount() }
  })
}

const picker = () => document.querySelector('[aria-label="选择物品"]')
const setInput = async (input, value) => {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await flushPromises()
}

const commandCalls = f => f.calls.filter(([url]) => url === '/api/base/players/command')
const select = async (f, id) => { f.root().querySelector(`[data-item-id="${id}"]`).click(); await flushPromises() }
const row = (f, id) => f.root().querySelector(`[data-selected-id="${id}"]`)
const submit = async f => { f.root().querySelector('.selection-submit').click(); await flushPromises() }

test('give: search and multiselect preserve per-item quantity/prefix and send one batch only on submit', async () => {
  const f = await fixture('give')
  try {
    assert.equal(f.root().querySelector('.selection-submit').disabled, true)
    await select(f, 9); await select(f, 19)
    assert.equal(f.root().querySelectorAll('.selection-row').length, 2)
    await setInput(row(f, 9).querySelector('input'), '5')
    row(f, 9).querySelector('.prefix-trigger').click(); await flushPromises()
    f.root().querySelector('.prefix-option[data-value="81"]').click(); await flushPromises()
    await setInput(row(f, 19).querySelector('input'), '7')
    await setInput(f.root().querySelector('.picker-search-input'), '不存在的物品')
    assert.match(f.root().textContent, /未找到匹配的物品/)
    assert.equal(f.root().querySelectorAll('.selection-row').length, 2)
    assert.equal(row(f, 9).querySelector('input').value, '5')
    assert.equal(commandCalls(f).length, 0)
    await submit(f)
    assert.deepEqual(commandCalls(f), [['/api/base/players/command', { method: 'POST', json: { give: { player: 'Alice', items: [{ id: 9, amount: 5, prefix: 81 }, { id: 19, amount: 7, prefix: 0 }] } } }]])
    assert.match(f.root().querySelector('.selection-summary').textContent.replace(/\s+/g, ' '), /已给予 2 \/ 2/)
    assert.equal(f.root().querySelector('.selection-submit').textContent.trim(), '已完成')
    assert.equal(row(f, 9).querySelector('input').disabled, true)
    assert.equal(row(f, 9).querySelector('.prefix-trigger').disabled, true)
    await submit(f); assert.equal(commandCalls(f).length, 1)
    assert.deepEqual(f.errors, [])
  } finally { f.wrapper.unmount() }
})

test('give: prefix dropdown uses keyboard selection and Escape only dismisses the menu', async () => {
  const f = await fixture('give')
  try {
    assert.ok(f.root().querySelector('[data-item-id="9"] .picker-selected'))
    await select(f, 9)
    const trigger = row(f, 9).querySelector('.prefix-trigger')
    trigger.focus(); trigger.click(); await flushPromises()
    assert.equal(trigger.getAttribute('aria-expanded'), 'true')
    assert.equal(f.root().querySelectorAll('[role="option"]').length, 85)
    const press = async key => {
      trigger.dispatchEvent(new dom.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
      await flushPromises()
    }
    await press('End'); await press('ArrowUp'); await press('Enter')
    assert.match(trigger.textContent, /神话/)
    assert.equal(trigger.getAttribute('aria-expanded'), 'false')
    trigger.click(); await flushPromises(); await press('Escape')
    assert.ok(f.root()); assert.equal(f.root().querySelector('[role="listbox"]'), null)
    assert.equal(document.activeElement, trigger)
    await submit(f)
    assert.equal(commandCalls(f)[0][1].json.give.items[0].prefix, 83)
    assert.equal(trigger.disabled, true)
    assert.deepEqual(f.errors, [])
  } finally { f.wrapper.unmount() }
})

test('give: prefix search filters name and numeric ID without changing values until a choice', async () => {
  const f = await fixture('give')
  try {
    await select(f, 9); await select(f, 19)
    const trigger = row(f, 9).querySelector('.prefix-trigger')
    trigger.click(); await flushPromises()
    const input = f.root().querySelector('.prefix-search-input')
    assert.equal(document.activeElement, input)
    await setInput(input, '传奇')
    assert.equal(f.root().querySelectorAll('[role="option"]').length, 2)
    await setInput(input, ' 传奇 81 ')
    assert.equal(f.root().querySelectorAll('[role="option"]').length, 1)
    assert.equal(f.root().querySelector('[role="option"]').dataset.value, '81')
    await setInput(input, '无匹配')
    assert.equal(f.root().querySelectorAll('[role="option"]').length, 0)
    input.dispatchEvent(new dom.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await flushPromises(); assert.equal(trigger.getAttribute('aria-expanded'), 'true')
    await setInput(input, '83')
    input.dispatchEvent(new dom.KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }))
    await flushPromises(); assert.equal(trigger.getAttribute('aria-expanded'), 'true', 'IME confirmation must not choose a prefix')
    input.dispatchEvent(new dom.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await flushPromises(); assert.match(trigger.textContent, /神话/)
    assert.match(row(f, 19).querySelector('.prefix-trigger').textContent, /无前缀/)
    trigger.click(); await flushPromises()
    assert.equal(f.root().querySelector('.prefix-search-input').value, '')
    assert.equal(f.root().querySelectorAll('[role="option"]').length, 85)
    f.root().querySelector('.prefix-search-input').dispatchEvent(new dom.KeyboardEvent('keydown', { key:'Escape', bubbles:true, cancelable:true }))
    await flushPromises(); assert.ok(f.root()); assert.equal(document.activeElement, trigger)
    await submit(f)
    assert.deepEqual(commandCalls(f)[0][1].json.give.items, [{id:9, amount:1, prefix:83}, {id:19, amount:1, prefix:0}])
    assert.deepEqual(f.errors, [])
  } finally { f.wrapper.unmount() }
})

test('give: deselection, invalid quantities and cancellation cannot issue commands', async () => {
  const f = await fixture('give')
  try {
    await select(f, 9); await select(f, 19)
    row(f, 19).querySelector('.selection-remove').click(); await flushPromises()
    assert.equal(row(f, 19), null)
    for (const invalid of ['0', '1.5', '', '2147483648']) {
      await setInput(row(f, 9).querySelector('input'), invalid)
      assert.equal(f.root().querySelector('.selection-submit').disabled, true)
      await submit(f)
    }
    await setInput(row(f, 9).querySelector('input'), '3')
    await select(f, 9)
    assert.equal(f.root().querySelector('.selection-submit').disabled, true)
    document.dispatchEvent(new dom.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await flushPromises(); assert.equal(f.root(), null)
    assert.equal(commandCalls(f).length, 0); assert.deepEqual(f.errors, [])
  } finally { f.wrapper.unmount() }
})

test('give: in-flight submission disables edits, closing and duplicate writes', async () => {
  let complete
  const f = await fixture('give', { command: () => new Promise(resolve => { complete = resolve }) })
  try {
    await select(f, 9); await submit(f)
    assert.equal(commandCalls(f).length, 1)
    assert.equal(f.root().querySelector('.selection-submit').disabled, true)
    assert.equal(row(f, 9).querySelector('input').disabled, true)
    assert.equal(f.root().querySelector('.base-dialog-close').disabled, true)
    await submit(f)
    document.dispatchEvent(new dom.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await flushPromises(); assert.ok(f.root())
    complete({ results: [{ id: 9, status: 'success' }] }); await flushPromises()
    assert.equal(commandCalls(f).length, 1)
    assert.equal(f.root().querySelector('.base-dialog-close').disabled, false)
  } finally { f.wrapper.unmount() }
})

test('give: partial failures retry only failed rows and preserve previous successes', async () => {
  let attempt = 0
  const f = await fixture('give', { command: options => ({ results: options.json.give.items.map((row, i) => ({ ...row, status: attempt === 0 && i === 1 ? 'failed' : 'success', message: 'test' })) , attempt: attempt++ }) })
  try {
    await select(f, 9); await select(f, 19); await submit(f)
    assert.equal(row(f, 9).querySelector('input').disabled, true)
    assert.equal(row(f, 19).querySelector('input').disabled, false)
    await setInput(row(f, 19).querySelector('input'), '8'); await submit(f)
    assert.equal(commandCalls(f).length, 2)
    assert.deepEqual(commandCalls(f)[1][1].json.give.items, [{ id: 19, amount: 8, prefix: 0 }])
    assert.equal(f.root().querySelectorAll('.selection-outcome.success').length, 2)
    assert.equal(f.root().querySelector('.selection-submit').disabled, true)
    f.root().querySelector('.selection-reset').click(); await flushPromises()
    await select(f, 9); assert.equal(f.root().querySelector('.selection-submit').disabled, false)
  } finally { f.wrapper.unmount() }
})

for (const scenario of ['unknown', 'transport', 'malformed']) test(`give: ${scenario} results block resubmission until a new checked batch`, async () => {
  const f = await fixture('give', { command: () => {
    if (scenario === 'transport') throw new Error('connection reset')
    return { results: scenario === 'unknown' ? [{ id: 9, status: 'unknown', message: '请核对' }] : [] }
  } })
  try {
    await select(f, 9); await submit(f)
    assert.match(f.root().textContent, /请先检查背包/)
    assert.equal(f.root().querySelector('.selection-submit').textContent.trim(), '请先核对背包')
    assert.equal(f.root().querySelector('.selection-submit').disabled, true)
    await submit(f); assert.equal(commandCalls(f).length, 1)
    assert.deepEqual(f.errors, [])
  } finally { f.wrapper.unmount() }
})

test('give: switching server discards late batch results and resets the next draft', async () => {
  let complete
  const f = await fixture('give', { command: () => new Promise(resolve => { complete = resolve }) })
  try {
    await select(f, 9); await submit(f)
    f.host.state.serverId = 'beta'; await flushPromises(); assert.equal(f.root(), null)
    f.wrapper.find('.give-btn').element.click(); await flushPromises()
    complete({ results: [{ id: 9, status: 'success' }] }); await flushPromises()
    assert.equal(f.root().querySelector('.selection-summary'), null)
    assert.equal(f.root().querySelectorAll('.selection-row').length, 0)
    assert.deepEqual(f.errors, [])
  } finally { f.wrapper.unmount() }
})

test('picker: multilingual search, exact IDs, typo fallback, bounded rendering, image fallback and reload', async () => {
  const items = [item, { id: 19, chinese: '木制平台', english: 'Wood Platform' },
    ...Array.from({ length: 205 }, (_, i) => ({ id: i + 100, chinese: `测试物品${i}`, english: `Test Item ${i}` }))]
  const wrapper = mount(views.ItemPickerDialog, { props: { show: true, items }, attachTo: document.body })
  try {
    await flushPromises()
    assert.equal(picker().querySelectorAll('.picker-card').length, 100)
    picker().querySelector('.picker-more').click(); await flushPromises()
    assert.equal(picker().querySelectorAll('.picker-card').length, 200)
    for (const [query, id] of [['木材', '9'], ['WOOD platform', '19'], ['9', '9'], ['wod', '9']]) {
      await setInput(picker().querySelector('input'), query)
      assert.equal(picker().querySelector('.picker-card').dataset.itemId, id)
    }
    assert.match(picker().textContent, /相近物品/)
    picker().querySelector('img').dispatchEvent(new Event('error')); await flushPromises()
    assert.match(picker().querySelector('.picker-image-fallback').textContent, /9/)
    picker().querySelector('.picker-clear').click(); await flushPromises()
    assert.equal(picker().querySelector('input').value, '')
    assert.equal(picker().querySelectorAll('.picker-card').length, 100)
    await wrapper.setProps({ items: [] })
    assert.match(picker().textContent, /物品数据暂不可用/)
    picker().querySelector('.picker-more').click()
    assert.deepEqual(wrapper.emitted('retry'), [[]])
  } finally { wrapper.unmount() }
})

test('player details keep released bans visible, attributed and read-only', async () => {
  const bans = [{ ticket: 45, identifier: 'acc:Alice', operator: 'AntiCheat', reason: 'Test', startMs: 1000, permanent: true }]
  const f = await fixture('clear', { bans, unban(url) {
    assert.equal(url, '/api/base/players/unban?ticket=45&fullDelete=false')
    bans[0] = { ...bans[0], expired: true, endMs: 2000, permanent: false, releasedAt: 2000, releasedBy: '解封管理员', originalEndMs: null }
    return { ticket: 45, fullDelete: false }
  } })
  try {
    await f.wrapper.find('.ban-status-badge').trigger('click')
    document.querySelector('.ban-detail-unban-btn').click()
    await flushPromises()
    assert.equal(f.wrapper.find('.ban-status-badge').exists(), false)
    document.querySelector('.ban-detail-modal .close-btn').click()
    await flushPromises()
    await f.wrapper.find('.ban-history-link').trigger('click')
    const modal = document.querySelector('.ban-detail-modal')
    assert.match(modal.textContent, /已解封.*原到期时间永久解封人解封管理员/)
    assert.equal(modal.querySelector('.ban-detail-unban-btn'), null)
  } finally { f.wrapper.unmount() }
})

test('late release response cannot refresh a different server or show its success message', async () => {
  let finish
  const bans = [{ ticket: 77, identifier: 'acc:Alice', operator: 'Tester', startMs: 1000, permanent: true }]
  const f = await fixture('clear', { bans, unban: () => new Promise(resolve => { finish = resolve }) })
  try {
    await f.wrapper.find('.ban-status-badge').trigger('click')
    document.querySelector('.ban-detail-unban-btn').click()
    await flushPromises()
    f.host.state.serverId = 'beta'
    await flushPromises()
    const reads = () => f.calls.filter(([url]) => url === '/api/base/bans/list').length
    const count = reads()
    finish({ response: '旧服务器已解封' })
    await flushPromises()
    assert.equal(reads(), count)
    assert.doesNotMatch(document.body.textContent, /旧服务器已解封/)
  } finally { f.wrapper.unmount() }
})

const banButtons = () => [...document.querySelectorAll('.ban-duration-preset')]
const submitBan = () => document.querySelector('.ban-submit-btn')
const sampleScope = () => ({
  player: 'Alice', targetOnline: true, online: 2, excluded: 3, revision: 'A'.repeat(64),
  accounts: [{ id: 2, name: 'Peer', online: true, viaIp: true, viaUuid: true }],
  ips: ['8.8.8.8', '2606:4700:4700::1111'], uuids: ['a','b','c'], existing: 1, hasPermanent: true,
})
test('player ban previews the three collapsed lists and sends only the revision and normal fields', async () => {
  const f = await fixture('ban', { timed: true, management: { version: 1, banScope: true }, scope: sampleScope })
  try {
    const groups = [...document.querySelectorAll('.ban-scroll .summary')]
    assert.deepEqual(groups.map(g => g.querySelector('strong').textContent), ['1','2','3'])
    assert.ok(groups.every(g => g.getAttribute('aria-expanded') === 'false'))
    assert.equal(document.querySelector('.entries'), null)
    assert.match(document.querySelector('.ban-scroll').textContent, /已排除 3 个非公网地址.*永久封禁.*踢出 2 名/)
    for (const [i, expected] of [/Peer.*IP \+ UUID.*在线/, /8\.8\.8\.8.*2606:4700/, /abc/].entries()) {
      groups[i].click()
      await flushPromises()
      assert.equal(document.querySelectorAll('.entries').length, 1)
      assert.match(document.querySelector('.entries').textContent, expected)
    }
    banButtons()[0].click()
    await flushPromises()
    submitBan().click()
    await flushPromises()
    const call = f.calls.find(([url]) => url.endsWith('/timed-ban'))
    assert.deepEqual(call[1].json, {player:'Alice', reason:'不当行为', durationSeconds:3600, scopeRevision:'A'.repeat(64)})
    assert.deepEqual(f.errors, [])
  } finally { f.wrapper.unmount() }
})
test('scope errors and conflicts block submission until the administrator refreshes', async () => {
  let count = 0, submitted = 0
  const f = await fixture('ban', { management: { version:1, banScope:true },
    scope: () => ++count === 1 ? {error:'未加载'} : sampleScope(),
    ban: url => {
      assert.equal(new URL(url,'http://localhost').searchParams.get('scopeRevision'), sampleScope().revision)
      if (!submitted++) throw Error('范围已变化')
      return {permanent:true, kicked:1, kickedNames:['Peer'], kickFailed:1}
    },
  })
  try {
    for (const error of ['未加载','范围已变化']) {
      assert.ok(submitBan().disabled)
      assert.ok(document.querySelector('.validation').textContent.includes(error))
      document.querySelector('.validation button').click()
      await flushPromises()
      submitBan().click()
      await flushPromises()
    }
    assert.equal(submitted, 2)
    assert.match(document.querySelector('.give-success').textContent, /已踢出 1 名.*Peer.*1 个连接未能踢出/)
    assert.deepEqual(f.errors, [])
  } finally { f.wrapper.unmount() }
})
for (const [label, seconds] of [['分钟', 120], ['小时', 7200], ['天', 172800]]) {
  test('player detail custom ban in ' + label + ' validates, previews expiry and submits once', async () => {
    const f = await fixture('ban', { timed: true })
    try {
      banButtons().at(-1).click()
      await flushPromises()
      const input = document.querySelector('.ban-duration-custom input')
      for (const raw of ['', '0', '-2', '1.5', '999999999', '2']) {
        input.value = raw
        input.dispatchEvent(new Event('input', { bubbles: true }))
        await flushPromises()
        assert.equal(submitBan().disabled, raw !== '2')
      }
      document.querySelector('.ban-duration-custom .app-select-trigger').click()
      await flushPromises()
      const options = [...document.querySelectorAll('.app-select-option')]
      options.find(o => o.textContent.trim() === label).click()
      await flushPromises()
      assert.match(document.querySelector('.ban-duration-hint').textContent, /到期自动解封/)
      submitBan().click()
      submitBan().click()
      await flushPromises()
      const calls = f.calls.filter(([url]) => url === '/api/base/players/timed-ban')
      assert.equal(calls.length, 1)
      assert.equal(calls[0][1].json.durationSeconds, seconds)
      assert.match(document.querySelector('.give-success').textContent, /到期自动解封.*#42/)
      assert.deepEqual(f.errors, [])
    } finally { f.wrapper.unmount() }
  })
}
test('legacy server cannot execute an unfiltered ban on a private IP', async () => {
  const f = await fixture('ban', {ips:['8.8.8.8','::ffff:192.168.1.1']})
  try {
    assert.ok(submitBan().disabled)
    assert.match(document.querySelector('.ban-scroll').textContent, /发现非公网 IP/)
    assert.equal(document.querySelector('.ips strong').textContent, '1')
    assert.deepEqual(f.errors, [])
  } finally { f.wrapper.unmount() }
})
test('legacy game server permits only permanent bans', async () => {
  const f = await fixture('ban')
  try {
    assert.deepEqual(banButtons().map(el => el.disabled), [true, true, true, false, true])
    submitBan().click()
    await flushPromises()
    assert.equal(f.calls.filter(([url]) => url.startsWith('/api/base/players/ban?')).length, 1)
    assert.deepEqual(f.errors, [])
  } finally { f.wrapper.unmount() }
})
for (const [index, seconds] of [3600, 86400, 2592000].entries()) {
  test('player detail preset submits ' + seconds + ' seconds', async () => {
    const f = await fixture('ban', { timed: true })
    try {
      banButtons()[index].click()
      await flushPromises()
      submitBan().click()
      await flushPromises()
      assert.equal(f.calls.find(([url]) => url === '/api/base/players/timed-ban')[1].json.durationSeconds, seconds)
      assert.deepEqual(f.errors, [])
    } finally { f.wrapper.unmount() }
  })
}

test('clear sends the actual ID and name together, refreshes data and prevents a second reset', async () => {
  const f = await fixture('clear', { management: { version: 1 } })
  try {
    await f.wrapper.find('.danger-btn').trigger('click')
    const submit = document.querySelector('.danger-submit-btn')
    const before = f.calls.length
    submit.click()
    await flushPromises()
    assert.deepEqual(f.calls[before], ['/api/base/players/manage',
      { method: 'POST', json: { action: 'clear', player: 'Alice', accountId: 1, serverId: 'alpha' } }])
    assert.equal(f.calls.slice(before).filter(([url]) => url.includes('by-name/detail')).length, 3)
    assert.match(document.body.textContent, /tsweb_ssc_preview/)
    assert.ok(submit.disabled)
    assert.deepEqual(f.errors, [])
  } finally { f.wrapper.unmount() }
})

test('shared dimension disables character and account writes at the detail page', async () => {
  const f = await fixture('clear', { management: { version: 1, shared: true, managed: true } })
  try {
    for (const selector of ['.danger-btn','.delete-user-btn','.rename-btn','.uuid-btn','.save-stats-btn','.password-btn'])
      assert.ok(f.wrapper.find(selector).element.disabled, selector)
    assert.match(f.wrapper.text(), /维度中心/)
  } finally { f.wrapper.unmount() }
})
