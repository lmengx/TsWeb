import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
const dom = new JSDOM('<html><body></body></html>', { url: 'http://localhost/' }).window
for (const key of ['window', 'document', 'Document', 'ShadowRoot', 'Element', 'HTMLElement', 'SVGElement', 'Node', 'Event', 'localStorage', 'location', 'history']) {
  Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom : dom[key] })
}
globalThis.confirm = () => true
let mount, flushPromises, reactive, Component, createRouter, createMemoryHistory
const root = fileURLToPath(new URL('../../../../', import.meta.url))
before(async () => {
  const { build } = await import('vite')
  const { default: vue } = await import('@vitejs/plugin-vue')
  const outDir = path.join(root, `tmp/qq-official-ui-test-${process.pid}`)
  await build({ configFile: false, plugins: [vue()],
    resolve: { alias: { '@tsweb/client': path.join(root, 'client/sdk.js') } },
    build: { outDir, emptyOutDir: true, lib: { entry: path.join(root, 'plugins/qq-serve/official/test/ui-entry.js'), formats: ['es'], fileName: () => 'ui.mjs' },
      rollupOptions: { external: ['vue', 'vue-router'] } } })
  ;({ mount, flushPromises } = await import('@vue/test-utils'))
  ;({ reactive } = await import('vue'))
  ;({ createRouter, createMemoryHistory } = await import('vue-router'))
  Component = (await import(pathToFileURL(path.join(outDir, 'ui.mjs')).href)).default
})
async function fixture(t, options = {}) {
  let config = { appId: '1234567890', autoConnect: false, replyEnabled: true, messagePreview: false, hasSecret: true, revision: 'r1' }
  const calls = [], intervals = [], clears = []
  const originalSet = globalThis.setInterval, originalClear = globalThis.clearInterval
  globalThis.setInterval = fn => { intervals.push(fn); return intervals.length }
  globalThis.clearInterval = id => clears.push(id)
  t.after(() => { globalThis.setInterval = originalSet; globalThis.clearInterval = originalClear })
  const host = { state: reactive({ token: 'test', serverId: '', disposing: [] }), leaveGuards: new Set(),
    api: async (url, request = {}) => {
      calls.push({ url, request })
      if (options.api) {
        const custom = options.api(url, request)
        if (custom !== undefined) return await custom
      }
      if (url.endsWith('/config') && request.method === 'POST') { config = { ...config, ...request.json.config, hasSecret: true, revision: 'r2' }; delete config.appSecret; return { ...config } }
      if (url.endsWith('/config')) return { ...config }
      if (url.endsWith('/logs')) return { rows: [] }
      return { state: 'stopped', configured: true, connected: false, commands: [{ name: 'ping', description: '测试连接' }] }
    } }
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: Component }] })
  await router.push('/'); await router.isReady()
  const wrapper = mount(Component, { global: { plugins: [router], provide: { [Symbol.for('tsweb.vue.host')]: host } } })
  t.after(() => wrapper.unmount())
  await flushPromises()
  return { host, wrapper, calls, intervals, clears }
}
test('page loads without a game-server selection and never renders saved secret', async t => {
  const { wrapper, calls } = await fixture(t)
  assert.match(wrapper.text(), /QQ 官方机器人/)
  assert.equal(wrapper.find('input[type=password]').element.value, '')
  assert.match(wrapper.find('input[type=password]').attributes('placeholder'), /留空保持不变/)
  assert.equal(calls.length, 3)
})
test('save sends a new secret once and clears the input after success', async t => {
  const { wrapper, calls } = await fixture(t)
  await wrapper.find('input[type=password]').setValue('test-only-new-secret')
  await wrapper.find('form').trigger('submit'); await flushPromises()
  const save = calls.find(c => c.request.method === 'POST')
  assert.equal(save.request.json.config.appSecret, 'test-only-new-secret')
  assert.equal(save.request.json.expectedRevision, 'r1')
  assert.equal(wrapper.find('input[type=password]').element.value, '')
  assert.equal(wrapper.text().includes('test-only-new-secret'), false)
})
test('editing options without entering secret preserves the stored credential', async t => {
  const { wrapper, calls } = await fixture(t)
  await wrapper.get('[data-testid=reply-enabled]').setValue(false)
  await wrapper.find('form').trigger('submit'); await flushPromises()
  const save = calls.find(c => c.request.method === 'POST')
  assert.equal('appSecret' in save.request.json.config, false)
  assert.equal(save.request.json.config.replyEnabled, false)
})
test('save errors preserve draft and explain the conflict', async t => {
  const { wrapper } = await fixture(t, { api: (_url, request) => {
    if (request.method === 'POST') return Promise.reject(Object.assign(new Error('配置已被更新'), { status: 409 }))
  } })
  await wrapper.find('input[type=password]').setValue('draft-only-secret')
  await wrapper.find('form').trigger('submit'); await flushPromises()
  assert.equal(wrapper.find('input[type=password]').element.value, 'draft-only-secret')
  assert.match(wrapper.text(), /配置已被更新/)
})
test('permission loss clears sensitive state and stops polling', async t => {
  let deny = false
  const { wrapper, intervals, clears } = await fixture(t, { api: () => {
    if (deny) return Promise.reject(Object.assign(new Error('权限不足'), { status: 403 }))
  } })
  await wrapper.find('input[type=password]').setValue('draft-secret')
  deny = true; await intervals[0](); await flushPromises()
  assert.equal(wrapper.find('input[type=password]').exists(), false)
  assert.match(wrapper.text(), /权限不足/)
  assert.ok(clears.length)
})
test('unmount aborts a late poll and removes interval and leave guard', async t => {
  let defer = false, release
  const { wrapper, host, intervals, clears } = await fixture(t, { api: url => {
    if (defer && url.endsWith('/status')) return new Promise(resolve => { release = resolve })
  } })
  defer = true
  const poll = intervals[0](); wrapper.unmount(); release({ state: 'connected' }); await poll; await flushPromises()
  assert.equal(host.leaveGuards.size, 0)
  assert.ok(clears.length)
})
test('native Markdown and custom keyboard options save without retransmitting credentials', async t => {
  const { wrapper, calls } = await fixture(t)
  await wrapper.find('[data-testid=response-mode]').setValue('markdown')
  await wrapper.find('[data-testid=keyboard-mode]').setValue('custom')
  await wrapper.find('form').trigger('submit'); await flushPromises()
  const { config } = calls.find(c => c.request.method === 'POST').request.json
  assert.equal(config.responseMode, 'markdown'); assert.equal(config.keyboardMode, 'custom')
  assert.equal(config.fallbackToText, true); assert.equal('appSecret' in config, false)
})
test('template settings appear conditionally and changing to text disables the keyboard', async t => {
  const { wrapper, calls } = await fixture(t)
  await wrapper.find('[data-testid=response-mode]').setValue('template')
  await wrapper.find('[data-testid=markdown-template-id]').setValue('approved_md')
  await wrapper.find('[data-testid=markdown-template-key]').setValue('body')
  await wrapper.find('[data-testid=keyboard-mode]').setValue('template')
  await wrapper.find('[data-testid=keyboard-template-id]').setValue('approved_kb')
  await wrapper.find('form').trigger('submit'); await flushPromises()
  const { config } = calls.find(c => c.request.method === 'POST').request.json
  assert.equal(config.markdownTemplateId, 'approved_md'); assert.equal(config.markdownTemplateKey, 'body')
  assert.equal(config.keyboardTemplateId, 'approved_kb')
  await wrapper.find('[data-testid=response-mode]').setValue('text')
  assert.equal(wrapper.find('[data-testid=keyboard-mode]').element.value, 'none')
  assert.equal(wrapper.find('[data-testid=keyboard-mode]').element.disabled, true)
})
/**
 * 清除已保存的 AppSecret 以前在后端存在（clearSecret）但界面上没有入口。
 * 必须显式传 clearSecret 并带 revision：后端会拒绝 appSecret:'' 的省略写法。
 */
