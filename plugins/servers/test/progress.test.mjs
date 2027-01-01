import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import express from 'express'
import { Context } from '@deepseek-ai/cordis'
import { apply as applyAccounts } from '../../accounts/index.js'
import { apply } from '../index.js'

test('progress proxy preserves world order, scopes subadmins and rejects upstream auth or invalid data', async t => {
  const dir = await mkdtemp(path.resolve('tmp/progress-test-'))
  const ctx = new Context()
  const app = express().use(express.json())
  ctx.webServer = { app }
  ctx.paths = { dataOf: name => path.join(dir, name) }
  ctx.terminal = { register() {} }
  ctx.logger = { info() {}, warn() {}, error() {} }
  await applyAccounts(ctx)
  const dispose = await apply(ctx)
  assert.equal(ctx.connection.backendBase, undefined)
  const http = app.listen(0, '127.0.0.1')
  await new Promise(resolve => http.once('listening', resolve))
  t.after(async () => {
    dispose()
    http.closeAllConnections()
    await new Promise(resolve => http.close(resolve))
    await ctx.dispose?.()
    await rm(dir, { recursive: true, force: true })
  })
  ctx.servers.servers = [{ id: 'a', enabled: false }, { id: 'b', enabled: false }]
  const loginEvents = [], browserEvents = []
  ctx.on('server.qq-credentials.uuid', event => loginEvents.push(event))
  const oldEmit = ctx.connection.emit
  ctx.connection.emit = (...event) => browserEvents.push(event)
  const inst = { id: 'b', generation: 3 }
  const frame = 'event: qq-credentials.uuid\ndata: {"username":"Hero","uuid":"abcdef"}\n\n'
  ctx.connection._handleSseFrame(inst, 2, frame)
  ctx.connection._handleSseFrame(inst, 3, frame)
  assert.equal(loginEvents.length, 0, 'servers transport does not handle QQ business events')
  assert.equal(browserEvents.length, 0, 'UUID authentication events must never reach browser SSE')
  ctx.connection.emit = oldEmit
  await ctx.auth.createAccount('limited', 'test-password', 'subadmin', { serverPermissions: { b: ['servers.module.operate'] } })
  const token = await ctx.auth.issueToken(await ctx.auth.getAccount('limited'))
  const calls = []
  let upstream = { ok: true, status: 200, data: { Bosses: [
    { Name: '机械骷髅王', Downed: true }, { Name: '双子魔眼', Downed: true },
  ] } }
  ctx.tshock.fetchFor = async (server, endpoint) => { calls.push([server.id, endpoint]); return upstream }
  const request = async (id, authenticated = true) => {
    const response = await fetch(`http://127.0.0.1:${http.address().port}/api/servers/${id}/progress`, {
      headers: authenticated ? { Authorization: `Bearer ${token}` } : {},
    })
    return { status: response.status, data: await response.json() }
  }
  assert.equal((await request('b', false)).status, 401)
  assert.equal((await request('a')).status, 403)
  assert.equal(calls.length, 0)
  const result = await request('b')
  assert.equal(result.status, 200)
  assert.deepEqual(result.data, upstream.data)
  assert.deepEqual(calls, [['b', '/data/base/world/progress']])
  for (const data of [{ status: '401', response: 'Invalid token' }, {}, { Bosses: [{ Name: '月亮领主' }] }]) {
    upstream = { ok: true, status: 200, data }
    assert.equal((await request('b')).status, 502)
  }
  upstream = { ok: false, status: 401, data: { error: 'Invalid token' } }
  assert.equal((await request('b')).status, 502)
  upstream = { ok: true, status: 200, data: { Bosses: [] } }
  assert.equal((await request('b')).status, 200)
})
