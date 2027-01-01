import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { MarketTaskQueue, attachTaskQueue } from '../tasks.js'

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'market-tasks-'))
  const file = path.join(directory, 'tasks.json')
  const queue = new MarketTaskQueue(file)
  await queue.ready
  queue.paused = true
  const calls = [], entries = [{ name: 'market', version: '1.0.0', servers: {} }]
  const packages = ['a', 'b', 'c', 'market', 'web'].map(name => ({ name, version: '2.0.0', sha256: name, size: 4096, hasClient: name === 'a' }))
  const disposed = []
  const svc = {
    dataDir: directory,
    ctx: {
      auth: {
        authenticateActor: async () => ({ username: 'fixture', usergroup: 'superadmin' }),
        access: { action: () => ({}), authorize: () => true },
      },
      plugins: { entries, dirExists: async name => entries.some(entry => entry.name === name) }, on: (event, cb) => disposed.push(cb),
    },
    fetchIndex: async () => ({ packages }),
    findEntry: (index, name) => { const p = index.packages.find(p => p.name === name); if (!p) throw new Error('未找到插件'); return p },
    installedNames: async () => new Set(entries.map(entry => entry.name)),
    dependencyClosure: () => [],
    missingDepsError: (name, deps) => Object.assign(new Error('需要依赖'), { status: 409, code: 'missing-deps', deps }),
    install: async (name, opts) => { queue.assertAvailable(opts.taskId); calls.push(name); entries.push({ name, version: '2.0.0', servers: {} }); return { version: '2.0.0' } },
    update: async (name, opts) => { queue.assertAvailable(opts.taskId); calls.push(name); return { to: '2.0.0' } },
    applyHostUi: async opts => { queue.assertAvailable(opts.taskId); calls.push('host-ui'); return { version: '2.0.0', refreshRequired: true } },
    listOperations: () => queue.executingId ? [{ name: queue.jobs.find(job => job.id === queue.executingId).name, phase: 'download', done: 1024, total: 4096 }] : [],
  }
  queue.service = svc
  t.after(async () => { queue.paused = true; clearTimeout(queue.timer); await queue.writeChain; await fs.rm(directory, { recursive: true, force: true }) })
  return { queue, file, svc, entries, packages, calls, directory, disposed }
}

for (const action of ['update', 'host-ui']) test('Web ' + action + ' 入队统一走前端投放，不安装后端依赖', async t => {
  const { queue, svc, entries, calls, file } = await fixture(t)
  entries.push({ name: 'web', version: '1.0.0' })
  svc.dependencyClosure = () => { throw new Error('must not resolve backend dependencies') }
  await queue.enqueue({ name: 'web', action })
  assert.equal(queue.jobs[0].action, 'host-ui')
  assert.deepEqual(queue.jobs[0].dependencies, [])
  assert.equal(JSON.parse(await fs.readFile(file)).jobs[0].action, 'host-ui')
  queue.paused = false; await queue.pump(); clearTimeout(queue.timer)
  assert.equal(queue.jobs[0].state, 'done')
  assert.deepEqual(calls, ['host-ui'])
  assert.equal(queue.jobs[0].refreshRequired, true)
})

test('历史 Web 更新任务执行及失败重试仍走投放通道', async t => {
  const { queue, svc, entries, calls } = await fixture(t)
  entries.push({ name: 'web', version: '1.0.0' })
  await queue.enqueue({ name: 'web', action: 'update' })
  queue.jobs[0].action = 'update'
  const apply = svc.applyHostUi
  svc.applyHostUi = async () => { throw new Error('fixture failed delivery') }
  queue.paused = false; await queue.pump()
  assert.match(queue.jobs[0].error, /failed delivery/)
  svc.applyHostUi = apply
  await queue.control({ action: 'retry', id: queue.jobs[0].id })
  assert.equal(queue.jobs[0].action, 'host-ui')
  queue.jobs[0].action = 'update'
  queue.paused = false; await queue.pump(); clearTimeout(queue.timer)
  assert.equal(queue.jobs[0].state, 'done')
  assert.deepEqual(calls, ['host-ui'])
})

test('逐个加入、重复请求幂等，拖动顺序持久化且只接受全部待执行项', async t => {
  const { queue, file } = await fixture(t)
  for (const name of ['a', 'b', 'c']) await queue.enqueue({ name, action: 'install' })
  assert.equal((await queue.enqueue({ name: 'b', action: 'install' })).duplicate, true)
  assert.equal(queue.jobs.length, 3)
  const ids = queue.jobs.map(job => job.id).reverse()
  await queue.control({ action: 'reorder', ids, revision: queue.revision })
  assert.deepEqual(queue.jobs.map(job => job.name), ['c', 'b', 'a'])
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')).jobs.map(job => job.name), ['c', 'b', 'a'])
  await assert.rejects(queue.control({ action: 'reorder', ids: ids.slice(1), revision: queue.revision }), /状态已变化/)
  await assert.rejects(queue.control({ action: 'reorder', ids, revision: queue.revision - 1 }), /状态已变化/)
  assert.deepEqual(queue.jobs.map(job => job.name), ['c', 'b', 'a'])
})

