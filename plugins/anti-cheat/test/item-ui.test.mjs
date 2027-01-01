import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, views, flushPromises } from './vue-fixture.mjs'
const config = { 启用: true, 自动扫描: false, 扫描间隔: 60, 限制列表: [] }

test('Vue item configuration exposes failed reads and retry restores actual progress cards', async t => {
  let fail = true
  const f = fixture(t, views.ItemRestrict, async () => { if (fail) throw new Error('配置数据库错误'); return structuredClone(config) })
  await flushPromises()
  assert.match(f.wrapper.get('.error-message').text(), /配置数据库错误/)
  assert.equal(f.wrapper.find('.save-btn').exists(), false)
  fail = false
  await f.wrapper.get('.error-message button').trigger('click'); await flushPromises()
  assert.equal(f.wrapper.find('.error-message').exists(), false)
  assert.equal(f.wrapper.findAll('.boss-card').length, 23)
  assert.ok(f.wrapper.find('.save-btn').exists())
})

test('Vue item dialog preserves cards, clears selections, applies plans and confirms once', async t => {
  const f = fixture(t, views.ItemSearch, async () => ({}), { show: false, multi: true, plan: true })
  await f.wrapper.setProps({ show: true }); await flushPromises()
  const cards = f.view.findAll('.item-card')
  assert.equal(cards.length, 2)
  const first = cards[0].element
  await cards[0].trigger('click'); await cards[1].trigger('click')
  assert.equal(f.view.get('.multi-count').text(), '已选 2 个')
  assert.equal(f.view.findAll('.item-card')[0].element, first)
  await f.view.get('.multi-actions .back-btn').trigger('click')
  assert.equal(f.view.get('.multi-confirm').element.disabled, true)
  await cards[1].trigger('click'); await f.view.get('.plan-command').trigger('click')
  await f.view.find('.plan-quick-btn').trigger('click')
  assert.ok(f.view.get('.plan-command-input').element.value.startsWith('/'))
  await f.view.get('.plan-kick').trigger('click'); await f.view.get('.plan-stack-input').setValue('7')
  await f.view.get('.multi-confirm').trigger('click'); await f.view.get('.multi-confirm').trigger('click')
  assert.equal(f.wrapper.emitted('select').length, 1)
  assert.deepEqual(f.wrapper.emitted('select')[0][0].items.map(item => item.id), [2])
  assert.equal(f.wrapper.emitted('select')[0][0].method, 'kick')
  assert.equal(f.wrapper.emitted('select')[0][0].stack, 7)
  assert.ok(f.view.find('.phase-success').exists())
})

test('Vue dialog does not retry a failed image and unmount cancels its pending close', async t => {
  const f = fixture(t, views.ItemSearch, async () => ({}), { show: false, multi: true })
  await f.wrapper.setProps({ show: true }); await flushPromises()
  const card = f.view.find('.item-card')
  await card.find('img').trigger('error'); await card.trigger('click'); await f.view.get('.multi-actions .back-btn').trigger('click')
  assert.equal(card.find('img').exists(), false)
  await f.view.get('.close-btn').trigger('click'); f.wrapper.unmount()
  await new Promise(resolve => setTimeout(resolve, 280))
  assert.equal(f.wrapper.emitted('close'), undefined)
})
