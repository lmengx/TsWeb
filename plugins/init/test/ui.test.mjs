import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import path from 'node:path'
const dom = new JSDOM('<div id="tsweb-overlays" class="tsweb-ui"></div>', { url: 'http://localhost/' }).window
for (const key of ['window', 'document', 'Element', 'HTMLElement', 'SVGElement', 'Node', 'Event'])
  Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom : dom[key] })
let mount, flushPromises, component, registerBase
before(async () => {
  const { build } = await import('vite')
  const { default: vue } = await import('@vitejs/plugin-vue')
  await build({ configFile: false, plugins: [vue()], resolve: { alias: { '@tsweb/client': path.resolve('client/sdk.js') } },
    build: { outDir: 'tmp/init-ui-test', emptyOutDir: true, lib: { entry: path.resolve('plugins/init/test/ui-entry.js'), formats: ['es'], fileName: () => 'init.mjs' }, rollupOptions: { external: ['vue', 'vue-router'] } } })
  ;({ mount, flushPromises } = await import('@vue/test-utils'))
  const entry = await import('../../../tmp/init-ui-test/init.mjs')
  component = entry.default; registerBase = entry.registerBase
})
let vue
async function fixture({ actions = { 'custom.read': true, 'custom.save': true }, intercept = () => {}, definitions, firstStep } = {}) {
  vue ||= await import('vue')
  const Choice = { props: ['modelValue'], emits: ['update:modelValue','next'], setup(props, { emit }) {
    return () => vue.h('button', { class: 'custom-choice', onClick: () => { emit('update:modelValue', true); emit('next') } }, '自定义插件选项')
  } }
  const step = { key: 'custom:settings', title: '第三方插件的设置', owner: 'custom', requires: ['custom.read','custom.save'], component: Choice,
    load: ({ request }) => request('/custom/read'), initial: () => null, validate: d => typeof d === 'boolean',
    save: ({ request, draft }) => request('/custom/save', { enabled: draft }) }
  const calls = [], registry = vue.shallowReactive({ initSteps: vue.shallowReactive(definitions || [step]) })
  const host = { registry, leaveGuards: new Set(), api: async (url, options) => {
    calls.push([url, options]); const result = await intercept(url, options)
    if (result !== undefined) return result
    if (url === '/api/ui/context') return { schema: 1, serverId: options.json.serverId, actions }
    return { status: '200' }
  } }
  const wrapper = mount(component, { props: { show: true, serverId: 'target', serverName: '目标服', firstStep },
    global: { stubs: { teleport: true }, provide: { [Symbol.for('tsweb.vue.host')]: host } } })
  await flushPromises()
  return { wrapper, calls, host }
}
test('first visit requests only SSC and needs an explicit decision before saving', async () => {
  const definitions = [], writes = []
  registerBase({ initStep: step => definitions.push({ ...step, key: 'base:' + step.id }) })
  const options = {
    definitions, firstStep: 'base:ssc',
    actions: Object.fromEntries(definitions.flatMap(step => step.requires.map(action => [action, true]))),
    intercept(url, request) {
      if (url !== '/api/base/ssc') return
      if (request.json) writes.push(request.json)
      return { enabled: !!request.json, runtimeEnabled: !!request.json, version: 'original' }
    },
  }
  const { wrapper, calls } = await fixture(options)
  try {
    assert.deepEqual(calls.map(([url]) => url), ['/api/ui/context', '/api/base/ssc'])
    const save = wrapper.get('.init-foot .primary')
    assert.equal(save.element.disabled, true)
    await wrapper.findAll('button.ssc-option')[0].trigger('click')
    await flushPromises()
    assert.equal(wrapper.get('.init-foot .primary').element.disabled, false)
    assert.equal(writes.length, 0)
    await wrapper.get('.init-foot .primary').trigger('click')
    await flushPromises()
    assert.deepEqual(writes, [{ enabled: true, version: 'original' }])
    assert.equal(wrapper.emitted('completed')[0][0].success, true)
  } finally { wrapper.unmount() }
  const skip = await fixture(options)
  try {
    await skip.wrapper.get('.init-foot .ghost').trigger('click')
    assert.equal(skip.wrapper.emitted('skip').length, 1)
    assert.equal(writes.length, 1)
  } finally { skip.wrapper.unmount() }
})
test('external plugin renders its own step and submits without changes to init core', async () => {
  const f = await fixture()
  try {
    assert.match(f.wrapper.text(), /目标服/)
    assert.match(f.wrapper.text(), /第三方插件的设置/)
    await f.wrapper.get('.custom-choice').trigger('click')
    assert.match(f.wrapper.text(), /确认初始化设置/)
    await f.wrapper.get('.done-card').trigger('click'); await f.wrapper.get('.done-card').trigger('click'); await flushPromises()
    assert.match(f.wrapper.text(), /初始化设置已保存/)
    assert.deepEqual(f.calls.map(([url]) => url), ['/api/ui/context','/custom/read','/custom/save'])
    assert.ok(f.calls.slice(1).every(([, options]) => options.headers['x-server-id'] === 'target'))
    await f.wrapper.get('.init-body .btn.primary').trigger('click')
    assert.equal(f.wrapper.emitted('completed')[0][0].success, true)
  } finally { f.wrapper.unmount() }
})

