import test from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import { Context } from '@deepseek-ai/cordis'
import { randomUUID } from 'node:crypto'
import { pushPlugin, CHUNK_SIZE, UPLOAD_BODY_LIMIT, UPLOAD_BODY_BUDGET } from '../../src/push.js'

test('deployment uploads authenticated chunks to REST and exposes no reverse callback API', async t => {
  // 游戏服 REST（HttpServer 库）对请求体有 64 KiB 上限，超出会被直接断连且无响应。
  // 分块按 base64 膨胀 4/3、再经 urlencoded 转义（`+`/`/`/`=` 各占 3 字节），
  // 必须落在扣掉安全边界的预算内，否则每次 DLL 下发都死在第 0 块。
  assert.ok(Math.ceil(CHUNK_SIZE * 4 / 3) * 1.1 + 256 < UPLOAD_BODY_BUDGET,
    `分块编码并转义后的请求体必须低于游戏服 REST 的 ${UPLOAD_BODY_BUDGET} B 预算（硬上限 ${UPLOAD_BODY_LIMIT} B）`)
  const ctx = new Context(), app = express()
  app.use(express.urlencoded({ extended: false, limit: '100kb' }))
  const server = app.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  const instance = { receiverSession: randomUUID() }
  const raw = { id: 'game', token: 'rest-token' }
  ctx.provide('servers', { servers: [raw], getRaw: id => id === raw.id ? raw : null })
  ctx.provide('connection', {})
  ctx.provide('tshock', { getServerInstance: id => id === raw.id ? instance : null, baseUrl: () => base })
  const chunks = [], requests = []
  app.post('/tsweb/plugins/task', (req, res) => {
    requests.push(req.body)
    assert.equal(req.query.token, raw.token)
    assert.equal(req.body.sessionId, instance.receiverSession)
    assert.equal(Number(req.body.part), chunks.length)
    // 线上真实请求体（含 base64 里 `+`/`/`/`=` 的 urlencoded 转义）必须留在预算内。
    const wire = Buffer.byteLength(new URLSearchParams(req.body).toString())
    assert.ok(wire < UPLOAD_BODY_BUDGET, `分块请求体 ${wire} B 必须低于 ${UPLOAD_BODY_BUDGET} B`)
    chunks.push(Buffer.from(req.body.data, 'base64'))
    res.json({ status: '200', accepted: Number(req.body.part) + 1 === Number(req.body.parts) })
  })
  const handle = ctx.plugin(pushPlugin)
  await handle.await()
  t.after(async () => {
    await handle.dispose()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })
  const payload = { name: 'base', version: '1.0.0', taskId: randomUUID(), sessionId: instance.receiverSession,
    hash: 'a'.repeat(64), dlls: [{ fileName: 'Base.dll', base64: Buffer.alloc(120000, 9).toString('base64') }] }
  await ctx.push.install(raw.id, payload)
  assert.ok(chunks.length > 2, 'DLL payload must cross multiple upload chunks')
  assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString()), { event: 'plugin.install', payload })
  assert.equal(new Set(requests.map(request => request.transferId)).size, 1)
  for (const endpoint of ['/api/push', '/api/push/ack', '/api/push/report']) {
    const response = await fetch(base + endpoint, { method: endpoint === '/api/push' ? 'GET' : 'POST' })
    assert.equal(response.status, 404, 'removed callback API must not accept game connections')
  }
  const reports = [], acks = []
  ctx.on('push/report', report => reports.push(report))
  ctx.on('push/ack', ack => acks.push(ack))
  await ctx.emit('host/report', { serverId: raw.id, sessionId: instance.receiverSession, protocol: 2, plugins: [] })
  await ctx.emit('host/report', { serverId: raw.id, sessionId: 'old', protocol: 2, plugins: [] })
  await ctx.emit('host/report', { serverId: raw.id, sessionId: instance.receiverSession, protocol: 2,
    plugins: [{ name: 'base', runningHash: 'invalid' }] })
  assert.equal(reports.length, 1)
  await ctx.emit('host/ack', { serverId: raw.id, sessionId: instance.receiverSession })
  await ctx.emit('host/ack', { serverId: raw.id, sessionId: 'old' })
  assert.equal(acks.length, 1)
  instance.receiverSession = null
  await assert.rejects(ctx.push.install(raw.id, payload), /REST SSE/)
  assert.equal(ctx.push.hasChannel(raw.id), false)
})

test('disposing the deployment service aborts an in-flight REST upload', async t => {
  const ctx = new Context(), app = express()
  const server = app.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  const instance = { receiverSession: randomUUID() }, raw = { id: 'game', token: 'test' }
  ctx.provide('servers', { servers: [raw], getRaw: () => raw })
  ctx.provide('connection', {})
  ctx.provide('tshock', { getServerInstance: () => instance, baseUrl: () => `http://127.0.0.1:${server.address().port}` })
  let arrived
  const waiting = new Promise(resolve => { arrived = resolve })
  app.post('/tsweb/plugins/task', () => arrived())
  const handle = ctx.plugin(pushPlugin)
  await handle.await()
  t.after(async () => {
    await handle.dispose()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })
  const push = ctx.push
  const request = push.send('game', 'plugin.inventory', { sessionId: instance.receiverSession, protocol: 2 })
  const rejected = assert.rejects(request, /abort/i)
  await waiting
  await handle.dispose()
  await rejected
  assert.equal(push.hasChannel('game'), false)
})

test('one total timeout covers all chunks of a slowly progressing upload', { timeout: 3000 }, async t => {
  const ctx = new Context(), app = express()
  app.use(express.urlencoded({ extended: false, limit: '100kb' }))
  const server = app.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  const instance = { receiverSession: randomUUID() }, raw = { id: 'game', token: 'test' }
  ctx.provide('servers', { servers: [raw], getRaw: () => raw })
  ctx.provide('connection', {})
  ctx.provide('tshock', { getServerInstance: () => instance, baseUrl: () => `http://127.0.0.1:${server.address().port}` })
  const requests = []
  app.post('/tsweb/plugins/task', (req, res) => {
    requests.push(Number(req.body.part))
    setTimeout(() => res.json({ status: '200', accepted: Number(req.body.part) + 1 === Number(req.body.parts) }), 80)
  })
  const handle = ctx.plugin(pushPlugin)
  await handle.await()
  t.after(async () => {
    await handle.dispose()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })
  ctx.push.uploadTimeout = 220
  await assert.rejects(ctx.push.install(raw.id, { name: 'base', taskId: randomUUID(), sessionId: instance.receiverSession,
    dlls: [{ fileName: 'Base.dll', base64: Buffer.alloc(300000, 9).toString('base64') }] }), /timeout|abort/i)
  assert.ok(requests.length >= 2 && requests.length < 9, 'timeout must span chunks instead of restarting per chunk')
  assert.equal(ctx.push.pending.size, 0)
})
