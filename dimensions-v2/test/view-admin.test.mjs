import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'

import { defaults } from '../../plugins/dimensions/config.js'

let mount, flushPromises, view, h, cleanup
before(async () => {
  const dom = new JSDOM('<html><body></body></html>', {
    url: 'http://localhost/',
  })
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
  cleanup = async () => {
    dom.window.close()
    await fs.rm(tmp, { recursive: true, force: true })
  }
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
  ;({ h } = await import('vue'))
  ;({ mount, flushPromises } = await import('@vue/test-utils'))
  view = (await import(pathToFileURL(path.join(tmp, 'view.mjs')))).default
})
after(() => cleanup?.())

const target = (id, port) => ({
  id,
  serverId: id,
  name: id,
  command: id,
  host: '127.0.0.1',
  port,
  entry: true,
  enabled: true,
  hidden: false,
})
const click = async (w, selector) => {
  await w.get(selector).trigger('click')
  await flushPromises()
}
const save = async (w) => {
  await w.get('form.dimensions-editor').trigger('submit')
  await flushPromises()
}

async function fixture(t, { paused = false, missing = [], overview = false, extra = [] } = {}) {
  const config = {
    ...defaults(),
    enabled: !paused,
    revision: 7,
    listenHost: '127.0.0.1',
    listenPort: 17777,
    fallbackId: 'hall',
    targets: [target('hall', 7777), target('world', 7778), ...extra],
  }
  config.identity.enabled = true
  config.identity.archiveGroups = [{ id: 'shared', name: '共享进度' }]
  const runtime = {
    phase: paused ? 'stopped' : 'running',
    pid: paused ? null : 965,
    servicePid: 965,
    startedAt: Date.now() - 120000,
    connections: 3,
    rss: 8388608,
    lastHeartbeat: Date.now(),
    appliedRevision: 7,
    entryReady: !paused,
  }
  const state = {
    revision: 7,
    runtime,
    targetIssues: missing.map((id) => ({
      id,
      reason: 'missing',
      message: '已删除',
    })),
    pendingRevocations: 1,
    sessions: [],
    bridges: {},
    events: [{ at: Date.now(), type: 'bridge.revoked', targetId: 'world' }],
  }
  const servers = ['hall', 'world', 'new']
    .filter((id) => !missing.includes(id))
    .map((id) => ({ id, name: id, enabled: true }))
  const calls = []
  const host = {
    state: { disposing: [] },
    leaveGuards: new Set(),
    api: async (url, options = {}) => {
      const op = url.split('/api/dimensions/')[1].split('?')[0]
      const body = options.json && JSON.parse(JSON.stringify(options.json))
      calls.push({ op, body })
      if (op === 'status')
        return {
          epoch: config.revision,
          paused: !config.enabled,
          players: [],
          running: 0,
          queued: 0,
          version: '2.0.4',
        }
      if (op === 'options')
        return {
          epoch: config.revision,
          version: '2.0.4',
          releases: [],
          targets: structuredClone(config.targets),
          policy: {
            targets: structuredClone(config.targets),
            fallbackId: 'hall',
            routingMode: 'fill',
          },
        }
      if (op === 'bridges') return []
      if (op === 'servers') return { servers: structuredClone(servers) }
      if (op === 'config' && options.method === 'PUT') {
        const settings = { ...body }
        delete settings.password
        Object.assign(config, settings, { revision: body.revision + 1 })
        state.revision = config.revision
        state.targetIssues = state.targetIssues.filter((issue) =>
          config.targets.some((row) => row.id === issue.id),
        )
      }
      if (op === 'process/stop' || op === 'process/start') {
        config.enabled = op === 'process/start'
        config.revision++
        state.revision = config.revision
        Object.assign(runtime, {
          phase: config.enabled ? 'running' : 'stopped',
          pid: config.enabled ? 965 : null,
          entryReady: config.enabled,
        })
      }
      if (op === 'reconcile') state.pendingRevocations = 0
      if (['config', 'workspace', 'process/start', 'process/stop', 'reconcile'].includes(op))
        return structuredClone({ config, ...state })
      if (op === 'logs')
        return {
          cursor: 2,
          logs: ['heartbeat', 'bridge.revokeDeferred'].map((type, i) => ({
            id: i + 1,
            at: Date.now(),
            level: 'info',
            message: JSON.stringify({ type }),
          })),
        }
      if (op === 'worlds/jobs') return { jobs: [] }
      return {}
    },
  }
  const root = {
    render: () => h('div', [h('div', { id: 'tsweb-overlays', class: 'tsweb-ui' }), h(view)]),
  }
  const w = mount(root, {
    attachTo: document.body,
    global: { provide: { [Symbol.for('tsweb.vue.host')]: host } },
  })
  t.after(() => w.unmount())
  await flushPromises()
  if (!overview) {
    await w.findAll('nav button')[4].trigger('click')
    await flushPromises()
  }
  return { w, calls, config, servers }
}

