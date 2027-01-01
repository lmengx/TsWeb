import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setImmediate as turn } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import express from 'express'

import { apply as applyAccounts } from '../../accounts/index.js'
import { apply as applyServers, ConnectionService } from '../index.js'
import { EventStream, eventFrame } from '../event-stream.js'

const frame = n => eventFrame('server.status', { id: 's', n }, 'read')
function fixture() {
  const clients = new Set(), writes = []
  const res = Object.assign(new EventEmitter(), {
    writableLength: 0,
    write(data) { writes.push(data); return !this.writableNeedDrain },
    destroy() { this.destroyed = true; this.emit('close') },
    end() { this.writableEnded = true; this.emit('close') }
  })
  const auth = {
    calls: 0,
    async authenticateToken() { this.calls++; return { allowed: this.allowed !== false } },
    access: { action: id => id, authorize: (user, action, id) => user.allowed && action === 'read' && id === 's' }
  }
  const stream = new EventStream(res, auth, 'local', clients)
  return { stream, clients, res, auth, writes }
}

test('遇到背压暂停鉴权和写入，drain 后按序继续，出队时重新检查权限', async () => {
  const { stream, res, writes, auth } = fixture()
  res.writableNeedDrain = true
  for (const n of [1, 2, 3]) stream.send(frame(n))
  await turn()
  assert.equal(auth.calls, 1)
  assert.equal(res.listenerCount('drain'), 1)
  res.writableNeedDrain = false
  res.emit('drain')
  await turn()
  assert.deepEqual(writes, [1, 2, 3].map(n => frame(n).data))
  auth.allowed = false
  stream.send(frame(4))
  await turn()
  assert.equal(writes.length, 3)
  assert.equal(auth.calls, 4)
  assert.equal(stream.bytes, 0)
  stream.close()
})

test('慢连接积压超过字节预算时断开并释放队列，正常连接不受影响', async () => {
  const slow = fixture(), fast = fixture()
  slow.res.writableNeedDrain = true
  slow.stream.send(frame(1))
  await turn()
  const big = frame('中'.repeat(200000))
  for (let n = 0; n < 4; n++) slow.stream.send(big)
  fast.stream.send(frame(2))
  await turn()
  assert.equal(slow.res.destroyed, true)
  assert.equal(slow.clients.size, 0)
  assert.equal(slow.res.listenerCount('drain'), 0)
  assert.equal(slow.stream.queue.length, 0)
  assert.deepEqual(fast.writes, [frame(2).data])
  fast.stream.close()
})

test('鉴权很慢时只有一次在途请求，条数超限后不会补发', async () => {
  const { stream, auth, clients, writes } = fixture()
  let done, calls = 0
  auth.authenticateToken = () => { calls++; return new Promise(resolve => { done = resolve }) }
  for (let n = 0; n < 1000; n++) stream.send(frame(n))
  assert.equal(calls, 1)
  assert.equal(clients.size, 0)
  assert.equal(stream.bytes, 0)
  done({ allowed: true })
  await turn()
  assert.equal(writes.length, 0)
})

test('写端等待 drain 时卸载、浏览器关闭及鉴权过期都清理连接', async () => {
  for (const reason of ['unload', 'close', 'expired']) {
    const { stream, auth, clients, res } = fixture()
    res.writableNeedDrain = true
    if (reason === 'expired') auth.authenticateToken = async () => { throw new Error('expired') }
    stream.send(eventFrame('ping', {}))
    await turn()
    if (reason === 'unload') stream.close()
    if (reason === 'close') res.destroy()
    assert.equal(clients.size, 0)
    assert.equal(res.listenerCount('drain'), 0)
  }
})

