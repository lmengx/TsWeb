import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import path from 'node:path'
import fs from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { defaults, validateConfig } from '../config.js'
import { maintenanceDefaults } from '../maintenance.js'
import { insertPlainText, readEditorSelection, setEditorSelection } from '../ui/chat-editor-dom.js'
const root = fileURLToPath(new URL('../../../', import.meta.url))
const dom = new JSDOM('<html><body></body></html>', { url: 'http://localhost/' }).window
for (const key of ['window', 'document', 'Document', 'ShadowRoot', 'Element', 'HTMLElement', 'SVGElement', 'Node', 'Event', 'FileReader', 'localStorage', 'location', 'history']) Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom : dom[key] })
let mount, flushPromises, component, temp, h
before(async () => {
  temp = await fs.mkdtemp(path.join(root, 'tmp/dimensions-ui-'))
  const { build } = await import('vite'), { default: vue } = await import('@vitejs/plugin-vue')
  await build({ configFile: false, root, plugins: [vue()], resolve: { alias: { '@tsweb/client': path.join(root, 'client/sdk.js') } }, build: { outDir: temp, lib: { entry: fileURLToPath(new URL('../ui/Dimensions.vue', import.meta.url)), formats: ['es'], fileName: () => 'view.mjs' }, rollupOptions: { external: ['vue', 'vue-router'] } }, logLevel: 'error' })
  ;({ h } = await import('vue')); ({ mount, flushPromises } = await import('@vue/test-utils')); component = (await import(pathToFileURL(path.join(temp, 'view.mjs')))).default
})
after(async () => { if (temp) await fs.rm(temp, { recursive: true, force: true }); dom.close() })
const target = (id, port) => ({ id, name: id === 'hall' ? '大厅' : '生存', command: id, serverId: id, host: '127.0.0.1', port, enabled: true, entry: true, hidden: false })
const savedConfig = () => ({ ...defaults(), listenHost: '127.0.0.1', listenPort: 17777, fallbackId: 'hall', targets: [target('hall', 7777), target('world', 7778)] })
function fixture(t, override = () => undefined, saved = savedConfig()) {
  const calls = [], state = { revision: saved.revision, runtime: { phase: saved.enabled ? 'running' : 'stopped' }, sessions: [], bridges: {}, events: [] }
  const host = { state: { disposing: [] }, leaveGuards: new Set(), api: async (url, options = {}) => {
    calls.push([url, options]); const result = await override(url, options); if (result !== undefined) return result
    if (url.endsWith('/config') && options.method === 'PUT') { Object.assign(saved, JSON.parse(JSON.stringify(options.json)), { revision: options.json.revision + 1 }); state.revision = saved.revision; return { config: structuredClone(saved), runtime: structuredClone(state.runtime) } }
    if (url.endsWith('/config')) return { config: structuredClone(saved) }
    if (url.endsWith('/servers')) return { servers: [{ id: 'hall', name: '大厅管理服', host: 'wrong-rest-host', port: 7878 }, { id: 'world', name: '生存管理服' }, { id: 'new', name: '新管理服' }] }
    if (url.endsWith('/status') || url.endsWith('/reconcile')) return structuredClone(state)
    return {}
  } }
  // Render real teleports inside the harness so async child state survives updates.
  const harness = { render: () => h('div', [h('div', { id: 'tsweb-overlays', class: 'tsweb-ui' }), h(component)]) }
  const wrapper = mount(harness, { attachTo: document.body, global: { provide: { [Symbol.for('tsweb.vue.host')]: host } } })
  t.after(() => wrapper.unmount()); return { wrapper, calls, host, state }
}
const button = (wrapper, label) => wrapper.findAll('button').find(b => b.text() === label)
const writes = f => f.calls.filter(([, options]) => options.method === 'PUT')
const dialog = wrapper => wrapper.findAll('[role=dialog]').at(-1)

test('entry shows the built-in versions for 326 child servers without requiring a package download', async t => {
  const f = fixture(t)
  f.state.runtime = { phase: 'running', entryReady: true }
  await flushPromises()
  assert.equal(f.wrapper.get('[data-entry-versions]').text(), '连接 326 子服支持 1.4.5.8、1.4.6.1、1.4.6.2')
  assert.doesNotMatch(f.wrapper.text(), /下载协议包/)
})
const confirm = async wrapper => { await dialog(wrapper).get('[data-action=confirm]').trigger('click'); await flushPromises() }
const selectVisual = async (editor, start, end = start) => {
  const visual = editor.get('.affix-visual')
  visual.element.focus(); setEditorSelection(visual.element, start, end)
  await visual.trigger('mouseup')
}

test('center callback address can be edited and saved while the entry is stopped', async t => {
  const f = fixture(t); await flushPromises()
  await f.wrapper.get('[data-action=identity-settings]').trigger('click'); await flushPromises()
  const input = f.wrapper.get('[data-field=centerBaseUrl]')
  assert.equal(input.attributes('type'), 'url')
  await input.setValue('https://panel.example.com')
  await f.wrapper.get('form').trigger('submit'); await flushPromises()
  assert.equal(writes(f).at(-1)[1].json.centerBaseUrl, 'https://panel.example.com')
  assert.equal(writes(f).at(-1)[1].json.enabled, false)
})

test('entry service shortcuts open the matching draft and disable background service actions', async t => {
  const f = fixture(t); await flushPromises()
  await f.wrapper.get('[data-action=entry-service-settings]').trigger('click')
  assert.equal(dialog(f.wrapper).attributes('aria-label'), '编辑维度入口')
  for (const action of ['entry-service-settings', 'main-city-settings', 'edit-captcha', 'toggle-captcha']) {
    assert.equal(f.wrapper.get(`[data-action=${action}]`).element.disabled, true)
  }
  await button(dialog(f.wrapper), '取消').trigger('click')
  assert.equal(f.wrapper.get('[data-action=entry-service-settings]').element.disabled, false)
  assert.equal(writes(f).length, 0)
})

test('main city service reports configured but ineffective city when center accounts are disabled', async t => {
  const saved = savedConfig()
  saved.identity.enabled = false
  saved.identity.mainCity.enabled = true
  const f = fixture(t, undefined, saved); await flushPromises()
  const city = f.wrapper.get('[aria-label="主城世界"]')
  assert.equal(city.attributes('data-active'), 'false')
  assert.equal(city.get('.service-state').text(), '未生效')
  assert.match(city.text(), /需要先启用中心账号/)
  assert.equal(writes(f).length, 0)
})

test('shared toggles retain labels and checked state while direct login immediately locks its Users backup', async t => {
  const saved = savedConfig()
  saved.identity.enabled = true
  const f = fixture(t, undefined, saved); await flushPromises()
  await f.wrapper.get('[data-target=hall]').trigger('click'); await flushPromises()
  await f.wrapper.get('[data-target-tab=identity]').trigger('click')
  const direct = f.wrapper.get('[data-field=allowDirect]')
  const backup = f.wrapper.get('[data-field=backupUsers]')
  assert.equal(direct.element.closest('label').control, direct.element)
  assert.equal(direct.attributes('role'), 'switch')
  assert.equal(direct.attributes('aria-checked'), 'false')
  await direct.setValue(true)
  assert.equal(direct.attributes('aria-checked'), 'true')
  assert.equal(backup.element.checked, true)
  assert.equal(backup.element.disabled, true)
  await direct.setValue(false)
  assert.equal(backup.element.checked, true)
  assert.equal(backup.element.disabled, false)
  await backup.setValue(false)
  assert.equal(backup.attributes('aria-checked'), 'false')
  assert.equal(writes(f).length, 0)
})

test('homepage shows effective local policy when center authentication is disabled', async t => {
  const saved = savedConfig()
  saved.identity.enabled = false
  saved.identity.archiveGroups = [{ id: 'shared', name: '共享进度' }]
  saved.targets[0].archiveGroupId = 'shared'
  saved.targets[0].allowDirect = false
  const f = fixture(t, undefined, saved)
  await flushPromises()
  const card = f.wrapper.get('[data-target=hall]')
  assert.match(card.get('.world-policy-tags').text(), /本地角色存档/)
  assert.equal(card.get('.world-direct').text(), '沿用本服登录规则')
  assert.equal(writes(f).length, 0)
})

test('homepage shows shared storage and direct policy when center authentication is enabled', async t => {
  const saved = savedConfig()
  saved.identity.enabled = true
  saved.identity.archiveGroups = [{ id: 'shared', name: '共享进度' }]
  saved.targets[0].archiveGroupId = 'shared'
  saved.targets[0].allowDirect = true
  const f = fixture(t, undefined, saved)
  await flushPromises()
  assert.match(f.wrapper.get('[data-target=hall] .world-policy-tags').text(), /共享进度/)
  assert.equal(f.wrapper.get('[data-target=hall] .world-direct').text(), '允许直连')
  assert.equal(f.wrapper.get('[data-target=world] .world-direct').text(), '仅维度入口')
  assert.equal(writes(f).length, 0)
})

test('homepage highlights active maintenance and filters worlds without writing configuration', async t => {
  const saved = savedConfig()
  saved.targets[1].maintenance = { ...maintenanceDefaults(), enabled: true, mode: 'world', message: '升级模组中' }
  const f = fixture(t, undefined, saved)
  f.state.runtime = { phase: 'running' }; f.state.bridges = { hall: { ready: true }, world: { ready: true } }
  f.state.population = [{ id: 'hall', online: 0 }]
  await flushPromises()
  assert.match(f.wrapper.get('[aria-label="维护提醒"]').text(), /1 个世界正在维护/)
  const maintained = f.wrapper.get('[data-target=world]')
  assert.ok(maintained.classes().includes('world-maintenance'))
  assert.match(maintained.get('.world-maintenance-notice').text(), /升级模组中/)
  assert.match(maintained.get('.world-maintenance-notice').text(), /前往维护世界/)
  assert.equal(maintained.findAll('.population-value')[0].text(), '—')
  assert.equal(f.wrapper.get('[data-target=hall]').findAll('.population-value')[0].text(), '0人')
  await f.wrapper.get('[data-world-filter=ready]').trigger('click')
  assert.deepEqual(f.wrapper.findAll('.world-mini').map(card => card.attributes('data-target')), ['hall'])
  await f.wrapper.get('[data-action=filter-maintenance]').trigger('click')
  assert.deepEqual(f.wrapper.findAll('.world-mini').map(card => card.attributes('data-target')), ['world'])
  assert.equal(f.wrapper.get('[data-world-filter=maintenance]').attributes('aria-pressed'), 'true')
  await f.wrapper.get('[data-world-filter=attention]').trigger('click')
  assert.equal(f.wrapper.findAll('.world-mini').length, 0)
  assert.match(f.wrapper.get('.world-filter-empty').text(), /当前没有符合该状态的世界/)
  assert.equal(writes(f).length, 0)
})

test('maintenance banners, filters and card highlights expire together after a status refresh', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const saved = savedConfig()
  saved.targets[1].maintenance = { ...maintenanceDefaults(), enabled: true, until: now + 1000 }
  const f = fixture(t, undefined, saved)
  f.state.runtime = { phase: 'running' }; f.state.bridges = { hall: { ready: true }, world: { ready: true } }
  await flushPromises()
  assert.ok(f.wrapper.get('[data-target=world]').classes().includes('world-maintenance'))
  now += 2000
  await button(f.wrapper, '刷新').trigger('click'); await flushPromises()
  assert.equal(f.wrapper.find('[aria-label="维护提醒"]').exists(), false)
  assert.equal(f.wrapper.get('[data-target=world]').classes().includes('world-maintenance'), false)
  assert.match(f.wrapper.get('[data-world-filter=maintenance]').text(), /0/)
  assert.match(f.wrapper.get('[data-target=world] .world-mini-status').text(), /可通过维度接入/)
})

test('expired maintenance is absent from the homepage warning and attention includes pairing errors', async t => {
  const saved = savedConfig()
  saved.targets[1].maintenance = { ...maintenanceDefaults(), enabled: true, until: Date.now() - 1000 }
  const f = fixture(t, undefined, saved)
  f.state.runtime = { phase: 'running' }; f.state.bridges = { hall: { ready: true }, world: { ready: false, error: '桥接握手失败' } }
  await flushPromises()
  assert.equal(f.wrapper.find('[aria-label="维护提醒"]').exists(), false)
  assert.equal(f.wrapper.get('[data-target=world]').classes().includes('world-maintenance'), false)
  await f.wrapper.get('[data-world-filter=attention]').trigger('click')
  assert.deepEqual(f.wrapper.findAll('.world-mini').map(card => card.attributes('data-target')), ['world'])
  assert.match(f.wrapper.get('[data-target=world]').text(), /桥接握手失败/)
  await f.wrapper.get('[data-target=world]').trigger('click'); await flushPromises()
  assert.equal(f.wrapper.get('.target-health h4').text(), '对接失败')
})

