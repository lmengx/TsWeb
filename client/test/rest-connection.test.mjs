import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import { TshockService, ConnectionService } from './rest-transport-fixture.mjs'

for (const mode of ['missing', 'forbidden', 'legacy', 'stalled-json']) {
  test(`REST stays usable when deployment SSE is ${mode}, with no extra-port or callback request`, { timeout: 3000 }, async t => {
    const requests = []
    const game = createServer((req, res) => {
      const url = new URL(req.url, 'http://localhost')
      requests.push({ host: req.headers.host, path: url.pathname, keys: [...url.searchParams.keys()] })
      if (url.searchParams.get('token') !== 'test') { res.writeHead(403); res.end('{}'); return }
      if (url.pathname === '/tsweb/stream' && mode === 'legacy') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        res.write('event: connected\ndata: {"clientId":"old-protocol"}\n\n')
        return
      }
      res.setHeader('Content-Type', 'application/json')
      if (url.pathname === '/tsweb/stream' && mode === 'stalled-json') {
        res.writeHead(200)
        res.flushHeaders()
        res.write('{') // Never complete the body: header detection must still settle.
        return
      }
      // Stock TShock returns an application status inside HTTP 200 for a missing route.
      if (url.pathname === '/tsweb/stream') {
        if (mode === 'forbidden') res.statusCode = 403
        res.end(JSON.stringify({ status: mode === 'forbidden' ? '403' : '404' }))
      } else res.end(JSON.stringify({ status: '200', players: [], response: 'command result' }))
    })
    await new Promise(resolve => game.listen(0, '127.0.0.1', resolve))
    const ctx = new Context(), tshock = new TshockService(ctx), connection = new ConnectionService(ctx)
    // Old persisted fields must have no effect on the chosen network destination.
    const raw = { id: 'game', host: '127.0.0.1', port: game.address().port, token: 'test', hostPort: 1, pushSecret: 'retired' }
    const servers = { getRaw: () => raw }
    connection.servers = servers
    connection.tshock = tshock
    tshock.registerServer(raw)
    t.after(async () => {
      connection.disconnect(raw.id)
      game.closeAllConnections()
      await new Promise(resolve => game.close(resolve))
    })
    const result = await connection.connect(raw.id)
    assert.equal(result.success, false, 'REST success alone must not report a complete connection')
    const inst = tshock.getServerInstance(raw.id)
    assert.equal(result.status, ['forbidden', 'legacy'].includes(mode) ? 'failed' : 'reconnecting')
    assert.equal(inst.isConnected, true)
    assert.equal(inst.receiverSession, null)
    assert.match(inst.deploymentError, mode === 'forbidden' ? /tshock.rest.manage/ : /Host/)
    assert.equal(connection.getConnectionInfo(inst).hasSse, false)
    assert.ok(inst.reconnectTimer)
    const command = await tshock.fetchFor(inst, '/v3/server/rawcmd', { cmd: '/help' })
    assert.equal(command.data.response, 'command result')
    assert.ok(requests.every(request => request.host === `127.0.0.1:${raw.port}`))
    assert.deepEqual(requests.find(request => request.path === '/tsweb/stream').keys, ['token'])
    // A buffered frame from an aborted generation cannot replace the current session.
    connection._handleSseFrame(inst, inst.generation - 1, 'event: connected\ndata: {"protocol":2,"sessionId":"stale"}\n\n')
    assert.equal(inst.receiverSession, null)
  })
}
