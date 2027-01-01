import test from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import { Context } from '@deepseek-ai/cordis'
import { apply, normalizeLogResponse } from '../index.js'
import { businessAuth } from '../../accounts/test/business-auth.mjs'
import { fixture, views, flushPromises } from './vue-fixture.mjs'

for (const status of [undefined, 200, '200']) test(`logs normalize successful business status ${status}`, () => {
  const payload = { rows: [{ id: 1 }], total: 1, ...(status === undefined ? {} : { status }) }
  assert.deepEqual(normalizeLogResponse({ ok: true, status: 200, data: payload }), { ...payload, status: '200' })
})
for (const [name, result] of [
  ['HTTP failure', { ok: false, status: 404, data: {} }],
  ['business failure', { ok: true, status: 200, data: { status: 500, error: '数据库错误' } }],
  ['error without status', { ok: true, status: 200, data: { error: '权限不足' } }],
  ['empty body', { ok: true, status: 200, data: null }],
]) test(`logs never normalize ${name} into success`, () => assert.notEqual(normalizeLogResponse(result).status, '200'))

test('policy routes forward only allowed log filters to the selected raw server', async t => {
  const ctx = new Context(), app = express(), calls = []
  const providers = Object.entries({
    webServer: { app }, auth: businessAuth({ verifyAuth: () => (_req, _res, next) => next(), requireServerManager: () => (_req, _res, next) => next() }),
    servers: { list: async () => [{ id: 'game', enabled: true }], getRaw: id => ({ id, token: 'raw' }) },
    tshock: { async fetchFor(...args) { calls.push(args); return { ok: true, status: 200, data: { rows: [], total: 0 } } } },
  }).map(([name, value]) => ctx.provide(name, value))
  const handle = ctx.plugin({ inject: ['webServer', 'auth', 'servers', 'tshock'], apply }); await handle.await()
  t.after(async () => { await handle.dispose(); for (const dispose of providers.reverse()) await dispose() })
  const layer = app.router.stack.find(layer => layer.route?.path === '/api/anticheat/logs')
  const response = { status(n) { this.code = n; return this }, json(value) { this.body = value } }
  await layer.route.stack.at(-1).handle({ query: { page: '2', player: '测试', ignored: 'x' }, headers: { 'x-server-id': 'game' }, user: { usergroup: 'superadmin' } }, response)
  assert.equal(response.body.status, '200')
  assert.deepEqual(calls[0], [{ id: 'game', token: 'raw' }, '/data/anticheat/logs', { page: '2', player: '测试' }])
})

test('Vue logs retain rows, expose failed statistics and recover after refresh', async t => {
  let fail = true
  const f = fixture(t, views.Logs, async url => {
    if (url.includes('/logs/stats')) { if (fail) throw new Error('统计数据库错误'); return { status: '200', total: 9, today: 2, byCategory: {}, byMethod: {}, recent: [] } }
    return { status: '200', rows: [{ id: 1, playerName: '测试玩家', category: 'item', method: 'log', time: '2026-10-25 00:00:00' }], total: 1 }
  })
  await flushPromises()
  assert.match(f.wrapper.text(), /测试玩家/); assert.match(f.wrapper.text(), /统计数据库错误/)
  fail = false
  const refresh = f.wrapper.findAll('button').find(button => button.text().includes('刷新'))
  assert.ok(refresh); await refresh.trigger('click'); await flushPromises()
  assert.doesNotMatch(f.wrapper.text(), /统计数据库错误/); assert.match(f.wrapper.text(), /测试玩家/)
})
