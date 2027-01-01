import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import express from 'express'
import { Context } from '@deepseek-ai/cordis'
import { PluginRegistryService } from '../../../src/registry.js'
import { AccessControl, policyChecked } from '../../accounts/access-control.js'
import { apply } from '../index.js'

const permission = 'market.ui.market'
const deploy = 'market.post.market.deploy', undeploy = 'market.post.market.undeploy'

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'market-access-'))
  const ctx = new Context(), app = express().use(express.json())
  const user = { usergroup: 'subadmin', globalPermissions: [permission], serverPermissions: {} }
  const servers = [{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }]
  const guard = () => (req, res, next) => policyChecked(req) ? next() : res.sendStatus(403)
  const auth = {
    authenticateToken: async () => user, verifyAuth: guard, requireAdmin: guard,
    serverExists: id => servers.some(server => server.id === id),
    canAccessServer: (account, id) => account.usergroup !== 'subadmin' || !!account.serverPermissions[id]?.length,
  }
  const access = auth.access = new AccessControl(auth)
  ctx.provide('webServer', { app })
  ctx.provide('auth', auth)
  ctx.provide('servers', { list: async () => servers })
  const registry = new PluginRegistryService(ctx, { pluginsDir: dir, dataDir: dir })
  registry.sync = null // 这里验证通过门禁的调用，真实下发由 installed.test 覆盖。
  registry.entries = [{ name: 'demo', version: '1.0.0', enabled: false, dlls: [{ glob: './plugin/*.dll' }],
    servers: { a: 'pending', b: 'pending' }, sync: { a: { excluded: false }, b: { error: 'hidden' } } }]
  await mkdir(path.join(dir, 'demo'))
  const loaded = new Map(), calls = []
  registry.loader = {
    loaded, state: 'waiting',
    async enable(name) {
      const result = { state: this.state, error: this.state === 'failed' ? '依赖启动失败' : null }
      loaded.set(name, result)
      return result
    },
    async disable(name) { loaded.delete(name) },
  }
  registry.deploy = async (name, id) => { calls.push(['deploy', id]) }
  registry.undeploy = async (name, id) => { calls.push(['undeploy', id]) }
  let http
  t.after(async () => {
    if (http) { http.closeAllConnections(); await new Promise(resolve => http.close(resolve)) }
    await registry._persistTail
    await rm(dir, { recursive: true, force: true })
  })
  await apply(ctx, { dataDir: path.join(dir, 'market'), localDir: dir })
  ctx.market.fetchIndex = async () => ({ packages: [] })
  ctx.market.taskQueue.jobs = [{ id: '1', name: 'demo', state: 'done' }]
  http = app.listen(0, '127.0.0.1')
  await new Promise(resolve => http.once('listening', resolve))
  const request = async (route, body, header) => {
    const response = await fetch(`http://127.0.0.1:${http.address().port}/api/market/${route}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer fixture', 'Content-Type': 'application/json', ...(header && { 'x-server-id': header }) },
      body: body && JSON.stringify({ name: 'demo', ...body }),
    })
    return { status: response.status, data: await response.json() }
  }
  return { user, access, request, registry, calls }
}

test('市场全局页面与逐服操作分别授权，状态、任务、批量写入和撤销授权都按服生效', async t => {
  const { user, access, request, calls } = await fixture(t)
  assert.equal(access.catalog().modules.find(m => m.permission === permission).serverScoped, true)
  for (const id of [undefined, 'a', 'b']) {
    const view = access.context(user, id)
    assert.equal(view.features['market:market'], true)
    assert.equal(view.actions[deploy], false)
    assert.equal(view.actions[undeploy], false)
  }
  const visible = async ids => {
    const { status, data } = await request('installed', null, 'b')
    assert.equal(status, 200)
    assert.deepEqual(data.servers.map(s => s.id), ids)
    assert.deepEqual(Object.keys(data.items[0].servers), ids)
    assert.deepEqual(Object.keys(data.items[0].sync), ids)
    assert.deepEqual((await request('tasks')).data.jobs[0].restartServerIds, ids)
  }
  await visible([])
  assert.equal((await request('deploy', { serverIds: ['a'] })).status, 403)
  assert.equal((await request('undeploy', { serverId: 'a' })).status, 403)
  user.serverPermissions = { a: [permission] }
  access.validateGrants(user)
  user.serverPermissions.b = ['other.ui.module']
  assert.equal(access.context(user, 'b').features['market:market'], true)
  for (const action of [deploy, undeploy]) {
    assert.equal(access.context(user, 'a').actions[action], true)
    assert.equal(access.context(user, 'b').actions[action], false)
  }
  await visible(['a'])
  assert.equal((await request('deploy', { serverIds: ['a', 'b'] }, 'a')).status, 403)
  assert.equal((await request('undeploy', { serverId: 'b' }, 'a')).status, 403)
  assert.deepEqual(calls, [])
  assert.equal((await request('deploy', { serverIds: ['a'] }, 'a')).status, 200)
  assert.equal((await request('undeploy', { serverId: 'a' }, 'a')).status, 200)
  assert.deepEqual(calls, [['deploy', 'a'], ['undeploy', 'a']])
  user.globalPermissions = []
  assert.equal(access.context(user, 'a').features['market:market'], false)
  assert.equal((await request('installed')).status, 403)
  assert.equal((await request('enable', { enabled: true }, 'a')).status, 403)
  user.globalPermissions = [permission]
  user.serverPermissions = {}
  await visible([])
  assert.equal((await request('undeploy', { serverId: 'a' })).status, 403)
  user.usergroup = 'admin'
  await visible(['a', 'b'])
  access.authorizeServer = undefined
  assert.equal((await request('deploy', { serverIds: ['a'] })).status, 200)
  assert.equal((await request('undeploy', { serverId: 'missing' })).status, 403)
})

test('真实注册表启用等待返回 202，失败返回原因，重试就绪后才报告启用', async t => {
  const { registry, request } = await fixture(t)
  for (const state of ['waiting', 'initializing', 'failed', 'ready']) {
    registry.loader.state = state
    const { status, data } = await request('enable', { enabled: true })
    const ready = state === 'ready', failed = state === 'failed'
    assert.equal(status, ready ? 200 : failed ? 409 : 202)
    assert.equal(data.success, !failed)
    const item = (await request('installed')).data.items[0]
    for (const result of [data, item]) {
      assert.equal(result.requestedEnabled, true)
      assert.equal(result.ready, ready)
      assert.equal(result.enabled, ready)
      assert.equal(result.pending, !ready && !failed)
      assert.equal(result.backendState, state)
      assert.equal(result.error, failed ? '依赖启动失败' : null)
    }
    if (failed) continue // 下次直接重试
    const disabled = await request('enable', { enabled: false })
    assert.equal(disabled.status, 200)
    assert.equal(disabled.data.requestedEnabled, false)
    assert.equal(disabled.data.enabled, false)
    assert.equal(disabled.data.pending, false)
  }
})
