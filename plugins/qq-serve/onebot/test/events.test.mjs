import { test } from 'node:test'
import assert from 'node:assert/strict'
import { WebSocketServer } from 'ws'
import { OneBotEvents } from '../events.js'

const until = async condition => {
  const deadline = Date.now() + 2500
  while (!condition() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
  assert.ok(condition(), 'expected connection state before deadline')
}
async function fixture(t, userId = 123456) {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise(resolve => server.once('listening', resolve))
  let connections = 0, socket, authorization
  const received = [], states = []
  server.on('connection', (value, req) => {
    connections++; socket = value; authorization = req.headers.authorization
    value.send(JSON.stringify({ post_type: 'message', message_id: 'early', self_id: 123456 }))
    value.on('message', raw => {
      const request = JSON.parse(raw)
      if (request.action === 'get_login_info') value.send(JSON.stringify({ status: 'ok', retcode: 0, echo: request.echo, data: { user_id: userId } }))
    })
  })
  const events = new OneBotEvents({ onEvent: event => received.push(event), onStatus: state => states.push(state), retryMs: 30, timeoutMs: 200, heartbeatMs: 25 })
  t.after(async () => { events.stop(); for (const client of server.clients) client.terminate(); await new Promise(resolve => server.close(resolve)) })
  const config = { enabled: true, endpoint: `http://127.0.0.1:${server.address().port}`, accessToken: 'local-test-token', botQq: '123456' }
  return { events, config, received, states, connections: () => connections, authorization: () => authorization, socket: () => socket }
}

test('native event stream authenticates, validates bot, ignores early and foreign events, reconnects and stops', async t => {
  const f = await fixture(t)
  f.events.configure(f.config)
  await until(() => f.events.state.connected)
  assert.equal(f.authorization(), 'Bearer local-test-token')
  assert.equal(f.received.length, 0)
  f.socket().send('not-json')
  f.socket().send(JSON.stringify({ post_type: 'message', self_id: 999999, message_id: 1 }))
  f.socket().send(JSON.stringify({ post_type: 'message', self_id: 123456, message_id: 2 }))
  await until(() => f.received.length === 1)
  assert.equal(f.received[0].message_id, 2)
  f.events.configure({ ...f.config })
  assert.equal(f.connections(), 1, 'unchanged config must not duplicate the socket')
  f.socket().terminate()
  await until(() => f.connections() === 2 && f.events.state.connected)
  f.events.configure({ ...f.config, enabled: false })
  const count = f.connections()
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(f.events.state.connected, false)
  assert.equal(f.connections(), count, 'disabled stream must not reconnect')
  assert.equal(JSON.stringify(f.states).includes('local-test-token'), false)
})

test('wrong bot account never receives events and can be replaced by a valid configuration', async t => {
  const f = await fixture(t, 222222)
  f.events.configure(f.config)
  await until(() => f.states.some(state => state.error.includes('账号校验失败')))
  assert.equal(f.events.state.connected, false)
  assert.equal(f.received.length, 0)
  f.events.configure({ ...f.config, botQq: '222222' })
  await until(() => f.events.state.connected)
  assert.equal(f.events.state.qq, '222222')
})

test('events queued by a disconnected generation are dropped before command dispatch', async t => {
  const f = await fixture(t)
  f.events.configure(f.config)
  await until(() => f.events.state.connected)
  let stopped = false
  f.events.onStatus = state => { if (state.lastEventAt && !stopped) { stopped = true; f.events.stop() } }
  f.socket().send(JSON.stringify({ post_type: 'message', self_id: 123456, message_id: 99 }))
  await until(() => !f.events.state.connected)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(f.received.length, 0)
})

test('invalid endpoint reports a safe error without exposing credentials', () => {
  const events = new OneBotEvents({ onEvent() {} })
  events.configure({ enabled: true, endpoint: 'ftp://secret-token@example.com', accessToken: 'secret-token' })
  assert.equal(events.state.connected, false)
  assert.match(events.state.error, /格式无效/)
  assert.equal(JSON.stringify(events.state).includes('secret-token'), false)
  events.stop()
})