test('执行严格串行、暂停不打断当前落位，当前任务不能取消或拖入待执行序列', async t => {
  const { queue, svc, calls } = await fixture(t)
  for (const name of ['a', 'b', 'c']) await queue.enqueue({ name, action: 'install' })
  let finish
  const original = svc.install
  svc.install = async (name, options) => { await new Promise(resolve => { finish = resolve }); return original(name, options) }
  queue.paused = false
  const first = queue.pump()
  while (!finish) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(queue.snapshot().jobs[0].progress.done, 1024)
  assert.throws(() => queue.assertAvailable(), /安装通道/)
  await queue.pump()
  await assert.rejects(queue.control({ action: 'cancel', id: queue.jobs[0].id }), /尚未开始/)
  await queue.control({ action: 'pause' })
  const waiting = queue.jobs.slice(1).map(job => job.id).reverse()
  await queue.control({ action: 'reorder', ids: waiting, revision: queue.revision })
  finish(); await first
  assert.deepEqual(calls, ['a'])
  assert.equal(queue.jobs[0].state, 'done')
  svc.install = original
  queue.paused = false; await queue.pump(); clearTimeout(queue.timer); queue.timer = null
  await queue.pump(); clearTimeout(queue.timer); queue.timer = null
  assert.deepEqual(calls, ['a', 'c', 'b'])
})

test('缺依赖在入队前拒绝且不下载，确认后由原安装服务保证依赖顺序', async t => {
  const { queue, svc, calls } = await fixture(t)
  svc.dependencyClosure = () => [{ name: 'dependency', version: '1.0.0' }]
  await assert.rejects(queue.enqueue({ name: 'a', action: 'install' }), { code: 'missing-deps' })
  assert.equal(queue.jobs.length, 0)
  assert.deepEqual(calls, [])
  await queue.enqueue({ name: 'a', action: 'install', installDeps: true })
  assert.deepEqual(queue.jobs[0].dependencies, ['dependency'])
  const original = svc.install
  svc.install = async (name, opts) => { assert.equal(opts.installDeps, true); return original(name, opts) }
  queue.paused = false; await queue.pump()
  assert.deepEqual(calls, ['a'])
})

test('下载或落位失败暂停后续任务，失败原因与重试状态保留', async t => {
  const { queue, svc, calls } = await fixture(t)
  await queue.enqueue({ name: 'a', action: 'install' }); await queue.enqueue({ name: 'b', action: 'install' })
  const install = svc.install
  svc.install = async () => { throw new Error('SHA256 校验不匹配') }
  queue.paused = false; await queue.pump()
  assert.equal(queue.jobs[0].state, 'failed'); assert.match(queue.jobs[0].error, /SHA256/)
  assert.equal(queue.paused, true); assert.equal(queue.jobs[1].state, 'waiting')
  svc.install = install
  await queue.control({ action: 'retry', id: queue.jobs[0].id })
  assert.equal(queue.jobs[0].state, 'waiting')
  queue.paused = false; await queue.pump(); clearTimeout(queue.timer)
  assert.deepEqual(calls, ['a'])
})

test('进程中断的任务不自动重跑；清理保留待刷新与真实待重启状态', async t => {
  const { queue, file, entries } = await fixture(t)
  await queue.enqueue({ name: 'a', action: 'install' })
  queue.jobs[0].state = 'active'; await queue.persist()
  const recovered = new MarketTaskQueue(file); await recovered.ready
  assert.equal(recovered.paused, true); assert.equal(recovered.jobs[0].state, 'failed')
  assert.match(recovered.jobs[0].error, /核对安装状态/)
  queue.jobs[0].state = 'done'; queue.jobs[0].refreshRequired = true
  entries.push({ name: 'a', servers: { s1: 'pending', s2: 'loaded' } })
  await queue.control({ action: 'clear' }); assert.equal(queue.jobs.length, 1)
  await queue.control({ action: 'acknowledge-refresh', ids: [queue.jobs[0].id] })
  await queue.control({ action: 'clear' }); assert.equal(queue.jobs.length, 1)
  const before = Date.now()
  const snapshot = queue.snapshot()
  assert.ok(snapshot.serverNow >= before && snapshot.serverNow <= Date.now())
  assert.equal(snapshot.jobs[0].refreshRequired, false)
  assert.deepEqual(snapshot.jobs[0].restartServerIds, ['s1'])
  entries.at(-1).servers.s1 = 'loaded'
  await queue.control({ action: 'clear' }); assert.equal(queue.jobs.length, 0)
})

