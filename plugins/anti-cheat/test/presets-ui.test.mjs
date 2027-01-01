import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fixture, views, flushPromises } from './vue-fixture.mjs'
import { DOMWrapper } from '@vue/test-utils'
import { AntiCheatPresets } from '../presets.js'
import { getDefaultConfigEnabled } from '../index.js'

const live = kind => ({ 启用: true, 自动扫描: false, 实时审查手持物品: true, 没收违禁物品: true, 扫描间隔: 120, 伤害上限: 12345,
  限制列表: [{ 进度: '始终生效', [kind === 'item' ? '限制物品' : '限制弹幕']: [{ id: 1, stack: 5, method: 'log' }] }] })
async function until(condition) {
  for (let i = 0; i < 100; i++) { await flushPromises(); if (condition()) return; await new Promise(resolve => setTimeout(resolve, 10)) }
  assert.fail('UI did not reach the expected state')
}
async function session(t, kind, overrides = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'anticheat-preset-ui-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new AntiCheatPresets(dir), publications = []
  let gameConfig = live(kind)
  const f = fixture(t, kind === 'item' ? views.ItemRestrict : views.ProjRestrict, async (_, options) => {
    if (options.method === 'POST') { publications.push(options.json); gameConfig = structuredClone(options.json); return {} }
    return structuredClone(gameConfig)
  }, {}, { presetApi: async (url, options) => {
    const server = options.headers['x-server-id'], body = options.json
    let library
    if (url.includes('/create')) library = await store.create(server, kind, body, getDefaultConfigEnabled)
    else if (url.includes('/apply')) library = await store.apply(server, kind, body, async config => {
      publications.push(config)
      await overrides.publish?.(config)
      gameConfig = { ...gameConfig, ...config }
    })
    else library = await store.read(server, kind)
    return { status: '200', library }
  } })
  await until(() => f.wrapper.find('.save-btn').exists() && !f.wrapper.get('.save-btn').element.disabled)
  return { ...f, store, publications, getGame: () => gameConfig }
}
async function choosePreset(wrapper, kind, id) {
  await wrapper.get(`#${kind}-preset-select`).trigger('click')
  await flushPromises()
  await new DOMWrapper(document.body).get(`[data-preset-id="${id}"]`).trigger('click')
  await flushPromises()
}
async function createPreset(f, kind, source, name) {
  await f.wrapper.get('[data-create="new"]').trigger('click')
  await flushPromises()
  const modal = new DOMWrapper(document.body)
  await modal.get(`[data-create="${source}"] input`).setValue()
  await modal.get('.preset-name').setValue(name)
  await modal.get('.preset-form').trigger('submit')
  await until(() => !document.querySelector('.preset-form'))
  return f.wrapper.get(`#${kind}-preset-select`).element.value
}

