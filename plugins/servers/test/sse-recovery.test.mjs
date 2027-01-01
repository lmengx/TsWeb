import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { ConnectionService, TshockService } from '../index.js'
import { PushChannelService } from '../../../src/push.js'

async function until(predicate) {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return
    await sleep(5)
  }
  assert.fail('timed out waiting for connection state')
}

async function fixture(t, initialStatus = 200) {
  const state = { sse: false, status: initialStatus, probes: 0, restRequests: 0,
    hold: false, held: null, headersOnly: false, handshake: { protocol: 2, sessionId: 'recovered-session' },
    restStatus: 200, stream: null, crlf: false }
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname
    if (pathname === '/tsweb/stream') {
      state.probes++
      if (state.hold) { state.held = res; return }
      if (state.sse) {
        state.stream = res
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.flushHeaders()
        if (!state.headersOnly) {
          const frame = `event: connected\ndata: ${JSON.stringify(state.handshake)}\n\n`
          res.write(state.crlf ? frame.replaceAll('\n', '\r\n') : frame)
        }
        return
      }
      res.writeHead(state.status, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ status: String(state.status), error: 'Host not ready' }))
      return
    }
    state.restRequests++
    res.writeHead(state.restStatus, { 'content-type': 'application/json' })
    res.end(JSON.stringify(pathname === '/v2/players/list' ? { players: [] } : { status: String(state.restStatus), playercount: 0 }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const ctx = new Context(), tshock = new TshockService(ctx), connection = new ConnectionService(ctx)
  const raw = { id: 'test', host: '127.0.0.1', port: server.address().port, token: 'test-token' }
  const inst = tshock.registerServer(raw)
  const registry = { getRaw: id => id === raw.id ? raw : null, servers: [raw] }
  ctx.servers = registry
  connection.tshock = tshock
  connection.servers = registry
  const events = []
  connection.emit = (type, payload) => events.push({ type, ...payload })
  const push = new PushChannelService(ctx)
  let heartbeat
  const nativeInterval = globalThis.setInterval, nativeTimeout = globalThis.setTimeout, timers = new Map()
  t.mock.method(globalThis, 'setInterval', callback => {
    heartbeat = callback
    return nativeInterval(callback, 24 * 60 * 60 * 1000)
  })
  t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => {
    // Drive real retry callbacks deterministically. The real HTTP reader remains asynchronous.
    const retryTimer = [1000, 2000, 4000, 8000, 16000, 30000].includes(ms)
    const handle = nativeTimeout(callback, retryTimer ? 24 * 60 * 60 * 1000 : ms, ...args)
    timers.set(handle, { callback, ms })
    return handle
  })
  t.after(async () => {
    await connection.disconnect(raw.id)
    push.dispose()
    for (const handle of timers.keys()) clearTimeout(handle)
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    await ctx.dispose?.()
  })
  const retry = async () => {
    const handle = inst.reconnectTimer
    assert.ok(handle, 'must have a scheduled reconnect')
    const timer = timers.get(handle)
    assert.ok(timer)
    clearTimeout(handle)
    return timer.callback()
  }
  return { state, inst, connection, tshock, push, events, retry, pulse: () => heartbeat(),
    expireHandshake: () => { const [handle, timer] = [...timers].findLast(([, timer]) => timer.ms === 15000); clearTimeout(handle); timer.callback() },
    retryDelay: () => timers.get(inst.reconnectTimer)?.ms }
}