test('市场自更新换 fiber 后保留同一任务控制器与后续队列', async t => {
  const { svc, calls, disposed } = await fixture(t)
  const queue = await attachTaskQueue(svc)
  queue.paused = true
  await queue.enqueue({ name: 'market', action: 'update' }); await queue.enqueue({ name: 'b', action: 'install' })
  svc.prepareSelfUpdate = async () => ({})
  const next = { ...svc, ctx: { ...svc.ctx, on() {} } }
  next.install = async (name, opts) => { queue.assertAvailable(opts.taskId); calls.push(name); return { version: '2.0.0' } }
  svc.applySelfUpdate = async () => { disposed.at(-1)(); assert.equal(queue.service, null); assert.equal(await attachTaskQueue(next), queue); return { to: '2.0.0' } }
  queue.paused = false; await queue.pump(); clearTimeout(queue.timer); queue.timer = null
  assert.equal(queue.jobs[0].state, 'done'); assert.equal(queue.snapshot().jobs[0].refreshRequired, true)
  await queue.pump(); clearTimeout(queue.timer)
  assert.deepEqual(calls, ['b']); assert.equal(queue.jobs[1].state, 'done')
})

test('等待中包发生变化会停止，不会静默安装未经确认的新版本', async t => {
  const { queue, packages, calls } = await fixture(t)
  await queue.enqueue({ name: 'a', action: 'install' })
  packages[0].sha256 = 'changed'
  queue.paused = false; await queue.pump()
  assert.match(queue.jobs[0].error, /市场版本已变化/); assert.deepEqual(calls, [])
})

test('排队任务按执行时的账户权限复核；撤权和失去会话的历史任务均不安装', async t => {
  const { queue, svc, calls } = await fixture(t)
  const actor = { username: 'operator', sessionVersion: 'session', identityVersion: null, password: 'never-store', token: 'never-store' }
  let allowed = true
  svc.ctx.auth = {
    authenticateActor: async value => {
      if (value?.sessionVersion !== 'session') throw new Error('会话已失效')
      return { username: value.username, usergroup: 'admin' }
    },
    access: { action: () => ({}), authorize: () => allowed },
  }
  const enqueued = await queue.enqueue({ name: 'a', action: 'install', actor: { username: 'spoofed' } }, actor)
  assert.deepEqual(queue.jobs[0].actor, { username: 'operator', sessionVersion: 'session', identityVersion: null })
  assert.deepEqual(enqueued.task.actor, { username: 'operator' })
  assert.equal(JSON.stringify(queue.snapshot()).includes('sessionVersion'), false)
  allowed = false
  queue.paused = false; await queue.pump()
  assert.equal(queue.jobs[0].state, 'failed')
  assert.match(queue.jobs[0].error, /撤销/)
  assert.deepEqual(calls, [])
  allowed = true
  await queue.control({ action: 'retry', id: queue.jobs[0].id }, actor)
  queue.paused = false; await queue.pump()
  assert.equal(queue.jobs[0].state, 'done')
  assert.deepEqual(calls, ['a'])
  await queue.enqueue({ name: 'b', action: 'install' })
  queue.paused = false; await queue.pump()
  assert.match(queue.jobs[1].error, /会话/)
  assert.deepEqual(calls, ['a'])
})

test('旧核心只保留实时校验过的本地 superadmin 升级通道，缺少身份、降权和 QQ 身份均拒绝', async t => {
  const { queue, svc, calls } = await fixture(t)
  const actor = { username: 'owner', sessionVersion: 'session' }
  let account = { username: 'owner', role: 'superadmin', sessionVersion: 'session' }
  svc.ctx.auth = {
    getAccount: async username => username === account?.username ? account : null,
    access: { action: () => ({}), authorize: user => user.usergroup === 'superadmin' },
  }
  await queue.enqueue({ name: 'a', action: 'install' }, actor)
  queue.paused = false; await queue.pump()
  assert.equal(queue.jobs[0].state, 'done')
  assert.deepEqual(calls, ['a'])
  clearTimeout(queue.timer); queue.timer = null
  await queue.enqueue({ name: 'b', action: 'install' }, actor)
  clearTimeout(queue.timer); queue.timer = null
  const job = queue.jobs[1]
  for (const next of [
    { ...account, role: 'admin' }, { ...account, sessionVersion: 'changed' },
    { ...account, linkedTo: 'Player' }, null,
  ]) {
    account = next
    await assert.rejects(queue.execute(job, svc), /升级账户核心/)
  }
  account = { username: 'owner', role: 'superadmin', sessionVersion: 'session' }
  await assert.rejects(queue.execute({ ...job, actor: undefined }, svc), /升级账户核心/)
  assert.deepEqual(calls, ['a'])
})

test('账户服务缺失时队列拒绝执行', async t => {
  const { queue, svc, calls } = await fixture(t)
  await queue.enqueue({ name: 'a', action: 'install' })
  delete svc.ctx.auth
  queue.paused = false; await queue.pump()
  assert.equal(queue.jobs[0].state, 'failed')
  assert.match(queue.jobs[0].error, /账户服务不可用/)
  assert.deepEqual(calls, [])
})