for (const kind of ['item', 'proj']) {
  test(`${kind}: creation modes and copy source stay inside the modal and copy another preset's draft`, async t => {
    const f = await session(t, kind)
    assert.equal(f.wrapper.find('[data-create="blank"]').exists(), false)
    const origin = await createPreset(f, kind, 'blank', '待复制草稿')
    await f.wrapper.get(`#${kind}-detection-enabled`).setValue(true)
    const current = await createPreset(f, kind, 'default', '当前编辑')
    await f.wrapper.get('[data-create="new"]').trigger('click')
    const modal = new DOMWrapper(document.body)
    await modal.get('[data-create="copy"] input').setValue()
    await modal.get(`#${kind}-copy-source`).trigger('click')
    await flushPromises()
    await modal.get(`[data-preset-id="${origin}"]`).trigger('click')
    assert.equal(f.wrapper.get(`#${kind}-preset-select`).element.value, current, 'choosing a copy source does not switch the page')
    assert.equal(modal.get('.preset-name').element.value, '待复制草稿 副本')
    await modal.get('.preset-name').setValue('我的配置')
    await modal.get('[data-create="blank"] input').setValue()
    await modal.get('[data-create="copy"] input').setValue()
    assert.equal(modal.get('.preset-name').element.value, '我的配置')
    await modal.get('.preset-form').trigger('submit')
    await until(() => !document.querySelector('.preset-form'))
    const state = await f.store.read('game', kind)
    assert.equal(state.presets[2].config.启用, true)
    assert.deepEqual(state.presets[2].config.限制列表, [])
    assert.equal(state.presets[0].config.启用, false, 'copy preserves the source preset')
    assert.equal(f.publications.length, 0)
  })

  test(`${kind}: reopening remembers the applied preset and displays the live game configuration`, async t => {
    const library = { selectedId: 'applied', presets: [
      { id: 'applied', name: '正在使用', revision: 3, config: { ...live(kind), 启用: false, 限制列表: [] } },
      { id: 'other', name: '备用', revision: 1, config: { ...live(kind), 启用: false, 限制列表: [] } },
    ] }
    const f = fixture(t, kind === 'item' ? views.ItemRestrict : views.ProjRestrict, async () => live(kind), {}, {
      presetApi: async () => ({ library }),
    })
    await flushPromises()
    const select = f.wrapper.get(`#${kind}-preset-select`)
    assert.equal(select.element.value, 'applied')
    assert.equal(f.wrapper.get('.preset-state').text(), '当前应用')
    assert.equal(f.wrapper.findAll('.rule-card').length, 1, 'real game changes are not replaced by an old preset snapshot')
    const search = f.wrapper.get('.rule-locator input')
    await search.setValue('1')
    assert.equal(f.wrapper.findAll('.rule-locator [role="option"]').length, 1)
    await choosePreset(f.wrapper, kind, 'other')
    assert.equal(f.wrapper.findAll('.rule-card').length, 0)
    assert.equal(search.element.value, '')
    await search.setValue('1')
    assert.match(f.wrapper.get('.locator-popup').text(), /没有匹配/)
    await choosePreset(f.wrapper, kind, 'applied')
    assert.equal(f.wrapper.findAll('.rule-card').length, 1)
    assert.equal(f.wrapper.get(`#${kind}-detection-enabled`).element.checked, true)
  })

  test(`${kind}: create default/blank/copy, retain drafts on selection, apply only selected configuration`, async t => {
    const f = await session(t, kind)
    const select = f.wrapper.get(`#${kind}-preset-select`)
    const field = kind === 'item' ? '限制物品' : '限制弹幕'
    const initial = await createPreset(f, kind, 'default', '内置方案')
    assert.ok(f.wrapper.findAll('.rule-card').length > 0)
    assert.equal(f.publications.length, 0)
    assert.equal(f.wrapper.get('.preset-state').text(), '待应用')
    await f.wrapper.get('.remove-rule').trigger('click')
    const editedCount = f.wrapper.findAll('.rule-card').length
    const copied = await createPreset(f, kind, 'copy', '内置方案副本')
    const library = await f.store.read('game', kind)
    assert.equal(library.presets[1].config.限制列表.find(group => group.进度 === '始终生效')?.[field]?.length || 0, editedCount)
    assert.notEqual(initial, copied)
    const blank = await createPreset(f, kind, 'blank', '空白方案')
    assert.equal(f.wrapper.findAll('.rule-card').length, 0)
    assert.equal(f.wrapper.get(`#${kind}-detection-enabled`).element.checked, false)
    await f.wrapper.get(`#${kind}-detection-enabled`).setValue(true)
    if (kind === 'item') await f.wrapper.get('#item-scan-interval').setValue(180)
    await choosePreset(f.wrapper, kind, initial)
    assert.match(select.text(), /内置方案.*未保存/)
    await choosePreset(f.wrapper, kind, blank)
    assert.equal(f.wrapper.get(`#${kind}-detection-enabled`).element.checked, true)
    if (kind === 'item') assert.equal(f.wrapper.get('#item-scan-interval').element.value, '180')
    assert.equal(f.publications.length, 0, 'switching and enabling only affect drafts')
    await f.wrapper.get('.save-btn').trigger('click')
    await until(() => f.wrapper.findComponent({ name: 'SuccessModal' }).props('show'))
    assert.equal(f.publications.length, 1)
    assert.equal((await f.store.read('game', kind)).selectedId, blank)
    assert.equal((await f.store.read('game', kind === 'item' ? 'proj' : 'item')).selectedId, '')
    assert.deepEqual(f.getGame().限制列表, [])
    if (kind === 'proj') assert.equal(f.getGame().伤害上限, 12345)
    else assert.equal(f.getGame().扫描间隔, 180)
    assert.match(f.wrapper.get('.save-state').text(), /有修改未保存/, 'hidden drafts remain dirty')
    await choosePreset(f.wrapper, kind, '')
    assert.equal(f.wrapper.findAll('.rule-card').length, 1)
    if (kind === 'item') {
      assert.equal(f.wrapper.get('#review-held-items').element.checked, true)
      assert.equal(f.wrapper.get('#item-confiscate-items').element.checked, true)
    }
    await choosePreset(f.wrapper, kind, initial)
    assert.equal(f.wrapper.findAll('.rule-card').length, editedCount)
  })

  test(`${kind}: failed apply retains draft and retries; saving snapshots retain in-flight edits`, async t => {
    let rejectPublish = true, finish
    const f = await session(t, kind, { publish: async () => {
      if (rejectPublish) throw new Error('测试离线')
      await new Promise(resolve => { finish = resolve })
    } })
    const blank = await createPreset(f, kind, 'default', '测试方案')
    // 删除首组中的一条规则，确保重试比较不依赖 restrictionsMap 的键插入顺序。
    await f.wrapper.get('.remove-rule').trigger('click')
    await f.wrapper.get(`#${kind}-detection-enabled`).setValue(true)
    await f.wrapper.get('.save-btn').trigger('click')
    await until(() => f.wrapper.text().includes('预设已保存，但应用到游戏服失败'))
    await until(() => !f.wrapper.get('.save-btn').element.disabled)
    assert.equal(f.wrapper.findComponent({ name: 'SuccessModal' }).props('show'), false)
    assert.equal(f.wrapper.get(`#${kind}-detection-enabled`).element.checked, true)
    assert.equal((await f.store.read('game', kind)).selectedId, '')
    rejectPublish = false
    await f.wrapper.get('.save-btn').trigger('click')
    await until(() => Boolean(finish))
    await f.wrapper.get(`#${kind}-detection-enabled`).setValue(false)
    finish()
    await until(() => f.wrapper.findComponent({ name: 'SuccessModal' }).props('show'))
    assert.equal((await f.store.read('game', kind)).selectedId, blank)
    assert.equal(f.getGame().启用, true)
    assert.equal(f.wrapper.get(`#${kind}-detection-enabled`).element.checked, false)
    assert.match(f.wrapper.get('.save-state').text(), /有修改未保存/)
    await choosePreset(f.wrapper, kind, '')
    await choosePreset(f.wrapper, kind, blank)
    assert.equal(f.wrapper.get(`#${kind}-detection-enabled`).element.checked, false)
  })
}