test('target workspace separates saved live status from draft switches and shows missing population honestly', async t => {
  const f = fixture(t)
  f.state.runtime = { phase: 'running' }; f.state.bridges = { world: { ready: true, checkedAt: 1, version: '1.2.10' } }
  await flushPromises(); await f.wrapper.get('[data-target=world]').trigger('click'); await flushPromises()
  const workspace = f.wrapper.get('.target-workspace')
  assert.deepEqual(workspace.findAll('[data-target-tab]').map(tab => tab.attributes('data-target-tab')), ['overview', 'connection', 'identity', 'admission', 'maintenance'])
  assert.equal(workspace.get('[data-target-tab=overview]').attributes('aria-current'), 'page')
  assert.equal(workspace.get('.target-health h4').text(), '可通过维度接入')
  assert.equal(workspace.get('[data-metric=population]').text(), '—')
  await workspace.get('[data-target-tab=connection]').trigger('click')
  await workspace.get('[data-field=targetEnabled]').setValue(false)
  await workspace.get('[data-target-tab=overview]').trigger('click')
  assert.equal(workspace.get('.target-health h4').text(), '可通过维度接入')
  assert.equal(workspace.get('.draft-badge').text(), '有未保存修改')
  assert.equal(writes(f).length, 0)
})

test('target admission save leaves connection drafts intact and route cards flag degraded checks', async t => {
  const limits = { revision: 'a'.repeat(64), maxSlots: 20, reservedSlots: 2, serverFullReason: 'full' }
  const f = fixture(t, (url, options) => url.includes('/admission') ? options.method === 'POST' ? { ...options.json, effective: options.json } : structuredClone(limits) : undefined)
  f.state.runtime = { phase: 'running' }; f.state.bridges = { world: { ready: true, degraded: true, error: '接口超时' } }
  await flushPromises()
  assert.match(f.wrapper.get('[data-target=world]').text(), /管理连接异常/)
  await f.wrapper.get('[data-target=world]').trigger('click'); await flushPromises()
  await f.wrapper.get('[data-target-tab=connection]').trigger('click')
  await f.wrapper.get('[data-field=name]').setValue('名称草稿')
  await f.wrapper.get('[data-target-tab=admission]').trigger('click')
  await f.wrapper.get('[data-field=maxSlots]').setValue(25)
  await f.wrapper.get('form').trigger('submit'); await flushPromises()
  assert.equal(f.calls.filter(([url, options]) => url.endsWith('/admission') && options.method === 'POST').length, 1)
  assert.equal(writes(f).length, 0)
  assert.equal(f.wrapper.get('[data-field=name]').element.value, '名称草稿')
  assert.match(f.wrapper.get('.draft-state').text(), /其他分类的草稿尚未保存/)
})

test('HTTP crypto fallback creates unique channel and archive IDs and preserves saved associations', async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { getRandomValues: dom.crypto.getRandomValues.bind(dom.crypto) } })
  t.after(() => original ? Object.defineProperty(globalThis, 'crypto', original) : delete globalThis.crypto)
  const saved = savedConfig(), f = fixture(t, url => url.endsWith('/qq-groups') ? { groups: [] } : undefined, saved)
  await flushPromises(); await f.wrapper.get('[data-action=identity-settings]').trigger('click'); await flushPromises()
  const editor = f.wrapper.get('.identity-editor')
  await editor.get('[data-policy-tab=channels]').trigger('click')
  for (let i = 0; i < 2; i++) await button(editor, '＋ 新建频道').trigger('click')
  await editor.findAll('.channel-card')[0].findAll('.membership')[1].get('input[type=checkbox]').setValue(true)
  await editor.get('[data-policy-tab=archives]').trigger('click')
  for (let i = 0; i < 2; i++) await button(editor, '＋ 新建存档组').trigger('click')
  assert.equal(editor.findAll('.archive-row').length, 2)
  assert.equal(writes(f).length, 0)
  await f.wrapper.get('form').trigger('submit'); await flushPromises()
  const written = writes(f)[0][1].json.identity
  assert.equal(written.channels.length, 2); assert.equal(written.archiveGroups.length, 2)
  const ids = [...written.channels, ...written.archiveGroups].map(item => item.id)
  assert.equal(new Set(ids).size, 4)
  for (const id of ids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.deepEqual(written.channels[0].members, [{ targetId: 'hall', prefix: '', suffix: '' }])
  assert.deepEqual(saved.identity.channels, written.channels)
  assert.deepEqual(saved.identity.archiveGroups, written.archiveGroups)
})

test('styled selects support keyboard selection, Escape and retain policy drafts', async t => {
  const f = fixture(t, url => url.endsWith('/qq-groups') ? { groups: [] } : undefined)
  await flushPromises(); await f.wrapper.get('[data-action=identity-settings]').trigger('click'); await flushPromises()
  const editor = f.wrapper.get('.identity-editor')
  const trigger = editor.get('[role=combobox]')
  assert.equal(trigger.attributes('aria-label'), '处理方案')
  await trigger.trigger('keydown', { key: 'ArrowDown' }); await flushPromises()
  assert.equal(trigger.attributes('aria-expanded'), 'true')
  assert.equal(f.wrapper.findAll('[role=option]').length, 3)
  await trigger.trigger('keydown', { key: 'End' })
  await trigger.trigger('keydown', { key: 'Enter' }); await flushPromises()
  assert.equal(editor.get('select').element.value, 'kick')
  assert.match(trigger.text(), /拒绝进入/)
  assert.equal(writes(f).length, 0)
  await trigger.trigger('click'); await flushPromises()
  await trigger.trigger('keydown', { key: 'Escape' }); await flushPromises()
  assert.equal(f.wrapper.find('[role=listbox]').exists(), false)
  assert.equal(f.wrapper.find('.identity-editor').exists(), true)
})

test('styled select pointer choices emit original change handlers and skip disabled options', async t => {
  const f = fixture(t)
  await flushPromises(); await f.wrapper.get('[data-target=world]').trigger('click'); await flushPromises()
  const select = f.wrapper.get('[data-field=serverId]')
  const control = select.element.closest('.dimension-select')
  const trigger = f.wrapper.findAll('[role=combobox]').find(w => w.element.parentElement === control)
  await trigger.trigger('click'); await flushPromises()
  const options = f.wrapper.findAll('[role=option]')
  assert.equal(options[0].attributes('aria-disabled'), 'true')
  await options[0].trigger('click'); await flushPromises()
  assert.equal(select.element.value, 'world')
  await trigger.trigger('click'); await flushPromises()
  await f.wrapper.findAll('[role=option]').find(o => o.text() === '新管理服').trigger('click'); await flushPromises()
  assert.equal(select.element.value, 'new')
  assert.equal(writes(f).length, 0)
})

test('styled select labels target the visible control and blur dismisses the menu', async t => {
  const f = fixture(t, url => url.endsWith('/qq-groups') ? { groups: [] } : undefined)
  await flushPromises(); await f.wrapper.get('[data-action=identity-settings]').trigger('click'); await flushPromises()
  const trigger = f.wrapper.get('.identity-editor [role=combobox]')
  assert.equal(trigger.element.closest('label').control, trigger.element)
  await trigger.trigger('click'); await flushPromises()
  assert.equal(f.wrapper.find('[role=listbox]').exists(), true)
  await trigger.trigger('blur'); await flushPromises()
  assert.equal(f.wrapper.find('[role=listbox]').exists(), false)
  assert.equal(f.wrapper.find('.identity-editor').exists(), true)
})

test('styled selects retain the undefined placeholder value before a player destination is chosen', async t => {
  const f = fixture(t)
  f.state.sessions = [{ id: 'placeholder', name: '待切服玩家', targetId: 'hall', connected: true }]
  await flushPromises(); await button(f.wrapper, '刷新').trigger('click'); await flushPromises()
  const select = f.wrapper.get('.session-actions [role=combobox]')
  assert.match(select.text(), /选择目标子服/)
  assert.equal(f.wrapper.get('.session-actions select').element.selectedIndex, 0)
  await select.trigger('keydown', { key: 'ArrowDown' }); await flushPromises()
  assert.equal(f.wrapper.findAll('[role=option]')[0].attributes('aria-selected'), 'true')
  assert.equal(f.calls.some(([url]) => url.endsWith('/switch')), false)
})

test('identity policy edits stay in a draft and direct login requires Users backup independently of archives', async t => {
  const saved = savedConfig()
  saved.identity.archiveGroups = [{ id: 'shared', name: '共享角色' }]
  const f = fixture(t, url => url.endsWith('/qq-groups') ? { groups: [] } : undefined, saved)
  await flushPromises(); await f.wrapper.get('[data-action=identity-settings]').trigger('click'); await flushPromises()
  const editor = f.wrapper.get('.identity-editor')
  const control = text => editor.findAll('label').find(label => label.text().startsWith(text)).find('input,select')
  await control('启用维度中心账号').setValue(true)
  await editor.get('[data-policy-tab=login]').trigger('click')
  assert.equal(control('同一玩家 UUID 记录上限').element.value, '1')
  assert.equal(control('验证位置').element.value, 'before'); assert.equal(control('验证方式').element.value, 'password')
  await control('同一玩家 UUID 记录上限').setValue(2)
  await editor.get('[data-policy-tab=archives]').trigger('click')
  const row = editor.findAll('.target-policy')[0]
  await row.find('select').setValue('shared')
  await row.findAll('input[type=checkbox]')[0].setValue(true)
  const backup = row.findAll('input[type=checkbox]')[1]
  assert.equal(backup.element.checked, true); assert.equal(backup.element.disabled, true)
  assert.equal(saved.identity.enabled, false); assert.equal(saved.identity.uuidLimit, 1); assert.equal(writes(f).length, 0)
  await f.wrapper.get('form').trigger('submit'); await flushPromises()
  const written = writes(f)[0][1].json
  assert.equal(written.identity.enabled, true); assert.equal(written.identity.uuidLimit, 2)
  assert.equal(written.targets[0].allowDirect, true); assert.equal(written.targets[0].backupUsers, true); assert.equal(written.targets[0].archiveGroupId, 'shared')
  assert.ok(!written.targets[1].archiveGroupId)
})

test('shared archive initialization submits the selected revision and explicit replacement choice', async t => {
  const saved = savedConfig(); saved.targets[0].archiveGroupId = 'shared'
  const account = { id: 'account-a', name: '历史玩家', group: 'member', registeredAt: 1000, lastAccessedAt: 2000, uuids: [], owners: [], hasPassword: true }
  const f = fixture(t, (url, options) => {
    if (url.endsWith('/accounts')) return { accounts: [account], mappings: [{ serverId: 'hall', accountId: account.id, localId: 12 }] }
    if (url.includes('/archives/info?')) return { groupId: 'shared', revision: 6, exists: true }
    if (url.endsWith('/archives/import')) return { imported: true, revision: 7 }
  }, saved)
  await flushPromises(); await f.wrapper.get('[data-workspace=accounts]').trigger('click'); await flushPromises()
  const panel = f.wrapper.get('.accounts-panel')
  await panel.get('[data-account-action=archive]').trigger('click'); await flushPromises()
  const archive = dialog(f.wrapper)
  await archive.findAll('select')[0].setValue('account-a')
  await archive.findAll('select')[1].setValue('hall'); await flushPromises()
  assert.ok(f.calls.some(([url]) => url.includes('/archives/info?') && url.includes('accountId=account-a') && url.includes('targetId=hall')))
  assert.match(archive.text(), /6（已有存档）/)
  assert.equal(archive.findAll('input[type=number]').length, 0)
  await archive.get('input[type=checkbox]').setValue(true)
  await button(archive, '从来源服初始化角色').trigger('click'); await flushPromises()
  const writes = f.calls.filter(([url, options]) => url.endsWith('/archives/import') && options.method === 'POST')
  assert.equal(writes.length, 1)
  assert.deepEqual(writes[0][1].json, { accountId: 'account-a', targetId: 'hall', revision: 6, replace: true })
})

test('maintenance enabling with online players confirms destination, defaults to virtual and cancellation does not save', async t => {
  const f = fixture(t); f.state.sessions = [{ id: 'p', name: '玩家', targetId: 'world', connected: true }]
  f.state.bridges = { hall: { ready: true }, world: { ready: true } }
  await flushPromises()
  await f.wrapper.get('[data-target=world]').trigger('click')
  await f.wrapper.get('[data-field=maintenanceEnabled]').setValue(true)
  await f.wrapper.get('[data-field=maintenanceMessage]').setValue('升级，请等候')
  await f.wrapper.get('form').trigger('submit'); await flushPromises()
  assert.match(dialog(f.wrapper).text(), /开启维护并处理在线玩家/)
  assert.equal(dialog(f.wrapper).get('[data-maintenance-destination=world]').element.value, 'maintenance')
  assert.match(dialog(f.wrapper).text(), /转移到 大厅/)
  assert.equal(writes(f).length, 0)
  assert.equal(f.wrapper.get('.save-editor').element.disabled, true)
  await button(dialog(f.wrapper), '取消').trigger('click'); await flushPromises()
  assert.equal(writes(f).length, 0)
  assert.equal(f.wrapper.get('[data-field=maintenanceEnabled]').element.checked, true)
  await f.wrapper.get('form').trigger('submit'); await flushPromises(); await confirm(f.wrapper)
  const payload = writes(f).at(-1)[1].json
  assert.deepEqual(payload.maintenanceTransfers, [{ targetId: 'world', destinationId: 'maintenance' }])
  assert.equal(payload.targets[1].maintenance.message, '升级，请等候')
  assert.match(f.wrapper.get('[data-target=world]').text(), /维护中/)
})