test('clearing the stored secret posts clearSecret with the current revision', async t => {
  const { wrapper, calls } = await fixture(t)
  await wrapper.find('[data-testid=clear-secret]').trigger('click'); await flushPromises()
  const save = calls.find(c => c.request.method === 'POST')
  assert.equal(save.request.json.clearSecret, true)
  assert.equal(save.request.json.expectedRevision, 'r1')
  assert.equal('appSecret' in save.request.json.config, false)
  assert.match(wrapper.text(), /已清除保存的 AppSecret/)
})
test('embedded rendering keeps the form but drops the page heading', async t => {
  const { mount: mountFn, flushPromises: flushFn } = await import('@vue/test-utils')
  const { reactive: reactiveFn } = await import('vue')
  const { createRouter: createRouterFn, createMemoryHistory: createHistoryFn } = await import('vue-router')
  const host = { state: reactiveFn({ token: 'test', serverId: '', disposing: [] }), leaveGuards: new Set(),
    api: async (url) => {
      if (url.endsWith('/config')) return { appId: '1234567890', hasSecret: true, revision: 'r1' }
      if (url.endsWith('/logs')) return { rows: [] }
      return { state: 'stopped', configured: true, connected: false, commands: [] }
    } }
  const router = createRouterFn({ history: createHistoryFn(), routes: [{ path: '/', component: Component }] })
  await router.push('/'); await router.isReady()
  const wrapper = mountFn(Component, { props: { embedded: true }, global: { plugins: [router], provide: { [Symbol.for('tsweb.vue.host')]: host } } })
  t.after(() => wrapper.unmount())
  await flushFn()
  assert.equal(wrapper.find('h1').exists(), false, '页签内嵌时由控制台提供标题')
  assert.ok(wrapper.find('form'), '内嵌不影响配置表单')
})

