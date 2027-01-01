import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import * as tar from 'tar'
import { Context } from '@deepseek-ai/cordis'
import { MarketService } from '../index.js'
import { attachTaskQueue, MarketTaskQueue } from '../tasks.js'
import { validateMarketUrl } from '../prepared.js'

const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
async function fixture(t, { dependency = false } = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'market-scheduled-'))
  const packages = [], calls = [], entries = [{ name: 'example', version: '1.0.0', packageHash: 'before', enabled: true }]
  for (const name of dependency ? ['dependency', 'example'] : ['example']) {
    const folder = path.join(directory, 'source', name)
    await fs.mkdir(folder, { recursive: true })
    const requires = name === 'example' && dependency ? ['dependency'] : []
    const pkg = { name, version: '2.0.0', type: 'module', tsweb: { accessApi: 1, requires } }
    await fs.writeFile(path.join(folder, 'package.json'), JSON.stringify(pkg))
    await fs.writeFile(path.join(folder, 'index.js'), 'export function apply() {}')
    const file = path.join(directory, name + '.tgz')
    await tar.c({ gzip: true, file, cwd: path.join(directory, 'source') }, [name])
    const bytes = await fs.readFile(file)
    packages.push({ name, version: '2.0.0', sha256: hash(bytes), size: bytes.length, url: name + '.tgz', accessApi: 1, requires })
  }
  const ctx = new Context()
  let allowed = true
  ctx.provide('plugins', {
    entries,
    dirExists: async name => entries.some(entry => entry.name === name),
    installFromTgz: async bytes => { calls.push(['dependency', hash(bytes)]); entries.push({ name: 'dependency', version: '2.0.0', enabled: true }); return entries.at(-1) },
    updateFromTgz: async (name, bytes) => { calls.push([name, hash(bytes)]); const current = entries.find(entry => entry.name === name); current.version = '2.0.0'; current.packageHash = hash(bytes); return { name, to: '2.0.0' } },
  })
  ctx.provide('auth', { authenticateActor: async () => ({ username: 'owner' }), access: { action: () => ({}), authorize: () => allowed } })
  const svc = new MarketService(ctx, { dataDir: path.join(directory, 'data'), localDir: directory, experimentalEnabled: true, scheduledUpdatesEnabled: true })
  svc.fetchIndex = async () => ({ packages })
  const queue = new MarketTaskQueue(path.join(svc.dataDir, 'tasks.json'))
  await queue.ready
  queue.service = svc; svc.taskQueue = queue
  t.after(async () => {
    queue.service = null; queue.paused = true; clearTimeout(queue.timer); clearTimeout(queue.wakeTimer)
    await Promise.allSettled([...queue.preparations.values()]); await queue.writeChain
    await fs.rm(directory, { recursive: true, force: true })
  })
  const enqueue = async extra => {
    await queue.enqueue({ name: 'example', action: 'update', installDeps: dependency, scheduledAt: Date.now() + 3600000, timezone: 'Asia/Shanghai', ...extra }, { username: 'owner', sessionVersion: 'fixture' })
    await Promise.all([...queue.preparations.values()])
    return queue.jobs.at(-1)
  }
  return { svc, queue, packages, entries, calls, enqueue, directory, revoke: () => { allowed = false } }
}

test('热更新原位升级旧队列，保留运行锁和持久化链；旧 fiber 销毁不清除新计时器', async t => {
  const f = await fixture(t)
  const queue = f.queue, writeChain = queue.writeChain, changeChain = queue.changeChain
  queue.running = true; queue.executingId = 'in-flight'
  delete queue.preparations; delete queue.wakeTimer
  Object.setPrototypeOf(queue, { schedule() {} })
  const queues = globalThis[Symbol.for('tsweb.market.task-queues.v1')] ||= new Map()
  const directory = path.resolve(f.svc.dataDir)
  queues.set(directory, queue)
  t.after(() => queues.delete(directory))
  const disposed = [], adapter = () => ({ dataDir: directory, ctx: { on: (_event, cb) => disposed.push(cb) } })
  const first = adapter(), second = adapter()
  assert.equal(await attachTaskQueue(first), queue)
  assert.equal(Object.getPrototypeOf(queue), MarketTaskQueue.prototype)
  assert.equal(queue.running, true); assert.equal(queue.executingId, 'in-flight')
  assert.equal(queue.writeChain, writeChain); assert.equal(queue.changeChain, changeChain)
  assert.ok(queue.preparations instanceof Map)
  assert.equal(await attachTaskQueue(second), queue)
  const wake = queue.wakeTimer = setTimeout(() => {}, 60000)
  disposed[0]()
  assert.equal(queue.service, second); assert.equal(queue.wakeTimer, wake)
  disposed[1]()
  assert.equal(queue.service, null); assert.equal(queue.wakeTimer, null)
})

test('预约立即完整预下载目标和依赖，未到时间不安装，到点断网也使用固定缓存', async t => {
  const f = await fixture(t, { dependency: true })
  const job = await f.enqueue()
  assert.equal(job.state, 'scheduled')
  assert.equal((await fs.readdir(job.prepared.directory)).length, 2)
  assert.deepEqual(f.calls, [])
  await f.queue.pump()
  assert.deepEqual(f.calls, [])
  assert.equal(f.queue.snapshot().jobs[0].prepared, undefined)
  f.svc.fetchIndex = async () => { throw new Error('离线，不应请求索引') }
  job.scheduledAt = Date.now() - 1
  await f.queue.pump()
  assert.equal(job.state, 'done', job.error)
  assert.deepEqual(f.calls.map(call => call[0]), ['dependency', 'example'])
  assert.equal(f.calls[1][1], f.packages.find(p => p.name === 'example').sha256)
})