test('maintenance confirmation permits a ready real destination or keeping online players', async t => {
  for (const destinationId of ['hall', 'keep']) {
    const f = fixture(t); f.state.sessions = [{ id: 'p', targetId: 'world', connected: true }]
    f.state.bridges = { hall: { ready: true } }
    await flushPromises(); await f.wrapper.get('[data-target=world]').trigger('click')
    await f.wrapper.get('[data-field=maintenanceEnabled]').setValue(true)
    await f.wrapper.get('form').trigger('submit'); await flushPromises()
    await dialog(f.wrapper).get('[data-maintenance-destination=world]').setValue(destinationId)
    await confirm(f.wrapper)
    assert.deepEqual(writes(f).at(-1)[1].json.maintenanceTransfers, [{ targetId: 'world', destinationId }])
    f.wrapper.unmount()
  }
})

test('maintenance assets use their own TSB upload endpoint and remain draft-only until saved', async t => {
  const asset = { id: 'a'.repeat(64), name: '维护.tsb', width: 20, height: 12, spawnX: 4, spawnY: 10 }
  const f = fixture(t, (url, options) => {
    if (url.endsWith('/maintenance-world') && options.method === 'POST') return { asset, preview: 'image' }
    if (url.endsWith('/maintenance-worlds')) return { assets: [] }
  })
  await flushPromises(); await f.wrapper.get('[data-target=world]').trigger('click')
  await f.wrapper.get('[data-field=maintenanceEnabled]').setValue(true)
  await f.wrapper.get('[data-field=maintenanceWorldSource]').setValue('trb')
  const input = f.wrapper.get('[data-field=maintenanceWorldFile]')
  assert.equal(input.attributes('accept'), '.tsb,.trb')
  Object.defineProperty(input.element, 'files', { value: [new dom.File(['tsb fixture'], '维护.tsb')], configurable: true })
  await input.trigger('change'); await new Promise(resolve => setTimeout(resolve, 20)); await flushPromises()
  const upload = f.calls.find(([url, options]) => url.endsWith('/maintenance-world') && options.method === 'POST')
  assert.equal(upload[1].json.name, '维护.tsb')
  assert.equal(f.wrapper.get('[data-field=maintenanceWorldAsset]').element.value, asset.id)
  assert.equal(writes(f).length, 0)
  await f.wrapper.get('form').trigger('submit'); await flushPromises()
  assert.equal(writes(f).at(-1)[1].json.targets[1].maintenance.world.assetId, asset.id)
})

test('maintenance residents display their original world and maintenance rejection displays returned text', async t => {
  const saved = savedConfig(); saved.targets[1].maintenance = { ...maintenanceDefaults(), enabled: true }
  const f = fixture(t, url => url.endsWith('/switch') ? { rejected: true, maintenance: true, message: '维护拒绝：请稍后再试', result: 'maintenance_rejected' } : undefined, saved)
  f.state.sessions = [{ id: 'p', name: '玩家', targetId: '', maintenanceTargetId: 'hall', connected: true }]
  await flushPromises()
  assert.match(f.wrapper.get('.session').text(), /大厅 · 维护世界/)
  assert.match(f.wrapper.get('.session').text(), /结束后自动返回/)
  assert.match(f.wrapper.get('[data-target=world] .world-maintenance-notice').text(), /暂停新玩家进入/)
  await f.wrapper.get('.session-actions select').setValue('world')
  await button(f.wrapper, '切服').trigger('click'); await flushPromises()
  assert.match(f.wrapper.text(), /维护拒绝：请稍后再试/)
  assert.equal(f.calls.some(([url]) => url.endsWith('/kick')), false)
})

test('disabling maintenance saves without an evacuation confirmation', async t => {
  const saved = savedConfig(); saved.targets[1].maintenance = { ...maintenanceDefaults(), enabled: true }
  const f = fixture(t, undefined, saved); f.state.sessions = [{ id: 'p', targetId: '', maintenanceTargetId: 'world', connected: true }]
  await flushPromises(); await f.wrapper.get('[data-target=world]').trigger('click')
  await f.wrapper.get('[data-field=maintenanceEnabled]').setValue(false)
  await f.wrapper.get('form').trigger('submit'); await flushPromises()
  assert.equal(writes(f).length, 1); assert.equal(writes(f)[0][1].json.targets[1].maintenance.enabled, false)
  assert.equal(writes(f)[0][1].json.maintenanceTransfers, undefined)
  assert.equal(f.wrapper.find('[data-maintenance-destination]').exists(), false)
})

test('selected topology places process and console first and removes inline configuration and demos', async t => {
  const f = fixture(t); await flushPromises()
  assert.equal(f.wrapper.get('main').attributes('data-layout'), 'topology')
  assert.equal(f.wrapper.find('.demo-chooser').exists(), false)
  assert.equal(f.wrapper.find('[data-field=listenHost]').exists(), false)
  assert.equal(f.wrapper.find('form').exists(), false)
  assert.equal(f.wrapper.findAll('.world-mini').length, 2)
  assert.ok(f.wrapper.html().indexOf('operations-grid') < f.wrapper.html().indexOf('world-overview'))
  assert.deepEqual(f.wrapper.findAll('.process-actions button').map(b => b.text()), ['启动', '编辑'])
})

test('missing servers remain visible and editable without failed remote admission requests', async t => {
  const f = fixture(t, url => url.endsWith('/servers') ? { servers: [] } : undefined)
  await flushPromises()
  assert.match(f.wrapper.get('[aria-label="子服配置异常"]').text(), /有 2 个子服需要处理/)
  assert.match(f.wrapper.get('[data-target=hall]').text(), /管理服务器已删除/)
  assert.equal(f.wrapper.get('[data-action=process-start]').element.disabled, true)
  await f.wrapper.get('[data-target=world]').trigger('click'); await flushPromises()
  assert.equal(f.wrapper.get('[data-field=serverId]').element.value, 'world')
  assert.match(dialog(f.wrapper).text(), /原管理服务器不可用/)
  assert.equal(f.calls.filter(([url]) => url.includes('/admission')).length, 0)
  assert.equal(f.wrapper.get('[data-action=cleanup-missing]').element.disabled, true)
  assert.equal(f.wrapper.get('[data-action=add]').element.disabled, true)
  await f.wrapper.get('[data-field=name]').setValue('可修复')
  await f.wrapper.get('form').trigger('submit'); await flushPromises()
  assert.equal(writes(f)[0][1].json.targets[1].name, '可修复')
  assert.equal(writes(f)[0][1].json.targets.length, 2)
})

test('batch cleanup is explicit, cancellation writes nothing, and a failed save can be retried', async t => {
  let failed = true
  const f = fixture(t, (url, options) => {
    if (url.endsWith('/servers')) return { servers: [] }
    if (url.endsWith('/config') && options.method === 'PUT' && failed) throw new Error('写入失败，请重试')
  })
  await flushPromises()
  await f.wrapper.get('[data-action=cleanup-missing]').trigger('click')
  assert.match(dialog(f.wrapper).text(), /大厅、生存/)
  await button(dialog(f.wrapper), '取消').trigger('click')
  assert.equal(writes(f).length, 0)
  await f.wrapper.get('[data-action=cleanup-missing]').trigger('click'); await confirm(f.wrapper)
  assert.match(f.wrapper.text(), /写入失败，请重试/)
  assert.equal(f.wrapper.findAll('.world-mini').length, 2)
  failed = false
  await f.wrapper.get('[data-action=cleanup-missing]').trigger('click'); await confirm(f.wrapper)
  assert.deepEqual(writes(f).at(-1)[1].json.targets, [])
  assert.equal(writes(f).at(-1)[1].json.fallbackId, '')
  assert.equal(f.wrapper.find('[data-action=cleanup-missing]').exists(), false)
  assert.equal(f.wrapper.findAll('.world-mini').length, 0)
})

test('cleanup of a missing fallback warns and waits before stopping, preserving healthy worlds', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'] })
  const saved = { ...savedConfig(), enabled: true }
  const f = fixture(t, url => url.endsWith('/servers') ? { servers: [{ id: 'world', name: '生存管理服' }] } : undefined, saved)
  await flushPromises()
  await f.wrapper.get('[data-action=cleanup-missing]').trigger('click')
  assert.match(dialog(f.wrapper).text(), /同时停用中转并断开/)
  assert.equal(dialog(f.wrapper).get('[data-action=confirm]').element.disabled, true)
  assert.equal(writes(f).length, 0)
  t.mock.timers.tick(3000); await flushPromises(); await confirm(f.wrapper)
  assert.equal(writes(f)[0][1].json.enabled, false)
  assert.equal(writes(f)[0][1].json.fallbackId, '')
  assert.deepEqual(writes(f)[0][1].json.targets.map(row => row.id), ['world'])
})

test('single missing fallback removal can stop and recover without requiring a nonexistent replacement', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'] })
  const f = fixture(t, url => url.endsWith('/servers') ? { servers: [] } : undefined, { ...savedConfig(), enabled: true })
  await flushPromises()
  await f.wrapper.get('[data-target=hall]').trigger('click')
  await f.wrapper.get('[data-action=remove-target]').trigger('click')
  assert.match(dialog(f.wrapper).text(), /同时停用中转/)
  t.mock.timers.tick(3000); await flushPromises(); await confirm(f.wrapper)
  assert.equal(writes(f)[0][1].json.enabled, false)
  assert.deepEqual(writes(f)[0][1].json.targets.map(row => row.id), ['world'])
  await f.wrapper.get('[data-target=world]').trigger('click')
  await f.wrapper.get('[data-action=remove-target]').trigger('click'); await confirm(f.wrapper)
  assert.deepEqual(writes(f)[1][1].json.targets, [])
})

test('live server diagnostics distinguish disabled servers and prevent cleanup of merely disabled worlds', async t => {
  const f = fixture(t)
  f.state.targetIssues = [{ id: 'hall', reason: 'disabled', message: '管理服务器已停用' }]
  await flushPromises()
  assert.match(f.wrapper.get('[data-target=hall]').text(), /管理服务器已停用/)
  assert.equal(f.wrapper.find('[data-action=cleanup-missing]').exists(), false)
  assert.equal(f.wrapper.get('[data-action=process-start]').element.disabled, true)
  await f.wrapper.get('[data-target=hall]').trigger('click'); await flushPromises()
  assert.equal(f.calls.filter(([url]) => url.includes('/admission')).length, 0)
})

test('configuration conflict blocks cleanup and preserves the draft for explicit reload', async t => {
  const f = fixture(t, url => url.endsWith('/servers') ? { servers: [] } : undefined)
  f.state.revision = 3
  await flushPromises()
  assert.match(f.wrapper.text(), /配置已被其他管理员更新/)
  assert.equal(f.wrapper.get('[data-action=cleanup-missing]').element.disabled, true)
  assert.equal(f.wrapper.get('[data-action=add]').element.disabled, true)
  await f.wrapper.get('[data-target=hall]').trigger('click')
  await f.wrapper.get('[data-field=name]').setValue('保留草稿')
  assert.equal(f.wrapper.get('[data-field=name]').element.value, '保留草稿')
  assert.equal(writes(f).length, 0)
})

test('a status response started before saving cannot overwrite the saved revision or process state', async t => {
  let release, delay = false
  const f = fixture(t, url => {
    if (delay && url.endsWith('/status')) return new Promise(resolve => { release = resolve })
  })
  await flushPromises()
  delay = true
  await button(f.wrapper, '刷新').trigger('click'); await flushPromises()
  assert.equal(typeof release, 'function')
  await f.wrapper.get('[data-target=world]').trigger('click')
  await f.wrapper.get('[data-field=name]').setValue('新名称')
  await f.wrapper.get('form').trigger('submit'); await flushPromises()
  release({ revision: 0, runtime: { phase: 'error', error: '过期状态' }, sessions: [] })
  await flushPromises()
  assert.equal(f.wrapper.text().includes('过期状态'), false)
  assert.equal(f.wrapper.text().includes('配置已被其他管理员更新'), false)
  assert.match(f.wrapper.get('[data-target=world]').text(), /新名称/)
})

test('changing a binding hides old admission settings and releases their dirty guard', async t => {
  const f = fixture(t, url => url.includes('/admission') ? { revision: 'a'.repeat(64), maxSlots: 8, reservedSlots: 0, serverFullReason: '满员' } : undefined)
  await flushPromises()
  await f.wrapper.get('[data-target=world]').trigger('click'); await flushPromises()
  await f.wrapper.get('[data-field=maxSlots]').setValue(9)
  await f.wrapper.get('[data-field=serverId]').setValue('new'); await flushPromises()
  assert.equal(f.wrapper.find('[data-field=maxSlots]').exists(), false)
  assert.match(dialog(f.wrapper).text(), /先保存配置/)
  await f.wrapper.get('form').trigger('submit'); await flushPromises()
  assert.equal(writes(f).length, 1)
  assert.equal(writes(f)[0][1].json.targets[1].serverId, 'new')
})

