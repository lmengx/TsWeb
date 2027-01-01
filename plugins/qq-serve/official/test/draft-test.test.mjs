import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import express from 'express'
import { Context } from '@deepseek-ai/cordis'
import { apply, inject } from '../index.js'
import access from '../access.js'

test('official draft test uses provider permission and never persists connects or sends', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'qq-draft-auth-'))
  const ctx = new Context(), app = express(); app.use(express.json())
  ctx.provide('webServer', { app }); ctx.provide('auth', { access: { policyApp: () => app } }); ctx.provide('paths', { dataOf: () => directory })
  const fork = await ctx.plugin({ name: 'qq-draft-test', inject, apply })
  const manager = ctx.qqOfficial.manager
  await manager.saveConfig({ expectedRevision: manager.revision, config: { appId: '123', appSecret: 'saved-secret' } })
  const file = path.join(directory, 'official-config.json'), before = await fs.readFile(file)
  const originalFetch = globalThis.fetch, upstream = []
  globalThis.fetch = async (url, options) => {
    upstream.push(JSON.parse(options.body))
    return { ok: true, json: async () => ({ access_token: 'must-not-return-this-token' }) }
  }
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve))
  t.after(async () => { globalThis.fetch = originalFetch; await fork.dispose(); await new Promise(resolve => server.close(resolve)); await fs.rm(directory, { recursive: true, force: true }) })
  const call = async body => {
    const response = await originalFetch('http://127.0.0.1:' + server.address().port + '/api/qq-official/test', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { status: response.status, body: await response.json() }
  }
  assert.equal(access.actions.find(a => a.path === '/api/qq-official/test').module, 'qq-official.manage')
  const saved = await call({ appId: '123' }); assert.equal(saved.body.ok, true)
  assert.deepEqual(upstream.at(-1), { appId: '123', clientSecret: 'saved-secret' })
  const changed = await call({ appId: '456' }); assert.equal(changed.status, 400); assert.equal(upstream.length, 1)
  const draft = await call({ appId: '456', appSecret: 'draft-secret' }); assert.equal(draft.body.ok, true)
  assert.deepEqual(upstream.at(-1), { appId: '456', clientSecret: 'draft-secret' })
  assert.equal(JSON.stringify(draft.body).includes('must-not-return'), false)
  assert.deepEqual(await fs.readFile(file), before)
  assert.equal(manager.config.appId, '123'); assert.equal(manager.config.appSecret, 'saved-secret')
  assert.equal(manager.current, null); assert.equal(manager.status().connected, false)
  globalThis.fetch = async () => { throw new Error('upstream-secret-never-exposed') }
  const failure = await call({ appId: '123' }); assert.equal(failure.body.ok, false)
  assert.equal(JSON.stringify(failure.body).includes('upstream-secret'), false)
})