test('draft connection test never saves starts or clears credentials', async t => {
  const { wrapper, calls } = await fixture(t, { api: (url) => url.endsWith('/test') ? { ok: true, message: '草稿认证成功' } : undefined })
  await wrapper.find('input[type=password]').setValue('draft-only-secret')
  await wrapper.get('[data-testid="official-test"]').trigger('click'); await flushPromises()
  const writes = calls.filter(c => c.request.method === 'POST')
  assert.equal(writes.length, 1)
  assert.equal(writes[0].url, '/api/qq-official/test')
  assert.deepEqual(writes[0].request.json, { appId: '1234567890', appSecret: 'draft-only-secret' })
  assert.equal(wrapper.find('input[type=password]').element.value, 'draft-only-secret')
  assert.match(wrapper.text(), /草稿认证成功/)
  await wrapper.find('input[type=password]').setValue('changed-secret')
  assert.doesNotMatch(wrapper.text(), /草稿认证成功/)
})
test('late draft test result is discarded after credentials change', async t => {
  let finish
  const { wrapper } = await fixture(t, { api: url => url.endsWith('/test') ? new Promise(resolve => { finish = resolve }) : undefined })
  await wrapper.get('[data-testid="official-test"]').trigger('click')
  await wrapper.find('input[type=password]').setValue('changed-while-testing')
  finish({ ok: true, message: '过期的认证结果' }); await flushPromises()
  assert.doesNotMatch(wrapper.text(), /过期的认证结果/)
})

test('menu and buttons remain prominent and credential edits preserve rich menu settings', async t => {
  const { wrapper, calls } = await fixture(t, { api: (url, request) => url.endsWith('/config') && !request.method ? { appId: '1234567890', hasSecret: true, revision: 'rich-r1', responseMode: 'markdown', keyboardMode: 'custom', replyEnabled: true } : undefined })
  assert.match(wrapper.get('[data-testid="menu-state"]').text(), /已启用动态菜单与交互按钮/)
  const headings = wrapper.findAll('h3').map(item => item.text())
  assert.ok(headings.indexOf('机器人菜单与按钮') < headings.indexOf('消息与运行行为'))
  await wrapper.find('input[type=password]').setValue('replacement-secret')
  await wrapper.find('form').trigger('submit'); await flushPromises()
  const saved = calls.find(c => c.request.method === 'POST').request.json.config
  assert.equal(saved.responseMode, 'markdown'); assert.equal(saved.keyboardMode, 'custom')
  assert.equal(saved.replyEnabled, true)
  for (const button of wrapper.findAll('.connection-actions button')) assert.equal(button.attributes('type'), 'button')
})
test('text and disabled reply modes explain why a bot menu has no buttons', async t => {
  const { wrapper } = await fixture(t)
  assert.match(wrapper.get('[data-testid="menu-state"]').text(), /纯文本菜单.*不会附带可点击按钮/)
  await wrapper.get('[data-testid="response-mode"]').setValue('markdown')
  await wrapper.get('[data-testid="keyboard-mode"]').setValue('custom')
  assert.match(wrapper.get('[data-testid="menu-state"]').text(), /动态菜单与交互按钮/)
  await wrapper.get('[data-testid="reply-enabled"]').setValue(false)
  assert.match(wrapper.get('[data-testid="menu-state"]').text(), /命令回复已关闭/)
})