test('absent or unauthorized contributions are not probed and no fixed plugin settings appear', async () => {
  const f = await fixture({ actions: {} })
  try {
    assert.match(f.wrapper.text(), /当前没有可用的插件初始化步骤/)
    assert.equal(f.calls.length, 1)
    assert.doesNotMatch(f.wrapper.text(), /SSC|注册登录|反作弊|文件管理/)
  } finally { f.wrapper.unmount() }
})

test('provider failures show actual errors and can be reloaded', async () => {
  let fail = true
  const f = await fixture({ intercept: url => { if (fail && url === '/custom/read') throw new Error('目标服未同步') } })
  try {
    assert.match(f.wrapper.text(), /第三方插件的设置：目标服未同步/)
    fail = false; await f.wrapper.get('.btn.primary').trigger('click'); await flushPromises()
    assert.match(f.wrapper.text(), /自定义插件选项/)
  } finally { f.wrapper.unmount() }
})

test('unloading a provider invalidates the open wizard before saving', async () => {
  const f = await fixture()
  try {
    await f.wrapper.get('.custom-choice').trigger('click')
    f.host.registry.initSteps.splice(0); await flushPromises()
    assert.match(f.wrapper.text(), /流程已变化/)
    assert.equal(f.calls.some(([url]) => url === '/custom/save'), false)
  } finally { f.wrapper.unmount() }
})

test('a plugin re-import that empties and refills the registry is not a flow change', async () => {
  const vue = await import('vue')
  const Choice = { props: ['modelValue'], emits: ['update:modelValue', 'next'], setup(_, { emit }) {
    return () => vue.h('button', { class: 'reregistered', onClick: () => { emit('update:modelValue', true); emit('next') } }, '插件步骤选项')
  } }
  const step = { key: 'custom:settings', title: '第三方插件的设置', owner: 'custom', requires: ['custom.read', 'custom.save'], component: Choice,
    load: ({ request }) => request('/custom/read'), initial: () => null, validate: d => typeof d === 'boolean',
    save: ({ request, draft }) => request('/custom/save', { enabled: draft }) }
  const f = await fixture({ definitions: [step] })
  try {
    f.host.state = vue.reactive({ pluginsReconciling: false })
    assert.match(f.wrapper.text(), /第三方插件的设置/)

    f.host.state.pluginsReconciling = true
    f.host.registry.initSteps.splice(0)
    await flushPromises()
    assert.doesNotMatch(f.wrapper.text(), /流程已变化/, '重装窗口内的空注册表不是流程变化')

    f.host.registry.initSteps.push(step)
    f.host.state.pluginsReconciling = false
    await flushPromises()
    assert.doesNotMatch(f.wrapper.text(), /流程已变化/)
    assert.match(f.wrapper.text(), /第三方插件的设置/)

    await f.wrapper.get('.reregistered').trigger('click'); await flushPromises()
    assert.match(f.wrapper.text(), /确认初始化设置/, '重装后会话仍然可用')

    f.host.registry.initSteps.splice(0); await flushPromises()
    assert.match(f.wrapper.text(), /流程已变化/, '重装结束后的真实摘除仍要判定')
    assert.equal(f.calls.some(([url]) => url === '/custom/save'), false)
  } finally { f.wrapper.unmount() }
})