for (const phase of ['initial', 'retry']) {
  for (const ending of ['eof', 'read-error']) {
    test(`${phase} handshake followed by buffered ${ending} never succeeds and retries without a heartbeat`, async t => {
      const { state, inst, connection, push, events, retry, retryDelay } = await fixture(t)
      if (phase === 'retry') await connection.connect('test')
      state.sse = true
      const originalFetch = globalThis.fetch
      let bufferedAttempt = true
      t.mock.method(globalThis, 'fetch', (url, options) => {
        if (new URL(url).pathname !== '/tsweb/stream' || !bufferedAttempt) return originalFetch(url, options)
        bufferedAttempt = false
        const body = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('event: connected\ndata: {"protocol":2,"sessionId":"ended-session"}\n\n'))
            if (ending === 'eof') controller.close()
          },
          pull(controller) { controller.error(new Error('stream failed immediately after handshake')) },
        })
        return Promise.resolve(new Response(body, { headers: { 'content-type': 'text/event-stream' } }))
      })
      const result = phase === 'initial' ? await connection.connect('test') : await retry()
      assert.equal(result.success, false, 'a stream that already ended must not report success')
      assert.equal(inst.status, 'reconnecting')
      assert.equal(inst.receiverSession, null)
      assert.equal(connection.getConnectionInfo(inst).hasSse, false)
      assert.equal(push.hasChannel('test'), false)
      assert.equal(retryDelay(), phase === 'initial' ? 1000 : 2000)
      assert.equal(events.some(event => event.type === 'server.status' && event.status === 'connected'), false)
      await retry()
      assert.equal(inst.status, 'connected')
      assert.equal(inst.receiverSession, 'recovered-session')
      assert.equal(inst.retryCount, 0)
      assert.equal(push.hasChannel('test'), true)
    })
  }
}

for (const status of [200, 404, 401, 403, 503]) {
  test(`startup HTTP ${status} never degrades or reports SSE success and recovers by retry`, async t => {
    const { state, inst, connection, push, events, retry, pulse, retryDelay } = await fixture(t, status)
    const result = await connection.connect('test')
    assert.equal(result.success, false)
    assert.equal(inst.status, [401, 403].includes(status) ? 'failed' : 'reconnecting')
    assert.equal(inst.restConnected, true)
    assert.equal(inst.isConnected, true)
    assert.equal(push.hasChannel('test'), false)
    assert.equal(connection.getConnectionInfo(inst).hasSse, false)
    assert.equal(retryDelay(), 1000)
    await pulse()
    assert.equal(state.probes, 1, 'REST heartbeat must not start a duplicate SSE attempt')
    await retry()
    assert.equal(state.probes, 2)
    assert.equal(retryDelay(), 2000, 'a REST success must not reset the SSE backoff')
    state.sse = true
    state.crlf = true
    await retry()
    assert.equal(inst.status, 'connected')
    assert.equal(inst.receiverSession, 'recovered-session')
    assert.equal(inst.deploymentError, null)
    assert.equal(inst.retryCount, 0)
    assert.equal(inst.reconnectTimer, null)
    assert.equal(push.hasChannel('test'), true)
    assert.equal(events.some(e => e.status === 'degraded'), false)
    const live = events.findLast(e => e.type === 'server.status')
    assert.equal(live.hasSse, true)
    assert.equal(live.restConnected, true)
    await pulse()
    assert.equal(state.probes, 3, 'a healthy stream must not be replaced')
  })
}

test('response headers alone never enable deployment; a valid handshake completes the connection', async t => {
  const { state, inst, connection, push, pulse } = await fixture(t)
  state.sse = state.headersOnly = true
  let finished = false
  const pending = connection.connect('test').then(result => { finished = true; return result })
  await until(() => !!state.stream)
  await sleep(20)
  assert.equal(finished, false)
  assert.equal(connection.getConnectionInfo(inst).hasSse, false)
  assert.equal(push.hasChannel('test'), false)
  await pulse()
  assert.equal(inst.cache.status.status, '200', 'REST still works while waiting for the handshake')
  state.stream.write('event: connected\ndata: {"protocol":2,"sessionId":"ready"}\n\n')
  assert.equal((await pending).success, true)
  assert.equal(inst.receiverSession, 'ready')
  assert.equal(push.hasChannel('test'), true)
})

