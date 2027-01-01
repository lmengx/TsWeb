import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'

test('实时预览的 title 和 alt 优先使用 chinese，兼容旧字段和未加载的物品表', async t => {
  const dom = new JSDOM('<html><body></body></html>', { url: 'http://localhost/' }).window
  for (const key of ['window', 'document', 'Document', 'ShadowRoot', 'Element', 'HTMLElement', 'SVGElement', 'Node', 'Event', 'localStorage', 'location', 'history'])
    Object.defineProperty(globalThis, key, { configurable: true, value: dom[key] })

  const root = fileURLToPath(new URL('../../../', import.meta.url))
  await mkdir(path.join(root, 'tmp'), { recursive: true })
  const dir = await mkdtemp(path.join(root, 'tmp', 'status-panel-preview-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { build } = await import('vite')
  const { default: vue } = await import('@vitejs/plugin-vue')
  await build({
    configFile: false, logLevel: 'error', plugins: [vue()],
    resolve: { alias: { '@tsweb/client': path.join(root, 'client/sdk.js') } },
    build: {
      outDir: dir,
      lib: { entry: path.join(root, 'plugins/status-panel/ui/StatusPanel.vue'), formats: ['es'], fileName: () => 'panel.mjs' },
      rollupOptions: { external: ['vue', 'vue-router'] },
    },
  })
  const { mount, flushPromises } = await import('@vue/test-utils')
  const { reactive } = await import('vue')
  const { default: Panel } = await import(pathToFileURL(path.join(dir, 'panel.mjs')).href)
  const host = {
    state: reactive({ serverId: 'a', disposing: [] }),
    leaveGuards: new Set(),
    async api() {
      const row = { typeName: 'StaticText', text: '[i:1][i/s10:2][i:3][i:4][i:5]' }
      return { ok: true, config: { panels: { default: [row] } } }
    },
  }
  let deliver
  const fetch = t.mock.method(globalThis, 'fetch', () => new Promise(resolve => { deliver = resolve }))
  const wrapper = mount(Panel, { global: { provide: { [Symbol.for('tsweb.vue.host')]: host } } })
  t.after(() => { wrapper.unmount(); dom.close() })
  function check(names) {
    const icons = wrapper.findAll('.preview-item-icon')
    assert.deepEqual(icons.map(icon => icon.attributes('alt')), names)
    assert.deepEqual(icons.map(icon => icon.element.parentElement.title), names)
  }
  await flushPromises()
  check(['物品(1)', '物品(2)', '物品(3)', '物品(4)', '物品(5)'])
  assert.equal(fetch.mock.calls[0].arguments[0], '/plugins/data-items/client/ID.json')
  deliver({ ok: true, json: async () => ({ list: [
    { id: 1, chinese: '铁镐', english: 'Iron Pickaxe' },
    { id: 2, cn: '泥土块', english: 'Dirt Block' },
    { id: 3, english: 'Stone Block' },
    { id: 5, chinese: '蘑菇', cn: '旧名称' },
  ] }) })
  await flushPromises()
  check(['铁镐', '泥土块', 'Stone Block', '物品(4)', '蘑菇'])
  assert.equal(wrapper.get('.preview-item-icon').attributes('src'), '/plugins/data-items/client/img/img/Item_1.png')
})