test('预约默认关闭，过去时间、无效时区、预约安装新插件均拒绝', async t => {
  const f = await fixture(t)
  f.svc.config.experimentalEnabled = false
  await assert.rejects(f.enqueue(), /开启预约/)
  f.svc.config.experimentalEnabled = true
  await assert.rejects(f.enqueue({ scheduledAt: Date.now() - 1 }), /一分钟/)
  await assert.rejects(f.enqueue({ timezone: 'invalid/zone' }), /时区/)
  await assert.rejects(f.enqueue({ action: 'install' }), /已安装插件/)
  assert.deepEqual(f.calls, [])
})

test('损坏的缓存会在任何依赖落位前失败，失败后暂停现有队列', async t => {
  const f = await fixture(t, { dependency: true })
  const job = await f.enqueue()
  await fs.writeFile(path.join(job.prepared.directory, job.sha256 + '.tgz'), 'tampered')
  job.scheduledAt = Date.now() - 1
  await f.queue.pump()
  assert.equal(job.state, 'failed')
  assert.match(job.error, /校验失败/)
  assert.equal(f.queue.paused, true)
  assert.deepEqual(f.calls, [])
})

test('预约重启后恢复；停机错过时间不会在开机后突然安装', async t => {
  const f = await fixture(t)
  const job = await f.enqueue()
  const restored = new MarketTaskQueue(f.queue.file); await restored.ready
  assert.equal(restored.jobs[0].state, 'scheduled')
  assert.equal(restored.jobs[0].prepared.index.packages[0].version, '2.0.0')
  job.scheduledAt = Date.now() - 1; await f.queue.persist()
  const missed = new MarketTaskQueue(f.queue.file); await missed.ready
  assert.equal(missed.jobs[0].state, 'failed')
  assert.match(missed.jobs[0].error, /错过预约/)
  assert.deepEqual(f.calls, [])
})

test('取消预约、关闭实验模式会保留旧插件并禁止预约任务立即重试', async t => {
  const f = await fixture(t)
  const job = await f.enqueue()
  await f.queue.control({ action: 'cancel', id: job.id })
  assert.equal(job.state, 'cancelled')
  await assert.rejects(fs.access(job.prepared.directory), { code: 'ENOENT' })
  await assert.rejects(f.queue.control({ action: 'retry', id: job.id }), /重新选择时间/)
  const next = await f.enqueue()
  await f.svc.updateSettings({ experimentalEnabled: false })
  assert.equal(next.state, 'cancelled')
  assert.equal(f.svc.settings().scheduledUpdatesEnabled, false)
  assert.deepEqual(f.calls, [])
})

test('执行前核对当前安装版本与实时权限，防止覆盖手动更新或撤权后继续安装', async t => {
  const f = await fixture(t)
  const job = await f.enqueue()
  f.entries[0].version = '3.0.0'; job.scheduledAt = Date.now() - 1
  await f.queue.pump()
  assert.equal(job.state, 'failed'); assert.match(job.error, /其它操作变更/)
  assert.deepEqual(f.calls, [])
  f.queue.paused = false; f.entries[0].version = '1.0.0'
  const next = await f.enqueue()
  f.revoke(); next.scheduledAt = Date.now() - 1
  await f.queue.pump()
  assert.match(next.error, /权限已撤销/)
  assert.deepEqual(f.calls, [])
})

test('暂停或正在安装时到点的预约标记未执行；等待预约不占普通安装通道', async t => {
  const f = await fixture(t)
  const job = await f.enqueue()
  assert.doesNotThrow(() => f.queue.assertAvailable())
  f.queue.paused = true; job.scheduledAt = Date.now() - 1
  await f.queue.activateReservations()
  assert.equal(job.state, 'failed'); assert.match(job.error, /安装通道/)
  assert.deepEqual(f.calls, [])
})

test('市场 URL 规范化、协议和凭据验证；配置持久化且不吞掉写入失败', async t => {
  const f = await fixture(t)
  assert.equal(validateMarketUrl('https://example.com/root/market.json'), 'https://example.com/root')
  assert.equal(validateMarketUrl(''), '')
  for (const url of ['file:///tmp/a', 'javascript:alert(1)', 'https://user:password@example.com', 'https://example.com?token=a']) assert.throws(() => validateMarketUrl(url))
  await f.svc.updateSettings({ marketUrl: 'https://example.com/plugins/' })
  assert.equal(f.svc.config.localDir, '')
  assert.equal(JSON.parse(await fs.readFile(f.svc.configPath)).mirrorOverride, 'https://example.com/plugins')
  f.svc.saveConfig = async () => { throw new Error('磁盘只读') }
  await assert.rejects(f.svc.updateSettings({ marketUrl: 'https://other.example.com' }), /磁盘只读/)
  assert.equal(f.svc.config.mirrorOverride, 'https://example.com/plugins')
})
