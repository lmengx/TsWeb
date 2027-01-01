import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import path from 'node:path'

const dom = new JSDOM('<html><body></body></html>', { url: 'http://localhost/' }).window
for (const key of ['window', 'document', 'Document', 'ShadowRoot', 'Element', 'HTMLElement', 'SVGElement', 'Node', 'Event']) {
  Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom : dom[key] })
}
globalThis.confirm = () => true
let mount, flushPromises, reactive, LegacyImport
before(async () => {
  const { build } = await import('vite'), { default: vue } = await import('@vitejs/plugin-vue')
  await build({ configFile: false, plugins: [vue()], resolve: { alias: { '@tsweb/client': path.resolve('client/sdk.js') } }, build: {
    outDir: `tmp/status-panel-import-ui-${process.pid}`, emptyOutDir: true,
    lib: { entry: path.resolve('plugins/legacy-import/test/ui-entry.js'), formats: ['es'], fileName: () => 'view.mjs' },
    rollupOptions: { external: ['vue', 'vue-router'] },
  } })
  ;({ mount, flushPromises } = await import('@vue/test-utils'))
  ;({ reactive } = await import('vue'))
  LegacyImport = (await import(`../../tmp/status-panel-import-ui-${process.pid}/view.mjs`)).default
})

function fixture(run = async () => ({ applied: false, conflicts: [], note: '仅预览' })) {
  const calls = [], host = { state: reactive({ serverId: 'alpha', notice: '' }), api: async (url, options = {}) => {
    calls.push([url, options])
    if (url.endsWith('/modules')) return { modules: [
      { id: 'status-panel', title: '旧版状态面板', available: true, requiresServer: true, serverIds: ['alpha', 'beta'] },
      { id: 'alpha-only', title: '仅开荒服', available: true, requiresServer: true, serverIds: ['alpha'] },
      { id: 'empty', title: '没有目标服', available: true, requiresServer: true, serverIds: [] },
      { id: 'votes', title: '旧版投票', available: true },
    ], servers: [{ id: 'alpha', name: '开荒服', enabled: true }, { id: 'beta', name: '建筑服', enabled: true }] }
    return run(options.json)
  } }
  const wrapper = mount(LegacyImport, { global: { provide: { [Symbol.for('tsweb.vue.host')]: host } } })
  return { wrapper, host, calls, runs: () => calls.filter(([url]) => url.endsWith('/run')) }
}

test('the target list and previous selection are isolated by import module', async () => {
  const f = fixture()
  try {
    await flushPromises()
    const types = f.wrapper.get('[aria-label="导入类型"]')
    await types.setValue('status-panel')
    await f.wrapper.get('[aria-label="目标服务器"]').setValue('beta')
    await f.wrapper.get('textarea').setValue('{}')
    await types.setValue('alpha-only')
    const targets = f.wrapper.get('[aria-label="目标服务器"]')
    assert.equal(targets.element.value, '')
    assert.deepEqual(targets.findAll('option').map(item => item.element.value), ['', 'alpha'])
    assert.equal(f.wrapper.findAll('button')[0].element.disabled, true)
    await targets.setValue('alpha')
    await types.setValue('empty')
    assert.match(f.wrapper.get('[role="alert"]').text(), /没有可导入的服务器/)
    assert.equal(f.wrapper.findAll('button')[0].element.disabled, true)
    assert.equal(f.runs().length, 0)
  } finally { f.wrapper.unmount() }
})

