import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { createHash } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import * as plugin from '../index.js'
import { defaults } from '../config.js'

test('Cordis unload awaits proxy exit and re-enable can reuse the listener', { timeout: 20000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dimensions-lifecycle-'))
  const probe = net.createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening')
  const listenPort = probe.address().port; await new Promise(resolve => probe.close(resolve))
  const key = 'c'.repeat(64)
  const config = { ...defaults(), enabled: true, listenHost: '127.0.0.1', listenPort, fallbackId: 'hall', targets: [{ id: 'hall', serverId: 'hall', name: 'Hall', command: 'hall', host: '127.0.0.1', port: 1, enabled: true, entry: true, hidden: false }] }
  await fs.writeFile(path.join(dir, 'state.json'), JSON.stringify({ config, keys: { hall: key }, retired: [] }))
  const ctx = new Context(), routes = new Map()
  const app = Object.fromEntries(['get', 'post', 'put', 'delete'].map(method => [method, (url, handler) => routes.set(method + ' ' + url, handler)]))
  ctx.provide('paths', { dataOf: () => dir })
  ctx.provide('webServer', { app })
  ctx.provide('auth', { access: { policyApp: () => app }, canAccessServer: () => true })
  ctx.provide('servers', { getRaw: () => ({ id: 'hall' }) })
  ctx.provide('tshock', { postFor: async () => ({ ok: true, data: { status: '200', protocol: 1, enabled: true, dimension: 'hall', keyId: createHash('sha256').update(key).digest('hex') } }) })
  let guard
  ctx.provide('plugins', { deploy: async () => {}, get: () => ({ sync: {} }),
    registerUpdateGuard(name, fn) {
      assert.equal(name, 'dimensions'); assert.equal(guard, undefined)
      guard = fn
      return () => { guard = undefined }
    },
  })
  t.after(async () => { await ctx.fiber.dispose(); await fs.rm(dir, { recursive: true, force: true }) })
  async function read(handler, body) {
    const res = { code: 200, status(code) { this.code = code; return this }, json(body) { this.body = body } }
    await handler({ user: {}, body }, res); return res
  }
  for (let i = 0; i < 2; i++) {
    const handle = ctx.plugin(plugin); await handle.await()
    const release = await guard()
    release()
    const status = routes.get('get /api/dimensions/status')
    let result
    for (let n = 0; n < 150; n++) { result = await read(status); if (result.body?.runtime?.phase === 'running') break; await delay(20) }
    assert.equal(result.body.runtime.phase, 'running')
    let pid = result.body.runtime.pid; assert.ok(pid > 0)
    if (i === 0) {
      const stopped = await read(routes.get('post /api/dimensions/process/stop'), { revision: result.body.revision, confirm: true })
      assert.equal(stopped.code, 200); assert.equal(stopped.body.runtime.phase, 'stopped')
      assert.equal(stopped.body.config.enabled, false)
      // Change the saved listener while stopped, then start the real child through its HTTP handler.
      const saved = await read(routes.get('put /api/dimensions/config'), { ...stopped.body.config, listenHost: '127.0.0.2' })
      assert.equal(saved.code, 200)
      const started = await read(routes.get('post /api/dimensions/process/start'), { revision: saved.body.config.revision })
      assert.equal(started.code, 200); assert.equal(started.body.runtime.phase, 'running')
      assert.equal(started.body.runtime.listenHost, '127.0.0.2')
      assert.notEqual(started.body.runtime.pid, pid)
      const restarted = await read(routes.get('post /api/dimensions/process/restart'), { revision: started.body.config.revision, confirm: true })
      assert.equal(restarted.code, 200); assert.equal(restarted.body.runtime.phase, 'running')
      assert.notEqual(restarted.body.runtime.pid, started.body.runtime.pid)
      pid = restarted.body.runtime.pid
    }
    await handle.dispose()
    assert.equal(guard, undefined)
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
    assert.equal((await read(status)).code, 503)
    const released = net.createServer(); released.listen(listenPort, '127.0.0.1'); await once(released, 'listening'); await new Promise(resolve => released.close(resolve))
  }
})

test('onboarding resolves registry from a sibling Cordis plugin for deploy and status', { timeout: 10000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dimensions-registry-'))
  const ctx = new Context(), routes = new Map(), deployments = []
  t.after(async () => { await ctx.fiber.dispose(); await fs.rm(dir, { recursive: true, force: true }) })
  const app = Object.fromEntries(['get', 'post', 'put', 'delete'].map(method => [method, (url, handler) => routes.set(method + ' ' + url, handler)]))
  ctx.provide('paths', { dataOf: () => dir })
  ctx.provide('webServer', { app })
  ctx.provide('auth', { access: { policyApp: () => app }, canAccessServer: () => true })
  ctx.provide('servers', { getRaw: id => ({ id, enabled: true }) })
  ctx.provide('tshock', {})
  // Production registers plugins in another fiber, not on the root context.
  // Root-provided mocks hide a missing inject declaration.
  const provider = ctx.plugin({ name: 'registry-fixture', apply(c) {
    c.provide('plugins', {
      async deploy(name, id) { deployments.push([name, id]) },
      get: () => ({ sync: {} }),
    })
  } })
  await provider.await()
  const handle = ctx.plugin(plugin); await handle.await()
  async function request(route, body) {
    const res = { code: 200, status(code) { this.code = code; return this }, json(body) { this.body = body } }
    await routes.get('post /api/dimensions/worlds/' + route)({ user: { username: 'admin' }, body }, res)
    assert.equal(res.code, 200, res.body?.error)
    return res.body
  }
  const job = await request('prepare', { revision: 0, target: { serverId: 'local', name: 'Local', command: 'hall', host: '127.0.0.1', port: 7778 } })
  assert.deepEqual(deployments, [['dimensions', 'local']])
  assert.equal(job.phase, 'deploying')
  assert.equal((await request('check', { jobId: job.id })).phase, 'deploying')
  assert.equal((await request('cancel', { jobId: job.id })).phase, 'cancelled')
})
