import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import express from 'express'
import { Context } from '@deepseek-ai/cordis'
import { apply as applyAccounts } from '../../accounts/index.js'
import { apply } from '../index.js'

test('server details scope requests, omit account data and preserve partial failures', async t => {
  const dir = await mkdtemp(path.resolve('tmp/server-details-test-'))
  const ctx = new Context(), app = express().use(express.json())
  Object.assign(ctx, { webServer: { app }, paths: { dataOf: name => path.join(dir, name) }, terminal: { register() {} } })
  await applyAccounts(ctx)
  const dispose = await apply(ctx)
  const http = app.listen(0, '127.0.0.1')
  await new Promise(resolve => http.once('listening', resolve))
  t.after(async () => {
    dispose(); http.closeAllConnections()
    await new Promise(resolve => http.close(resolve))
    await ctx.dispose?.()
    await rm(dir, { recursive: true, force: true })
  })
  ctx.servers.servers = [{ id: 'alpha', enabled: false }, { id: 'beta', enabled: false }]
  await ctx.auth.createAccount('limited', 'test-password', 'subadmin', { serverPermissions: { beta: ['servers.module.operate'] } })
  const token = await ctx.auth.issueToken(await ctx.auth.getAccount('limited'))
  const calls = []
  let accounts = { status: '200', total: 824, users: [{ password: 'must-not-leak' }] }, online = { status: '200', playercount: 3, world: 'beta-world', maxplayers: 16, uptime: '2.03:04:05' }
  ctx.tshock.fetchFor = async (server, endpoint, params) => {
    calls.push([server.id, endpoint, params])
    return { ok: true, status: 200, data: endpoint.includes('/players/') ? accounts : online }
  }
  const request = async (id, authenticated = true) => {
    const res = await fetch(`http://127.0.0.1:${http.address().port}/api/servers/${id}/details`, { headers: authenticated ? { Authorization: `Bearer ${token}` } : {} })
    return { status: res.status, data: await res.json() }
  }
  assert.equal((await request('beta', false)).status, 401)
  assert.equal((await request('alpha')).status, 403)
  assert.equal(calls.length, 0)
  const response = await request('beta')
  assert.equal(response.status, 200)
  assert.equal(response.data.status.world, 'beta-world')
  assert.equal(response.data.registeredCount, 824)
  assert.ok(Math.abs(response.data.status.startedAt - (Date.now() - 183845000)) < 2000)
  assert.equal('uptime' in response.data.status, false)
  assert.deepEqual(response.data.errors, [])
  assert.ok(calls.every(([id]) => id === 'beta'))
  assert.deepEqual(calls.find(([, endpoint]) => endpoint.includes('/players/'))[2], { page: 1, pageSize: 1 })
  assert.equal(JSON.stringify(response.data).includes('must-not-leak'), false)
  for (const data of [{ status: '403', response: 'Forbidden' }, { total: -1 }, { total: '824' }, {}]) {
    accounts = data
    const partial = (await request('beta')).data
    assert.equal(partial.registeredCount, null)
    assert.equal(partial.status.playercount, 3)
    assert.match(partial.errors[0], /注册人数读取失败/)
  }
  online = { status: '401', response: 'Invalid token' }
  accounts = { total: 0 }
  const partial = (await request('beta')).data
  assert.equal(partial.status, null)
  assert.equal(partial.registeredCount, 0)
  assert.match(partial.errors[0], /服务器概况读取失败/)
})