test('custom preset picker filters names, supports keyboard selection, and Escape closes only the popup', async t => {
  const f = await session(t, 'item')
  const first = await createPreset(f, 'item', 'blank', '开荒方案')
  const second = await createPreset(f, 'item', 'blank', '日常方案')
  await f.wrapper.get('#item-preset-select').trigger('click')
  const overlay = new DOMWrapper(document.body)
  await overlay.get('.picker-search input').setValue('开荒')
  assert.equal(overlay.findAll('[role="option"]').length, 1)
  await overlay.get('.picker-search input').trigger('keydown', { key: 'Enter' })
  assert.equal(f.wrapper.get('#item-preset-select').element.value, first)
  await f.wrapper.get('[data-create="new"]').trigger('click')
  await overlay.get('[data-create="copy"] input').setValue()
  await overlay.get('#item-copy-source').trigger('click')
  await overlay.get('.picker-search input').setValue('不存在的方案')
  assert.match(overlay.text(), /没有匹配的配置/)
  await overlay.get('.picker-search input').trigger('keydown', { key: 'Escape' })
  assert.equal(overlay.find('.preset-popover').exists(), false)
  assert.equal(overlay.find('.preset-form').exists(), true)
  await overlay.get('#item-copy-source').trigger('click')
  await overlay.get('.picker-search input').setValue('日常')
  await overlay.get('.picker-search input').trigger('keydown', { key: 'ArrowDown' })
  await overlay.get('.picker-search input').trigger('keydown', { key: 'Enter' })
  assert.equal(overlay.get('#item-copy-source').element.value, second)
  assert.equal(f.wrapper.get('#item-preset-select').element.value, first)
})

