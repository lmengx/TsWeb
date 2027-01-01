import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'

test('2.0 管理页面可修改分流、确认更新及查找玩家，未保存时禁止换版', async (t) => {
  const dom = new JSDOM('<html><body></body></html>', { url: 'http://localhost/' })
  for (const key of [
    'window',
    'document',
    'Document',
    'ShadowRoot',
    'Element',
    'HTMLElement',
    'SVGElement',
    'Node',
    'Event',
    'FileReader',
    'localStorage',
    'location',
    'history',
  ])
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: key === 'window' ? dom.window : dom.window[key],
    })
  const { build } = await import('vite'),
    { default: vue } = await import('@vitejs/plugin-vue')
  const tmp = await fs.mkdtemp(path.resolve('tmp/dimensions-view-'))
  t.after(async () => {
    dom.window.close()
    await fs.rm(tmp, { recursive: true, force: true })
  })
  await build({
    configFile: false,
    plugins: [vue()],
    resolve: { alias: { '@tsweb/client': path.resolve('client/sdk.js') } },
    build: {
      outDir: tmp,
      lib: {
        entry: path.resolve('plugins/dimensions/ui/Standalone.vue'),
        formats: ['es'],
        fileName: () => 'view.mjs',
      },
      rollupOptions: { external: ['vue', 'vue-router'] },
    },
    logLevel: 'error',
  })
  const { h } = await import('vue'),
    { mount, flushPromises } = await import('@vue/test-utils')
  const view = (await import(pathToFileURL(path.join(tmp, 'view.mjs')))).default
  const data = {
    status: {
      epoch: 1,
      players: [{ id: 'x', name: 'Lab10', targetId: 'a' }],
      version: 'a',
      queued: 0,
      running: 0,
      dirty: 0,
    },
    options: {
      epoch: 1,
      version: 'a',
      releases: ['a', 'b'],
      policy: {
        targets: [{ id: 'a', name: '大厅', entry: true, distributionValue: 10 }],
        fallbackId: 'a',
        routingMode: 'fill',
        connectTimeoutMs: 16000,
        connectionLimit: 10,
        connectionRate: 100,
        chatRate: 2,
      },
      targets: [{ id: 'a', command: 'hall', enabled: true, serverId: 'server' }],
    },
    bridges: [{ serverId: 'server', active: 'a', unconfirmed: 0 }],
  }
  const calls = []
  const host = {
    state: { disposing: [] },
    leaveGuards: new Set(),
    api: async (url, { json }) => {
      const method = url.split('/').at(-1)
      if (method === 'accounts')
        return {
          accounts: [{ id: '1', name: 'Lab10', owners: [], uuids: [], group: 'default', hasPassword: true }],
          mappings: [],
          locks: [],
        }
      if (method === 'saveAccount') {
        calls.push(method)
        assert.equal(json.group, 'guest')
        return { id: '1' }
      }
      if (!json) return structuredClone(data[method])
      calls.push(method)
      assert.equal(json.expectedEpoch, data.status.epoch)
      assert.ok(json.operationId)
      if (method === 'configure') data.options.policy = JSON.parse(JSON.stringify(json.policy))
      if (method === 'reload')
        data.options.version = data.bridges[0].active = data.status.version = json.version
      data.options.epoch = ++data.status.epoch
      return { version: data.status.version, pauseMs: 18, stage: 'complete' }
    },
  }
  const w = mount(
    { render: () => h('div', [h('div', { id: 'tsweb-overlays', class: 'tsweb-ui' }), h(view)]) },
    { attachTo: document.body, global: { provide: { [Symbol.for('tsweb.vue.host')]: host } } },
  )
  t.after(() => w.unmount())
  await flushPromises()
  const tab = async (n) => w.findAll('nav button')[n].trigger('click')
  const confirm = async () => {
    await w.get('[data-action="confirm"]').trigger('click')
    await flushPromises()
  }
  await tab(1)
  await w.get('[aria-label="世界名称 a"]').setValue('庭院')
  await tab(0)
  assert.ok(w.get('.primary').element.disabled)
  await tab(1)
  await w.get('form').trigger('submit')
  await confirm()
  assert.equal(data.options.policy.targets[0].name, '庭院')
  await tab(0)
  await w.get('.primary').trigger('click')
  await confirm()
  assert.deepEqual(calls, ['configure', 'reload'])
  assert.match(w.text(), /18 ms/)
  await tab(2)
  assert.match(w.text(), /Lab10/)
  await w.get('[type=search]').setValue('nobody')
  assert.match(w.text(), /没有匹配/)
  await tab(3)
  await flushPromises()
  assert.match(w.text(), /已设密码/)
  await w
    .findAll('button')
    .find((b) => b.text() === '修改')
    .trigger('click')
  const form = w.get('form.box')
  await form.findAll('input')[1].setValue('guest')
  await form.trigger('submit')
  await flushPromises()
  assert.equal(calls.at(-1), 'saveAccount')
  const { defaults, validateConfig } = await import('../../plugins/dimensions/config.js')
  const config = defaults()
  config.enabled = config.identity.enabled = true
  config.fallbackId = 'a'
  config.targets = [
    {
      id: 'a',
      name: '主城',
      host: '127.0.0.1',
      port: 7780,
      serverId: 'server',
      command: 'hall',
      hidden: false,
      enabled: true,
      entry: true,
    },
  ]
  data.config = { config: validateConfig(config) }
  data.servers = { servers: [{ name: '主城', id: 'server', enabled: true }] }
  data.workspace = {
    revision: 0,
    runtime: { phase: 'running' },
    bridges: { a: { ready: true } },
    sessions: [],
    population: [],
  }
  data['logs?after=0&limit=200'] = { logs: [], cursor: 0 }
  await tab(4)
  await flushPromises()
  assert.ok(w.find('[data-workspace="accounts"]').exists())
  assert.match(w.text(), /主城/)
  await w.get('[data-workspace="accounts"]').trigger('click')
  await flushPromises()
  assert.match(w.text(), /Lab10/)
  await tab(0)
  const offline = {
    ...host,
    state: { disposing: [] },
    leaveGuards: new Set(),
    api: async (url) => {
      if (url.endsWith('/installation')) return { bundled: true, configured: false }
      throw Error('unconfigured')
    },
  }
  const setup = mount(view, {
    attachTo: document.body,
    global: { provide: { [Symbol.for('tsweb.vue.host')]: offline } },
  })
  t.after(() => setup.unmount())
  await flushPromises()
  const formPlan = setup.get('form.plan')
  assert.equal(formPlan.findAll('fieldset').length, 1)
  await formPlan
    .findAll('button')
    .find((b) => b.text() === '添加子服')
    .trigger('click')
  assert.equal(formPlan.findAll('fieldset').length, 2)
  await formPlan.trigger('submit')
  assert.match(setup.text(), /重复/)
  await formPlan
    .findAll('button')
    .find((b) => b.text() === '移除')
    .trigger('click')
  const download = t.mock.method(window.HTMLAnchorElement.prototype, 'click', () => {})
  const dataBlob = t.mock.method(URL, 'createObjectURL', () => 'blob:fixture')
  await formPlan.get('fieldset input[placeholder*=ServerPlugins]').setValue('C:/demo/hall')
  await formPlan.trigger('submit')
  assert.equal(download.mock.callCount(), 1)
  const obj = JSON.parse(await dataBlob.mock.calls[0].arguments[0].text())
  assert.equal(obj.publicGame, false)
  assert.equal(obj.maxPlayers, 0)
  assert.equal(obj.fallbackId, obj.worlds[0].id)
  assert.equal(obj.worlds[0].directory, 'C:/demo/hall')
  assert.doesNotMatch(JSON.stringify(obj), /token|password|managementKey|bridgeKey/i)
})
