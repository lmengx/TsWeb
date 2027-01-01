import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<html><body></body></html>', { url: 'http://localhost/' }).window
for (const key of ['window', 'document', 'Document', 'ShadowRoot', 'Element', 'HTMLElement', 'SVGElement', 'Node', 'Event', 'localStorage', 'location', 'history']) {
  Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom : dom[key] })
}

const root = fileURLToPath(new URL('../../../../', import.meta.url))
let mount, flushPromises, reactive, Settings

before(async () => {
  const { build } = await import('vite')
  const { default: vue } = await import('@vitejs/plugin-vue')
  const outDir = path.join(root, `tmp/qq-bind-settings-ui-${process.pid}`)
  await build({ configFile: false, plugins: [vue()],
    resolve: { alias: { '@tsweb/client': path.join(root, 'client/sdk.js') } },
    build: { outDir, emptyOutDir: true,
      lib: { entry: path.join(root, 'plugins/qq-serve/bind/ui/Settings.vue'), formats: ['es'], fileName: () => 'settings.mjs' },
      rollupOptions: { external: ['vue', 'vue-router'] } } })
  ;({ mount, flushPromises } = await import('@vue/test-utils'))
  ;({ reactive } = await import('vue'))
  Settings = (await import(pathToFileURL(path.join(outDir, 'settings.mjs')).href)).default
})

/**
 * 绑定规则弹窗里原本有两项"后端可写、界面没有控件"的配置：
 *   adapters.legacy-http.groupWhitelist（接入群白名单）
 *   snapshot.reconcileIntervalMs（快照对账间隔）
 * settings.js 会把它们随 updates 一起提交，却没有任何输入框可改 —— 这里锁住补齐后的行为。
 */
function config() {
  return {
    schema: 1,
    adapters: { 'legacy-http': { enabled: true, token: 'abc***yz（已设置，长度 10）', tokenSet: true, groupWhitelist: ['111'], rateLimit: { perMinute: 60 } } },
    binding: { allowSelfRegister: true, requireOnlineForBind: false, defaultServerId: '' },
    snapshot: { pushOnChange: true, pushOnServerConnect: true, reconcileIntervalMs: 600000 },
    servers: { s1: { syncCredentials: true, kickDuplicate: false } },
  }
}

async function fixture(t) {
  const calls = []
  const host = { state: reactive({ token: 'test', servers: [{ id: 's1', name: '主服' }], disposing: [] }), leaveGuards: new Set(),
    api: async (url, options = {}) => { calls.push([url, options]); return { ok: true, config: config() } } }
  const wrapper = mount(Settings, { props: { config: config() },
    global: { provide: { [Symbol.for('tsweb.vue.host')]: host } } })
  t.after(() => wrapper.unmount())
  await flushPromises()
  return { wrapper, calls, host }
}

test('接入群白名单与快照对账间隔都有输入控件，并按白名单路径提交', async t => {
  const { wrapper, calls } = await fixture(t)
  assert.equal(wrapper.get('[data-testid="adapter-whitelist"]').element.value, '111')
  assert.equal(wrapper.get('[data-testid="snapshot-interval"]').element.value, '10')

  await wrapper.get('[data-testid="adapter-whitelist"]').setValue('111\n\n  222  \n333')
  await wrapper.get('[data-testid="snapshot-interval"]').setValue('25')
  await wrapper.get('form').trigger('submit')
  await flushPromises()

  const [url, options] = calls.find(([, o]) => o.method === 'POST')
  assert.equal(url, '/api/qq-bind/config')
  const updates = options.json.updates
  assert.deepEqual(updates['adapters.legacy-http.groupWhitelist'], ['111', '222', '333'], '空白行与首尾空格必须被清掉')
  assert.equal(updates['snapshot.reconcileIntervalMs'], 25 * 60000, '界面按分钟填，落盘按毫秒')
  assert.equal(updates['servers.s1.syncCredentials'], true)
  assert.equal(updates['servers.s1.kickDuplicate'], false)
  // 脱敏 token 与 schema 不得回传
  assert.equal(Object.hasOwn(updates, 'adapters.legacy-http.token'), false)
  assert.equal(Object.hasOwn(updates, 'schema'), false)
})

test('关闭机器人接入与逐服开关仍然可写', async t => {
  const { wrapper, calls } = await fixture(t)
  await wrapper.get('[data-testid="adapter-enabled"]').setValue(false)
  await wrapper.get('[data-testid="adapter-rate"]').setValue('0')
  await wrapper.get('[data-testid="binding-self-register"]').setValue(false)
  await wrapper.get('[data-testid="server-kick-s1"]').setValue(true)
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  const updates = calls.find(([, o]) => o.method === 'POST')[1].json.updates
  assert.equal(updates['adapters.legacy-http.enabled'], false)
  assert.equal(updates['adapters.legacy-http.rateLimit.perMinute'], 0)
  assert.equal(updates['binding.allowSelfRegister'], false)
  assert.equal(updates['servers.s1.kickDuplicate'], true)
})