test('从运行概览恢复已暂停入口时携带当前配置版本', async (t) => {
  const { w, calls } = await fixture(t, { paused: true, overview: true })
  await click(w, '[data-action=resume-entry]')
  assert.deepEqual(calls.find((c) => c.op === 'process/start').body, {
    revision: 7,
  })
  assert.equal(w.find('[data-action=resume-entry]').exists(), false)
})

test('暂停后允许更新监听地址和端口，非默认世界登记失效时仍能恢复入口', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'] })
  const { w, calls, config } = await fixture(t, { missing: ['world'] })
  await click(w, '[data-action=edit-entry]')
  assert.equal(w.get('[data-field=listenPort]').element.readOnly, true)
  await click(w, '[data-action=stop-to-edit]')
  t.mock.timers.tick(3000)
  await flushPromises()
  await click(w, '[data-action=confirm]')
  assert.deepEqual(calls.find((c) => c.op === 'process/stop').body, {
    revision: 7,
    confirm: true,
  })
  assert.equal(w.get('[data-field=listenPort]').element.readOnly, false)
  await w.get('[data-field=listenHost]').setValue('::1')
  await w.get('[data-field=listenPort]').setValue(18777)
  await save(w)
  assert.equal(config.listenHost, '::1')
  assert.equal(config.listenPort, 18777)
  assert.equal(w.get('[data-testid=process-address]').text(), '[::1]:18777')
  assert.equal(w.get('[data-action=process-start]').element.disabled, false)
  await click(w, '[data-action=process-start]')
  assert.deepEqual(calls.find((c) => c.op === 'process/start').body, {
    revision: 9,
    confirm: false,
  })
  assert.ok(w.find('[data-action=process-stop]').exists())
})

test('暂停期间保留服务状态，支持筛选心跳、查看撤销事件和重试', async (t) => {
  const { w, calls } = await fixture(t, { paused: true })
  await click(w, '[data-workspace=logs]')
  const stats = w.get('.process-card').text()
  assert.match(stats, /965/)
  assert.match(stats, /8\.0/)
  assert.match(stats, /r7/)
  assert.match(stats, /2分/)
  assert.match(stats, /独立服务/)
  assert.match(stats, /3\s*人/)
  assert.equal(w.findAll('.log-line').length, 1)
  assert.match(w.get('.log-line.warn').text(), /等待撤销旧绑定/)
  await w.get('[aria-label=不显示心跳包]').setValue(false)
  assert.equal(w.findAll('.log-line').length, 2)
  await click(w, '[data-workspace=events]')
  assert.match(w.get('.events').text(), /旧绑定已撤销/)
  await click(w, '[data-action=retry-revocations]')
  assert.ok(calls.some((c) => c.op === 'reconcile'))
  assert.equal(w.find('[data-action=retry-revocations]').exists(), false)
})

test('中心账号可切换原生模式并同时保存 HTTPS 回连地址', async (t) => {
  const { w, config } = await fixture(t)
  await click(w, '[data-action=identity-settings]')
  await w.get('[data-field=identityEnabled]').setValue(false)
  await w.get('[data-field=centerBaseUrl]').setValue('https://panel.example.com')
  assert.match(w.get('form.dimensions-editor').text(), /TShock 原生账号/)
  await save(w)
  assert.equal(config.identity.enabled, false)
  assert.equal(config.centerBaseUrl, 'https://panel.example.com')
})