test('a missing handshake times out, closes its stream and retries', async t => {
  const { state, inst, connection, push, expireHandshake, retry } = await fixture(t)
  state.sse = state.headersOnly = true
  const pending = connection.connect('test')
  await until(() => !!state.stream)
  expireHandshake()
  const result = await pending
  assert.equal(result.success, false)
  assert.equal(result.type, 'timeout')
  assert.equal(inst.status, 'reconnecting')
  assert.equal(inst.sseAbort, null)
  assert.equal(push.hasChannel('test'), false)
  state.headersOnly = false
  await retry()
  assert.equal(inst.status, 'connected')
})

for (const handshake of [{ clientId: 'legacy' }, { protocol: 2, sessionId: '' }]) {
  test(`invalid handshake ${JSON.stringify(handshake)} leaves deployment unavailable`, async t => {
    const { state, inst, connection, push } = await fixture(t)
    state.sse = true
    state.handshake = handshake
    const result = await connection.connect('test')
    assert.equal(result.success, false)
    assert.equal(result.type, 'protocol')
    assert.equal(inst.status, 'failed')
    assert.equal(inst.restConnected, true)
    assert.equal(inst.receiverSession, null)
    assert.equal(push.hasChannel('test'), false)
  })
}

test('a restarted Host stays reconnecting through JSON responses and restores its new session', async t => {
  const { state, inst, connection, push, retry } = await fixture(t)
  state.sse = true
  await connection.connect('test')
  state.sse = false
  state.stream.end()
  await until(() => inst.status === 'reconnecting')
  assert.equal(push.hasChannel('test'), false)
  await retry()
  assert.equal(inst.status, 'reconnecting')
  assert.equal(inst.restConnected, true)
  state.sse = true
  state.handshake.sessionId = 'after-restart'
  await retry()
  assert.equal(inst.status, 'connected')
  assert.equal(inst.receiverSession, 'after-restart')
})

test('manual disconnect cancels an in-flight retry and cannot restore a stale session', async t => {
  const { state, inst, connection, push, retry, pulse } = await fixture(t)
  await connection.connect('test')
  state.hold = true
  const pending = retry()
  await until(() => !!state.held)
  assert.equal(inst.reconnectTimer, null, 'no second retry can overlap this attempt')
  await pulse()
  assert.equal(state.probes, 2)
  await connection.disconnect('test')
  await pending
  assert.equal(inst.status, 'disconnected')
  assert.equal(inst.restConnected, false)
  assert.equal(inst.receiverSession, null)
  assert.equal(inst.reconnectTimer, null)
  assert.equal(inst.heartbeatTimer, null)
  assert.equal(push.hasChannel('test'), false)
})

test('REST loss invalidates a pending SSE handshake before scheduling a full reconnect', async t => {
  const { state, inst, connection, push, retry, pulse } = await fixture(t)
  state.sse = state.headersOnly = true
  const pending = connection.connect('test')
  await until(() => !!state.stream)
  state.restStatus = 503
  await pulse()
  await pending
  assert.equal(inst.restConnected, false)
  assert.equal(inst.isConnected, false)
  assert.equal(inst.status, 'reconnecting')
  assert.equal(push.hasChannel('test'), false)
  state.restStatus = 200
  state.headersOnly = false
  await retry()
  assert.equal(inst.status, 'connected')
  assert.equal(inst.restConnected, true)
})

test('REST test success cannot clear SSE errors or manufacture a connected state', async t => {
  const { inst, connection, tshock } = await fixture(t)
  await connection.connect('test')
  const error = inst.lastError, timer = inst.reconnectTimer
  assert.equal((await tshock.testConnection('test')).success, true)
  assert.equal(inst.status, 'reconnecting')
  assert.equal(inst.lastError, error)
  assert.equal(inst.reconnectTimer, timer)
  await connection.disconnect('test')
  assert.equal((await tshock.testConnection('test')).success, true)
  assert.equal(inst.isConnected, false)
  assert.equal(inst.status, 'disconnected')
})