test('target-server context failure does not call provider APIs', async () => {
  const f = await fixture({ intercept: url => { if (url === '/api/ui/context') throw new Error('读取权限失败') } })
  try { assert.match(f.wrapper.text(), /读取权限失败/); assert.equal(f.calls.length, 1) }
  finally { f.wrapper.unmount() }
})

test('SSC conflict can be reloaded and reconfirmed in the modal without resaving completed steps', async () => {
  const definitions = []
  registerBase({ initStep: step => { if (step.id === 'ssc') definitions.push({ ...step, key: 'base:ssc' }) } })
  let goodWrites = 0, version = 'old', enabled = false, readFails = false
  const good = { key: 'custom:good', title: '已保存设置', order: 200, requires: ['custom.save'],
    component: { emits: ['next'], setup(_, { emit }) { return () => vue.h('button', { class: 'good-next', onClick: () => emit('next') }, '下一步') } },
    save: () => { goodWrites++; return {} } }
  const f = await fixture({ definitions: [...definitions, good],
    actions: { 'base.ssc.read': true, 'base.ssc.save': true, 'custom.save': true },
    intercept: (url, options) => {
      if (url !== '/api/base/ssc') return
      if (!options.json) {
        if (readFails) throw new Error('暂时无法读取')
        return { enabled, version, runtimeEnabled: false, needsRestart: enabled }
      }
      if (options.json.version !== version) throw Object.assign(new Error('SSC 配置已变化'), { status: 409 })
      enabled = options.json.enabled; version = 'saved'
      return { enabled, version, runtimeEnabled: false, needsRestart: enabled }
    } })
  try {
    const select = async () => {
      const card = () => f.wrapper.findAll('.vote-card').find(card => card.text().includes('开启 SSC'))
      await card().trigger('click'); await flushPromises()
      await card().trigger('click'); await flushPromises()
    }
    await select()
    await f.wrapper.get('.good-next').trigger('click')
    version = 'external-edit'
    await f.wrapper.get('.done-card').trigger('click'); await f.wrapper.get('.done-card').trigger('click'); await flushPromises()
    assert.match(f.wrapper.text(), /SSC 配置已变化/); assert.equal(goodWrites, 1)
    readFails = true
    await f.wrapper.get('.reload-step').trigger('click'); await flushPromises()
    assert.match(f.wrapper.text(), /暂时无法读取/)
    readFails = false
    await f.wrapper.get('.reload-step').trigger('click'); await flushPromises()
    assert.match(f.wrapper.text(), /已重新读取此步骤/)
    assert.equal(f.wrapper.find('.done-card').exists(), false)
    await select()
    await f.wrapper.get('.done-card').trigger('click'); await f.wrapper.get('.done-card').trigger('click'); await flushPromises()
    assert.match(f.wrapper.text(), /初始化设置已保存/)
    assert.match(f.wrapper.text(), /需要重启游戏服/)
    assert.equal(goodWrites, 1)
    assert.equal(enabled, true)
    assert.ok(f.calls.filter(([url]) => url === '/api/base/ssc').every(([, options]) => options.headers['x-server-id'] === 'target'))
  } finally { f.wrapper.unmount() }
})
