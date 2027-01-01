import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { centerAddress, mountCenterTransport } from '../panel/callback.js'
import { offlineTargets } from '../panel/index.js'
import { deploymentNodes, addWorld } from '../panel/deployment.js'
import { binding, bridgeSettings, syncRegistry } from '../panel/registered.js'

const read = async (file) => JSON.parse(await fs.readFile(file, 'utf8'))
const write = (file, obj) => fs.writeFile(file, JSON.stringify(obj))
async function lab(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dimensions-callback-'))
  t.after(() => fs.rm(root, { force: true, recursive: true }))
  return root
}
async function serve(t, app) {
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => server.close(resolve)))
  return server.address().port
}

test('旧中心地址允许 HTTPS 和反代前缀，拒绝歧义或携带凭据的地址', () => {
  assert.equal(centerAddress(), '')
  assert.equal(centerAddress('https://Example.org:443/path/base///'), 'https://example.org/path/base')
  assert.equal(centerAddress('http://[::1]:1234/'), 'http://[::1]:1234')
  for (const base of [
    'ftp://host',
    'https://user@host',
    'not-a-url',
    'https://host/a?x',
    'http://host/#x',
    null,
    12,
  ])
    assert.throws(() => centerAddress(base), { status: 400 })
})

test('面板按原子服路径转发到回环，保留原请求和响应，并在插件卸载时撤下', async (t) => {
  const key = randomBytes(32).toString('hex')
  const kernel = express()
  kernel.use(express.json())
  const seen = []
  kernel.post('/tsweb/dimensions/:targetId', (req, res) => {
    seen.push({
      id: req.params.targetId,
      body: req.body,
      credential: req.headers.authorization === 'Bearer ' + key,
    })
    if (req.body.action === 'chat') return res.status(409).json({ error: '会话已结束' })
    res.json({ count: 3 })
  })
  const panel = express(),
    proxy = express()
  panel.use(express.json())
  const unmount = mountCenterTransport(panel, await serve(t, kernel))
  proxy.use('/bridge/panel', panel)
  const base = 'http://127.0.0.1:' + (await serve(t, proxy)) + '/bridge/panel'
  const post = (targetId, action) =>
    fetch(base + '/tsweb/dimensions/' + targetId, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body: JSON.stringify({ action }),
    })
  const result = await post('kh', 'snapshot')
  assert.equal(result.status, 200)
  assert.equal(result.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await result.json(), { count: 3 })
  const conflict = await post('build-1', 'chat')
  assert.equal(conflict.status, 409)
  assert.deepEqual(await conflict.json(), { error: '会话已结束' })
  assert.deepEqual(seen, [
    { id: 'kh', body: { action: 'snapshot' }, credential: true },
    { id: 'build-1', body: { action: 'chat' }, credential: true },
  ])
  unmount()
  assert.equal((await post('kh', 'snapshot')).status, 404)
})

test('安装与向导支持登记跨机自定义中心，保留原直连回调；显式关闭中心不要求跨机回调', async (t) => {
  const root = await lab(t)
  const cli = fileURLToPath(new URL('../init-local.mjs', import.meta.url))
  const item = {
    id: 'b',
    name: '建筑',
    game: 7777,
    port: 7777,
    rest: 7888,
    host: '10.0.2.3',
    serverId: 'srv-b',
    managed: true,
    sscMode: 'local',
  }
  for (const [i, config] of [
    { centerBaseUrl: 'https://panel.example.org/site///' },
    { centerBaseUrl: 'http://panel.example.org:4321', callbackHost: '10.0.1.2' },
    { identity: { enabled: false } },
  ].entries()) {
    const plan = path.join(root, 'plan.json'),
      dest = path.join(root, 'draft-' + i)
    const settings = { listenPort: 7777, controlPort: 8000, fallbackId: 'b', worlds: [item], ...config }
    await write(plan, settings)
    execFileSync(process.execPath, [cli, plan, dest], { windowsHide: true, stdio: 'pipe' })
    const service = await read(path.join(dest, 'service.json'))
    const installed = await read(path.join(dest, 'server-b/bridge.json'))
    const center = centerAddress(config.centerBaseUrl)
    assert.equal(service.config.centerBaseUrl, center)
    assert.equal(installed.Policy.HookBase, center || 'http://127.0.0.1')
    assert.equal(installed.Policy.Managed, config.identity?.enabled ?? true)
    const { target, backend } = binding({ host: item.host, port: item.rest }, item, service)
    assert.equal(backend.hook, config.callbackHost ? 'http://10.0.1.2:8000' : '')
    assert.equal(backend.hook, service.backends[item.serverId].hook)
    const settingsFromWizard = bridgeSettings(
      target,
      backend,
      'guest',
      center,
      service.config.identity.enabled,
    )
    assert.deepEqual(settingsFromWizard.Policy, installed.Policy)
  }
})

test('扩容、离线管理及登记同步使用当前绑定；已撤销的目录不参与下发', async (t) => {
  const root = await lab(t)
  const item = (id, managed = false) => ({
    target: { id, serverId: 'server-' + id, bridgeKey: 'private', enabled: true },
    backend: { managed, endpoint: 'http://10.0.1.2:8888' },
  })
  const a = item('a'),
    b = item('b'),
    c = item('c', true),
    old = item('old', true)
  const service = {
    config: { targets: [a.target, b.target], identity: { enabled: true } },
    backends: { 'server-a': a.backend, 'server-b': b.backend },
  }
  const servers = ['A', 'B']
  const pointer = { bindings: [c, b], additions: [old], retired: [{ ...a, pending: true }] }
  const result = offlineTargets(service.config.targets, pointer)
  assert.deepEqual(
    result.map((row) => row.id),
    ['c', 'b'],
  )
  assert.equal(Object.hasOwn(result[1], 'bridgeKey'), false)
  assert.deepEqual(deploymentNodes(service, pointer, servers), { local: ['B'], remote: [c] })
  assert.deepEqual(deploymentNodes(service, { additions: [old] }, servers), {
    local: ['A', 'B'],
    remote: [old],
  })
  await write(path.join(root, 'active.json'), pointer)
  await write(path.join(root, 'service.json'), service)
  await write(path.join(root, 'gateway.json'), { home: root })
  await write(path.join(root, 'plan.json'), { worlds: [] })
  for (const id of ['a', 'b', 'c']) {
    const file = path.join(root, 'node.json')
    await write(file, { id, stopped: true, directory: 'demo' })
    await assert.rejects(addWorld(file, root, root), /面板向导/)
  }
  const issues = await syncRegistry({ servers: { getRaw: () => undefined } }, (method, body) =>
    method === 'registeredNodes' ? [{ id: 'old', serverId: 'server-old', retired: true }] : body.issues,
  )
  assert.equal(issues[0].reason, 'missing')
})
