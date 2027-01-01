import test from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import { apply } from '../index.js'
import { businessAuth } from '../../accounts/test/business-auth.mjs'

test('registration proxy enforces module and server scope, validates modes and reports live QQ availability', async t => {
  const app = express(); app.use(express.json())
  let qq = null, response = { ok: true, status: 200, data: { status: '200', mode: 'block', qqProvider: false } }
  const calls = []
  const users = { root: { username: 'root', usergroup: 'superadmin' }, allowed: { username: 'limited', usergroup: 'subadmin', serverPermissions: { one: ['registration.settings'] }, serverId: 'one' }, denied: { username: 'denied', usergroup: 'subadmin', serverPermissions: {}, serverId: 'one' } }
  const auth = businessAuth({ authenticateToken: async token => { if (!users[token]) throw Error(); return users[token] }, canAccessServer: (user, id) => user.usergroup === 'superadmin' || user.serverId === id })
  apply({ webServer: { app }, auth, get: () => qq, servers: { getRaw: id => ['one', 'two'].includes(id) ? { id } : null }, tshock: { fetchFor: async (...args) => { calls.push(args); return response } } })
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const base = `http://127.0.0.1:${server.address().port}`
  const request = (token, route = '/config', options = {}) => fetch(base + '/api/registration' + route, { ...options, headers: { authorization: `Bearer ${token}`, 'x-server-id': 'one', 'content-type': 'application/json', ...options.headers } })
  assert.equal((await request('invalid')).status, 401)
  assert.equal((await request('denied')).status, 403)
  assert.equal((await request('allowed', '/config', { headers: { 'x-server-id': 'two' } })).status, 403)
  assert.equal((await request('allowed', '/config', { body: JSON.stringify({ mode: 'auto' }), method: 'POST', headers: { 'x-server-id': 'two' } })).status, 403)
  let result = await request('allowed'); assert.equal(result.status, 200); assert.equal((await result.json()).qqLoaded, false)
  qq = {}; assert.equal((await (await request('allowed', '/status')).json()).qqLoaded, true)
  qq = null; assert.equal((await (await request('allowed', '/status')).json()).qqLoaded, false)
  response = { ok: true, status: 200, data: { status: '200', kickPasswordMessage: '密码错误\n请联系管理员', enabled: false } }
  let textResponse = await request('allowed', '/password-message')
  assert.equal(textResponse.status, 200)
  assert.equal((await textResponse.json()).kickPasswordMessage, '密码错误\n请联系管理员')
  assert.equal(calls.at(-1)[1], '/data/registration/password-message')
  assert.equal((await request('denied', '/password-message')).status, 403)
  assert.equal((await request('allowed', '/password-message', { headers: { 'x-server-id': 'two' } })).status, 403)
  for (const text of [null, '', '  ', 'x'.repeat(2001)]) {
    assert.equal((await request('allowed', '/password-message', { method: 'POST', body: JSON.stringify({ kickPasswordMessage: text }) })).status, 400)
  }
  assert.equal((await request('allowed', '/password-message', { method: 'POST', body: JSON.stringify({ kickPasswordMessage: '密码错误\n请联系管理员', enabled: true }) })).status, 200)
  assert.deepEqual(calls.at(-1), [{ id: 'one' }, '/data/registration/password-message/set', { kickPasswordMessage: '密码错误\n请联系管理员', enabled: true }])
  response = { ok: true, status: 200, data: { status: '200', mode: 'block', qqProvider: false } }
  const before = calls.length
  assert.equal((await request('allowed', '/config', { method: 'POST', body: JSON.stringify({ mode: 'disable' }) })).status, 400)
  assert.equal(calls.length, before)
  assert.equal((await request('allowed', '/config', { method: 'POST', body: JSON.stringify({ mode: 'auto' }) })).status, 200)
  assert.deepEqual(calls.at(-1), [{ id: 'one' }, '/data/registration/config/set', { mode: 'auto' }])
  response = { ok: true, status: 200, data: { status: '500', error: '保存失败' } }
  assert.equal((await request('allowed', '/config', { method: 'POST', body: JSON.stringify({ mode: 'auto' }) })).status, 502)
  response = { ok: false, status: 404, data: {} }; assert.equal((await request('allowed')).status, 501)
})
