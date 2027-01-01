import test from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import { QqCredentialChannels } from '../channel.js'

async function until(predicate) {
  const deadline = Date.now() + 3000
  while (!predicate() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
  assert.ok(predicate(), 'condition did not complete')
}

test('QQ owns bootstrap, SSE events, connection replacement and disposal without Host', async t => {
  const app = express(), streams = []
  let key = 'a'.repeat(64), pushes = 0, writes = 0
  app.get('/qq-bind/events', (req, res) => {
    assert.equal(req.headers.authorization, `Bearer ${key}`)
    res.setHeader('Content-Type', 'text/event-stream')
    res.write('event: connected\ndata: {}\n\n')
    streams.push(res)
  })
  const http = app.listen(0, '127.0.0.1')
  await new Promise(resolve => http.once('listening', resolve))
  const server = { id: 'game', host: '127.0.0.1', port: 7878, pushSecret: 'server-secret', token: 'rest-token' }
  const bootstrap = []
  const ctx = {
    webServer: { port: 1234 },
    servers: { connection: { backendBase: 'http://backend.test' }, getRaw: () => server },
    tshock: {
      baseUrl: () => 'http://127.0.0.1:7878',
      fetchFor: async (target, pathname, params) => {
        bootstrap.push({ target, pathname, params })
        return { ok: true, status: 200, data: { protocol: 2, port: http.address().port, key } }
      },
    },
  }
  const service = {
    ctx, config: { servers: { game: { syncCredentials: true } } },
    ledger: { updateUuid: async () => { writes++; return { accepted: true, changed: false, username: 'Hero' } } },
    gameOps: { enabledServers: async () => [server] },
    _schedulePush: async () => { pushes++ },
  }
  const channels = new QqCredentialChannels(ctx, service, Promise.resolve())
  t.after(async () => {
    channels.dispose()
    for (const stream of streams) stream.end()
    http.closeAllConnections()
    await new Promise(resolve => http.close(resolve))
  })
  await channels.ensure(server)
  assert.equal(bootstrap.length, 1)
  assert.equal(bootstrap[0].pathname, '/data/qq/connect')
  assert.deepEqual(bootstrap[0].params, { serverId: 'game', secret: 'server-secret', hookBase: 'http://backend.test' })
  assert.equal(pushes, 1, 'initial connection restores authoritative snapshot')
  const event = 'event: qq-credentials.uuid\ndata: ' + JSON.stringify({ username: 'Hero', qq: '10001', uuid: 'abcdef', fingerprint: 'a'.repeat(64) }) + '\n\n'
  streams[0].write(event)
  await until(() => writes === 1)
  await channels.ensure(server)
  assert.equal(bootstrap.length, 1, 'existing connection reused')
  key = 'b'.repeat(64)
  server.pushSecret = 'rotated'
  await channels.ensure(server)
  assert.equal(bootstrap.length, 2)
  assert.equal(streams.length, 2)
  delete server.pushSecret
  service.credentialSecretFor = () => 'plugin-owned-secret'
  key = 'c'.repeat(64)
  await channels.ensure(server)
  assert.equal(bootstrap.at(-1).params.secret, 'plugin-owned-secret', 'current server records without legacy pushSecret use plugin-owned machine authentication')
  streams[0].write(event)
  streams[2].write(event)
  await until(() => writes === 2)
  assert.equal(writes, 2, 'retired stream cannot update credentials')
  channels.dispose()
  await until(() => channels.connections.size === 0)
  await assert.rejects(() => channels.ensure(server), /已关闭/)
})

test('QQ bootstrap reports missing DLL and authorization failures before snapshots are sent', async () => {
  let response = { ok: false, status: 404, data: {} }
  const ctx = { webServer: {}, servers: {}, tshock: { fetchFor: async () => response } }
  const channels = new QqCredentialChannels(ctx, {}, Promise.resolve())
  try {
    await assert.rejects(() => channels.ensure({ id: 'game' }), error => error.status === 501 && error.serverHalfMissing)
    response = { ok: true, status: 200, data: { status: '401' } }
    await assert.rejects(() => channels.ensure({ id: 'game' }), /token 权限不足/)
  } finally { channels.dispose() }
})