test('连接页可换绑登记服、调整角色归属并联动开启直连与备份', async (t) => {
  const { w, config, servers, calls } = await fixture(t)
  servers.push({ id: 'recent', name: '新登记', enabled: true })
  await click(w, '[data-target=world]')
  await click(w, '[data-target-tab=connection]')
  const choices = w.get('[data-field=serverId]')
  assert.equal(choices.get('option[value=hall]').element.disabled, true)
  await choices.setValue('recent')
  assert.match(w.get('form.dimensions-editor').text(), /重启目标服/)
  await w.get('[data-field=probe-password]').setValue('temporary')
  await choices.setValue('new')
  assert.equal(w.get('[data-field=probe-password]').element.value, '')
  await choices.setValue('recent')
  await w.get('[data-field=probe-password]').setValue('test-only')
  await click(w, '[data-target-tab=identity]')
  await w.get('[data-field=archiveGroupId]').setValue('shared')
  await w.get('[data-field=allowDirect]').setValue(true)
  assert.equal(w.get('[data-field=backupUsers]').element.checked, true)
  await save(w)
  const row = config.targets[1]
  assert.equal(row.serverId, 'recent')
  const request = calls.find((c) => c.op === 'config' && c.body)
  assert.equal(request.body.password, 'test-only')
  assert.equal(request.body.targets[1].password, undefined)
  assert.equal(request.body.targets[1].probePassword, undefined)
  assert.equal(row.allowDirect, true)
  assert.equal(row.backupUsers, true)
  assert.equal(row.archiveGroupId, 'shared')
})

test('停用后向导可以继续核对原子服，保留原游戏端口', async (t) => {
  const { w, config } = await fixture(t)
  await click(w, '[data-target=world]')
  await click(w, '[data-target-tab=connection]')
  await w.get('[data-field=targetEnabled]').setValue(false)
  await save(w)
  assert.equal(config.targets[1].enabled, false)
  await click(w, '[data-action=add]')
  await w.get('[data-field=wizard-server]').setValue('world')
  await w.get('form').trigger('submit')
  assert.equal(w.get('[data-field=wizard-port]').element.value, '7778')
  assert.equal(w.get('[data-field=wizard-port]').element.readOnly, true)
})

test('移除路由后向导可重新选择原服、切换到已有共享组', async (t) => {
  const { w, config } = await fixture(t)
  await click(w, '[data-target=world]')
  await click(w, '[data-action=remove-target]')
  await click(w, '[data-action=confirm]')
  assert.deepEqual(
    config.targets.map((r) => r.id),
    ['hall'],
  )
  await click(w, '[data-action=add]')
  await w.get('[data-field=wizard-server]').setValue('world')
  await w.get('form').trigger('submit')
  await w.get('[data-field=wizard-storage]').setValue('shared')
  await w.get('[data-field=wizard-group]').setValue('shared')
  assert.equal(w.get('[data-field=wizard-group]').element.selectedOptions[0].text, '共享进度')
})

test('批量清理只移除已删除登记，不清理其他正常子服', async (t) => {
  const { w, config } = await fixture(t, {
    missing: ['world', 'gone'],
    extra: [target('gone', 7779)],
  })
  await click(w, '[data-action=cleanup-missing]')
  await click(w, '[data-action=confirm]')
  assert.deepEqual(
    config.targets.map((r) => r.id),
    ['hall'],
  )
  assert.equal(config.enabled, true)
  assert.equal(w.find('[data-action=cleanup-missing]').exists(), false)
})

test('32 个目标时仍允许从向导恢复停用服，不再列出新的登记服', async (t) => {
  const extra = Array.from({ length: 30 }, (_, i) => ({ ...target('node' + i, 8000 + i), enabled: i !== 0 }))
  const { w } = await fixture(t, { extra })
  assert.equal(w.get('[data-action=add]').element.disabled, false)
  await click(w, '[data-action=add]')
  const options = w
    .get('[data-field=wizard-server]')
    .findAll('option')
    .map((x) => x.element.value)
  assert.deepEqual(options, ['', 'node0'])
})
