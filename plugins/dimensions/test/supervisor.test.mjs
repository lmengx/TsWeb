import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { once } from 'node:events'
import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { ProxySupervisor } from '../supervisor.js'

async function wait(predicate) { for (let i = 0; i < 300; i++) { if (await predicate()) return; await delay(10) }; assert.fail('process condition timed out') }
async function port() { const s = net.createServer(); s.listen(0, '127.0.0.1'); await once(s, 'listening'); const p = s.address().port; await new Promise(resolve => s.close(resolve)); return p }
const config = listenPort => ({ enabled: true, revision: 4, listenHost: '127.0.0.1', listenPort, connectionLimit: 5, connectionRate: 12, connectTimeoutMs: 3000, fallbackId: 'hall', targets: [{ id: 'hall', command: 'hall', name: '大厅', host: '127.0.0.1', port: 1, enabled: true, entry: true, bridgeKey: 'b'.repeat(64) }] })
test('real IPC child, crash recovery, stop/re-enable and bounded disposal', { timeout: 20000 }, async t => {
  const supervisor = new ProxySupervisor({ restartBase: 40, requestTimeout: 3000 }); t.after(() => supervisor.close())
  const c = config(await port()); await supervisor.apply(c)
  assert.equal(supervisor.status.phase, 'running'); assert.equal(supervisor.status.appliedRevision, 4)
  assert.deepEqual(await supervisor.rpc('sessions', null), [])
  await assert.rejects(supervisor.rpc('switch', { sessionId: 'missing', targetId: 'hall' }), /结束/)
  const old = supervisor.child; old.kill(); await wait(() => supervisor.child && supervisor.child !== old && supervisor.status.phase === 'running')
  assert.notEqual(supervisor.status.pid, old.pid)
  await supervisor.apply({ ...c, enabled: false }); assert.equal(supervisor.child, null)
  await supervisor.apply({ ...c, revision: 5 }); assert.equal(supervisor.status.appliedRevision, 5)
  await supervisor.close(); assert.equal(supervisor.child, null); assert.equal(supervisor.pending.size, 0)
  await assert.rejects(supervisor.apply(c), { status: 503 })
})
test('occupied port is reported and owned child is stopped cleanly', { timeout: 10000 }, async t => {
  const server = net.createServer(); server.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => new Promise(resolve => server.close(resolve)))
  const supervisor = new ProxySupervisor({ restartBase: 10000, requestTimeout: 2000 }); t.after(() => supervisor.close())
  await assert.rejects(supervisor.apply(config(server.address().port)), /EADDRINUSE/)
  assert.equal(supervisor.status.phase, 'error'); await supervisor.apply({ enabled: false }); assert.equal(supervisor.child, null)
})
test('parent IPC loss stops listener without leaving an orphan', { timeout: 10000 }, async t => {
  const p = await port(), child = fork(fileURLToPath(new URL('../runtime/child.mjs', import.meta.url)), [], { execArgv: [], windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
  t.after(() => { if (child.exitCode === null) child.kill() })
  const response = new Promise(resolve => { const handler = message => { if (message.kind === 'response' && message.id === 'a') { child.off('message', handler); resolve(message) } }; child.on('message', handler) })
  child.send({ kind: 'request', id: 'a', method: 'configure', data: config(p) }); assert.equal((await response).ok, true)
  const exited = once(child, 'exit'); child.disconnect(); await exited
  const probe = net.createServer(); probe.listen(p, '127.0.0.1'); await once(probe, 'listening'); await new Promise(resolve => probe.close(resolve))
})

test('process publishes telemetry and bounded console logs across stop and start', async t => {
  const supervisor = new ProxySupervisor({ requestTimeout: 3000, heartbeatMs: 100 }); t.after(() => supervisor.close())
  await supervisor.apply(config(0))
  assert.ok(supervisor.status.rssBytes > 0); assert.ok(supervisor.status.heartbeatAt > 0)
  assert.equal(supervisor.status.listenHost, '127.0.0.1')
  assert.ok(supervisor.logs.read().logs.some(row => row.message.includes('入口已监听')))
  const cursor = supervisor.logs.read().cursor
  await supervisor.apply({ enabled: false })
  assert.ok(supervisor.logs.read(cursor).logs.some(row => row.message.includes('停止')))
  await supervisor.apply(config(0))
  assert.ok(supervisor.logs.read(cursor).logs.some(row => row.message.includes('已启动')))
  assert.ok(!JSON.stringify(supervisor.logs.read()).includes('b'.repeat(64)))
})
test('a live child that stops answering heartbeat is replaced', { timeout: 10000 }, async t => {
  const supervisor = new ProxySupervisor({ childFile: fileURLToPath(new URL('./fixtures/unresponsive-child.mjs', import.meta.url)), requestTimeout: 500, heartbeatMs: 20, restartBase: 20 })
  t.after(() => supervisor.close()); await supervisor.apply(config(0))
  const first = supervisor.child
  await wait(() => supervisor.child && supervisor.child !== first && supervisor.status.phase === 'running')
  assert.notEqual(supervisor.status.pid, first.pid)
})
