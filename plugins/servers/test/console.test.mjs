import { test } from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import { registerConsoleRoutes } from '../console.js'
import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { apply as applyAccounts } from '../../accounts/index.js'
import { apply as applyServers } from '../index.js'
import baseAccess from '../../base/access.js'

test('console routes retain authentication, target server, output and upstream logical errors', async t => {
  const calls = [], app = express().use(express.json())
  let reply = { ok: true, status: 200, data: { status: '200', response: ['在线玩家: alice'] } }
  registerConsoleRoutes(app, [(req, res, next) => req.headers.authorization === 'test' ? next() : res.sendStatus(403)],
    { getRaw: id => id === 'alpha' ? { id, token: 'private-token' } : null },
    { fetchFor: async (...args) => { calls.push(args); return reply } })
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) })
  const request = (route, body, auth = true) => fetch(`http://127.0.0.1:${server.address().port}/api/servers/${route}`, {
    method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: 'test' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  assert.equal((await request('alpha/command', { cmd: 'playing' }, false)).status, 403)
  assert.equal(calls.length, 0)
  assert.equal((await request('missing/command', { cmd: 'playing' })).status, 404)
  assert.equal((await request('alpha/command', { cmd: {} })).status, 400)
  const success = await request('alpha/command', { cmd: 'playing' })
  assert.deepEqual((await success.json()).response, ['在线玩家: alice'])
  assert.deepEqual(calls.at(-1), [{ id: 'alpha', token: 'private-token' }, '/v3/server/rawcmd', { cmd: '/playing' }])
  for (const cmd of ['/playing', '.playing', ' /playing ', ' playing ']) {
    await request('alpha/command', { cmd })
    assert.equal(calls.at(-1)[2].cmd, cmd.trim().startsWith('.') ? '.playing' : '/playing')
  }
  for (const data of [null, 'bad', [], {}, { status: '200' }, { response: [{}] }, { status: '403', response: '权限不足' }, { error: 'command failed' }, { success: false }]) {
    reply = { ok: true, status: 200, data }
    assert.equal((await request('alpha/command', { cmd: 'save' })).status, 502)
  }
  reply = { ok: true, status: 200, data: { status: '200', epoch: 'session', cursor: 10, logs: [{ id: 10, segments: [{ t: 'hello' }] }] } }
  assert.equal((await request('alpha/console/logs?epoch=session&after=9')).status, 200)
  assert.deepEqual(calls.at(-1)[2], { epoch: 'session', after: '9' })
  assert.equal((await request('alpha/console/logs', undefined, false)).status, 403)
  reply = { ok: true, status: 200, data: { status: '404', error: 'route missing' } }
  const missing = await request('alpha/console/logs')
  assert.equal(missing.status, 502)
  const missingError = (await missing.json()).error
  assert.match(missingError, /Base.dll/)
  assert.doesNotMatch(missingError, /data.rest.invsee/)
  reply = { ok: false, status: 403, data: { status: '403', error: 'permission denied' } }
  const forbidden = await request('alpha/console/logs')
  assert.match((await forbidden.json()).error, /data.rest.invsee/)
  reply = { ok: true, status: 200, data: { response: 'not logs' } }
  assert.equal((await request('alpha/console/logs')).status, 502)
})

test('console permissions allow Base terminal grants only on the assigned server', async t => {
  const dir = await mkdtemp(path.resolve('tmp/console-permissions-'))
  const ctx = new Context(), app = express().use(express.json())
  Object.assign(ctx, { webServer: { app }, paths: { dataOf: name => path.join(dir, name) }, terminal: { register() {} } })
  await applyAccounts(ctx)
  const dispose = await applyServers(ctx)
  t.after(async () => { dispose(); await ctx.dispose?.(); await rm(dir, { recursive: true, force: true }) })
  ctx.auth.access.policyApp(app, baseAccess, ctx)
  ctx.servers.servers = [{ id: 'alpha', enabled: false }, { id: 'beta', enabled: false }]
  const calls = []
  ctx.tshock.fetchFor = async (server, route) => {
    calls.push(server.id)
    return { ok: true, status: 200, data: route.endsWith('/logs') ? { epoch: 'a', cursor: 0, logs: [] } : { response: ['done'] } }
  }
  const http = app.listen(0, '127.0.0.1'); await new Promise(resolve => http.once('listening', resolve))
  t.after(async () => { http.closeAllConnections(); await new Promise(resolve => http.close(resolve)) })
  for (const [name, permissions] of [['console', ['base.ui.terminal']], ['none', []]]) {
    await ctx.auth.createAccount(name, 'test-password', 'subadmin', { serverPermissions: { beta: permissions } })
    const token = await ctx.auth.issueToken(await ctx.auth.getAccount(name))
    for (const serverId of ['alpha', 'beta']) {
      for (const command of [false, true]) {
        const response = await fetch(`http://127.0.0.1:${http.address().port}/api/servers/${serverId}/${command ? 'command' : 'console/logs'}`, {
          method: command ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          ...(command ? { body: JSON.stringify({ cmd: 'playing' }) } : {}),
        })
        assert.equal(response.status, name === 'console' && serverId === 'beta' ? 200 : 403, `${name} ${serverId} ${command}`)
      }
    }
  }
  assert.deepEqual(calls, ['beta', 'beta'])
})