test('preset loading errors block save and offer retry without clearing game configuration', async t => {
  let fail = true, writes = 0
  const f = fixture(t, views.ItemRestrict, async (_, options) => {
    if (options.method === 'POST') writes++
    return live('item')
  }, {}, { presetApi: async () => {
    if (fail) throw new Error('读取预设失败')
    return { library: { presets: [], selectedId: '' } }
  } })
  await flushPromises()
  assert.match(f.wrapper.text(), /读取预设失败/)
  assert.equal(f.wrapper.get('.save-btn').element.disabled, true)
  assert.equal(f.wrapper.findAll('.rule-card').length, 1)
  fail = false
  await f.wrapper.get('.preset-error button').trigger('click')
  await flushPromises()
  assert.equal(f.wrapper.get('.save-btn').element.disabled, false)
  assert.equal(writes, 0)
})

test('activation retry preserves the selected preset and its unsaved draft', async t => {
  const f = await session(t, 'item', { publish: async () => {
    throw Object.assign(new Error('等待世界启动'), { status: 424 })
  } })
  const id = await createPreset(f, 'item', 'blank', '待激活配置')
  await f.wrapper.get('#item-detection-enabled').setValue(true)
  await f.wrapper.get('#review-held-items').setValue(true)
  await f.wrapper.get('.save-btn').trigger('click')
  await until(() => f.wrapper.findComponent({ name: 'ActivationNotice' }).exists())
  f.wrapper.findComponent({ name: 'ActivationNotice' }).vm.$emit('retry')
  await flushPromises()
  assert.equal(f.wrapper.get('#item-preset-select').element.value, id)
  assert.equal(f.wrapper.get('#item-detection-enabled').element.checked, true)
  assert.equal(f.wrapper.get('#review-held-items').element.checked, true)
  assert.equal(f.wrapper.findAll('.rule-card').length, 0)
  assert.match(f.wrapper.get('.save-state').text(), /有修改未保存/)
})

test('server switch resets sessions and ignores late creation responses', async t => {
  let finish
  const f = fixture(t, views.ItemRestrict, async () => live('item'), {}, { presetApi: async url => {
    if (url.includes('/create')) return await new Promise(resolve => { finish = resolve })
    return { library: { presets: [], selectedId: '' } }
  } })
  await flushPromises()
  await f.wrapper.get('[data-create="new"]').trigger('click')
  await flushPromises()
  await new DOMWrapper(document.body).get('.preset-form').trigger('submit')
  await flushPromises()
  f.host.state.serverId = 'other'
  await flushPromises()
  finish({ library: { selectedId: '', createdId: 'old', presets: [{ id: 'old', name: '旧服', config: live('item') }] } })
  await flushPromises()
  assert.equal(f.wrapper.text().includes('旧服'), false)
  assert.equal(document.querySelector('.preset-form'), null)
  assert.equal(f.wrapper.get('#item-preset-select').element.value, '')
})
