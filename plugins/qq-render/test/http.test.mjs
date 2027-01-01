import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import express from 'express'
import { Context } from '@deepseek-ai/cordis'
import { businessAuth } from '../../accounts/test/business-auth.mjs'
import { registerRendering } from '../../qq-serve/rendering.js'
import access from '../../qq-serve/access.js'
import * as rendererPlugin from '../index.js'
test('optional renderer install, configuration and PNG previews use protected API and persist theme selection', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'qq-render-')),
    ctx = new Context(),
    app = express()
  app.use(express.json())
  let installed = false,
    fork,
    installs = 0
  ctx.provide('paths', { dataOf: (name) => path.join(dir, name) })
  ctx.provide('servers', {
    list: async () => [
      { id: 'a', name: '测试服', host: 'hidden', token: 'hidden' },
    ],
    getRaw: () => ({ id: 'a' }),
  })
  ctx.provide('tshock', {
    fetchFor: async () => ({ ok: true, data: { players: [] } }),
  })
  ctx.plugins = {
    loader: { loaded: new Map() },
    get: () => (installed ? { enabled: true } : null),
    installFromDir: () => { throw new Error('production installs must download from the market') },
  }
  ctx.provide('market', {
    install: async (name, options) => {
      assert.equal(name, 'qq-render')
      assert.equal(options.enable, true)
      installs++
      installed = true
      fork = ctx.plugin(rendererPlugin)
      ctx.plugins.loader.loaded.set(name, { handle: fork })
    },
  })
  const auth = businessAuth()
  auth.authenticateToken = async (token) => {
    if (token !== 'local-test')
      throw Object.assign(new Error('请登录'), { status: 401 })
    return { username: 'admin', usergroup: 'superadmin' }
  }
  registerRendering(auth.access.policyApp(app, access, ctx), ctx)
  const server = app.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  t.after(async () => {
    await fork?.dispose()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  })
  const endpoint =
    'http://127.0.0.1:' + server.address().port + '/api/qq-serve/rendering'
  const request = (method = 'GET', body, token = 'local-test') =>
    fetch(endpoint + (body?.kind ? '/preview' : ''), {
      method,
      headers: {
        authorization: 'Bearer ' + token,
        'content-type': 'application/json',
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
  assert.equal((await request('GET', undefined, '')).status, 401)
  assert.equal((await request()).status, 200)
  assert.equal((await (await request()).json()).installed, false)
  assert.equal(
    (await request('POST', { kind: 'servers', theme: 'pixel' })).status,
    409,
  )
  let response = await request('POST', { action: 'install' })
  assert.equal(response.status, 200)
  let state = await response.json()
  assert.equal(state.config.theme, 'pixel')
  assert.equal(state.config.enabled, true)
  assert.deepEqual(state.supportedKinds, ['home', 'account', 'servers', 'players'])
  assert.deepEqual(state.servers, [{ id: 'a', name: '测试服' }])
  await request('POST', { action: 'install' })
  assert.equal(installs, 1)
  response = await request('POST', {
    action: 'save',
    revision: state.config.revision,
    config: { theme: 'space', addresses: { a: 'play.example.com:7777' } },
  })
  assert.equal(response.status, 200)
  state = await response.json()
  assert.equal(state.config.theme, 'space')
  const saved = JSON.parse(
    await readFile(path.join(dir, 'qq-render/config.json'), 'utf8'),
  )
  assert.equal(saved.config.theme, 'space')
  assert.equal(
    (
      await request('POST', {
        action: 'save',
        revision: 'stale',
        config: { theme: 'cream' },
      })
    ).status,
    409,
  )
  assert.equal(
    (
      await request('POST', {
        kind: 'players',
        theme: 'pixel',
        scenario: 'normal',
      })
    ).status,
    200,
  )
  const preview = await (
    await request('POST', {
      kind: 'players',
      theme: 'cream',
      scenario: 'partial',
    })
  ).json()
  assert.equal(preview.sample, true)
  assert.match(preview.images[0], /^data:image\/png;base64,iVBOR/)
  assert.equal(
    (await request('POST', { kind: 'players', theme: 'forest' })).status,
    400,
  )
  assert.equal(
    (await request('POST', { kind: 'players', theme: 'pixel', live: 'false' }))
      .status,
    400,
  )
  const live = await (
    await request('POST', { kind: 'players', theme: 'pixel', live: true })
  ).json()
  assert.equal(live.sample, false)
  assert.equal(live.pages, 1)
  assert.equal(
    ctx.qqRenderer.config.theme,
    'space',
    'preview must not save draft themes',
  )
  const home = await (await request('POST', { kind: 'home', theme: 'pixel' })).json()
  assert.equal(home.pages, 1)
  const account = await (await request('POST', { kind: 'account', theme: 'cream', live: true })).json()
  assert.equal(account.sample, true, 'web admins must not preview another QQ user account as real data')
  assert.equal(account.pages, 1)
  await fork.dispose()
  fork = ctx.plugin(rendererPlugin)
  await fork.await()
  assert.equal(ctx.qqRenderer.config.theme, 'space')
})

test('renderer download fails clearly when the market is unavailable instead of probing a missing local directory', async () => {
  const routes = new Map()
  const ctx = { get: () => null, plugins: { get: () => null, installFromDir: () => assert.fail('must not install from a missing local directory') } }
  registerRendering({ get() {}, post: (path, handler) => routes.set(path, handler) }, ctx)
  let status = 200, response
  const res = { status(code) { status = code; return this }, json(value) { response = value } }
  await routes.get('/api/qq-serve/rendering')({ body: { action: 'install' } }, res)
  assert.equal(status, 503)
  assert.match(response.error, /插件市场尚未就绪/)
  assert.doesNotMatch(response.error, /package.json/)
})