test('entry editor keeps edits private; cancel discards them without API writes', async t => {
  const f = fixture(t); await flushPromises()
  await f.wrapper.get('[data-action=edit-entry]').trigger('click')
  assert.equal(dialog(f.wrapper).attributes('aria-label'), '编辑维度入口')
  await f.wrapper.get('[data-field=listenHost]').setValue('127.0.0.9')
  assert.match(dialog(f.wrapper).text(), /有未保存的修改/)
  assert.equal(f.host.leaveGuards.size, 1)
  assert.equal(f.wrapper.get('[data-testid=process-address]').text(), '127.0.0.1:17777')
  await button(dialog(f.wrapper), '取消').trigger('click')
  assert.equal(f.wrapper.find('[role=dialog]').exists(), false); assert.equal(writes(f).length, 0)
  await f.wrapper.get('[data-action=edit-entry]').trigger('click')
  assert.equal(f.wrapper.get('[data-field=listenHost]').element.value, '127.0.0.1')
})

test('captcha has its own topology node and editor while entry settings stay focused on routing', async t => {
  const f = fixture(t); await flushPromises()
  const topology = f.wrapper.get('[aria-label="世界路由"]')
  assert.ok(topology.html().indexOf('topology-entry') < topology.html().indexOf('captcha-node'))
  assert.ok(topology.html().indexOf('captcha-node') < topology.html().indexOf('topology-branches'))
  assert.equal(f.wrapper.get('[data-action=toggle-captcha]').element.checked, false)
  await f.wrapper.get('[data-action=edit-entry]').trigger('click')
  assert.equal(dialog(f.wrapper).find('[data-field=captchaEnabled]').exists(), false)
  await button(dialog(f.wrapper), '取消').trigger('click')
  await f.wrapper.get('[data-action=edit-captcha]').trigger('click')
  assert.equal(dialog(f.wrapper).attributes('aria-label'), '验证码世界')
  assert.equal(f.wrapper.get('[data-field=captchaEnabled]').element.checked, false)
  assert.match(dialog(f.wrapper).text(), /20 秒/)
  await f.wrapper.get('[data-field=captchaEnabled]').setValue(true)
  assert.equal(writes(f).length, 0)
  await f.wrapper.get('form').trigger('submit'); await flushPromises()
  assert.equal(writes(f)[0][1].json.captchaEnabled, true)
  assert.equal(f.wrapper.find('[role=dialog]').exists(), false)
  await f.wrapper.get('[data-action=edit-captcha]').trigger('click')
  assert.equal(f.wrapper.get('[data-field=captchaEnabled]').element.checked, true)
})

test('topology switch persists captcha only, reports failures and excludes pending editors', async t => {
  let failing = false
  const saved = savedConfig(), originalTargets = structuredClone(saved.targets)
  const f = fixture(t, (url, options) => { if (failing && url.endsWith('/config') && options.method === 'PUT') throw new Error('配置版本冲突，请重新读取') }, saved)
  await flushPromises()
  await f.wrapper.get('[data-action=toggle-captcha]').setValue(true); await flushPromises()
  assert.equal(writes(f)[0][1].json.captchaEnabled, true)
  assert.deepEqual(writes(f)[0][1].json.targets, originalTargets)
  assert.equal(f.wrapper.find('[role=dialog]').exists(), false)
  assert.equal(f.wrapper.get('[data-action=toggle-captcha]').element.checked, true)
  assert.match(f.wrapper.get('[data-captcha-node]').text(), /0 人正在验证/)
  await f.wrapper.get('[data-action=edit-captcha]').trigger('click')
  assert.equal(f.wrapper.get('[data-action=toggle-captcha]').element.disabled, true)
  await button(dialog(f.wrapper), '取消').trigger('click')
  failing = true
  await f.wrapper.get('[data-action=toggle-captcha]').setValue(false); await flushPromises()
  assert.equal(f.wrapper.get('[data-action=toggle-captcha]').element.checked, true)
  assert.match(f.wrapper.get('[role=alert]').text(), /配置版本冲突/)
  failing = false
  await f.wrapper.get('[data-action=toggle-captcha]').setValue(false); await flushPromises()
  assert.equal(f.wrapper.get('[data-action=toggle-captcha]').element.checked, false)
  assert.equal(f.wrapper.find('[role=alert]').exists(), false)
  assert.equal(f.wrapper.find('[role=dialog]').exists(), false)
})

test('custom captcha world is a dedicated draft with preview and editable spawn, saved only by the normal configuration action', async t => {
  const asset = { id: 'a'.repeat(64), name: '验证大厅.trb', width: 20, height: 12, spawnX: 10, spawnY: 10 }
  const f = fixture(t, url => {
    if (url.endsWith('/captcha-worlds')) return { assets: [asset] }
    if (url.includes('/captcha-world?id=')) return { asset, preview: 'iVBORw0KGgo=' }
  }); await flushPromises()
  await f.wrapper.get('[data-action=edit-captcha]').trigger('click')
  assert.equal(f.wrapper.find('[data-captcha-world]').exists(), true)
  await f.wrapper.get('[data-field=captchaEnabled]').setValue(true); await flushPromises()
  await f.wrapper.get('[data-field=captchaWorldSource]').setValue('trb')
  await f.wrapper.get('[data-field=captchaWorldAsset]').setValue(asset.id); await flushPromises()
  assert.match(f.wrapper.get('[data-captcha-world]').text(), /20 × 12/)
  assert.equal(f.wrapper.get('[data-captcha-world] img').attributes('src'), 'data:image/png;base64,iVBORw0KGgo=')
  await f.wrapper.get('[data-field=captchaWorldAutoSpawn]').setValue(false)
  await f.wrapper.get('[data-field=captchaWorldSpawnX]').setValue(5)
  assert.equal(writes(f).length, 0)
  await f.wrapper.get('form').trigger('submit'); await flushPromises()
  assert.deepEqual(writes(f)[0][1].json.captchaWorld, { source: 'trb', assetId: asset.id, spawnX: 5, spawnY: 10 })
})

test('TRB upload blocks saving until it completes and never changes the active config when the draft is cancelled', async t => {
  const asset = { id: 'b'.repeat(64), name: '上传世界.trb', width: 20, height: 12, spawnX: 10, spawnY: 10 }
  let release
  const f = fixture(t, (url, options) => {
    if (url.endsWith('/captcha-worlds')) return { assets: [] }
    if (url.endsWith('/captcha-world') && options.method === 'POST') return new Promise(resolve => { release = () => resolve({ asset, preview: 'iVBORw0KGgo=' }) })
  }); await flushPromises()
  await f.wrapper.get('[data-action=edit-captcha]').trigger('click')
  await f.wrapper.get('[data-field=captchaEnabled]').setValue(true); await flushPromises()
  await f.wrapper.get('[data-field=captchaWorldSource]').setValue('trb')
  const input = f.wrapper.get('[data-field=captchaWorldFile]')
  Object.defineProperty(input.element, 'files', { configurable: true, value: [new dom.File(['{}'], asset.name, { type: 'application/json' })] })
  await input.trigger('change')
  assert.equal(button(dialog(f.wrapper), '保存配置').element.disabled, true)
  await f.wrapper.get('form').trigger('submit'); assert.equal(writes(f).length, 0)
  for (let i = 0; !release && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 5))
  assert.ok(release); release(); await flushPromises()
  assert.equal(f.wrapper.get('[data-field=captchaWorldAsset]').element.value, asset.id)
  assert.equal(button(dialog(f.wrapper), '保存配置').element.disabled, false)
  await button(dialog(f.wrapper), '取消').trigger('click')
  assert.equal(writes(f).length, 0)
  await f.wrapper.get('[data-action=edit-captcha]').trigger('click')
  assert.equal(f.wrapper.get('[data-field=captchaEnabled]').element.checked, false)
})

test('failed asset deletion preserves the selected building and renders the server error', async t => {
  const asset = { id: 'c'.repeat(64), name: '正在使用.trb', width: 20, height: 12, spawnX: 10, spawnY: 10 }
  const saved = savedConfig(); saved.captchaEnabled = true; saved.captchaWorld = { source: 'trb', assetId: asset.id, spawnX: null, spawnY: null }
  const f = fixture(t, (url, options) => {
    if (url.endsWith('/captcha-worlds')) return { assets: [asset] }
    if (url.includes('/captcha-world?id=')) { if (options.method === 'DELETE') throw new Error('此建筑仍在已保存的入口配置中'); return { asset, preview: 'iVBORw0KGgo=' } }
  }, saved); await flushPromises()
  await f.wrapper.get('[data-action=edit-captcha]').trigger('click'); await flushPromises()
  await f.wrapper.get('[data-action=remove-captcha-world]').trigger('click')
  await button(dialog(f.wrapper), '确认删除文件').trigger('click'); await flushPromises()
  assert.match(dialog(f.wrapper).text(), /此建筑仍在已保存/)
  assert.equal(f.wrapper.get('[data-field=captchaWorldAsset]').element.value, asset.id)
  assert.equal(writes(f).length, 0)
})

test('captcha can be configured while disabled and displays actionable import errors without changing its saved selection', async t => {
  const f = fixture(t, (url, options) => {
    if (url.endsWith('/captcha-world') && options.method === 'POST') throw new Error('导入「bad.trb」失败：tile.encoding 应为 raw14，实际 raw12，请重新导出')
  }); await flushPromises()
  await f.wrapper.get('[data-action=edit-captcha]').trigger('click')
  assert.equal(f.wrapper.get('[data-field=captchaEnabled]').element.checked, false)
  await f.wrapper.get('[data-field=captchaWorldSource]').setValue('trb')
  const input = f.wrapper.get('[data-field=captchaWorldFile]')
  assert.equal(input.attributes('accept'), '.trb')
  async function select(file) { Object.defineProperty(input.element, 'files', { configurable: true, value: [file] }); await input.trigger('change'); await flushPromises() }
  await select(new dom.File(['{}'], 'wrong.tsb'))
  assert.match(dialog(f.wrapper).get('[role=alert]').text(), /wrong.tsb.*只接受 .trb.*其它格式/)
  assert.equal(f.calls.some(([, o]) => o.method === 'POST'), false)
  await select(new dom.File([], 'empty.trb'))
  assert.match(dialog(f.wrapper).get('[role=alert]').text(), /empty.trb.*0 字节/)
  await select(new dom.File(['{}'], 'bad.trb'))
  for (let i = 0; !dialog(f.wrapper).find('[role=alert]').exists() && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 5))
  await flushPromises()
  const text = dialog(f.wrapper).get('[role=alert]').text()
  assert.match(text, /tile.encoding.*raw14.*raw12.*重新导出/)
  assert.equal(text.match(/导入「bad.trb」失败/g).length, 1)
  assert.equal(f.wrapper.get('[data-field=captchaWorldAsset]').element.value, '')
  assert.equal(writes(f).length, 0)
})

test('failed entry save preserves draft and successful save closes the modal', async t => {
  let failing = true
  const f = fixture(t, (url, options) => { if (failing && url.endsWith('/config') && options.method === 'PUT') throw new Error('配置版本冲突') }); await flushPromises()
  await f.wrapper.get('[data-action=edit-entry]').trigger('click')
  await f.wrapper.get('[data-field=listenHost]').setValue('127.0.0.9')
  await f.wrapper.get('form').trigger('submit'); await flushPromises()
  assert.match(dialog(f.wrapper).text(), /配置版本冲突/)
  assert.equal(f.wrapper.get('[data-field=listenHost]').element.value, '127.0.0.9')
  assert.equal(button(dialog(f.wrapper), '保存配置').element.disabled, false)
  failing = false; await f.wrapper.get('form').trigger('submit'); await flushPromises()
  assert.equal(f.wrapper.find('[role=dialog]').exists(), false)
  assert.equal(f.wrapper.get('[data-testid=process-address]').text(), '127.0.0.9:17777')
  assert.equal(writes(f).at(-1)[1].json.targets.length, 2)
})

test('clicking a world card edits only that target and preserves unrelated fields', async t => {
  const saved = savedConfig(), originalHall = structuredClone(saved.targets[0])
  const f = fixture(t, undefined, saved); await flushPromises()
  await f.wrapper.get('button[data-target=world]').trigger('click')
  assert.match(dialog(f.wrapper).attributes('aria-label'), /编辑子服 · 生存/)
  assert.equal(f.wrapper.get('[data-field=host]').element.value, '127.0.0.1')
  assert.equal(f.wrapper.get('[data-field=port]').element.value, '7778')
  await f.wrapper.get('[data-field=name]').setValue('全物品世界')
  await f.wrapper.get('[data-field=command]').setValue('world build')
  assert.equal(f.wrapper.get('[data-field=command]').element.checkValidity(), true)
  assert.equal(f.wrapper.get('[data-target=world] .world-name').text(), '生存')
  await f.wrapper.get('form').trigger('submit'); await flushPromises()
  const config = writes(f)[0][1].json
  assert.deepEqual(config.targets[0], originalHall)
  assert.equal(config.targets[1].name, '全物品世界'); assert.equal(config.targets[1].serverId, 'world')
  assert.equal(config.targets[1].command, 'world build')
  assert.equal(config.listenPort, 17777); assert.equal(config.fallbackId, 'hall')
  assert.equal(f.wrapper.get('[data-target=world] .world-name').text(), '全物品世界')
})

