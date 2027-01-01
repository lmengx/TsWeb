import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { mkdtemp, rm } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
const dom = new JSDOM('<html><body><div id="tsweb-overlays"></div></body></html>', { url: 'http://localhost/' }).window
globalThis.getComputedStyle = dom.getComputedStyle.bind(dom)
for (const key of ['window', 'document', 'Document', 'ShadowRoot', 'Element', 'HTMLElement', 'SVGElement', 'Node', 'Event', 'history', 'location'])
  Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom : dom[key] })

test('后台记录编辑：逐列清除、密码只写、取消不保存、冲突保留输入及重试', async t => {
  const { build } = await import('vite'), { default: vue } = await import('@vitejs/plugin-vue')
  const dir = await mkdtemp(path.resolve('tmp/qq-bind-edit-ui-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await build({ configFile: false, plugins: [vue()], resolve: { alias: { '@tsweb/client': path.resolve('client/sdk.js') } },
    build: { outDir: dir, lib: { entry: path.resolve('plugins/qq-serve/bind/ui/Bindings.vue'), formats: ['es'], fileName: () => 'view.mjs' },
      rollupOptions: { external: ['vue', 'vue-router'] } } })
  const { default: Bindings } = await import(pathToFileURL(path.join(dir, 'view.mjs')))
  const { mount, flushPromises } = await import('@vue/test-utils')
  const { reactive } = await import('vue')
  const row = { username: 'TestRole', qq: '123456', nickname: '测试昵称', identity: { provider: 'qq-official', appId: '123', subject: 'TEST_OPENID' } }
  let current = { username: row.username, qq: row.qq, nickname: row.nickname, appId: '123', openId: 'TEST_OPENID', uuid: 'abcd-1234', source: 'test',
    boundAt: '2026-10-27T01:00:00Z', updatedAt: '2026-10-27T01:00:00Z', hasPasswordHash: true, revision: 'revision1' }
  const saves = []; let conflict = false, readFailure = false
  const host = { state: reactive({ serverId: '' }), api: async (url, options = {}) => {
    if (url.startsWith('/api/qq-bind/list')) return { total: 1, rows: [row], summary: { total: 1, complete: 1 } }
    if (url.startsWith('/api/qq-bind/record?')) { if (readFailure) throw new Error('读取失败'); return { record: structuredClone(current) } }
    if (url === '/api/qq-bind/record') {
      saves.push(structuredClone(options.json))
      if (conflict) throw new Error('记录已变更，请重新打开编辑窗口')
      current = { ...current, ...options.json.changes, revision: 'revision2' }
      delete current.passwordHash
      return { ok: true, record: structuredClone(current), snapshot: { ok: true } }
    }
    throw new Error('Unexpected API: ' + url)
  } }
  const wrapper = mount(Bindings, { attachTo: document.body, global: { provide: { [Symbol.for('tsweb.vue.host')]: host } } })
  t.after(() => wrapper.unmount())
  const click = async label => {
    const button = Array.from(document.querySelectorAll('button')).find(node => node.textContent.trim() === label)
    assert.ok(button, 'Missing button: ' + label); button.click(); await flushPromises()
  }
  const input = key => document.getElementById('qe-' + key)
  const clear = async label => { document.querySelector('button[aria-label="清除' + label + '"]').click(); await flushPromises() }
  const submit = async () => { document.querySelector('.qe-form').dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true })); await flushPromises() }
  await flushPromises(); await click('编辑')
  assert.equal(input('username').value, row.username)
  assert.equal(input('passwordHash').value, '')
  assert.equal(document.querySelectorAll('.qe-input button').length, 9)
  await clear('QQ 号'); await clear('官方 OpenID'); await clear('QQ 昵称'); await submit()
  assert.deepEqual(saves[0], { username: row.username, revision: 'revision1', changes: { qq: '', nickname: '', openId: '' } })
  assert.equal(document.querySelector('.qe-form'), null)
  assert.match(wrapper.text(), /记录已保存/)
  await click('编辑'); await clear('密码哈希'); await submit()
  assert.deepEqual(saves[1].changes, { passwordHash: '' })
  await click('编辑'); await clear('QQ 昵称'); await submit()
  assert.deepEqual(saves[2].changes, { nickname: '' }, 'explicit clear must submit even when the initial field is empty')
  await click('编辑'); await click('清除全部可空字段')
  assert.equal(input('username').value, row.username)
  for (const key of ['qq', 'nickname', 'appId', 'openId', 'uuid', 'source', 'boundAt', 'updatedAt', 'passwordHash']) assert.equal(input(key).value, '', key)
  await click('取消'); assert.equal(saves.length, 3)
  await click('编辑'); conflict = true
  input('source').value = 'changed'; input('source').dispatchEvent(new dom.Event('input', { bubbles: true }))
  await submit()
  assert.match(document.querySelector('.qe-error').textContent, /记录已变更/)
  assert.equal(input('source').value, 'changed'); await click('取消')
  conflict = false; readFailure = true; await click('编辑')
  assert.match(document.querySelector('[role="alert"]').textContent, /读取失败/)
  readFailure = false; await click('重试'); assert.equal(input('username').value, row.username)
  await click('取消')
})
