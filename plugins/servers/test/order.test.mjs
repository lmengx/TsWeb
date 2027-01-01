import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import express from 'express'
import { Context } from '@deepseek-ai/cordis'
import { apply as applyAccounts } from '../../accounts/index.js'
import { apply as applyServers } from '../../servers/index.js'

test('server order persists atomically, retains records and connections, and checks authorization', async t => {
  const dir = await mkdtemp(path.resolve('tmp/server-order-test-'))
  const ctx = new Context(), app = express().use(express.json())
  Object.assign(ctx, { webServer: { app }, paths: { dataOf: name => path.join(dir, name) }, terminal: { register() {} } })
  await applyAccounts(ctx)
  const dispose = await applyServers(ctx)
  const http = app.listen(0, '127.0.0.1')
  await new Promise(resolve => http.once('listening', resolve))
  t.after(async () => {
    dispose(); http.closeAllConnections()
    await new Promise(resolve => http.close(resolve))
    await ctx.dispose?.(); await rm(dir, { recursive: true, force: true })
  })
  const records = ['a', 'hidden', 'b'].map(id => ({ id, name: id, enabled: false, token: 'secret-' + id, updatedAt: 123 }))
  ctx.servers.servers = records
  await ctx.servers.persist()
  ctx.servers.connection = new Proxy({}, { get() { throw new Error('sorting must never touch connections') } })
  await ctx.auth.createAccount('owner', 'test-password', 'superadmin')
  await ctx.auth.createAccount('limited', 'test-password', 'subadmin', { serverId: 'b' })
  const owner = await ctx.auth.issueToken(await ctx.auth.getAccount('owner'))
  const limited = await ctx.auth.issueToken(await ctx.auth.getAccount('limited'))
  const request = async (ids, token) => {
    const res = await fetch(`http://127.0.0.1:${http.address().port}/api/servers/order`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ ids })
    })
    return { status: res.status, data: await res.json() }
  }
  assert.equal((await request(['b', 'a'])).status, 401)
  assert.equal((await request(['b', 'a'], limited)).status, 403)
  const result = await request(['b', 'a'], owner)
  assert.equal(result.status, 200)
  assert.deepEqual(ctx.servers.servers.map(s => s.id), ['b', 'hidden', 'a'])
  assert.equal(ctx.servers.servers[0], records[2])
  assert.equal(ctx.servers.servers[2], records[0])
  assert.ok(!JSON.stringify(result.data).includes('secret-'))
  const disk = await readFile(ctx.servers.file, 'utf8')
  assert.deepEqual(JSON.parse(disk).servers.map(s => s.id), ['b', 'hidden', 'a'])
  for (const [ids, status] of [[['a', 'a'], 400], [['missing'], 409], [null, 400]]) {
    assert.equal((await request(ids, owner)).status, status)
    assert.equal(await readFile(ctx.servers.file, 'utf8'), disk)
  }
  const previous = ctx.servers.servers, persist = ctx.servers.persist
  ctx.servers.persist = async () => { throw new Error('disk unavailable') }
  assert.equal((await request(['a', 'b'], owner)).status, 500)
  assert.equal(ctx.servers.servers, previous)
  ctx.servers.persist = persist
  await ctx.servers.load()
  assert.deepEqual(ctx.servers.servers.map(s => s.id), ['b', 'hidden', 'a'])
  assert.equal(ctx.servers.servers[0].token, 'secret-b')
  assert.equal(ctx.servers.servers[0].updatedAt, 123)
  ctx.servers.servers[0].initializationStep = 'base:ssc'
  await ctx.servers.persist()
  await ctx.servers.load()
  assert.equal((await ctx.servers.list())[0].initializationStep, 'base:ssc')
  const completed = await ctx.servers.update('b', { initializationStep: null })
  assert.equal(completed.initializationStep, undefined)
  await ctx.servers.load()
  assert.equal(ctx.servers.servers[0].initializationStep, undefined)
  assert.equal(ctx.servers.servers[0].token, 'secret-b')
  ctx.servers.connection = null
})