test('world wizard selects an existing server, keeps game endpoint independent and only completes after protocol verification', async t => {
  const job = { id: 'job-1', phase: 'deploying', steps: {}, message: '等待 DLL' }
  const f = fixture(t, (url, options) => {
    if (url.endsWith('/worlds/prepare')) return structuredClone(job)
    if (url.endsWith('/worlds/check')) return { ...job, phase: 'complete', message: '协议通过', config: { ...savedConfig(), targets: [...savedConfig().targets, { ...target('new', 7779), host: '192.0.2.1' }] } }
  }); await flushPromises()
  await f.wrapper.get('[data-action=add]').trigger('click')
  assert.equal(f.wrapper.findAll('[data-field=wizard-server] option').length, 2)
  await f.wrapper.get('[data-field=wizard-server]').setValue('new')
  await f.wrapper.get('form').trigger('submit')
  assert.equal(f.wrapper.get('[data-field=wizard-host]').element.value, '')
  assert.equal(f.wrapper.get('[data-field=wizard-port]').element.value, '7777')
  await button(dialog(f.wrapper), '上一步').trigger('click')
  await button(dialog(f.wrapper), '取消').trigger('click')
  assert.equal(f.wrapper.findAll('.world-mini').length, 2); assert.equal(writes(f).length, 0)
  await f.wrapper.get('[data-action=add]').trigger('click')
  await f.wrapper.get('[data-field=wizard-server]').setValue('new'); await f.wrapper.get('form').trigger('submit')
  await f.wrapper.get('[data-field=wizard-name]').setValue('新世界')
  await f.wrapper.get('[data-field=wizard-command]').setValue('world build')
  assert.equal(f.wrapper.get('[data-field=wizard-command]').element.checkValidity(), true)
  await f.wrapper.get('[data-field=wizard-host]').setValue('192.0.2.1')
  await f.wrapper.get('[data-field=wizard-port]').setValue('7779')
  await f.wrapper.get('form').trigger('submit'); await flushPromises()
  assert.equal(f.wrapper.findAll('.world-mini').length, 2)
  assert.equal(f.calls.find(([url]) => url.endsWith('/worlds/prepare'))[1].json.target.host, '192.0.2.1')
  assert.equal(f.calls.find(([url]) => url.endsWith('/worlds/prepare'))[1].json.target.command, 'world build')
  await button(dialog(f.wrapper), '验证并完成添加').trigger('click'); await flushPromises()
  assert.equal(f.wrapper.findAll('.world-mini').length, 3)
  assert.equal(writes(f).length, 0)
})

test('world wizard recovers abandoned jobs after remount and allows resume or cancellation without redeployment', async t => {
  const job = { id: 'abandoned', phase: 'error', steps: { deploy: true }, message: '游戏握手失败', revision: 0, target: { ...target('new', 7779), name: '恢复世界' } }
  let cancelled = false
  const override = (url) => {
    if (url.endsWith('/worlds/jobs')) return { jobs: cancelled ? [] : [structuredClone(job)] }
    if (url.endsWith('/worlds/cancel')) { cancelled = true; return { ...job, phase: 'cancelled' } }
    if (url.endsWith('/worlds/check')) return { ...job, message: '已继续验证' }
  }
  const first = fixture(t, override); await flushPromises()
  await first.wrapper.get('[data-action=add]').trigger('click'); await flushPromises()
  assert.match(dialog(first.wrapper).text(), /恢复世界/)
  await button(dialog(first.wrapper), '继续添加').trigger('click')
  assert.equal(first.wrapper.get('[data-field=wizard-password]').element.value, '')
  await button(dialog(first.wrapper), '重新验证').trigger('click'); await flushPromises()
  assert.equal(first.calls.find(([url]) => url.endsWith('/worlds/check'))[1].json.jobId, job.id)
  first.wrapper.unmount()
  const second = fixture(t, override); await flushPromises()
  await second.wrapper.get('[data-action=add]').trigger('click'); await flushPromises()
  await button(dialog(second.wrapper), '取消任务').trigger('click'); await flushPromises()
  assert.equal(second.wrapper.find('.pending-job').exists(), false)
  assert.equal(second.calls.some(([url]) => url.endsWith('/worlds/prepare')), false)
})

test('world wizard can cancel before deployment without adding a card', async t => {
  const f = fixture(t); await flushPromises()
  await f.wrapper.get('[data-action=add]').trigger('click')
  await flushPromises()
  assert.match(dialog(f.wrapper).text(), /选择已有世界/)
  await button(dialog(f.wrapper), '取消').trigger('click')
  assert.equal(f.wrapper.findAll('.world-mini').length, 2); assert.equal(writes(f).length, 0)
})

test('default worlds are configured centrally with fill order, thresholds and weight mode', async t => {
  const saved = savedConfig(); saved.targets[1].entry = false; saved.targets[0].distributionValue = 10
  const f = fixture(t, undefined, saved); await flushPromises()
  await f.wrapper.get('[data-action=edit-entry]').trigger('click')
  assert.equal(f.wrapper.findAll('[data-default]').length, 1)
    assert.match(f.wrapper.get('[data-action=add-default]').text(), /多默认世界自动分流/)
    assert.equal(f.wrapper.find('[data-field=routingMode]').exists(), false)
    assert.equal(f.wrapper.find('[data-distribution]').exists(), false)
    assert.equal(f.wrapper.find('[data-routing-description]').exists(), false)
    assert.equal(f.wrapper.find('[aria-label="上移默认世界 大厅"]').exists(), false)
  await f.wrapper.get('select[aria-label="选择默认世界"]').setValue('world')
  await f.wrapper.get('[data-action=add-default]').trigger('click')
    assert.equal(f.wrapper.find('[data-field=routingMode]').exists(), true)
    assert.equal(f.wrapper.findAll('[data-distribution]').length, 2)
  await f.wrapper.get('[data-distribution=world]').setValue(5)
  await f.wrapper.get('[aria-label="上移默认世界 生存"]').trigger('click')
  assert.equal(f.wrapper.findAll('[data-default]')[0].attributes('data-default'), 'world')
  await f.wrapper.get('[data-field=routingMode]').setValue('weight')
  await f.wrapper.get('form').trigger('submit'); await flushPromises()
  const config = writes(f)[0][1].json
  assert.equal(config.routingMode, 'weight'); assert.equal(config.targets[0].id, 'world'); assert.equal(config.targets[0].distributionValue, 5)
  assert.equal(config.targets.filter(t => t.entry).length, 2)
    await f.wrapper.get('[data-action=edit-entry]').trigger('click')
    await f.wrapper.get('[aria-label="移除默认世界 生存"]').trigger('click')
    assert.equal(f.wrapper.findAll('[data-default]').length, 1)
    assert.equal(f.wrapper.find('[data-field=routingMode]').exists(), false)
    assert.equal(f.wrapper.find('[data-distribution]').exists(), false)
    assert.equal(f.wrapper.find('[data-routing-description]').exists(), false)
})

test('admission editor reads and saves only backend config fields, without saving dimensions config', async t => {
  const limits = { revision: 'a'.repeat(64), maxSlots: 20, reservedSlots: 2, serverFullReason: 'full' }
  const f = fixture(t, (url, options) => {
    if (url.includes('/admission')) return options.method === 'POST' ? { ...options.json, revision: 'b'.repeat(64), effective: options.json } : structuredClone(limits)
  }); await flushPromises()
  await f.wrapper.get('[data-target=world]').trigger('click'); await flushPromises()
  await f.wrapper.get('[data-target-tab=admission]').trigger('click')
  assert.equal(f.wrapper.get('[data-field=maxSlots]').element.value, '20')
  await f.wrapper.get('[data-field=maxSlots]').setValue(25)
  await button(dialog(f.wrapper), '保存人数策略到子服').trigger('click'); await flushPromises()
  assert.equal(f.calls.find(([url, options]) => url.endsWith('/admission') && options.method === 'POST')[1].json.maxSlots, 25)
  assert.match(dialog(f.wrapper).text(), /已写入 config.json 并应用/)
  assert.equal(writes(f).length, 0)
})

test('closing a dirty editor asks before discarding and leaves saved config unchanged', async t => {
  const f = fixture(t); await flushPromises()
  await f.wrapper.get('button[data-target=world]').trigger('click')
  await f.wrapper.get('[data-field=name]').setValue('未保存')
  await dialog(f.wrapper).get('button[aria-label=关闭]').trigger('click')
  assert.match(dialog(f.wrapper).text(), /放弃本次修改/)
  await button(dialog(f.wrapper), '取消').trigger('click')
  assert.equal(f.wrapper.get('[data-field=name]').element.value, '未保存')
  await dialog(f.wrapper).get('button[aria-label=关闭]').trigger('click'); await confirm(f.wrapper)
  assert.equal(f.wrapper.find('[role=dialog]').exists(), false); assert.equal(writes(f).length, 0)
})

test('listener editing stops through confirmation, preserves other edits and uses the new revision', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'] })
  const saved = { ...savedConfig(), enabled: true }
  const f = fixture(t, (url) => {
    if (url.endsWith('/process/stop')) return { config: { ...structuredClone(saved), enabled: false, revision: 9 }, runtime: { phase: 'stopped', pid: null }, sessions: [], revision: 9 }
  }, saved)
  f.state.runtime = { phase: 'running', pid: 111 }; await flushPromises()
  await f.wrapper.get('[data-action=edit-entry]').trigger('click')
  assert.equal(f.wrapper.get('[data-field=listenHost]').element.readOnly, true)
  await f.wrapper.get('[data-field=fallbackId]').setValue('world')
  await f.wrapper.get('[data-action=stop-to-edit]').trigger('click')
  assert.equal(f.calls.filter(([url]) => url.endsWith('/process/stop')).length, 0)
  assert.equal(dialog(f.wrapper).get('[data-action=confirm]').element.disabled, true)
  t.mock.timers.tick(3000); await flushPromises()
  await confirm(f.wrapper)
  assert.equal(f.wrapper.get('[data-field=listenHost]').element.readOnly, false)
  assert.equal(f.wrapper.get('[data-field=fallbackId]').element.value, 'world')
  await f.wrapper.get('[data-field=listenHost]').setValue('127.0.0.2')
  await f.wrapper.get('form').trigger('submit'); await flushPromises()
  assert.equal(writes(f)[0][1].json.revision, 9)
  assert.equal(writes(f)[0][1].json.enabled, false)
})

test('fallback removal requires replacement and deleting another target requires confirmation', async t => {
  const f = fixture(t, undefined, { ...savedConfig(), enabled: true }); await flushPromises()
  await f.wrapper.get('[data-target=hall]').trigger('click')
  await f.wrapper.get('[data-action=remove-target]').trigger('click')
  assert.match(dialog(f.wrapper).text(), /入口编辑中选择其他备用大厅/); assert.equal(writes(f).length, 0)
  assert.equal(f.wrapper.find('[data-field=fallbackId]').exists(), false)
  assert.equal(f.wrapper.find('[data-field=entry]').exists(), false)
  await button(dialog(f.wrapper), '取消').trigger('click')
  await f.wrapper.get('[data-action=edit-entry]').trigger('click')
  await f.wrapper.get('[data-field=fallbackId]').setValue('world')
  await f.wrapper.get('form').trigger('submit'); await flushPromises()
  await f.wrapper.get('[data-target=hall]').trigger('click')
  await f.wrapper.get('[data-action=remove-target]').trigger('click')
  assert.match(dialog(f.wrapper).text(), /撤销子服配对/)
  await button(dialog(f.wrapper), '取消').trigger('click'); assert.equal(writes(f).length, 1)
  await f.wrapper.get('[data-action=remove-target]').trigger('click'); await confirm(f.wrapper)
  assert.deepEqual(writes(f)[1][1].json.targets.map(row => row.id), ['world'])
  assert.equal(writes(f)[1][1].json.fallbackId, 'world')
})

test('connection state preserves spawn evidence and kicking still needs confirmation', async t => {
  const f = fixture(t, url => url.endsWith('/switch') ? { connected: true, result: 'original_spawn_unconfirmed' } : undefined)
  f.state.sessions = [{ id: 's1', name: '测试玩家', ip: '127.0.0.1', targetId: 'hall', connected: true, transfer: { result: 'original_spawn_unconfirmed', playerSpawnSelfSeen: true } }]
  f.state.bridges = { hall: { ready: true }, world: { ready: true } }; await flushPromises()
  assert.match(f.wrapper.text(), /49 已到，客户端出生未确认/)
  await f.wrapper.get('.session-actions select').setValue('world'); await button(f.wrapper, '切服').trigger('click'); await flushPromises()
  assert.match(f.wrapper.text(), /客户端出生尚未确认/); assert.doesNotMatch(f.wrapper.text(), /玩家已到达目标子服/)
  await button(f.wrapper, '断开').trigger('click'); assert.ok(dialog(f.wrapper))
  assert.equal(f.calls.filter(([url]) => url.endsWith('/kick')).length, 0)
})