test('Host 发送无结束符或单条过大的帧时中断读取，普通合包仍可分帧', async () => {
  for (const end of ['', '\n\n']) {
    const service = new ConnectionService(new Context())
    const controller = new AbortController()
    const inst = { id: 's', generation: 1, sseAbort: controller }
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(Buffer.from('event: log\ndata: {"ok":true}\n\nevent: log\ndata: {"ok":false}\n\n'))
        c.enqueue(Buffer.from('x'.repeat(4 * 1024 * 1024 + 4) + end))
        c.close()
      }
    })
    await service._readSseLoop(inst, 1, stream, null, controller)
    assert.deepEqual(service.getRecentLogs('s'), ['{"ok":true}', '{"ok":false}'])
    assert.equal(controller.signal.aborted, true)
    assert.equal(inst.sseAbort, null)
  }
})

test('超出单连接预算的一条广播不能踢掉所有正常订阅者', async () => {
  const { stream, writes } = fixture()
  stream.send(frame('x'.repeat(2 * 1024 * 1024)))
  stream.send(frame(1))
  await turn()
  assert.deepEqual(writes, [frame(1).data])
  stream.close()
})

async function httpFixture(t) {
  const dir = await mkdtemp(path.resolve('tmp/event-stream-test-'))
  const ctx = new Context(), app = express().use(express.json())
  Object.assign(ctx, { webServer: { app }, paths: { dataOf: name => path.join(dir, name) }, terminal: { register() {} } })
  await applyAccounts(ctx)
  const dispose = await applyServers(ctx)
  const http = app.listen(0, '127.0.0.1')
  await new Promise(resolve => http.once('listening', resolve))
  t.after(async () => {
    stop(); http.closeAllConnections()
    await new Promise(resolve => http.close(resolve))
    await ctx.dispose?.(); await rm(dir, { recursive: true, force: true })
  })

  let stopped = false
  function stop() {
    if (stopped) return
    stopped = true
    dispose()
  }
  ctx.servers.servers = [{ id: 's', name: 'local', enabled: false }]
  await ctx.auth.createAccount('owner', 'test-password', 'superadmin')
  const token = await ctx.auth.issueToken(await ctx.auth.getAccount('owner'))
  const open = () => fetch(`http://127.0.0.1:${http.address().port}/api/events?serverId=s&token=${token}`, { signal: AbortSignal.timeout(5000) })
  return { ctx, open, stop }
}

test('插件在 SSE 建连鉴权期间卸载，旧实例不能再接收客户端', { timeout: 8000 }, async t => {
  const { ctx, open, stop } = await httpFixture(t)
  let started, release
  const entered = new Promise(resolve => { started = resolve })
  const blocked = new Promise(resolve => { release = resolve })
  const authenticate = ctx.auth.authenticateToken.bind(ctx.auth)
  ctx.auth.authenticateToken = async token => {
    started()
    await blocked
    return authenticate(token)
  }
  const pending = open()
  await entered
  stop()
  release()
  const response = await pending
  assert.equal(response.status, 503)
  await response.text()
})

test('真实 HTTP 客户端能按序收到握手、状态、历史和实时消息，删除服务器后清空日志', async t => {
  const { ctx, open } = await httpFixture(t)
  ctx.connection.pushLog('s', 'older')
  const response = await open()
  assert.equal(response.status, 200)
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  async function next() {
    while (!buffer.includes('\n\n')) {
      const { value, done } = await reader.read()
      assert.equal(done, false)
      buffer += value
    }
    const end = buffer.indexOf('\n\n')
    const data = buffer.slice(0, end)
    buffer = buffer.slice(end + 2)
    return data
  }
  assert.match(await next(), /^event: connected/)
  assert.match(await next(), /^event: server.status/)
  assert.match(await next(), /^event: server.log.replay\n.*older/)
  ctx.connection.emit('server.log', { id: 's', log: 'new' })
  assert.match(await next(), /^event: server.log\n.*new/)
  await reader.cancel()
  await ctx.servers.remove('s')
  assert.deepEqual(ctx.connection.getRecentLogs('s'), [])
})