test('server imports require explicit selection; changing target or file invalidates preview and confirmation writes only the selected server', async () => {
  const f = fixture(async input => ({ applied: !input.dryRun, conflicts: [], serverId: input.serverId, serverName: input.serverId === 'beta' ? '建筑服' : '开荒服', note: '导入结果' }))
  try {
    await flushPromises()
    await f.wrapper.get('[aria-label="导入类型"]').setValue('status-panel')
    await f.wrapper.get('textarea').setValue('{"panels":{"default":[]}}')
    assert.equal(f.wrapper.get('[aria-label="目标服务器"]').element.value, '')
    assert.equal(f.wrapper.findAll('button')[0].element.disabled, true)
    await f.wrapper.get('[aria-label="目标服务器"]').setValue('beta')
    await f.wrapper.findAll('button')[0].trigger('click'); await flushPromises()
    assert.equal(f.runs()[0][1].json.serverId, 'beta')
    assert.equal(f.runs()[0][1].json.dryRun, true)
    assert.equal(f.wrapper.findAll('button')[1].element.disabled, false)
    await f.wrapper.get('[aria-label="目标服务器"]').setValue('alpha')
    assert.equal(f.wrapper.findAll('button')[1].element.disabled, true)
    assert.equal(f.wrapper.find('pre').exists(), false)
    await f.wrapper.findAll('button')[0].trigger('click'); await flushPromises()
    await f.wrapper.get('textarea').setValue('{"panels":{"default":[]},"enabled":true}')
    assert.equal(f.wrapper.findAll('button')[1].element.disabled, true)
    await f.wrapper.get('[aria-label="目标服务器"]').setValue('beta')
    await f.wrapper.findAll('button')[0].trigger('click'); await flushPromises()
    await f.wrapper.findAll('button')[1].trigger('click'); await flushPromises()
    assert.equal(f.runs().at(-1)[1].json.serverId, 'beta')
    assert.equal(f.runs().at(-1)[1].json.dryRun, false)
    assert.equal(f.host.state.serverId, 'alpha')
    assert.equal(f.wrapper.findAll('button')[1].element.disabled, true)
    assert.equal(f.host.state.notice, '导入已完成')
    await f.wrapper.get('[aria-label="导入类型"]').setValue('votes')
    assert.equal(f.wrapper.find('[aria-label="目标服务器"]').exists(), false)
    await f.wrapper.findAll('button')[0].trigger('click'); await flushPromises()
    assert.equal('serverId' in f.runs().at(-1)[1].json, false)
  } finally { f.wrapper.unmount() }
})

test('in-flight imports block duplicate submission and server changes; failures retain content for retry', async () => {
  let reject
  const f = fixture(() => new Promise((_resolve, fail) => { reject = fail }))
  try {
    await flushPromises()
    await f.wrapper.get('[aria-label="导入类型"]').setValue('status-panel')
    await f.wrapper.get('[aria-label="目标服务器"]').setValue('beta')
    await f.wrapper.get('textarea').setValue('{}')
    await f.wrapper.findAll('button')[0].trigger('click')
    await f.wrapper.findAll('button')[0].trigger('click')
    assert.equal(f.runs().length, 1)
    assert.equal(f.wrapper.get('[aria-label="目标服务器"]').element.disabled, true)
    reject(new Error('游戏服无法连接')); await flushPromises()
    assert.match(f.wrapper.get('[role="alert"]').text(), /游戏服无法连接/)
    assert.equal(f.wrapper.get('textarea').element.value, '{}')
    assert.equal(f.wrapper.get('[aria-label="目标服务器"]').element.value, 'beta')
    assert.equal(f.wrapper.findAll('button')[1].element.disabled, true)
  } finally { f.wrapper.unmount() }
})

test('replacing a pending file with oversized selection or cancellation releases reading and ignores stale results', async () => {
  const f = fixture()
  try {
    await flushPromises()
    const input = f.wrapper.get('input[type="file"]')
    for (const replacement of [[], [{ size: 9 * 1024 * 1024 }]]) {
      let finish
      Object.defineProperty(input.element, 'files', { configurable: true, value: [{ size: 2, text: () => new Promise(resolve => { finish = resolve }) }] })
      await input.trigger('change')
      assert.equal(f.wrapper.get('textarea').element.disabled, true)
      Object.defineProperty(input.element, 'files', { configurable: true, value: replacement })
      await input.trigger('change')
      assert.equal(f.wrapper.get('textarea').element.disabled, false)
      await f.wrapper.get('textarea').setValue('{"manual":true}')
      finish('{"stale":true}'); await flushPromises()
      assert.equal(f.wrapper.get('textarea').element.value, '{"manual":true}')
    }
  } finally { f.wrapper.unmount() }
})