test('only stop and edit appear while running; stop requires three seconds on every opening', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'] })
  const saved = { ...savedConfig(), enabled: true }
  const f = fixture(t, url => {
    if (url.includes('/logs?')) return { logs: [{ id: 1, at: Date.now(), level: 'info', message: '入口已监听 127.0.0.1:17777' }, { id: 2, at: Date.now(), level: 'warn', message: '备用大厅连接中断' }], cursor: 2 }
    if (url.endsWith('/process/stop')) { f.state.runtime = { phase: 'stopped', pid: null }; f.state.revision = 2; return { config: { ...saved, enabled: false, revision: 2 }, runtime: f.state.runtime, sessions: [] } }
    if (url.endsWith('/process/start')) { f.state.runtime = { phase: 'running', pid: 222 }; f.state.revision = 3; return { config: { ...saved, revision: 3 }, runtime: f.state.runtime, sessions: [] } }
  }, saved)
  f.state.runtime = { phase: 'running', pid: 111, rssBytes: 10485760, startedAt: Date.now() }; await flushPromises()
  assert.deepEqual(f.wrapper.findAll('.process-actions button').map(b => b.text()), ['停止', '编辑'])
  assert.equal(f.wrapper.find('[data-action=process-restart]').exists(), false)
  assert.match(f.wrapper.text(), /入口已监听/)
  await f.wrapper.get('select[aria-label="日志级别"]').setValue('warn'); assert.equal(f.wrapper.findAll('.log-line').length, 1)
  await f.wrapper.get('[aria-label="搜索日志"]').setValue('不存在'); assert.equal(f.wrapper.findAll('.log-line').length, 0)
  await f.wrapper.get('[data-action=process-stop]').trigger('click')
  assert.match(dialog(f.wrapper).text(), /断开当前/)
  assert.match(dialog(f.wrapper).get('[data-action=confirm]').text(), /3 秒/)
  await confirm(f.wrapper)
  assert.equal(f.calls.filter(([url]) => url.endsWith('/process/stop')).length, 0)
  t.mock.timers.tick(2000); await flushPromises()
  assert.match(dialog(f.wrapper).get('[data-action=confirm]').text(), /1 秒/)
  await button(dialog(f.wrapper), '取消').trigger('click')
  await f.wrapper.get('[data-action=process-stop]').trigger('click')
  assert.match(dialog(f.wrapper).get('[data-action=confirm]').text(), /3 秒/)
  t.mock.timers.tick(2999); await flushPromises()
  assert.equal(dialog(f.wrapper).get('[data-action=confirm]').element.disabled, true)
  t.mock.timers.tick(1); await flushPromises()
  assert.equal(dialog(f.wrapper).get('[data-action=confirm]').element.disabled, false)
  await confirm(f.wrapper)
  assert.equal(f.calls.filter(([url]) => url.endsWith('/process/stop')).length, 1)
  assert.match(f.wrapper.text(), /维度进程已停止/)
  assert.deepEqual(f.wrapper.findAll('.process-actions button').map(b => b.text()), ['启动', '编辑'])
  await f.wrapper.get('[data-action=process-start]').trigger('click'); await flushPromises()
  assert.equal(f.calls.filter(([url]) => url.endsWith('/process/start')).length, 1)
  assert.deepEqual(f.wrapper.findAll('.process-actions button').map(b => b.text()), ['停止', '编辑'])
})

test('workspace navigation separates accounts and logs without showing world controls behind them', async t => {
  const f = fixture(t, url => url.endsWith('/accounts') ? { accounts: [], mappings: [] } : undefined)
  await flushPromises()
  assert.equal(f.wrapper.get('.console-card').element.style.display, 'none')
  await f.wrapper.get('[data-workspace=logs]').trigger('click')
  assert.notEqual(f.wrapper.get('.console-card').element.style.display, 'none')
  assert.equal(f.wrapper.find('.world-overview').exists(), false)
  await f.wrapper.get('[data-workspace=accounts]').trigger('click'); await flushPromises()
  assert.equal(f.wrapper.find('.accounts-panel').exists(), true)
  assert.equal(f.wrapper.get('.operations-grid').element.style.display, 'none')
  assert.equal(f.wrapper.find('.world-overview').exists(), false)
  assert.equal(f.wrapper.find('form').exists(), false)
})

test('policy categories preserve shared drafts and chat membership format without premature writes', async t => {
  const saved = savedConfig(), f = fixture(t, url => url.endsWith('/qq-groups') ? { groups: [] } : undefined, saved)
  await flushPromises(); await f.wrapper.get('[data-action=identity-settings]').trigger('click'); await flushPromises()
  const editor = f.wrapper.get('.identity-editor')
  await editor.get('[data-policy-tab=channels]').trigger('click')
  await button(editor, '＋ 新建频道').trigger('click')
  const channel = editor.get('.channel-card')
  await channel.get('.card-heading input').setValue('公共聊天')
  await channel.findAll('.membership')[1].get('input[type=checkbox]').setValue(true)
  await channel.get('[aria-label="大厅 前缀"]').setValue('[大厅] ')
  assert.match(channel.get('.message-preview').text(), /\[大厅\] 玩家名/)
  await editor.get('[data-policy-tab=login]').trigger('click')
  await editor.get('input[type=number]').setValue(3)
  await editor.get('[data-policy-tab=channels]').trigger('click')
  assert.equal(editor.get('.card-heading input').element.value, '公共聊天')
  assert.equal(writes(f).length, 0)
  await f.wrapper.get('form').trigger('submit'); await flushPromises()
  assert.equal(writes(f)[0][1].json.identity.uuidLimit, 3)
  assert.deepEqual(writes(f)[0][1].json.identity.channels[0].members, [{ targetId: 'hall', prefix: '[大厅] ', suffix: '' }])
})

test('chat affixes color the remembered selection, render Terraria tags and save the shared draft', async t => {
  const saved = savedConfig()
  saved.identity.channels = [{ id: 'public', name: '公共频道', members: [{ targetId: 'hall', prefix: '[大厅] ', suffix: '' }] }]
  const f = fixture(t, undefined, saved); await flushPromises()
  await f.wrapper.get('[data-action=identity-settings]').trigger('click'); await flushPromises()
  await f.wrapper.get('[data-policy-tab=channels]').trigger('click')
  const channel = f.wrapper.get('.channel-card'), editor = channel.get('.chat-affix-editor'), field = editor.get('textarea')
  assert.equal(editor.get('[aria-label="文字颜色"]').element.disabled, true)
  await selectVisual(editor, 0, 4)
  await editor.get('[aria-label="文字颜色"]').trigger('pointerdown'); await editor.get('[aria-label="文字颜色"]').trigger('click')
  // Focusing the palette must not replace the remembered rendered-text selection.
  await editor.get('[aria-label="颜色色值"]').trigger('focus')
  await editor.get('[aria-label="颜色色值"]').setValue('#00ff00')
  await button(editor, '应用颜色').trigger('click'); await flushPromises()
  assert.equal(field.element.value, '[c/00ff00:[大厅\\]] ')
  assert.equal(channel.get('.member-message-preview .terraria-color').text(), '[大厅]')
  assert.equal(channel.get('.member-message-preview .terraria-color').element.style.color, 'rgb(0, 255, 0)')
  assert.match(channel.get('.message-preview').text(), /\[大厅\] 玩家名: 你好，世界/)
  assert.equal(writes(f).length, 0)
  await f.wrapper.get('[data-policy-tab=login]').trigger('click')
  await f.wrapper.get('[data-policy-tab=channels]').trigger('click')
  assert.equal(f.wrapper.get('[aria-label="大厅 前缀"]').element.value, '[c/00ff00:[大厅\\]] ')
  await f.wrapper.get('form').trigger('submit'); await flushPromises()
  assert.equal(writes(f).length, 1)
  assert.equal(saved.identity.channels[0].members[0].prefix, '[c/00ff00:[大厅\\]] ')
})

test('chat presets color the remembered selection, preserve icons, save and reject overlong gradients', async t => {
  const saved = savedConfig()
  saved.identity.channels = [{ id: 'public', name: '公共频道', members: [{ targetId: 'hall', prefix: '[i:29]泰拉世界', suffix: '末尾' }] }]
  const f = fixture(t, undefined, saved); await flushPromises()
  await f.wrapper.get('[data-action=identity-settings]').trigger('click'); await flushPromises()
  await f.wrapper.get('[data-policy-tab=channels]').trigger('click')
  const channel = f.wrapper.get('.channel-card'), editor = channel.get('.chat-affix-editor'), field = editor.get('textarea')
  assert.equal(editor.get('[aria-label="彩虹字预设"]').element.disabled, true)
  await selectVisual(editor, 0, 5)
  await editor.get('[aria-label="彩虹字预设"]').trigger('pointerdown'); await editor.get('[aria-label="彩虹字预设"]').trigger('click')
  assert.equal(editor.findAll('.gradient-preset').length, 8)
  await editor.get('[aria-label="应用彩虹渐变"]').trigger('focus')
  await editor.get('[aria-label="应用彩虹渐变"]').trigger('click'); await flushPromises()
  const rainbow = '[i:29][c/ff0000:泰][c/ffff00:拉][c/0000ff:世][c/9400d3:界]'
  assert.equal(field.element.value, rainbow)
  assert.equal(channel.get('.member-message-preview').findAll('.terraria-color').length, 4)
  assert.equal(channel.get('.member-message-preview img').attributes('src'), '/plugins/data-items/client/img/img/Item_29.png')
  assert.equal(channel.get('[aria-label="大厅 后缀"]').element.value, '末尾')
  await editor.get('[aria-label="文字颜色"]').trigger('click')
  assert.match(editor.get('[aria-label="使用颜色 #ffd166"]').text(), /金色/)
  await editor.get('[aria-label="使用颜色 #ffd166"]').trigger('click'); await flushPromises()
  assert.equal(field.element.value, '[i:29][c/ffd166:泰][c/ffd166:拉][c/ffd166:世][c/ffd166:界]')
  await field.setValue('长'.repeat(9))
  await selectVisual(editor, 0, 9)
  await editor.get('[aria-label="彩虹字预设"]').trigger('click')
  await editor.get('[aria-label="应用日落渐变"]').trigger('click'); await flushPromises()
  assert.equal(field.element.value, '长'.repeat(9))
  assert.match(editor.get('[role=alert]').text(), /108 \/ 100/)
  await field.setValue(rainbow)
  assert.equal(writes(f).length, 0)
  await f.wrapper.get('form').trigger('submit'); await flushPromises()
  assert.equal(saved.identity.channels[0].members[0].prefix, rainbow)
  await f.wrapper.get('[data-action=identity-settings]').trigger('click'); await flushPromises()
  await f.wrapper.get('[data-policy-tab=channels]').trigger('click')
  assert.equal(f.wrapper.get('[aria-label="大厅 前缀"]').element.value, rainbow)
})

test('visual chat editing changes styled text and atomic icons with synchronized manual code and undo', async t => {
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => ({ list: [{ id: 757, chinese: '泰拉刃' }] }) }))
  const saved = savedConfig()
  saved.identity.channels = [{ id: 'public', name: '公共频道', members: [{ targetId: 'hall', prefix: '[c/ffd166:泰拉][i:29]', suffix: '' }] }]
  const f = fixture(t, undefined, saved); await flushPromises()
  await f.wrapper.get('[data-action=identity-settings]').trigger('click'); await flushPromises()
  await f.wrapper.get('[data-policy-tab=channels]').trigger('click')
  const editor = f.wrapper.get('.chat-affix-editor'), visual = editor.get('.affix-visual'), code = editor.get('textarea')
  const undo = editor.get('[aria-label="撤销"]'), redo = editor.get('[aria-label="重做"]')
  assert.equal(undo.element.disabled, true)
  assert.equal(redo.element.disabled, true)
  assert.equal(visual.text(), '泰拉')
  assert.equal(visual.get('img').attributes('src'), '/plugins/data-items/client/img/img/Item_29.png')
  await selectVisual(editor, 1, 2)
  insertPlainText(visual.element, '新'); await visual.trigger('input'); await flushPromises()
  assert.equal(code.element.value, '[c/ffd166:泰新][i:29]')
  await visual.get('.rich-item').trigger('click')
  assert.deepEqual(readEditorSelection(visual.element), { start: 2, end: 3 })
  await button(editor, '插入物品').trigger('click'); await flushPromises()
  await editor.get('.item-choice').trigger('click'); await flushPromises()
  assert.equal(code.element.value, '[c/ffd166:泰新][i:757]')
  await code.setValue('[i:29][c/ff0000:手改]'); await flushPromises()
  assert.equal(visual.text(), '手改')
  assert.equal(visual.get('[data-chat-color]').element.style.color, 'rgb(255, 0, 0)')
  assert.equal(undo.element.disabled, false)
  await undo.trigger('click'); await flushPromises()
  assert.equal(code.element.value, '[c/ffd166:泰新][i:757]')
  assert.equal(redo.element.disabled, false)
  await redo.trigger('click'); await flushPromises()
  assert.equal(code.element.value, '[i:29][c/ff0000:手改]')
  assert.equal(redo.element.disabled, true)
  await visual.trigger('keydown', { key: 'z', ctrlKey: true }); await flushPromises()
  assert.equal(code.element.value, '[c/ffd166:泰新][i:757]')
  await visual.trigger('keydown', { key: 'y', ctrlKey: true }); await flushPromises()
  assert.equal(code.element.value, '[i:29][c/ff0000:手改]')
  await selectVisual(editor, 1, 3)
  const event = new dom.Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: { getData: type => type === 'text/plain' ? '粘\n贴' : '<img src=x onerror=alert(1)>' } })
  visual.element.dispatchEvent(event); await flushPromises()
  assert.equal(code.element.value, '[i:29][c/ff0000:粘贴]')
  assert.equal(visual.findAll('img').length, 1)
  await visual.trigger('compositionstart')
  visual.get('[data-chat-color]').element.textContent = '中文'
  setEditorSelection(visual.element, 3)
  await visual.trigger('input', { isComposing: true }); await flushPromises()
  assert.equal(code.element.value, '[i:29][c/ff0000:粘贴]', 'Do not serialize or repaint an unfinished IME composition')
  await visual.trigger('compositionend'); await flushPromises()
  assert.equal(code.element.value, '[i:29][c/ff0000:中文]')
  visual.element.textContent = '超'.repeat(101)
  setEditorSelection(visual.element, 101)
  await visual.trigger('input'); await flushPromises()
  assert.equal(code.element.value, '[i:29][c/ff0000:中文]')
  assert.equal(visual.text(), '中文')
  assert.match(editor.get('[role=alert]').text(), /101 \/ 100/)
  assert.equal(writes(f).length, 0)
})

