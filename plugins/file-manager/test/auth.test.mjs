import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import express from 'express'
import { Context } from '@deepseek-ai/cordis'
import { apply as accounts } from '../../accounts/index.js'
import { apply } from '../index.js'

test('real HTTP authorization: module grant, role floor, server scope, revocation and selected upstream', async t => {
  const dir = await fs.mkdtemp(path.resolve('tmp/file-manager-auth-'))
  const ctx = new Context(), app = express().use(express.json())
  ctx.webServer = { app }; ctx.paths = { dataOf: name => path.join(dir, name) }
  ctx.terminal = { register() {} }; ctx.logger = { info() {}, warn() {}, error() {} }
  await accounts(ctx)
  ctx.servers = { list: async () => [{ id: 'a' }, { id: 'b' }], getRaw: id => ['a', 'b'].includes(id) ? { id } : null }
  ctx.auth.serverExists = id => !!ctx.servers.getRaw(id)
  const calls = []
  ctx.tshock = Object.fromEntries(['fetchFor', 'postFor'].map(method => [method, async (server, endpoint, params) => {
    calls.push({ method, id: server.id, endpoint, params })
    return { ok: true, status: 200, data: { status: '200', result: { entries: [] } } }
  }]))
  apply(ctx)
  const http = app.listen(0, '127.0.0.1')
  await new Promise(resolve => http.once('listening', resolve))
  t.after(async () => { http.closeAllConnections(); await new Promise(resolve => http.close(resolve)); await ctx.fiber.dispose(); await fs.rm(dir, { recursive: true, force: true }) })
  for (const [name, role] of [['admin', 'admin'], ['limited', 'subadmin']])
    await ctx.auth.createAccount(name, 'test-password', role, { serverId: 'b' })
  const tokens = Object.fromEntries(await Promise.all(['admin', 'limited'].map(async name => [name, await ctx.auth.issueToken(await ctx.auth.getAccount(name))])))
  async function request(user, serverId = 'b', action = 'list', body) {
    const response = await fetch(`http://127.0.0.1:${http.address().port}/api/file-manager/${action}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', ...(user ? { Authorization: 'Bearer ' + tokens[user] } : {}), ...(serverId ? { 'x-server-id': serverId } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    return { status: response.status, data: await response.json() }
  }
  assert.equal((await request(null)).status, 401)
  assert.equal((await request('limited')).status, 403)
  for (const action of ['create','move','copy','restore'])
    assert.equal((await request('limited','b',action,{})).status,403)
  assert.equal(calls.length, 0)
  assert.equal((await request('admin')).status, 200)
  assert.equal((await request('admin', 'a')).status, 200)
  await ctx.auth.updateRole('limited', 'subadmin', 'b', { serverPermissions: { b: ['file-manager.files'] } })
  assert.equal(ctx.auth.access.context(await ctx.auth.authenticateToken(tokens.limited), 'b').features['file-manager:files'], true)
  assert.equal((await request('limited')).status, 200)
  assert.equal((await request('limited', 'b', 'upload/start', { path: 'test.txt', total: 0 })).status, 200)
  assert.deepEqual(calls.at(-1), { method: 'postFor', id: 'b', endpoint: '/data/file-manager/upload/start', params: { path: 'test.txt', total: 0 } })
  assert.equal((await request('limited','b','create',{path:'folder',directory:true})).status,200)
  assert.equal(calls.at(-1).endpoint,'/data/file-manager/create')
  assert.equal((await request('limited', 'a', 'saved')).status, 403)
  assert.equal((await request('limited', 'b', 'saved')).status, 200)
  await ctx.auth.updateRole('limited', 'subadmin', 'b', { serverPermissions: {} })
  assert.equal((await request('limited')).status, 403)
  assert.equal((await request('admin', 'b', 'write', { content: 123 })).status, 413)
})
