import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<html><body></body></html>', { url: 'http://localhost/' }).window
for (const key of ['window', 'document', 'Document', 'ShadowRoot', 'Element', 'HTMLElement', 'SVGElement', 'Node', 'Event']) {
  Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom : dom[key] })
}
let mount, flushPromises, reactive, Component
const root = fileURLToPath(new URL('../../../', import.meta.url))
before(async () => {
  const { build } = await import('vite'), { default: vue } = await import('@vitejs/plugin-vue')
  const outDir = path.join(root, `tmp/qq-groups-ui-test-${process.pid}`)
  await build({ configFile: false, plugins: [vue()], resolve: { alias: { '@tsweb/client': path.join(root, 'client/sdk.js') } },
    build: { outDir, emptyOutDir: true, lib: { entry: path.join(root, 'plugins/qq-serve/test/groups-ui-entry.js'), formats: ['es'], fileName: () => 'ui.mjs' },
      rollupOptions: { external: ['vue', 'vue-router'] } } })
  ;({ mount, flushPromises } = await import('@vue/test-utils')); ({ reactive } = await import('vue'))
  Component = (await import(pathToFileURL(path.join(outDir, 'ui.mjs')).href)).default
})
const initial = (mode = 'hybrid') => ({ mode, groups: mode === 'official'
  ? [{ id: 'OFFICIAL_GROUP', name: '可识别的官方群', count: 12, owner: '群主', joined: true, enabled: false,
    preview: { text: '刚收到的群消息', author: '发言人', at: Date.now() } }]
  : [{ id: '1234567', name: '数字群', count: 8, joined: true, enabled: false, mappings: [] }], mappings: [] })

async function fixture(t, options = {}) {
  let data = options.data || initial(options.mode), sequence = 0
  const calls = [], timers = new Map(), originalSet = globalThis.setTimeout, originalClear = globalThis.clearTimeout
  globalThis.setTimeout = (fn, delay) => { const id = ++sequence; timers.set(id, { fn, delay }); return id }
  globalThis.clearTimeout = id => timers.delete(id)
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  const host = { state: reactive({ token: 'test' }), api: async (url, request = {}) => {
    calls.push({ url, request })
    const custom = options.api?.(url, request)
    if (custom !== undefined) return await custom
    if (url.endsWith('/enabled')) data.groups.find(row => row.id === request.json.id).enabled = request.json.enabled
    if (url.endsWith('/mappings/delete')) data.mappings = request.json.all ? [] : data.mappings.filter(row => row.groupOpenid !== request.json.id)
    return structuredClone(data)
  } }
  const wrapper = mount(Component, { global: { provide: { [Symbol.for('tsweb.vue.host')]: host } } })
  t.after(() => { wrapper.unmount(); globalThis.setTimeout = originalSet; globalThis.clearTimeout = originalClear })
  await flushPromises()
  return { host, wrapper, calls, timers, data: value => { data = value },
    poll: async () => { const [id, timer] = [...timers.entries()].find(([, item]) => item.delay === 2000) || []; assert.ok(timer); timers.delete(id); timer.fn(); await flushPromises() } }
}

test('mode comes from backend; numeric search and enable use JSON without a mode selector', async t => {
  const { wrapper, calls } = await fixture(t)
  assert.equal(wrapper.find('select').exists(), false); assert.match(wrapper.text(), /混合模式/)
  await wrapper.find('input').setValue('1234567'); await wrapper.find('form').trigger('submit')
  await wrapper.get('[aria-label="启用群 1234567"]').trigger('click'); await flushPromises()
  const request = calls.find(row => row.url.endsWith('/enabled')).request
  assert.deepEqual(request.json, { mode: 'hybrid', id: '1234567', enabled: true }); assert.equal('body' in request, false)
  assert.match(wrapper.text(), /已启用 · 等待自动映射/)
})

test('official information and received messages refresh automatically every two seconds', async t => {
  const f = await fixture(t, { mode: 'official' })
  assert.equal(f.wrapper.find('form').exists(), false); assert.match(f.wrapper.text(), /刚收到的群消息/)
  const next = initial('official'); next.groups[0].preview.text = '两秒内的新消息'; f.data(next)
  await f.poll(); assert.match(f.wrapper.text(), /两秒内的新消息/)
  assert.equal(f.calls.length, 2); assert.equal(f.timers.size, 1)
})

test('mapping deletion requires confirmation and only posts its automatic mapping ID', async t => {
  const data = initial(); data.mappings.push({ groupOpenid: 'OFFICIAL_GROUP', groupId: '1234567', confirmed: true })
  const f = await fixture(t, { data })
  await f.wrapper.get('#qg-mapping-tab').trigger('click')
  await f.wrapper.get('[aria-label="删除映射 OFFICIAL_GROUP"]').trigger('click')
  assert.equal(f.calls.filter(row => row.request.method).length, 0)
  await f.wrapper.get('[data-testid=mapping-delete-confirm]').trigger('click'); await flushPromises()
  assert.deepEqual(f.calls.at(-1).request.json, { id: 'OFFICIAL_GROUP' })
  assert.equal(f.wrapper.find('[data-mapping]').exists(), false)
})

test('hidden page and unmount abort polls and discard late replies', async t => {
  let pending = false, release
  const f = await fixture(t, { api: () => pending ? new Promise(resolve => { release = resolve }) : undefined })
  pending = true
  const polling = f.poll(); await flushPromises()
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
  document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(f.calls.at(-1).request.signal.aborted, true)
  release(initial('official')); await polling
  assert.match(f.wrapper.text(), /混合模式/); assert.equal(f.timers.size, 0)
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  pending = false; document.dispatchEvent(new Event('visibilitychange')); await flushPromises()
  f.wrapper.unmount(); assert.equal(f.timers.size, 0)
})

test('auth changes clear old data immediately and permission loss stops polling', async t => {
  let denied = false
  const f = await fixture(t, { mode: 'official', api: () => denied ? Promise.reject(Object.assign(new Error('权限不足'), { status: 403 })) : undefined })
  denied = true; await f.poll()
  assert.equal(f.wrapper.text().includes('刚收到的群消息'), false)
  assert.match(f.wrapper.text(), /权限不足/); assert.equal(f.timers.size, 0)
  denied = false; f.host.state.token = 'new-user'; await flushPromises()
  assert.match(f.wrapper.text(), /刚收到的群消息/)
  f.host.state.token = ''; await flushPromises()
  assert.equal(f.wrapper.text().includes('刚收到的群消息'), false); assert.equal(f.timers.size, 0)
})

test('polling recovers after a temporary read failure and follows a changed configured mode', async t => {
  let broken = false
  const f = await fixture(t, { api: () => broken ? Promise.reject(new Error('暂时不可用')) : undefined })
  broken = true; await f.poll(); assert.match(f.wrapper.text(), /暂时不可用/)
  broken = false; f.data(initial('official')); await f.poll()
  assert.equal(f.wrapper.find('form').exists(), false); assert.match(f.wrapper.text(), /仅官方机器人/)
  assert.equal(f.wrapper.find('[role=alert]').exists(), false)
})