test('chat item picker searches names and IDs, inserts at the remembered caret and keeps suffix independent', async t => {
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => ({ list: [{ id: 29, chinese: '生命水晶', english: 'Life Crystal' }, { id: 757, chinese: '泰拉刃', english: 'Terra Blade' }] }) }))
  const saved = savedConfig()
  saved.identity.channels = [{ id: 'public', name: '公共频道', members: [{ targetId: 'hall', prefix: '欢迎大厅', suffix: '[c/ff0000:末尾]' }] }]
  const f = fixture(t, undefined, saved); await flushPromises()
  await f.wrapper.get('[data-action=identity-settings]').trigger('click'); await flushPromises()
  await f.wrapper.get('[data-policy-tab=channels]').trigger('click')
  const channel = f.wrapper.get('.channel-card'), editor = channel.get('.chat-affix-editor'), field = editor.get('textarea')
  await selectVisual(editor, 2)
  await button(editor, '插入物品').trigger('pointerdown'); await button(editor, '插入物品').trigger('click'); await flushPromises()
  await editor.get('[aria-label="搜索物品名称或 ID"]').setValue('Life Crystal')
  assert.equal(editor.findAll('.item-choice').length, 1)
  await editor.get('.item-choice').trigger('click'); await flushPromises()
  assert.equal(field.element.value, '欢迎[i:29]大厅')
  assert.deepEqual(readEditorSelection(editor.get('.affix-visual').element), { start: 3, end: 3 })
  assert.equal(channel.get('.member-message-preview img').attributes('src'), '/plugins/data-items/client/img/img/Item_29.png')
  assert.equal(channel.get('.message-preview img').attributes('src'), '/plugins/data-items/client/img/img/Item_29.png')
  assert.equal(channel.get('[aria-label="大厅 后缀"]').element.value, '[c/ff0000:末尾]')
  await channel.get('.member-message-preview img').trigger('error')
  assert.match(channel.get('.member-message-preview').text(), /物品 #29/)
  assert.equal(writes(f).length, 0)
  await f.wrapper.get('form').trigger('submit'); await flushPromises()
  assert.equal(saved.identity.channels[0].members[0].prefix, '欢迎[i:29]大厅')
  assert.equal(saved.identity.channels[0].members[0].suffix, '[c/ff0000:末尾]')
})

test('chat formatting rejects overlong edits without truncation and item loading failure permits explicit IDs', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline') })
  const saved = savedConfig(), original = '长'.repeat(96)
  saved.identity.channels = [{ id: 'public', name: '公共频道', members: [{ targetId: 'hall', prefix: original, suffix: '' }] }]
  const f = fixture(t, undefined, saved); await flushPromises()
  await f.wrapper.get('[data-action=identity-settings]').trigger('click'); await flushPromises()
  await f.wrapper.get('[data-policy-tab=channels]').trigger('click')
  const editor = f.wrapper.get('.chat-affix-editor'), field = editor.get('textarea')
  await selectVisual(editor, 0, 2)
  await editor.get('[aria-label="文字颜色"]').trigger('click')
  await editor.get('[aria-label="使用颜色 #ffd166"]').trigger('click'); await flushPromises()
  assert.equal(field.element.value, original)
  assert.match(editor.get('[role=alert]').text(), /100 字符/)
  await field.setValue('欢迎')
  await selectVisual(editor, 2)
  await button(editor, '插入物品').trigger('click'); await flushPromises()
  assert.match(editor.get('[role=status]').text(), /物品目录暂不可用/)
  await editor.get('[aria-label="搜索物品名称或 ID"]').setValue('29')
  await button(editor, '插入物品 #29').trigger('click'); await flushPromises()
  assert.equal(field.element.value, '欢迎[i:29]')
  assert.equal(writes(f).length, 0)
})

test('main city has its own card and editor; policy navigation preserves the shared draft', async t => {
  const f = fixture(t, url => url.endsWith('/qq-groups') ? { groups: [] } : url.endsWith('/main-city-worlds') ? { assets: [] } : undefined)
  await flushPromises()
  assert.equal(f.wrapper.get('.main-city-card').find('[data-action=main-city-settings]').exists(), true)
  assert.equal(f.wrapper.find('.entry-services [data-action=main-city-settings]').exists(), false)
  await f.wrapper.get('[data-action=main-city-settings]').trigger('click'); await flushPromises()
  assert.equal(dialog(f.wrapper).attributes('aria-label'), '主城设置')
  assert.equal(dialog(f.wrapper).find('.identity-editor').exists(), false)
  assert.match(dialog(f.wrapper).text(), /未验证玩家接入聊天互通/)
  await button(dialog(f.wrapper), '取消').trigger('click')
  await f.wrapper.get('[data-action=identity-settings]').trigger('click'); await flushPromises()
  await f.wrapper.get('.identity-editor [role=switch]').setValue(true)
  await f.wrapper.get('.identity-editor select').setValue('qq')
  assert.match(f.wrapper.get('.policy-warning').text(), /需要主城/)
  await button(f.wrapper, '配置主城 →').trigger('click')
  assert.equal(dialog(f.wrapper).attributes('aria-label'), '主城设置')
  await dialog(f.wrapper).get('[data-field=mainCityEnabled]').setValue(true)
  await dialog(f.wrapper).get('[data-field=guestGroup]').setValue('visitors')
  await button(f.wrapper, '← 返回中心设置').trigger('click')
  assert.equal(f.wrapper.get('.identity-editor [role=switch]').element.checked, true)
  assert.equal(f.wrapper.get('.identity-editor select').element.value, 'qq')
  assert.equal(f.wrapper.find('.policy-warning').exists(), false)
  assert.equal(f.wrapper.find('[data-policy-tab=mainCity]').exists(), false)
  await button(dialog(f.wrapper), '保存配置').trigger('click'); await flushPromises()
  assert.equal(writes(f).at(-1)[1].json.identity.guestGroup, 'visitors')
  assert.equal(writes(f).at(-1)[1].json.identity.mainCity.enabled, true)
  assert.equal(writes(f).at(-1)[1].json.identity.unregistered, 'qq')
})

test('password failure is multiline and guest chat belongs only to the main city editor', async t => {
  const saved = savedConfig(); saved.identity.enabled = true
  const f = fixture(t, undefined, saved); await flushPromises()
  await f.wrapper.get('[data-action=identity-settings]').trigger('click'); await flushPromises()
  await f.wrapper.get('[data-policy-tab=login]').trigger('click')
  const field = f.wrapper.get('[data-field=passwordFailure]')
  assert.equal(field.element.tagName, 'TEXTAREA')
  const message = '密码错误，请重新输入\n忘记密码请私信机器人\n改密码 新密码'
  await field.setValue(message)
  assert.doesNotMatch(f.wrapper.get('.identity-editor').text(), /未验证玩家接入聊天互通/)
  assert.equal(writes(f).length, 0)
  await button(dialog(f.wrapper), '保存配置').trigger('click'); await flushPromises()
  assert.equal(writes(f).at(-1)[1].json.identity.passwordFailure, message)
  await f.wrapper.get('[data-action=identity-settings]').trigger('click'); await flushPromises()
  await f.wrapper.get('[data-policy-tab=login]').trigger('click')
  assert.equal(f.wrapper.get('[data-field=passwordFailure]').element.value, message)
  await button(dialog(f.wrapper), '取消').trigger('click')
  await f.wrapper.get('[data-action=main-city-settings]').trigger('click'); await flushPromises()
  await dialog(f.wrapper).get('[data-field=unverifiedChat]').setValue(false)
  await button(dialog(f.wrapper), '保存配置').trigger('click'); await flushPromises()
  assert.equal(writes(f).at(-1)[1].json.identity.unverifiedChat, false)
  assert.equal(writes(f).at(-1)[1].json.identity.passwordFailure, message)
})

test('account import is a two step dialog with explicit choices and reopens with safe defaults', async t => {
  const submitted = [], f = fixture(t, (url, options) => {
    if (url.endsWith('/accounts')) return { accounts: [], mappings: [] }
    if (url.endsWith('/accounts/preview')) return { jobId: 'preview-1', accounts: [{ name: '旧玩家', localId: 12, conflict: true }, { name: '新玩家', localId: 15, conflict: false, warning: 'uuid-anomaly' }] }
    if (url.endsWith('/accounts/import')) { submitted.push(options.json); return { results: [{}, {}] } }
  })
  await flushPromises(); await f.wrapper.get('[data-workspace=accounts]').trigger('click'); await flushPromises()
  await f.wrapper.get('[data-account-action=import]').trigger('click')
  assert.equal(button(dialog(f.wrapper), '读取导入预览 →').element.disabled, true)
  await dialog(f.wrapper).get('select').setValue('hall')
  await button(dialog(f.wrapper), '读取导入预览 →').trigger('click'); await flushPromises()
  assert.match(dialog(f.wrapper).get('.review-notice').text(), /UUID 异常，疑似使用修改工具.*默认跳过.*密码或 QQ 验证/)
  assert.equal(dialog(f.wrapper).findAll('.uuid-abnormal').length, 1)
  assert.equal(dialog(f.wrapper).findAll('tbody tr').length, 2)
  assert.equal(button(dialog(f.wrapper), '确认导入 1 个账号').element.disabled, false)
  await dialog(f.wrapper).get('.uuid-choice input').setValue(true)
  await dialog(f.wrapper).get('select').setValue('select')
  await dialog(f.wrapper).findAll('tbody tr').find(row => row.text().includes('旧玩家')).get('select').setValue('mapping')
  await button(dialog(f.wrapper), '确认导入 2 个账号').trigger('click'); await flushPromises()
  assert.deepEqual(submitted, [{ jobId: 'preview-1', mode: 'select', choices: { '旧玩家': 'mapping', '新玩家': 'skip' }, uuidChoices: { '新玩家': 'import' } }])
  await f.wrapper.get('[data-account-action=import]').trigger('click')
  await button(dialog(f.wrapper), '读取导入预览 →').trigger('click'); await flushPromises()
  assert.equal(dialog(f.wrapper).get('select').element.value, 'skip')
  assert.equal(dialog(f.wrapper).get('.uuid-choice input').element.checked, false)
})

test('import shows escaped rejected names, prevents overriding them and confirms only accepted accounts', async t => {
  const submitted = [], badName = '玩\n\u200B家'
  let allRejected = false
  const rejected = { name: badName, displayName: '玩\\u000A\\u200B家', localId: 3394, rejected: true, reason: '用户名被拒绝：玩家名包含控制符、换行或不可见格式字符' }
  const f = fixture(t, (url, options) => {
    if (url.endsWith('/accounts')) return { accounts: [], mappings: [] }
    if (url.endsWith('/accounts/preview')) return { jobId: 'mixed', accounts: allRejected ? [rejected] : [rejected, { name: '常', localId: 12 }] }
    if (url.endsWith('/accounts/import')) { submitted.push(options.json); return { results: [{ result: 'rejected' }, { result: 'skip' }] } }
  })
  await flushPromises(); await f.wrapper.get('[data-workspace=accounts]').trigger('click'); await flushPromises()
  await f.wrapper.get('[data-account-action=import]').trigger('click')
  await dialog(f.wrapper).get('select').setValue('hall')
  await button(dialog(f.wrapper), '读取导入预览 →').trigger('click'); await flushPromises()
  assert.match(dialog(f.wrapper).get('.review-notice').text(), /1 个用户名被拒绝，固定跳过/)
  const first = dialog(f.wrapper).findAll('tbody tr')[0]
  assert.match(first.text(), /玩\\u000A\\u200B家/)
  await dialog(f.wrapper).get('select').setValue('select')
  assert.equal(first.find('select').exists(), false)
  assert.equal(dialog(f.wrapper).findAll('tbody select').length, 1)
  await button(dialog(f.wrapper), '确认导入 1 个账号').trigger('click'); await flushPromises()
  assert.deepEqual(submitted, [{ jobId: 'mixed', mode: 'select', choices: { 常: 'skip' }, uuidChoices: {} }])
  assert.match(f.wrapper.get('.feedback.success').text(), /已处理 1 个来源账号，1 个用户名被拒绝并跳过/)
  allRejected = true
  await f.wrapper.get('[data-account-action=import]').trigger('click')
  await button(dialog(f.wrapper), '读取导入预览 →').trigger('click'); await flushPromises()
  assert.equal(button(dialog(f.wrapper), '确认导入 0 个账号').element.disabled, true)
})

test('import pins rejected names and UUID anomalies before paginating, and keeps opt-ins across filters and modes', async t => {
  const submitted = [], normals = Array.from({ length: 65 }, (_, i) => ({ name: '普通玩家' + i, localId: i + 1 }))
  const preview = { jobId: 'sorted', accounts: [...normals,
    { name: '异常设备甲', localId: 100, warning: 'uuid-anomaly' },
    { name: 'all', localId: 101, rejected: true, reason: '用户名被拒绝：保留名' },
    { name: '异常设备乙', localId: 102, warning: 'uuid-anomaly', conflict: true },
    { name: '换\n行', displayName: '换\\u000A行', localId: 103, rejected: true, reason: '用户名被拒绝：包含换行' }] }
  const f = fixture(t, (url, options) => {
    if (url.endsWith('/accounts')) return { accounts: [], mappings: [] }
    if (url.endsWith('/accounts/preview')) return preview
    if (url.endsWith('/accounts/import')) { submitted.push(options.json); return { results: [{ result: 'uuid-skipped' }, { result: 'skip' }, { result: 'rejected' }] } }
  })
  await flushPromises(); await f.wrapper.get('[data-workspace=accounts]').trigger('click'); await flushPromises()
  await f.wrapper.get('[data-account-action=import]').trigger('click'); await dialog(f.wrapper).get('select').setValue('hall')
  await button(dialog(f.wrapper), '读取导入预览 →').trigger('click'); await flushPromises()
  assert.deepEqual(dialog(f.wrapper).findAll('tbody tr').slice(0, 5).map(row => row.get('.preview-name').text()), ['all', '换\\u000A行', '异常设备甲', '异常设备乙', '普通玩家0'])
  const layout = dialog(f.wrapper).get('.review-layout')
  assert.equal(layout.element.children.length, 2)
  assert.equal(layout.get('.review-sidebar .review-stats').findAll('button').length, 4)
  assert.equal(layout.findAll('.review-sidebar .review-notice').length, 2)
  assert.equal(layout.find('.review-sidebar .review-table').exists(), false)
  assert.equal(layout.get('.review-list-pane .review-table').findAll('tbody tr').length, 25)
  assert.equal(layout.find('.review-list-pane .review-notices').exists(), false)
  assert.equal(dialog(f.wrapper).findAll('tbody tr').length, 25)
  assert.equal(dialog(f.wrapper).text().includes('握手信息'), false)
  assert.equal(dialog(f.wrapper).findAll('.name-rejected input,.name-rejected select').length, 0)
  await button(dialog(f.wrapper), '下一页').trigger('click'); assert.match(dialog(f.wrapper).get('.review-pagination').text(), /2 \/ 3/)
  await dialog(f.wrapper).findAll('.review-stat')[2].trigger('click')
  assert.equal(dialog(f.wrapper).findAll('tbody tr').length, 2)
  assert.match(dialog(f.wrapper).get('.review-pagination').text(), /1 \/ 1/)
  await dialog(f.wrapper).get('.uuid-choice input').setValue(true)
  assert.ok(button(dialog(f.wrapper), '确认导入 66 个账号'))
  await dialog(f.wrapper).get('[aria-label="搜索导入账号"]').setValue('102')
  assert.equal(dialog(f.wrapper).findAll('tbody tr').length, 1)
  await button(dialog(f.wrapper), '全部导入').trigger('click')
  assert.ok(button(dialog(f.wrapper), '确认导入 67 个账号'))
  await button(dialog(f.wrapper), '全部跳过').trigger('click')
  assert.ok(button(dialog(f.wrapper), '确认导入 65 个账号'))
  await dialog(f.wrapper).get('.uuid-choice input').setValue(true)
  await dialog(f.wrapper).get('select').setValue('replace')
  await dialog(f.wrapper).findAll('.review-stat')[1].trigger('click')
  await dialog(f.wrapper).get('[aria-label="搜索导入账号"]').setValue('')
  assert.equal(dialog(f.wrapper).findAll('tbody tr').length, 2)
  await button(dialog(f.wrapper), '确认导入 66 个账号').trigger('click'); await flushPromises()
  assert.deepEqual(submitted[0].uuidChoices, { '异常设备甲': 'skip', '异常设备乙': 'import' })
  assert.equal(submitted[0].mode, 'replace'); assert.equal(Object.hasOwn(submitted[0].choices, 'all'), false)
  assert.match(f.wrapper.get('.feedback.success').text(), /1 个 UUID 异常账号未选择导入/)
})

test('an import consisting only of UUID anomalies requires selecting at least one account', async t => {
  const f = fixture(t, url => url.endsWith('/accounts') ? { accounts: [], mappings: [] } : url.endsWith('/accounts/preview') ? { jobId: 'uuid-only', accounts: [{ name: '待选玩家', localId: 1, warning: 'uuid-anomaly' }] } : undefined)
  await flushPromises(); await f.wrapper.get('[data-workspace=accounts]').trigger('click'); await flushPromises()
  await f.wrapper.get('[data-account-action=import]').trigger('click'); await dialog(f.wrapper).get('select').setValue('hall')
  await button(dialog(f.wrapper), '读取导入预览 →').trigger('click'); await flushPromises()
  assert.equal(button(dialog(f.wrapper), '确认导入 0 个账号').element.disabled, true)
  await dialog(f.wrapper).get('.uuid-choice input').setValue(true)
  assert.equal(button(dialog(f.wrapper), '确认导入 1 个账号').element.disabled, false)
})

test('account create and edit forms accept single-character names with native validation', async t => {
  const account = { id: 'single-character', name: '常', group: 'default', owners: [], uuids: [], knownIPs: [] }
  const f = fixture(t, (url, options) => {
    if (url.endsWith('/accounts')) return options.method ? { account } : { accounts: [account], mappings: [] }
  })
  await flushPromises(); await f.wrapper.get('[data-workspace=accounts]').trigger('click'); await flushPromises()
  await f.wrapper.get('[data-account-action=create]').trigger('click')
  const input = dialog(f.wrapper).get('input')
  assert.equal(input.attributes('minlength'), '1')
  assert.equal(input.attributes('maxlength'), '20')
  await input.setValue('李')
  assert.equal(dialog(f.wrapper).get('form').element.checkValidity(), true)
  await dialog(f.wrapper).get('form').trigger('submit'); await flushPromises()
  assert.equal(f.calls.find(([url, options]) => url.endsWith('/accounts') && options.method === 'POST')[1].json.name, '李')
  await f.wrapper.get('[aria-label="管理账号 常"]').trigger('click')
  assert.equal(dialog(f.wrapper).get('input').attributes('minlength'), '1')
  assert.equal(dialog(f.wrapper).get('form').element.checkValidity(), true)
})

test('account creation draft confirms dismissal and does not create an account on cancel', async t => {
  const f = fixture(t, url => url.endsWith('/accounts') ? { accounts: [], mappings: [] } : undefined)
  await flushPromises(); await f.wrapper.get('[data-workspace=accounts]').trigger('click'); await flushPromises()
  await f.wrapper.get('[data-account-action=create]').trigger('click')
  await dialog(f.wrapper).get('input').setValue('未保存玩家')
  await button(dialog(f.wrapper), '取消').trigger('click')
  assert.match(dialog(f.wrapper).text(), /放弃账号修改/)
  await button(dialog(f.wrapper), '继续编辑').trigger('click')
  assert.equal(dialog(f.wrapper).get('input').element.value, '未保存玩家')
  await button(dialog(f.wrapper), '取消').trigger('click')
  await button(dialog(f.wrapper), '放弃修改').trigger('click')
  assert.equal(f.wrapper.find('[role=dialog]').exists(), false)
  assert.equal(f.calls.filter(([url, options]) => url.endsWith('/accounts') && options.method === 'POST').length, 0)
})

test('world search combines with status, clears on request and keeps all routes editable', async t => {
  const f = fixture(t)
  f.state.runtime = { phase: 'running' }
  f.state.bridges = { hall: { ready: true } }
  await flushPromises()
  const search = f.wrapper.get('[aria-label="搜索世界"]')
  for (const value of ['生存', ' /WORLD ', '127.0.0.1:7778']) {
    await search.setValue(value)
    assert.deepEqual(f.wrapper.findAll('[data-target]').map(item => item.attributes('data-target')), ['world'])
  }
  await f.wrapper.get('[data-world-filter=ready]').trigger('click')
  assert.equal(f.wrapper.find('[data-target]').exists(), false)
  await f.wrapper.get('.world-filter-empty button').trigger('click')
  assert.equal(search.element.value, '')
  assert.equal(f.wrapper.findAll('[data-target]').length, 2)
  await f.wrapper.get('[data-target=world]').trigger('click')
  assert.match(dialog(f.wrapper).attributes('aria-label'), /生存/)
  assert.equal(writes(f).length, 0)
})

test('service shortcuts land on the matching policy and never edit a world with the same ID', async t => {
  const saved = savedConfig()
  saved.targets[1].id = 'login'
  const f = fixture(t, url => url.endsWith('/qq-groups') ? { groups: [] } : undefined, saved)
  await flushPromises()
  await f.wrapper.get('.overview-switch button:last-child').trigger('click')
  assert.ok(f.wrapper.get('.world-overview').classes().includes('show-services'))
  for (const id of ['accounts', 'login', 'archives', 'channels']) {
    await f.wrapper.get('[data-policy-link=' + id + ']').trigger('click')
    await flushPromises()
    assert.equal(dialog(f.wrapper).get('[data-policy-tab=' + id + ']').attributes('aria-current'), 'page')
    assert.equal(dialog(f.wrapper).find('.target-workspace').exists(), false)
    await button(dialog(f.wrapper), '取消').trigger('click')
  }
  await f.wrapper.get('.overview-switch button:first-child').trigger('click')
  assert.ok(!f.wrapper.get('.world-overview').classes().includes('show-services'))
  assert.equal(writes(f).length, 0)
})

test('the player workspace preserves selected destinations when returning to the overview', async t => {
  const f = fixture(t)
  f.state.sessions = [{ id: 's', targetId: 'hall', connected: true, name: '旅行者' }]
  f.state.bridges = { world: { ready: true } }
  await flushPromises()
  await f.wrapper.get('[data-workspace=sessions]').trigger('click')
  assert.equal(f.wrapper.find('.world-overview').exists(), false)
  await f.wrapper.get('.session-actions select').setValue('world')
  await f.wrapper.get('[data-workspace=players]').trigger('click')
  assert.equal(f.wrapper.get('.session-actions select').element.value, 'world')
  assert.equal(button(f.wrapper, '切服').element.disabled, false)
  assert.equal(writes(f).length, 0)
})

test('single removal and missing-world cleanup remove only affected chat memberships', async t => {
  for (const batch of [false, true]) {
    const saved = savedConfig()
    const members = ['world', 'hall', '$mainCity'].map(targetId => ({ targetId, prefix: targetId, suffix: '!' }))
    saved.identity.channels = [{ id: 'chat', name: '频道', members }]
    saved.identity.unverifiedChannels = ['chat']
    const f = fixture(t, url => batch && url.endsWith('/servers') ? { servers: [{ id: 'hall' }] } : undefined, saved)
    await flushPromises()
    if (batch) await f.wrapper.get('[data-action=cleanup-missing]').trigger('click')
    else {
      await f.wrapper.get('[data-target=world]').trigger('click')
      await f.wrapper.get('[data-action=remove-target]').trigger('click')
    }
    await confirm(f.wrapper)
    const next = validateConfig(writes(f)[0][1].json)
    assert.deepEqual(next.identity.channels[0].members, members.slice(1))
    assert.deepEqual(next.identity.unverifiedChannels, ['chat'])
    f.wrapper.unmount()
  }
})

test('real main city removal is explained before confirmation without changing routing or writing config', async t => {
  const saved = savedConfig()
  Object.assign(saved.identity.mainCity, { enabled: true, virtual: false, targetId: 'world' })
  const f = fixture(t, url => url.endsWith('/servers') ? { servers: [{ id: 'hall' }] } : undefined, saved)
  await flushPromises()
  await f.wrapper.get('[data-action=cleanup-missing]').trigger('click')
  assert.match(f.wrapper.get('[role=alert].danger').text(), /真实主城.*主城设置/)
  assert.equal(f.wrapper.find('[role=dialog]').exists(), false)
  await f.wrapper.get('[data-target=world]').trigger('click')
  await f.wrapper.get('[data-action=remove-target]').trigger('click')
  assert.match(dialog(f.wrapper).get('.editor-error').text(), /真实主城.*主城设置/)
  assert.equal(f.wrapper.find('[data-action=confirm]').exists(), false)
  assert.equal(writes(f).length, 0)
})
