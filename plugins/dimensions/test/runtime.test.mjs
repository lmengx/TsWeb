import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { once } from 'node:events'
import { createHmac, randomFillSync } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { Runtime } from '../runtime/engine.mjs'
import PacketWriter from '@popstarfreas/packetfactory/packetwriter'
import { PlayerSpawnPacket, ProjectileSyncPacket, PlayerInventorySlotPacket, WorldInfoPacket, Parser } from 'terraria-packet'
import NetworkText from '@popstarfreas/packetfactory/networktext'
import { DisconnectPacket, NetModuleLoadPacket } from 'terraria-packet'
import { probeBridge } from '../probe.js'
import { inflateRawSync } from 'node:zlib'
import { prepareCaptchaBuilding } from '../runtime/captcha-world.mjs'
import { buildingFile } from '../../world-preview/test/fixtures/building.mjs'
import { maintenanceDefaults } from '../maintenance.js'
import { identityDefaults } from '../identity-config.js'
import { frame, projectileKey, projectile326, destroy326, npc326, gameplay326 } from './fixtures/vanilla-326.mjs'

const key = 'a'.repeat(64), sign = text => createHmac('sha256', key).update(text).digest('hex')
const wire = (type, text) => new PacketWriter().setType(67).packInt16(type).packString(text).data
const greeting = (version = 'Terraria319') => new PacketWriter().setType(1).packString(version).data
// Upstream WorldInfo fixture; the fake section is sufficient for proxy framing,
// while actual terrain decoding remains an in-game verification requirement.
const worldInfo = Buffer.from('a80007483f00000000d0206009b7100e037c0782072a09214a054c6f6262790221123b408994804ab40674ee13ee1d0501000000160100000504090708000305020402050201030002cdcc4c3f411c08000050120000491b000004010403d90a0000de0b0000ed1900000207000500040403000404020402040001000000000e2d9841023d60f404000006000700a700a800a900ffffffffffff000000000000000000ae9d273e00', 'hex')
const mapAndSpawn = () => Buffer.concat([worldInfo, Buffer.from([3, 0, 10]), Buffer.from([3, 0, 49])])
const spawn = id => {
  const result = PlayerSpawnPacket.toBuffer({ playerId: id, x: -1, y: -1, context: 'SpawningIntoWorld', timeRemaining: 0, numberOfDeathsPve: 0, numberOfDeathsPvp: 0, team: 0 })
  assert.equal(result.TAG, 'Ok'); return result._0
}
const wait = async predicate => { for (let i = 0; i < 200; i++) { if (predicate()) return; await delay(10) }; assert.fail('timed out waiting for condition') }
function frames(socket, fn) {
  let buffer = Buffer.alloc(0)
  socket.on('data', data => { buffer = Buffer.concat([buffer, data]); while (buffer.length >= 3 && buffer.length >= buffer.readUInt16LE()) { const n = buffer.readUInt16LE(); if (n < 3) throw new Error('bad frame'); const packet = buffer.subarray(0, n); buffer = buffer.subarray(n); fn(packet) } })
}
async function backend(t, { ack = true, bad = false, password = false, refuse = false, passwordRefusal = null, closeAfterRefusal = false, silent = false, slot = 0 } = {}) {
  const connections = [], packets = [], hellos = []
  const server = net.createServer(socket => { connections.push(socket); socket.on('error', () => {}); frames(socket, packet => {
    packets.push(packet)
    if (packet[2] === 1 && !silent) {
      if (refuse) { const kick = DisconnectPacket.toBuffer({ reason: refuse === true ? new NetworkText(0, 'blocked') : refuse }); closeAfterRefusal ? socket.end(kick._0) : socket.write(kick._0) }
      else socket.write(password ? Buffer.from([3, 0, 37]) : Buffer.from([5, 0, 3, slot, 0]))
    }
    if (packet[2] === 38 && password) {
      if (passwordRefusal) socket.end(DisconnectPacket.toBuffer({ reason: passwordRefusal })._0)
      else socket.write(Buffer.from([5, 0, 3, slot, 0]))
    }
    if (packet[2] === 67 && packet.readInt16LE(3) === 32700) {
      let pos = 5, size = 0, shift = 0, byte
      do { byte = packet[pos++]; size |= (byte & 127) << shift; shift += 7 } while (byte & 128)
      const value = packet.toString('utf8', pos, pos + size), [payload, signature] = value.split('.')
      assert.equal(signature, sign(payload)); hellos.push(JSON.parse(Buffer.from(payload, 'base64url')))
      if (ack) socket.write(wire(32701, payload + '.' + (bad ? '0'.repeat(64) : sign('ack:' + payload))))
    }
  }) })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => { for (const socket of connections) socket.destroy(); await new Promise(resolve => server.close(resolve)) })
  return { port: server.address().port, connections, packets, hellos }
}
const target = (id, port, entry = true) => ({ id, name: id, command: id, host: '127.0.0.1', port, enabled: true, entry, bridgeKey: key })
async function fixture(t, rows, fallbackId = 'hall', extra = {}) {
  const events = [], received = []
  const runtime = new Runtime(event => events.push(event)); t.after(() => runtime.close())
  await runtime.configure({ revision: 1, listenHost: '127.0.0.1', listenPort: 0, connectionLimit: 5, connectionRate: 100, connectTimeoutMs: 500, fallbackId, targets: rows, ...extra })
  const socket = net.connect(runtime.listener.server.address().port, '127.0.0.1'); socket.on('error', () => {}); socket.resume(); t.after(() => socket.destroy()); await once(socket, 'connect')
  frames(socket, packet => received.push(Buffer.from(packet)))
  socket.write(greeting(extra.gameVersion)); await wait(() => runtime.clients.size === 1)
  return { runtime, socket, client: [...runtime.clients.values()][0], events, received }
}
const chat = (text, command = 'Say') => {
  const result = NetModuleLoadPacket.toBuffer({ TAG: 'ClientText', _0: command, _1: text })
  assert.equal(result.TAG, 'Ok'); return result._0
}

async function identityFixture(t, hall, begin, overrides = {}, runtimeExtra = {}, name = '中心玩家') {
  const identity = { ...identityDefaults(), enabled: true, ...overrides }
  const f = await fixture(t, [target('hall', hall.port)], 'hall', { identity, connectTimeoutMs: 5000, gameVersion: 'Terraria326', ...runtimeExtra })
  const calls = [], account = { id: 'center-account', name, lastTargetId: null }
  f.runtime.authority = async (method, data) => {
    calls.push({ method, data })
    if (method === 'begin') return begin
    if (method === 'password') return data.password === 'correct-secret' ? { state: 'authenticated', account } : { state: 'verify', message: '密码错误' }
    if (method === 'poll') return f.approved ? { state: 'authenticated', account } : { state: 'waiting' }
    if (method === 'prepare') return f.client.tswebManaged.identity?.state === 'authenticated' ? { accountId: account.id, name: account.name, fence: 7 } : { accountId: '', name: data.displayName, fence: 1, guest: true }
    return {}
  }
  await wait(() => f.client.version === 'Terraria326')
  f.client.setName(name); f.client.UUID = 'device-a'
  f.socket.write(Buffer.from([3, 0, 6]))
  return Object.assign(f, { calls, account })
}
async function loadIdentityCity(f) {
  await wait(() => f.received.some(p => p[2] === 7))
  f.socket.write(new PacketWriter().setType(8).packInt32(-1).packInt32(-1).packByte(0).data)
  await wait(() => f.received.some(p => p[2] === 49))
  f.socket.write(spawn(0)); await wait(() => f.client.tswebManaged.isolation?.phase === 'answer')
}

test('329 clients normalize to 326 across signed child admission and both transport directions', async t => {
  const hall = await backend(t)
  const f = await fixture(t, [target('hall', hall.port)], 'hall', { gameVersion: 'Terraria329' })
  await wait(() => f.client.tswebManaged.ack)
  assert.equal(f.client.protocol.clientVersion, 'Terraria329'); assert.equal(f.client.version, 'Terraria326')
  assert.equal(hall.packets.find(p => p[2] === 1).subarray(4).toString(), 'Terraria326')
  assert.equal(hall.hellos[0].protocol329, true)
  await finishMaintenanceBackend(f, hall)
  await wait(() => f.received.some(p => p[2] === 163))
  const animation = frame(41, Buffer.alloc(9)); animation[3] = 0; animation.writeInt16LE(40, 10)
  f.socket.write(animation); await wait(() => hall.packets.some(p => p[2] === 41))
  const old = hall.packets.find(p => p[2] === 41); assert.equal(old.length, 10)
  hall.connections[0].write(old)
  await wait(() => f.received.some(p => p[2] === 41)); assert.equal(f.received.find(p => p[2] === 41).readInt16LE(10), 40)
  const next = await backend(t); await f.runtime.configure({ ...f.runtime.config, targets: [target('hall', hall.port), target('next', next.port, false)] })
  const switched = f.runtime.switch(f.client.ID, 'next')
  await wait(() => next.hellos.length === 1)
  assert.equal(next.packets.find(p => p[2] === 1).subarray(4).toString(), 'Terraria326')
  await finishMaintenanceBackend(f, next, switched)
})

test('built-in 329 compatibility coexists with native 326 admission', async t => {
  const hall = await backend(t)
  const f = await fixture(t, [target('hall', hall.port)], 'hall', { gameVersion: 'Terraria329' })
  await wait(() => f.client.tswebManaged.ack)
  const port = f.runtime.listener.server.address().port
  const connect = async version => {
    const received = []
    const socket = net.connect(port, '127.0.0.1')
    t.after(() => socket.destroy())
    socket.on('error', () => {})
    frames(socket, packet => received.push(Buffer.from(packet)))
    await once(socket, 'connect')
    socket.write(greeting(version))
    return { socket, received }
  }
  await connect('Terraria326')
  await wait(() => hall.hellos.length === 2)
  assert.equal(hall.hellos[1].protocol329, false)
  await f.runtime.configure({ ...f.runtime.config, revision: 2 })
  const next = await connect('Terraria329')
  await wait(() => next.received.some(packet => packet[2] === 163))
  await wait(() => hall.hellos.length === 3)
  assert.equal(hall.hellos[2].protocol329, true)
  assert.equal(f.client.protocol.active, true)
  assert.equal(f.socket.destroyed, false)
})

test('329 metadata stays ordered when multiple emotes share one backend TCP batch', async t => {
  const hall = await backend(t), f = await fixture(t, [target('hall', hall.port)], 'hall', { gameVersion: 'Terraria329' })
  await finishMaintenanceBackend(f, hall)
  const start = f.received.length
  const hint = key => { const b = Buffer.alloc(9); b.writeInt16LE(32702); b[2] = 2; b.writeUInt16LE(4, 3); b.writeInt32LE(key, 5); return frame(67, b) }
  const b = Buffer.alloc(10); b.writeInt32LE(123); b[4] = 2; b.writeUInt16LE(4, 5); b.writeUInt16LE(60, 7); b[9] = 3
  const emote = frame(91, b)
  f.client.server.handleData(Buffer.concat([hint(12345), emote, hint(67890), emote]))
  await wait(() => f.received.slice(start).filter(p => p[2] === 91).length === 2)
  assert.deepEqual(f.received.slice(start).filter(p => p[2] === 91).map(p => p.readInt32LE(8)), [12345, 67890])
})

test('329 center admission loads the 326 virtual world and consumes platform packets locally', async t => {
  const hall = await backend(t)
  const f = await fixture(t, [target('hall', hall.port)], 'hall', { gameVersion: 'Terraria329', identity: { ...identityDefaults(), enabled: true } })
  f.runtime.authority = async method => method === 'begin' ? { state: 'verify', location: 'before', method: 'password' } : {}
  await wait(() => f.client.version === 'Terraria326')
  f.client.setName('版本兼容测试'); f.client.UUID = 'device-test'
  f.socket.write(Buffer.from([3, 0, 6])); await wait(() => f.received.some(p => p[2] === 37))
  assert.equal(f.client.protocol.clientVersion, 'Terraria329')
  f.socket.write(frame(164, Buffer.from([0, 0, 0, 0])))
  await delay(20); assert.equal(f.client.socket.destroyed, false)
  assert.equal(hall.packets.some(p => p[2] === 164), false)
})

test('wire UUID is hashed for center admission and forwarded unchanged to the child after password verification', async t => {
  const hall = await backend(t), raw = '00112233-4455-6677-8899-aabbccddeeff'
  const hash = 'DEBE8AA212D574798E0D9964E3CBDEC03D278249D84FDE69F8EB5D84FA3DDA8A976B0BD4E4914DFAFB52171E158CFA371E430E4E571B06BB065CC1818667190C'
  const f = await fixture(t, [target('hall', hall.port)], 'hall', { identity: { ...identityDefaults(), enabled: true }, gameVersion: 'Terraria326', connectTimeoutMs: 5000 })
  const calls = []
  f.runtime.authority = async (method, data) => {
    calls.push({ method, data })
    if (method === 'begin') return { state: 'verify', location: 'before', method: 'password' }
    if (method === 'password') return { state: 'authenticated', account: { id: 'imported-account', name: 'lmx' } }
    if (method === 'prepare') return { accountId: 'imported-account', name: 'lmx', fence: 1 }
    return {}
  }
  await wait(() => f.client.version === 'Terraria326'); f.client.setName('lmx')
  const uuidPacket = new PacketWriter().setType(68).packString(raw).data
  f.socket.write(Buffer.concat([uuidPacket, Buffer.from([3, 0, 6])]))
  await wait(() => f.received.some(p => p[2] === 37))
  assert.equal(calls.find(c => c.method === 'begin').data.uuid, hash)
  assert.equal(f.client.UUID, raw, 'transport UUID is not replaced with the stored hash')
  f.socket.write(new PacketWriter().setType(38).packString('correct-secret').data)
  await wait(() => hall.hellos.length === 1)
  f.socket.write(Buffer.concat([uuidPacket, Buffer.from([3, 0, 6])]))
  await wait(() => hall.packets.some(p => p[2] === 68))
  assert.deepEqual(hall.packets.find(p => p[2] === 68), uuidPacket)
})

for (const name of ['all', 'HeLP', 'ME', 'server', '*', '玩\n家', '玩\u200B家', '玩\u2028家']) test(`center proxy rejects unsafe name ${JSON.stringify(name)} before authority or backend admission`, async t => {
  const hall = await backend(t)
  const f = await fixture(t, [target('hall', hall.port)], 'hall', { identity: { ...identityDefaults(), enabled: true }, gameVersion: 'Terraria326' })
  const calls = []; f.runtime.authority = async method => { calls.push(method); return {} }
  await wait(() => f.client.version === 'Terraria326')
  f.client.setName(name)
  await wait(() => f.received.some(p => p[2] === 2))
  assert.match(f.received.find(p => p[2] === 2).toString('utf8'), /用户名被拒绝/)
  assert.equal(f.client.getName(), '')
  assert.ok(calls.every(method => method === 'depart')); assert.equal(hall.connections.length, 0)
})

for (const name of ['常', '李', 'A', '玩*家', '*玩家', '玩家*', '**']) test(`valid name ${name} completes center admission and signed backend handshake`, async t => {
  const hall = await backend(t)
  const f = await identityFixture(t, hall, { state: 'authenticated', account: { id: 'center-account', name } }, {}, {}, name)
  await wait(() => hall.hellos.length === 1)
  assert.equal(f.calls.find(c => c.method === 'begin').data.name, name)
  assert.equal(f.client.getName(), name)
  assert.equal(hall.hellos[0].name, name)
  assert.equal(hall.hellos[0].accountId, 'center-account')
  await finishMaintenanceBackend(f, hall)
})

test('center automatic login connects immediately with a signed account and fence, without a password prompt', async t => {
  const hall = await backend(t)
  const f = await identityFixture(t, hall, { state: 'authenticated', account: { id: 'center-account', name: '中心玩家' } })
  await wait(() => hall.hellos.length === 1)
  assert.equal(hall.hellos[0].accountId, 'center-account'); assert.equal(hall.hellos[0].fence, 7)
  assert.equal(f.received.some(p => p[2] === 37), false)
  assert.equal(f.calls.filter(c => c.method === 'begin').length, 1)
  await finishMaintenanceBackend(f, hall)
})

for (const correct of [false, true]) test(`center before-world password ${correct ? 'succeeds privately' : 'failure disconnects without opening a backend'}`, async t => {
  const hall = await backend(t)
  const f = await identityFixture(t, hall, { state: 'verify', location: 'before', method: 'password' })
  await wait(() => f.received.some(p => p[2] === 37)); assert.equal(hall.connections.length, 0)
  f.socket.write(new PacketWriter().setType(38).packString(correct ? 'correct-secret' : 'wrong-secret').data)
  if (!correct) { await once(f.socket, 'close'); assert.equal(hall.connections.length, 0); return }
  await wait(() => hall.hellos.length === 1)
  assert.equal(hall.packets.some(p => p[2] === 38 || p[2] === 82), false)
})

test('center before-world QQ records a request and disconnects before any world is disclosed', async t => {
  const hall = await backend(t)
  const f = await identityFixture(t, hall, { state: 'verify', location: 'before', method: 'qq', message: '你的登录请求已记录，请在群里查看消息确认登录后重新进入' }, { loginMethod: 'qq' })
  await once(f.socket, 'close')
  assert.equal(hall.connections.length, 0); assert.equal(f.received.some(p => p[2] === 7), false)
  assert.equal(f.received.some(p => p[2] === 2), true)
})

for (const method of ['password', 'qq']) test(`center virtual-city ${method} permits verification, retries safely, and releases the isolated connection`, async t => {
  const hall = await backend(t), d = identityDefaults()
  const f = await identityFixture(t, hall, { state: 'verify', location: 'mainCity', method, message: '请验证' }, { loginMethod: method, mainCity: { ...d.mainCity, enabled: true } })
  await loadIdentityCity(f); assert.equal(hall.connections.length, 0)
  if (method === 'password') {
    f.socket.write(chat('/login wrong-secret'))
    await wait(() => f.calls.some(c => c.method === 'password'))
    await wait(() => !f.client.tswebManaged.identityBusy)
    assert.equal(f.client.disconnecting, false)
    f.socket.write(Buffer.concat([chat('/login correct-secret'), chat('same-batch-private-text')]))
  } else { f.approved = true; f.runtime.pollIdentity(f.client) }
  await wait(() => hall.hellos.length === 1)
  assert.equal(hall.packets.some(p => [38, 82, 25].includes(p[2])), false)
  await finishMaintenanceBackend(f, hall)
})

for (const gameVersion of ['Terraria326', 'Terraria329']) test(`${gameVersion} verified virtual-city residents keep isolated worlds and may switch to a real server`, async t => {
  const hall = await backend(t), d = identityDefaults()
  const f = await identityFixture(t, hall, { state: 'authenticated', account: { id: 'center-account', name: '中心玩家' } }, { verifiedDestination: 'mainCity', mainCity: { ...d.mainCity, enabled: true } }, { gameVersion })
  await loadIdentityCity(f); assert.equal(hall.connections.length, 0)
  const pending = f.runtime.switch(f.client.ID, 'hall')
  await wait(() => hall.hellos.length === 1); await finishMaintenanceBackend(f, hall, pending)
})

for (const gameVersion of ['Terraria326', 'Terraria329']) test(`${gameVersion} center login plus captcha uses the captcha terrain first and then opens the separate virtual city`, async t => {
  const hall = await backend(t), d = identityDefaults()
  const f = await identityFixture(t, hall, { state: 'authenticated', account: { id: 'center-account', name: '中心玩家' } }, { verifiedDestination: 'mainCity', mainCity: { ...d.mainCity, enabled: true } }, { captchaEnabled: true, gameVersion })
  await loadIdentityCity(f)
  assert.equal(Parser.parse(f.received.find(p => p[2] === 7), true)._0._0.worldName, '维度 · 入服验证')
  const messages = f.received.filter(p => p[2] === 82).map(p => Parser.parse(p, true)).filter(p => p.TAG === 'Ok' && p._0.TAG === 'NetModuleLoad' && p._0._0.TAG === 'ServerText').map(p => p._0._0._1.text)
  const code = messages.find(m => /验证码：\d{6}/.test(m)).match(/验证码：(\d{6})/)[1]
  f.socket.write(chat(code))
  await wait(() => f.received.filter(p => p[2] === 7).length === 2)
  assert.equal(Parser.parse(f.received.filter(p => p[2] === 7).at(-1), true)._0._0.worldName, '维度 · 主城')
  assert.equal(hall.connections.length, 0)
})

test('real-city guests use an unprivileged signed ticket and reconnect to the same city after password verification', async t => {
  const hall = await backend(t), d = identityDefaults()
  const f = await identityFixture(t, hall, { state: 'verify', location: 'mainCity', method: 'password', message: '请验证' }, { mainCity: { ...d.mainCity, enabled: true, virtual: false, targetId: 'hall' } })
  await wait(() => hall.hellos.length === 1)
  assert.equal(hall.hellos[0].accountId, ''); assert.equal(hall.hellos[0].guest, true)
  await finishMaintenanceBackend(f, hall)
  const previousPackets = hall.packets.length
  f.socket.write(chat('/login correct-secret'))
  await wait(() => hall.hellos.length === 2)
  assert.equal(hall.hellos[1].accountId, 'center-account')
  assert.equal(hall.packets.slice(previousPackets).some(p => p[2] === 82 || p[2] === 38), false)
  await finishMaintenanceBackend(f, hall)
})

for (const [firstName, secondName] of [['QAQ', 'qaq'], ['?', '？'], ['我是萌新³', '我是萌新3']]) test(`exact original names ${firstName}/${secondName} coexist without aliases or mutual eviction`, async t => {
  const hall = await backend(t), d = identityDefaults()
  const f = await identityFixture(t, hall, { state: 'authenticated', account: { id: 'center-account', name: firstName } }, { verifiedDestination: 'mainCity', mainCity: { ...d.mainCity, enabled: true } }, {}, firstName)
  await loadIdentityCity(f)
  const original = f.runtime.authority
  f.runtime.authority = async (method, data) => {
    if (method === 'begin') { assert.equal(data.name, secondName); return { state: 'authenticated', account: { id: 'second-account', name: secondName } } }
    if (method === 'prepare') return { accountId: 'second-account', name: secondName, fence: 1 }
    return original(method, data)
  }
  const socket = net.connect(f.runtime.listener.server.address().port, '127.0.0.1'), received = []
  socket.on('error', () => {}); socket.resume(); t.after(() => socket.destroy()); await once(socket, 'connect')
  frames(socket, packet => received.push(Buffer.from(packet))); socket.write(greeting('Terraria326'))
  await wait(() => f.runtime.clients.size === 2)
  const client = [...f.runtime.clients.values()].find(c => c !== f.client)
  await wait(() => client.version === 'Terraria326')
  client.setName(secondName); client.UUID = 'second-device'; socket.write(Buffer.from([3, 0, 6]))
  await loadIdentityCity({ socket, client, received })
  assert.equal(client.getName(), secondName); assert.equal(f.client.getName(), firstName)
  assert.equal(client.tswebManaged.alias, undefined)
  assert.equal(f.client.disconnecting, false); assert.equal(client.disconnecting, false)
  assert.equal(f.runtime.identityName(client, secondName), secondName)
  assert.equal(f.client.disconnecting, false)
})

test('same-name city visitor gets a temporary four-digit alias and evicts the former connection only after verification', async t => {
  const hall = await backend(t), d = identityDefaults()
  const f = await identityFixture(t, hall, { state: 'authenticated', account: { id: 'center-account', name: '中心玩家' } }, { verifiedDestination: 'mainCity', mainCity: { ...d.mainCity, enabled: true } })
  await loadIdentityCity(f)
  const original = f.runtime.authority
  f.runtime.authority = async (method, data) => method === 'begin' ? { state: 'verify', duplicate: true, location: 'mainCity', method: 'password', message: '请验证' } : original(method, data)
  const socket = net.connect(f.runtime.listener.server.address().port, '127.0.0.1'), received = []
  socket.on('error', () => {}); socket.resume(); t.after(() => socket.destroy()); await once(socket, 'connect')
  frames(socket, packet => received.push(Buffer.from(packet))); socket.write(greeting('Terraria326'))
  await wait(() => f.runtime.clients.size === 2)
  const client = [...f.runtime.clients.values()].find(c => c !== f.client)
  await wait(() => client.version === 'Terraria326')
  client.setName('中心玩家'); client.UUID = 'device-b'; socket.write(Buffer.from([3, 0, 6]))
  await loadIdentityCity({ socket, client, received })
  assert.match(client.getName(), /^中心玩家_\d{4}（未验证）$/)
  assert.equal(f.client.disconnecting, false)
  socket.write(chat('/login wrong-secret'))
  await wait(() => f.calls.some(call => call.method === 'password' && call.data.sessionId === client.ID && call.data.password === 'wrong-secret'))
  await wait(() => !client.tswebManaged.identityBusy)
  assert.equal(f.client.disconnecting, false)
  socket.write(chat('/login correct-secret'))
  await wait(() => client.tswebManaged.identity.state === 'authenticated')
  assert.equal(client.getName(), '中心玩家'); assert.equal(f.client.disconnecting, true)
})

for (const version of ['Terraria319', 'Terraria326']) {
  test(`${version} relays vanilla CatchNPC frames unchanged and rejects truncated or extra-field captures`, async t => {
    const hall = await backend(t)
    const { runtime, socket, client } = await fixture(t, [target('hall', hall.port)], 'hall', { gameVersion: version, connectTimeoutMs: 5000 })
    await wait(() => client.tswebManaged.ack)
    socket.write(Buffer.from([3, 0, 6])); await wait(() => client.state === 1)
    hall.connections[0].write(mapAndSpawn()); await wait(() => runtime.sessions()[0]?.connected)
    socket.write(spawn(0)); await wait(() => runtime.sessions()[0].transfer.result === 'completed')
    // Vanilla NetMessage case 70: Int16 NPC index only; the server uses whoAmI.
    // These bytes deliberately do not use the dependency's incorrect encoder.
    const captures = [0, 1, 42, 199].map(index => Buffer.from([5, 0, 70, index, 0]))
    const malformed = [Buffer.from([4, 0, 70, 0]), Buffer.from([6, 0, 70, 0, 0, 0])]
    socket.write(Buffer.concat([...captures, ...malformed]))
    await wait(() => hall.packets.filter(p => p[2] === 70).length === captures.length)
    // A later valid frame proves both malformed frames were processed, not pending.
    socket.write(captures[2].subarray(0, 2)); socket.write(captures[2].subarray(2))
    await wait(() => hall.packets.filter(p => p[2] === 70).length === captures.length + 1)
    assert.deepEqual(hall.packets.filter(p => p[2] === 70), [...captures, captures[2]])
    assert.equal(socket.destroyed, false)
  })
}

for (const version of ['Terraria326', 'Terraria329']) test(`${version} observer and sender survive long projectile generation reuse and retain current cleanup keys`, async t => {
  const hall = await backend(t), f = await fixture(t, [target('hall', hall.port)], 'hall', { gameVersion: version, connectTimeoutMs: 5000 })
  await finishMaintenanceBackend(f, hall)
  const packets = Array.from({ length: 15000 }, (_, i) => projectile326(projectileKey(2, 51, 16000 + i)))
  hall.connections[0].write(Buffer.concat(packets))
  await wait(() => f.received.some(p => p.equals(packets.at(-1))))
  assert.equal(f.socket.destroyed, false)
  assert.equal(f.client.tswebManaged.projectiles.size, 1)
  assert.equal(f.client.tswebManaged.projectiles.allocatedBytes, 5000)
  const current = projectileKey(2, 51, 16000 + packets.length - 1)
  const old = projectileKey(2, 51, 16000 + packets.length - 2), before = f.received.length
  hall.connections[0].write(Buffer.concat([destroy326(old), projectile326(old)]))
  await wait(() => f.received.slice(before).some(p => p.equals(projectile326(old))))
  assert.deepEqual([...f.client.tswebManaged.projectiles.keys()], [String(current)])
  const own = Array.from({ length: 5000 }, (_, i) => projectile326(projectileKey(0, 60, i)))
  f.socket.write(Buffer.concat(own))
  await wait(() => hall.packets.some(p => p.equals(own.at(-1))))
  assert.equal(f.socket.destroyed, false)
  assert.equal(f.client.tswebManaged.projectiles.size, 2)
  const start = f.received.length
  f.runtime.clearProjectiles(f.client)
  await wait(() => f.received.slice(start).filter(p => p[2] === 29).length === 2)
  assert.deepEqual(f.received.slice(start).filter(p => p[2] === 29).map(p => p.readUInt32LE(3)).sort((a,b) => a-b), [current, projectileKey(0, 60, 4999)].sort((a,b) => a-b))
  assert.equal(f.client.tswebManaged.projectiles.allocatedBytes, 0)
})

test('Terraria326 relays real projectile layouts and silently clears exact generation keys on switch', async t => {
  const hall = await backend(t), world = await backend(t)
  const f = await fixture(t, [target('hall', hall.port), target('world', world.port, false)], 'hall', { gameVersion: 'Terraria326', connectTimeoutMs: 5000 })
  await finishMaintenanceBackend(f, hall)
  const received = []; frames(f.socket, packet => received.push(Buffer.from(packet)))
  const keys = [projectileKey(0, 51, 1), projectileKey(0, 51, 2), projectileKey(255, 999, 16383)]
  const sent = [projectile326(keys[0]), projectile326(keys[1], { type: 768, x: 300, flags: 127, flags2: 1 })]
  // Modern type 256's high byte looks like old ai0 flags; the old parser drops it.
  f.socket.write(Buffer.concat(sent))
  await wait(() => hall.packets.filter(p => p[2] === 27).length === 2)
  assert.deepEqual(hall.packets.filter(p => p[2] === 27), sent)
  const serverProjectile = projectile326(keys[2], { type: 1, x: 500 })
  hall.connections[0].write(serverProjectile)
  await wait(() => received.some(p => p.equals(serverProjectile)))
  assert.equal(f.client.tswebManaged.projectiles.size, 2, 'a reused source slot retains only its current generation')
  hall.connections[0].write(destroy326(keys[0]))
  await wait(() => received.some(p => p.equals(destroy326(keys[0]))))
  assert.equal(f.client.tswebManaged.projectiles.size, 2, 'late destruction must not erase the current generation')
  // Truncated and extra-field frames must not become a blanket parse bypass.
  f.socket.write(Buffer.concat([frame(27, sent[0].subarray(3, -1)), frame(27, Buffer.concat([sent[0].subarray(3), Buffer.from([0])])), frame(29, Buffer.alloc(3))]))
  f.socket.write(Buffer.from([5, 0, 70, 0, 0]))
  await wait(() => hall.packets.some(p => p[2] === 70))
  assert.equal(hall.packets.filter(p => p[2] === 27).length, 2)
  assert.equal(hall.packets.filter(p => p[2] === 29).length, 0)
  received.length = 0
  const pending = f.runtime.switch(f.client.ID, 'world')
  await wait(() => world.hellos.length === 1)
  await finishMaintenanceBackend(f, world, pending)
  await wait(() => received.filter(p => p[2] === 29).length === 2)
  assert.deepEqual(received.filter(p => p[2] === 29).map(p => p.toString('hex')).sort(), [destroy326(keys[1], NaN, NaN), destroy326(keys[2], NaN, NaN)].map(p => p.toString('hex')).sort())
  assert.equal(f.client.tswebManaged.projectiles.size, 0)
})

for (const version of ['Terraria319', 'Terraria326']) test(`${version} clears departed players before slot reuse and keeps other owners intact`, async t => {
  const hall = await backend(t)
  const f = await fixture(t, [target('hall', hall.port)], 'hall', { gameVersion: version, connectTimeoutMs: 5000 })
  await finishMaintenanceBackend(f, hall)
  const make = (owner, index, generation, type) => version === 'Terraria326'
    ? projectile326(projectileKey(owner, index, generation), { type, flags: 16 })
    : ProjectileSyncPacket.toBuffer({ projectileId: index, owner, x: 100, y: 200, vx: 0, vy: 0, projectileType: type, damage: 100, ai: [undefined, undefined, undefined] })._0
  const old = [make(2, 51, 1, 18), make(2, 52, 2, 960), make(2, 53, 3, 623)]
  const survivor = make(3, 51, 4, 623), serverOwned = make(255, 51, 5, 1)
  hall.connections[0].write(Buffer.concat([frame(14, Buffer.from([2, 1])), ...old, survivor, serverOwned]))
  await wait(() => f.client.tswebManaged.projectiles.size === 5)
  const start = f.received.length
  hall.connections[0].write(Buffer.concat([frame(14, Buffer.from([2, 0])), frame(14, Buffer.from([2, 1]))]))
  await wait(() => f.received.slice(start).filter(p => p[2] === 14).length === 2)
  const output = f.received.slice(start), removals = output.filter(p => p[2] === 29)
  assert.equal(removals.length, 3, 'old pets and the damaging guardian must disappear before the new occupant is active')
  assert.ok(output.indexOf(removals.at(-1)) < output.findIndex(p => p[2] === 14 && p[4] === 1))
  assert.equal(f.client.tswebManaged.projectiles.size, 2)
  if (version === 'Terraria326') {
    assert.deepEqual(removals.map(p => p.readUInt32LE(3)), old.map(p => p.readUInt32LE(3)))
    assert.ok(removals.every(p => Number.isNaN(p.readFloatLE(7)) && Number.isNaN(p.readFloatLE(11))), 'cleanup must not execute Kill and spawn secondary damage')
  } else assert.deepEqual(removals.map(p => [p[5], p.readInt16LE(3)]), [[2, 51], [2, 52], [2, 53]])
})

test('Terraria326 slot reassignment removes previous world entities before promoting a former remote owner to self', async t => {
  const hall = await backend(t)
  const f = await fixture(t, [target('hall', hall.port)], 'hall', { gameVersion: 'Terraria326', connectTimeoutMs: 5000 })
  await finishMaintenanceBackend(f, hall)
  const key = projectileKey(7, 44, 16383)
  hall.connections[0].write(projectile326(key, { type: 623, flags: 16 }))
  await wait(() => f.client.tswebManaged.projectiles.size === 1)
  const start = f.received.length
  hall.connections[0].write(Buffer.from([5, 0, 3, 7, 0]))
  await wait(() => f.client.player.id === 7 && f.received.slice(start).some(p => p[2] === 3))
  const output = f.received.slice(start)
  assert.equal(output[0][2], 29)
  assert.equal(output[0].readUInt32LE(3), key)
  assert.ok(Number.isNaN(output[0].readFloatLE(7)))
  assert.equal(f.client.tswebManaged.projectiles.size, 0)
})

test('Terraria326 coalesced spawn, leave and slot reuse cannot resurrect an old pet after cleanup', async t => {
  const hall = await backend(t)
  const f = await fixture(t, [target('hall', hall.port)], 'hall', { gameVersion: 'Terraria326', connectTimeoutMs: 5000 })
  await finishMaintenanceBackend(f, hall)
  const oldKey = projectileKey(2, 51, 1), newKey = projectileKey(2, 51, 2)
  const batch = [frame(14, Buffer.from([2, 1])), projectile326(oldKey, { type: 623, flags: 16 }), frame(14, Buffer.from([2, 0])), frame(14, Buffer.from([2, 1])), projectile326(newKey, { type: 18 })]
  const start = f.received.length
  hall.connections[0].write(Buffer.concat(batch))
  await wait(() => f.received.slice(start).some(p => p.equals(batch.at(-1))))
  const active = new Map()
  for (const p of f.received.slice(start)) {
    if (p[2] === 27) active.set(p.readUInt32LE(3), p)
    if (p[2] === 29) active.delete(p.readUInt32LE(3))
  }
  assert.deepEqual([...active.keys()], [newKey], 'client finishes with the new player pet only')
  assert.deepEqual([...f.client.tswebManaged.projectiles.keys()], [String(newKey)])
})

for (const version of ['Terraria319', 'Terraria326']) for (const slot of [0, 7]) test(`${version} slot ${slot} rejects foreign-owner and in-flight projectile traffic before it can reach another world`, async t => {
  const nextSlot = slot === 0 ? 7 : 0
  const hall = await backend(t, { slot }), world = await backend(t, { slot: nextSlot })
  const f = await fixture(t, [target('hall', hall.port), target('world', world.port, false)], 'hall', { gameVersion: version, connectTimeoutMs: 5000 })
  await finishMaintenanceBackend(f, hall)
  const make = (owner, index) => version === 'Terraria326'
    ? projectile326(projectileKey(owner, index, 2), { type: 623, flags: 16 })
    : ProjectileSyncPacket.toBuffer({ projectileId: index, owner, x: 100, y: 200, vx: 0, vy: 0, projectileType: 623, damage: 100, ai: [undefined, undefined, undefined] })._0
  const foreign = make(nextSlot, 45), own = make(slot, 46), duringSwitch = make(slot, 47)
  f.socket.write(Buffer.concat([foreign, own, frame(70, Buffer.alloc(2))]))
  await wait(() => hall.packets.some(p => p[2] === 70))
  assert.equal(hall.packets.some(p => p.equals(foreign)), false)
  assert.equal(hall.packets.some(p => p.equals(own)), true)
  assert.equal(f.client.tswebManaged.projectiles.size, 1)
  const pending = f.runtime.switch(f.client.ID, 'world')
  await wait(() => world.hellos.length === 1)
  const start = f.received.length
  f.socket.write(duringSwitch)
  await wait(() => f.received.slice(start).some(p => p[2] === 29))
  assert.equal(f.client.tswebManaged.projectiles.size, 0)
  await finishMaintenanceBackend(f, world, pending)
  assert.equal(world.packets.some(p => p.equals(duringSwitch) || p.equals(own) || p.equals(foreign)), false)
  assert.equal(f.client.player.id, nextSlot)
  const fresh = make(nextSlot, 48), staleOwner = make(slot, 49)
  f.socket.write(Buffer.concat([staleOwner, fresh, frame(70, Buffer.alloc(2))]))
  await wait(() => world.packets.some(p => p[2] === 70))
  assert.ok(world.packets.some(p => p.equals(fresh)), 'the new assigned owner is forwarded without rewriting')
  assert.equal(world.packets.some(p => p.equals(staleOwner)), false, 'the old owner cannot damage through the new connection')
})

test('Terraria326 NPC tracking keeps byte slots and current generations through reuse and switch cleanup', async t => {
  const hall = await backend(t), world = await backend(t)
  const f = await fixture(t, [target('hall', hall.port), target('world', world.port, false)], 'hall', { gameVersion: 'Terraria326', connectTimeoutMs: 5000 })
  await finishMaintenanceBackend(f, hall)
  const received = []; frames(f.socket, packet => received.push(Buffer.from(packet)))
  const updates = [npc326(42, 127), npc326(42, 128, { optional: true }), npc326(199, 255, { type: 46, maxLife: true, releaseOwner: 0 })]
  hall.connections[0].write(Buffer.concat(updates))
  await wait(() => received.filter(p => p[2] === 23).length === updates.length)
  assert.deepEqual(received.filter(p => p[2] === 23), updates)
  const tracked = f.client.server.entityTracking.NPCs.filter(Boolean)
  assert.deepEqual(tracked.map(npc => [npc.index, npc.generation]), [[42, 128], [199, 255]])
  // Match the client's ordered slot replacement after death and reuse.
  hall.connections[0].write(Buffer.concat([npc326(42, 128, { life: 0 }), npc326(42, 129), npc326(199, 255, { life: -1 }), npc326(1, 2)]))
  await wait(() => received.filter(p => p[2] === 23).length === 7)
  assert.deepEqual(f.client.server.entityTracking.NPCs.filter(Boolean).map(npc => [npc.index, npc.generation]), [[1, 2], [42, 129]])
  received.length = 0
  const pending = f.runtime.switch(f.client.ID, 'world')
  await wait(() => world.hellos.length === 1)
  await finishMaintenanceBackend(f, world, pending)
  const cleared = received.filter(p => p[2] === 23)
  assert.deepEqual(cleared.map(p => [p[3], p[4]]), [[1, 2], [42, 129]])
  for (const packet of cleared) {
    assert.equal(packet.readInt16LE(25), 0)
    assert.equal(packet[27], 1); assert.equal(packet.readInt8(28), 0)
  }
})

test('Terraria326 forwards independent gameplay fixtures without changing native bytes', async t => {
  const hall = await backend(t)
  const f = await fixture(t, [target('hall', hall.port)], 'hall', { gameVersion: 'Terraria326', connectTimeoutMs: 5000 })
  await finishMaintenanceBackend(f, hall)
  const fixtures = gameplay326(), received = []
  frames(f.socket, packet => received.push(Buffer.from(packet)))
  const before = hall.packets.length
  f.socket.write(Buffer.concat(fixtures.map(row => row.data)))
  // A catch frame is an ordered TCP barrier for the entire gameplay batch.
  const barrier = Buffer.from([5, 0, 70, 199, 0]); f.socket.write(barrier)
  await wait(() => hall.packets.slice(before).some(p => p.equals(barrier)))
  const forwarded = hall.packets.slice(before)
  for (const { name, data } of fixtures) assert.ok(forwarded.some(p => p.equals(data)), `${name} must reach the backend unchanged`)
  assert.deepEqual(forwarded, [...fixtures.map(row => row.data), barrier])
  // Server-only ack and quick-stack blocked-chest list are not client requests.
  const serverPackets = [frame(162), frame(85, Buffer.from([2, 0, 0, 0, 1, 0, 2, 0]))]
  hall.connections[0].write(Buffer.concat([...serverPackets, ...fixtures.map(row => row.data)]))
  await wait(() => received.some(p => p.equals(fixtures.at(-1).data)))
  for (const data of [...serverPackets, ...fixtures.map(row => row.data)]) assert.ok(received.some(p => p.equals(data)), `server frame ${data[2]} must reach the client unchanged`)
})

async function finishMaintenanceBackend(f, server, pending) {
  await wait(() => f.client.tswebManaged.ack)
  f.socket.write(Buffer.from([3, 0, 6]))
  await wait(() => [1, 2, 3].includes(f.client.state))
  server.connections.at(-1).write(mapAndSpawn())
  await wait(() => f.runtime.sessions()[0]?.connected)
  f.socket.write(spawn(f.client.player.id))
  if (pending) await pending
  else await wait(() => f.runtime.sessions()[0]?.transfer?.result === 'completed')
}

async function maintenanceResident(f, received, slot = f.client.player.id) {
  await wait(() => received.some(p => p[2] === 49))
  f.socket.write(spawn(slot))
  await wait(() => f.runtime.sessions()[0]?.maintenanceTargetId && f.runtime.sessions()[0]?.connected)
  assert.equal(f.socket.destroyed, false)
  assert.equal(f.runtime.sessions()[0].verifying, false)
}
async function enterCaptcha(t, worlds, extra = {}) {
  const result = await fixture(t, worlds, 'hall', { captchaEnabled: true, gameVersion: 'Terraria326', connectTimeoutMs: 5000, routingMode: 'fill', ...extra })
  const received = [], messages = []
  frames(result.socket, packet => {
    received.push(Buffer.from(packet))
    if (packet[2] === 82 && packet.readUInt16LE(3) === 1) {
      const parsed = Parser.parse(packet, true)
      if (parsed.TAG === 'Ok' && parsed._0.TAG === 'NetModuleLoad' && parsed._0._0.TAG === 'ServerText') messages.push(parsed._0._0._1.text)
    }
  })
  await wait(() => result.client.version === (extra.gameVersion ?? 'Terraria326'))
  result.socket.write(Buffer.from([3, 0, 6])); await wait(() => received.some(p => p[2] === 7))
  result.socket.write(new PacketWriter().setType(8).packInt32(-1).packInt32(-1).packByte(0).data)
  await wait(() => received.some(p => p[2] === 49))
  assert.ok(!received.some(p => p[2] === 129), 'connection completion must wait for the client spawn acknowledgement')
  result.socket.write(spawn(0)); await wait(() => messages.some(message => /验证码：\d{6}/.test(message)))
  const completedAt = received.findIndex(p => p[2] === 129)
  assert.ok(completedAt >= 0, 'real clients need FinishedConnectingToServer to leave the tile-loading screen')
  assert.deepEqual(received[completedAt], Buffer.from([3, 0, 129]))
  assert.ok(completedAt > received.findIndex(p => p[2] === 49), 'spawn instruction precedes connection completion')
  assert.ok(completedAt < received.findIndex(p => p[2] === 82 && p.readUInt16LE(3) === 1), 'finish loading before displaying the captcha')
  const code = messages.find(message => /验证码：\d{6}/.test(message)).match(/验证码：(\d{6})/)[1]
  return { ...result, received, messages, code }
}

test('custom captcha without validated terrain rejects configuration before opening a listener', async t => {
  const runtime = new Runtime(); t.after(() => runtime.close())
  await assert.rejects(runtime.configure({ captchaEnabled: true, captchaWorld: { source: 'trb' }, listenHost: '127.0.0.1', listenPort: 0, targets: [] }), /尚未完成校验/)
  assert.equal(runtime.listener, null)
  assert.equal(runtime.config, undefined)
})

test('captcha uses a virtual world with real terrain and opens no backend before a correct private answer', async t => {
  const hall = await backend(t), world = await backend(t)
  const f = await enterCaptcha(t, [target('hall', hall.port), target('world', world.port, false)])
  assert.equal(hall.connections.length, 0); assert.equal(world.connections.length, 0)
  assert.equal(f.runtime.sessions()[0].verifying, true); assert.equal(f.runtime.sessions()[0].targetId, '')
  assert.equal(f.runtime.entryRouter.count(target('hall', hall.port), f.runtime.clients), 0)
  await assert.rejects(f.runtime.switch(f.client.ID, 'world'), /验证码/)
  const info = Parser.parse(f.received.find(p => p[2] === 7), true)
  assert.equal(info.TAG, 'Ok'); assert.equal(info._0._0.worldName, '维度 · 入服验证')
  assert.equal(info._0._0.maxTilesX, 8400); assert.equal(info._0._0.maxTilesY, 2400)
  const reencoded = WorldInfoPacket.toBuffer(info._0._0)
  assert.equal(reencoded.TAG, 'Ok')
  assert.deepEqual(f.received.find(p => p[2] === 7).subarray(reencoded._0.length), Buffer.alloc(4), '326 dungeon coordinates required by the real client')
  assert.equal(info._0._0.eventInfo.serverSidedCharacters, false)
  const sections = f.received.filter(p => p[2] === 10)
  assert.equal(sections.length, 24)
  for (const packet of sections) {
    const raw = inflateRawSync(packet.subarray(3))
    assert.equal(raw.readInt16LE(8), 200); assert.equal(raw.readInt16LE(10), 150)
    let offset = 12
    for (let row = raw.readInt32LE(4); row < raw.readInt32LE(4) + 150; row++) {
      const header = raw[offset++]
      assert.equal(header, row < 250 ? 0x40 : 0x42)
      if (header & 2) assert.equal(raw[offset++], 1)
      assert.equal(raw[offset++], 199)
    }
    assert.deepEqual(raw.subarray(offset), Buffer.alloc(6), 'empty chest/sign/entity lists')
  }
  const drops = [new PacketWriter().setType(17).packByte(1).packInt16(600).packInt16(250).packInt16(0).packByte(0).data, wire(32700, 'forged'), Buffer.from([5, 0, 70, 42, 0]), projectile326(projectileKey(0, 51, 2)), destroy326(projectileKey(0, 51, 2))]
  f.socket.write(Buffer.concat([...drops, chat(f.code)]))
  await wait(() => f.client.tswebManaged.ack)
  assert.equal(f.runtime.sessions()[0].verifying, false)
  assert.equal(hall.connections.length, 1); assert.equal(world.connections.length, 0)
  assert.ok(hall.packets.every(p => p[2] !== 82 && !drops.some(d => d.equals(p))), 'verification and discarded gameplay never reach the backend')
  assert.ok(!Object.hasOwn(f.runtime.sessions()[0], 'code'))
  f.socket.write(Buffer.from([3, 0, 6])); await wait(() => f.client.state === 2)
  hall.connections[0].write(mapAndSpawn()); await wait(() => f.runtime.sessions()[0].connected)
  f.socket.write(spawn(0)); await wait(() => f.runtime.sessions()[0].transfer.result === 'completed')
  f.socket.write(chat('正式世界的正常聊天'))
  await wait(() => hall.packets.some(p => p.equals(chat('正式世界的正常聊天'))))
  assert.ok(!hall.packets.some(p => p.equals(chat(f.code))))
})

test('captcha finishes client world preparation once, without restarting admission on repeated spawn', async t => {
  const hall = await backend(t)
  const f = await enterCaptcha(t, [target('hall', hall.port)])
  f.socket.write(Buffer.concat([spawn(0), spawn(0)]))
  await delay(50)
  assert.equal(f.received.filter(p => p[2] === 129).length, 1)
  assert.equal(f.messages.length, 1)
  assert.equal(hall.connections.length, 0)
  assert.equal(f.runtime.sessions()[0].verifying, true)
  f.socket.write(chat(f.code))
  await wait(() => f.client.tswebManaged.ack)
  assert.equal(f.runtime.sessions()[0].verifying, false)
})

test('custom TRB terrain reaches both supported clients, stays isolated and survives a hot world change during verification', async t => {
  const file = buildingFile(20, 12, (raw, i, x, y) => { raw.fill(0, i, i + 14); if (y === 11) { raw.writeUInt16LE(0x20, i + 5); raw.writeUInt16LE(1, i) } })
  const prepared = prepareCaptchaBuilding(file.bytes, { spawnX: 5, spawnY: 10 })
  for (const gameVersion of ['Terraria319', 'Terraria326']) {
    const hall = await backend(t)
    const f = await enterCaptcha(t, [target('hall', hall.port)], { captchaPreparedWorld: prepared, gameVersion })
    const info = Parser.parse(f.received.find(p => p[2] === 7), true)
    assert.equal(info.TAG, 'Ok'); assert.equal(info._0._0.spawnX, prepared.originX + 5); assert.equal(info._0._0.spawnY, prepared.originY + 10)
    assert.equal(info._0._0.maxTilesX, 8400); assert.equal(info._0._0.maxTilesY, 2400)
    assert.deepEqual(f.received.filter(p => p[2] === 10), prepared.sections.map(data => Buffer.from(data, 'base64')))
    assert.equal(hall.connections.length, 0)
    const oldTerrain = f.client.tswebManaged.isolation.terrain
    await f.runtime.configure({ ...f.runtime.config, revision: 2, captchaPreparedWorld: undefined })
    assert.equal(f.client.tswebManaged.isolation.terrain, oldTerrain)
    assert.notEqual(f.runtime.captchaTerrain, oldTerrain)
    assert.equal(f.runtime.sessions()[0].verifying, true)
    f.socket.write(chat(f.code)); await wait(() => f.client.tswebManaged.ack)
    assert.ok(!hall.packets.some(p => p[2] === 82))
    f.socket.write(Buffer.from([3, 0, 6])); await wait(() => f.client.state === 2)
    hall.connections[0].write(mapAndSpawn()); await wait(() => f.runtime.sessions()[0].connected)
    f.socket.write(spawn(0)); await wait(() => f.runtime.sessions()[0].transfer.result === 'completed')
    await f.runtime.close()
  }
})

function largeCaptchaTerrain() {
  const file = buildingFile(200, 150, (raw, i) => {
    randomFillSync(raw, i, 14); raw.writeUInt16LE(21, i); raw.writeUInt16LE(366, i + 2)
    raw.writeUInt16LE(0x20 | (raw[i + 5] & 31), i + 5)
  })
  const prepared = prepareCaptchaBuilding(file.bytes)
  // Reuse valid, complex tile blocks to exercise >8 MiB without spending the
  // test's time compiling a million tiles. All frames retain their valid wire format.
  const bytes = prepared.sections.reduce((sum, data) => sum + Buffer.from(data, 'base64').length, 0)
  prepared.sections = Array.from({ length: Math.ceil(12 * 1024 * 1024 / bytes) }, () => prepared.sections).flat()
  return prepared
}

test('captcha streams more than 8 MiB with bounded backpressure and requests spawn only after every section', async t => {
  const hall = await backend(t), prepared = largeCaptchaTerrain()
  const f = await fixture(t, [target('hall', hall.port)], 'hall', { captchaEnabled: true, captchaPreparedWorld: prepared, gameVersion: 'Terraria326' })
  const received = []; frames(f.socket, p => received.push(Buffer.from(p)))
  await wait(() => f.client.version === 'Terraria326')
  f.socket.write(Buffer.from([3, 0, 6])); await wait(() => received.some(p => p[2] === 7))
  let peakQueued = 0
  const send = f.client.sendDirect.bind(f.client)
  f.client.sendDirect = data => { send(data); peakQueued = Math.max(peakQueued, f.client.socket.writableLength) }
  f.socket.pause()
  f.socket.write(new PacketWriter().setType(8).packInt32(-1).packInt32(-1).packByte(0).data)
  const gate = f.client.tswebManaged.isolation
  await wait(() => gate.sectionIndex > 0)
  assert.equal(gate.phase, 'sending')
  assert.ok(gate.sectionIndex < prepared.sections.length)
  f.client.handleDataSend(spawn(0))
  assert.equal(gate.phase, 'sending', 'early spawn cannot skip pending terrain')
  assert.equal(f.client.disconnecting, false)
  f.socket.resume()
  await wait(() => received.some(p => p[2] === 49))
  assert.deepEqual(received.filter(p => p[2] === 10), prepared.sections.map(data => Buffer.from(data, 'base64')))
  assert.ok(peakQueued < 512 * 1024, `queued ${peakQueued} bytes`)
  assert.equal(gate.phase, 'tiles')
  assert.equal(hall.connections.length, 0)
  f.socket.write(spawn(0)); await wait(() => received.some(p => p[2] === 129))
  assert.equal(f.client.disconnecting, false)
  assert.equal(gate.phase, 'answer')
})

test('closing captcha during terrain backpressure removes drain work and sends no further sections', async t => {
  const hall = await backend(t), prepared = largeCaptchaTerrain()
  const f = await fixture(t, [target('hall', hall.port)], 'hall', { captchaEnabled: true, captchaPreparedWorld: prepared, gameVersion: 'Terraria326' })
  const received = []; frames(f.socket, p => received.push(p[2]))
  await wait(() => f.client.version === 'Terraria326')
  f.socket.write(Buffer.from([3, 0, 6])); await wait(() => received.includes(7))
  f.socket.pause()
  f.socket.write(new PacketWriter().setType(8).packInt32(-1).packInt32(-1).packByte(0).data)
  const gate = f.client.tswebManaged.isolation
  await wait(() => !!gate.drainHandler)
  const queued = gate.sectionIndex, handler = gate.drainHandler
  await f.runtime.close()
  assert.equal(gate.active, false)
  assert.equal(gate.drainHandler, null)
  assert.equal(gate.terrainTask, null)
  assert.ok(!f.client.socket.listeners('drain').includes(handler))
  f.client.socket.emit('drain'); await delay(25)
  assert.equal(gate.sectionIndex, queued)
  assert.equal(hall.connections.length, 0)
})

test('captcha handoff isolates later chat batches until the real backend finishes its handshake', async t => {
  const hall = await backend(t)
  const f = await enterCaptcha(t, [target('hall', hall.port)])
  f.socket.write(chat(f.code)); await wait(() => f.client.tswebManaged.ack)
  assert.ok(f.messages.some(m => m.includes('正在连接默认世界')))
  for (const text of [f.code, 'hello-before-spawn', '/login private-test-value']) {
    f.socket.write(chat(text))
    await delay(25)
  }
  const gameplay = new PacketWriter().setType(17).packByte(1).packInt16(600).packInt16(250).packInt16(0).packByte(0).data
  f.socket.write(gameplay); await delay(25)
  assert.ok(!hall.packets.some(p => p[2] === 82), 'even later TCP reads must not leak verification/early chat')
  assert.ok(!hall.packets.some(p => p.equals(gameplay)), 'virtual world gameplay must not interrupt the new login')
  f.socket.write(Buffer.from([3, 0, 6])); await wait(() => f.client.state === 2)
  hall.connections[0].write(mapAndSpawn()); await wait(() => f.runtime.sessions()[0].connected)
  f.socket.write(spawn(0)); await wait(() => f.runtime.sessions()[0].transfer.result === 'completed')
  f.socket.write(chat('hello-after-spawn'))
  await wait(() => hall.packets.some(p => p.equals(chat('hello-after-spawn'))))
  f.socket.write(gameplay); await wait(() => hall.packets.some(p => p.equals(gameplay)))
  assert.equal(f.client.disconnecting, false)
})

test('captcha handoff preserves every split of the following TCP frame through the backend handshake', async t => {
  const hall = await backend(t)
  const health = Buffer.from([8, 0, 16, 0, 100, 0, 100, 0])
  for (let split = 1; split < health.length; split++) {
    const f = await enterCaptcha(t, [target('hall', hall.port)])
    const start = hall.packets.length
    f.client.handleDataSend(Buffer.concat([chat(f.code), health.subarray(0, split)]))
    assert.deepEqual(f.client.bufferPacket, health.subarray(0, split))
    await wait(() => f.client.tswebManaged.ack)
    f.client.handleDataSend(Buffer.concat([health.subarray(split), Buffer.from([3, 0, 6])]))
    await wait(() => hall.packets.slice(start).some(p => p[2] === 6))
    assert.equal(f.client.bufferPacket.length, 0)
    const connection = hall.connections.at(-1)
    connection.write(mapAndSpawn()); await wait(() => f.runtime.sessions()[0].connected)
    f.socket.write(spawn(0)); await wait(() => f.runtime.sessions()[0].transfer.result === 'completed')
    assert.equal(f.client.disconnecting, false)
    await f.runtime.close()
  }
})

test('captcha password challenge uses private chat, sends only one password packet and keeps commands and later chat isolated', async t => {
  const hall = await backend(t, { password: true }), world = await backend(t)
  const f = await enterCaptcha(t, [target('hall', hall.port), target('world', world.port, false)], { connectTimeoutMs: 100 })
  const events = []; f.runtime.notify = event => events.push(event)
  f.socket.write(chat(f.code))
  await wait(() => f.client.tswebManaged.passwordChatPending && f.messages.some(m => m.includes('【世界密码】')))
  assert.ok(!f.received.some(p => p[2] === 37), 'native password dialog is hidden after entering the virtual world')
  await delay(150)
  assert.equal(f.client.disconnecting, false, 'password entry has its own bounded human input deadline')
  assert.equal(hall.connections.length, 1); assert.equal(world.connections.length, 0)
  const password = '/world secret-test-password', response = new PacketWriter().setType(38).packString(password).data
  f.socket.write(Buffer.concat([chat(password), chat('private-following-chat')]))
  await wait(() => f.client.tswebManaged.ack)
  assert.deepEqual(hall.packets.filter(p => p[2] === 38), [response])
  assert.ok(!hall.packets.some(p => p[2] === 82 || p[2] === 25))
  assert.equal(world.connections.length, 0, 'a password starting with a command must never run a command')
  assert.equal(f.client.tswebManaged.passwordChatPending, false)
  assert.ok(!JSON.stringify({ sessions: f.runtime.sessions(), events, messages: f.messages }).includes(password))
  f.socket.write(Buffer.from([3, 0, 6])); await wait(() => f.client.state === 2)
  hall.connections[0].write(mapAndSpawn()); await wait(() => f.runtime.sessions()[0].connected)
  f.socket.write(spawn(0)); await wait(() => f.runtime.sessions()[0].transfer.result === 'completed')
  f.socket.write(chat('normal-chat-after-password'))
  await wait(() => hall.packets.some(p => p.equals(chat('normal-chat-after-password'))))
})

test('captcha password wait still accepts a native password packet without exposing later chat', async t => {
  const hall = await backend(t, { password: true })
  const f = await enterCaptcha(t, [target('hall', hall.port)])
  f.socket.write(chat(f.code)); await wait(() => f.client.tswebManaged.passwordChatPending)
  const response = new PacketWriter().setType(38).packString('native-private-password').data
  f.socket.write(Buffer.concat([response, chat('do-not-forward')]))
  await wait(() => f.client.tswebManaged.ack)
  assert.deepEqual(hall.packets.filter(p => p[2] === 38), [response])
  assert.ok(!hall.packets.some(p => p[2] === 82))
  assert.equal(f.client.tswebManaged.passwordPending, false)
  assert.equal(f.client.tswebManaged.passwordChatPending, false)
})

test('captcha password wait expires after 60 seconds without rerouting or accepting later input', async t => {
  const hall = await backend(t, { password: true }), world = await backend(t)
  const f = await enterCaptcha(t, [target('hall', hall.port), target('world', world.port)])
  t.mock.timers.enable({ apis: ['setTimeout'] })
  try {
    f.socket.write(chat(f.code)); await wait(() => f.client.tswebManaged.passwordChatPending)
    t.mock.timers.tick(59999)
    assert.equal(f.client.disconnecting, false)
    t.mock.timers.tick(1)
    assert.equal(f.client.disconnecting, true)
    assert.equal(world.connections.length, 0)
    assert.ok(!hall.packets.some(p => p[2] === 38))
  } finally { t.mock.timers.reset() }
})

test('captcha password input rejects malformed and non-Say chat without forwarding or running commands', async t => {
  for (const input of [chat('private-password', 'Party'), Buffer.from([6, 0, 82, 1, 0, 255])]) {
    const hall = await backend(t, { password: true })
    const f = await enterCaptcha(t, [target('hall', hall.port)])
    f.socket.write(chat(f.code)); await wait(() => f.client.tswebManaged.passwordChatPending)
    f.socket.write(input); await once(f.socket, 'close')
    assert.equal(f.client.disconnecting, true)
    assert.ok(!hall.packets.some(p => [25, 38, 82].includes(p[2])))
  }
})

test('captcha rejects wrong chat, commands, non-Say chat and malformed text without opening any backend', async t => {
  for (const kind of ['wrong', 'command', 'other-channel', 'malformed', 'correct-then-command']) {
    const hall = await backend(t)
    const f = await enterCaptcha(t, [target('hall', hall.port)])
    const wrong = chat(f.code === '000000' ? '000001' : '000000')
    const input = kind === 'command' ? chat('/hall') : kind === 'other-channel' ? chat(f.code, 'Party') : kind === 'malformed' ? Buffer.from([6, 0, 82, 1, 0, 255]) : kind === 'correct-then-command' ? Buffer.concat([chat(f.code), chat('/hall')]) : wrong
    // Deterministic coalescing also ensures valid-answer + wrong-chat cannot escape.
    f.client.handleDataSend(input)
    assert.equal(f.client.disconnecting, true)
    await once(f.socket, 'close')
    assert.equal(hall.connections.length, 0)
  }
})

test('captcha expires after 20 seconds; gameplay and repeat spawn do not extend its deadline', async t => {
  const hall = await backend(t)
  const f = await enterCaptcha(t, [target('hall', hall.port)])
  // Re-arm through a new connection under mocked time so no real 20s delay is needed.
  await f.runtime.close()
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const second = await enterCaptcha(t, [target('hall', hall.port)])
  t.mock.timers.tick(19999)
  second.client.handleDataSend(spawn(0))
  assert.equal(second.client.disconnecting, false)
  t.mock.timers.tick(1)
  assert.equal(second.client.disconnecting, true)
  assert.equal(second.client.tswebManaged.isolation.active, false)
  assert.equal(hall.connections.length, 0)
  t.mock.timers.reset()
})

test('captcha close releases pending admission and hot disabling applies only to new arrivals', async t => {
  const hall = await backend(t)
  const f = await enterCaptcha(t, [target('hall', hall.port)])
  await f.runtime.configure({ ...f.runtime.config, revision: 2, captchaEnabled: false })
  assert.equal(f.runtime.sessions()[0].verifying, true)
  assert.equal(hall.connections.length, 0)
  f.socket.destroy(); await wait(() => f.runtime.sessions().length === 0)
  assert.equal(f.client.tswebManaged.isolation.active, false)
  assert.equal(hall.connections.length, 0)
})

test('captcha rejects a late correct answer even before its timeout callback has executed', async t => {
  const hall = await backend(t)
  const f = await enterCaptcha(t, [target('hall', hall.port)])
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  t.mock.timers.tick(20001)
  f.client.handleDataSend(chat(f.code))
  assert.equal(f.client.disconnecting, true)
  assert.equal(hall.connections.length, 0)
  t.mock.timers.reset()
})

test('captcha isolates concurrent sessions and requires verification again after reconnecting', async t => {
  const hall = await backend(t)
  const first = await enterCaptcha(t, [target('hall', hall.port)])
  const secondSocket = net.connect(first.runtime.listener.server.address().port, '127.0.0.1')
  secondSocket.on('error', () => {}); secondSocket.resume(); t.after(() => secondSocket.destroy())
  await once(secondSocket, 'connect')
  secondSocket.write(greeting('Terraria326'))
  await wait(() => first.runtime.clients.size === 2)
  const second = [...first.runtime.clients.values()].find(c => c !== first.client)
  assert.equal(first.runtime.sessions().filter(s => s.verifying).length, 2)
  first.socket.write(chat(first.code)); await wait(() => first.client.tswebManaged.ack)
  assert.equal(hall.connections.length, 1)
  assert.equal(second.tswebManaged.isolation.active, true)
  secondSocket.write(chat('/dimensions')); await once(secondSocket, 'close')
  assert.equal(hall.connections.length, 1)
  assert.equal(first.client.disconnecting, false)
  assert.equal(second.tswebManaged.isolation.active, false)
})

test('explicit pre-admission server-full code retries defaults; normal password challenge is forwarded without rerouting', async t => {
  const denied = await backend(t, { refuse: new NetworkText(2, 'Net.ServerFull') }), protectedWorld = await backend(t, { password: true })
  const { runtime, socket, client } = await fixture(t, [target('a', denied.port), target('b', protectedWorld.port)], '', { routingMode: 'fill' })
  await wait(() => protectedWorld.packets.some(p => p[2] === 1))
  await delay(650)
  assert.equal(client.server.name, 'b'); assert.equal(protectedWorld.connections.length, 1)
  assert.equal(client.tswebManaged.passwordPending, true)
  const reply = new PacketWriter().setType(38).packString('test-password').data
  socket.write(reply); await wait(() => client.tswebManaged.ack)
  assert.equal(protectedWorld.packets.find(p => p[2] === 38).toString('hex'), reply.toString('hex'))
  assert.equal(denied.connections.length, 1)
  assert.ok(!JSON.stringify(runtime.sessions()).includes('test-password'))
})

test('all explicitly full defaults exhaust once without a retry loop', async t => {
  const a = await backend(t, { refuse: new NetworkText(2, 'Net.ServerFull') }), b = await backend(t, { refuse: new NetworkText(2, 'Net.ServerFull') })
  const f = await fixture(t, [target('a', a.port), target('b', b.port)], '', { routingMode: 'fill' })
  await once(f.socket, 'close'); assert.equal(a.connections.length, 1); assert.equal(b.connections.length, 1)
})

test('initial invalid or missing bridge acknowledgements exclude that world and try the next default', async t => {
  for (const missing of [false, true]) {
    const rejected = await backend(t, missing ? { ack: false } : { bad: true }), good = await backend(t)
    const f = await fixture(t, [target('a', rejected.port), target('b', good.port)], '', { routingMode: 'fill' })
    await wait(() => rejected.hellos.length === 1)
    if (missing) {
      f.socket.write(Buffer.from([3, 0, 6])); await wait(() => f.client.state === 1)
      rejected.connections[0].write(mapAndSpawn())
    }
    await wait(() => good.hellos.length === 1 && f.client.tswebManaged.ack)
    assert.equal(f.client.server.name, 'b'); assert.equal(rejected.connections.length, 1)
    assert.equal(f.runtime.sessions()[0].connected, false)
    await f.runtime.close()
  }
})

test('onboarding probes real game handshake and rejects bad signatures; password is transient', async t => {
  const good = await backend(t), bad = await backend(t, { bad: true }), protectedWorld = await backend(t, { password: true })
  assert.equal((await probeBridge(target('hall', good.port), key, { version: 'Terraria319' })).verified, true)
  await assert.rejects(probeBridge(target('hall', bad.port), key, { version: 'Terraria319' }), /签名回执/)
  await assert.rejects(probeBridge(target('hall', protectedWorld.port), key, { version: 'Terraria319' }), /游戏服要求连接密码/)
  assert.equal((await probeBridge(target('hall', protectedWorld.port), key, { version: 'Terraria319', password: 'probe-password' })).verified, true)
})

test('real TCP greeting, signed bridge ACK, spoof rejection and shutdown release sockets', async t => {
  const hall = await backend(t); const { runtime, socket, client } = await fixture(t, [target('hall', hall.port)])
  await wait(() => client.tswebManaged.ack)
  assert.equal(hall.hellos[0].ip, '127.0.0.1'); assert.equal(hall.hellos[0].dimension, 'hall')
  assert.equal(client.version, 'Terraria319')
  socket.write(wire(32700, 'forged')); socket.write(wire(0, '1.2.3.4')); await delay(40)
  assert.equal(hall.packets.filter(p => p[2] === 67).length, 1)
  socket.write(Buffer.from([3, 0, 6])); await wait(() => client.state === 1)
  hall.connections[0].write(mapAndSpawn())
  await wait(() => runtime.sessions()[0]?.connected)
  assert.equal(runtime.sessions()[0].transfer.result, 'original_spawn_unconfirmed')
  client.getPacketHandler().handlePacket(client, { packetType: 12, data: spawn(0) })
  assert.equal(runtime.sessions()[0].transfer.c2sSpawnConfirmed, false, 'internally replayed spawn is not real ingress')
  socket.write(spawn(0)); await wait(() => runtime.sessions()[0].transfer.result === 'completed')
  assert.equal(client.tswebManaged.timer, null)
  await runtime.close(); await wait(() => hall.connections[0].destroyed); assert.equal(runtime.clients.size, 0)
})
test('renaming commands preserves live sessions and signing IDs, and later switches use new commands', async t => {
  const world = await backend(t), hall = await backend(t)
  const { runtime, socket, client } = await fixture(t, [target('world', world.port), target('hall', hall.port, false)])
  await wait(() => client.tswebManaged.ack)
  socket.write(Buffer.from([3, 0, 6])); await wait(() => client.state === 1)
  world.connections[0].write(mapAndSpawn()); await wait(() => runtime.sessions()[0]?.connected)
  socket.write(spawn(0)); await wait(() => runtime.sessions()[0].transfer.result === 'completed')
  const config = structuredClone(runtime.config); config.revision++; config.targets[0].command = 'world build'
  await runtime.configure(config)
  assert.equal(world.connections.length, 1); assert.equal(hall.connections.length, 0)
  assert.equal(runtime.sessions()[0].targetId, 'world'); assert.equal(runtime.sessions()[0].connected, true)
  assert.equal(runtime.routes.world, undefined)
  assert.equal((await runtime.switch(client.ID, 'world')).connected, true)
  assert.equal(world.connections.length, 1)
  const pending = runtime.switch(client.ID, 'hall')
  assert.equal(client.tswebManaged.targetId, 'hall', 'destination identity changes before socket close finishes')
  await wait(() => hall.hellos.length === 1 && client.tswebManaged.ack)
  hall.connections[0].write(mapAndSpawn()); await wait(() => runtime.sessions()[0]?.connected)
  socket.write(spawn(0)); await pending
  const packet = NetModuleLoadPacket.toBuffer({ TAG: 'ClientText', _0: 'Say', _1: '/WORLD  BUILD' })
  socket.write(packet._0); await wait(() => world.connections.length === 2 && client.tswebManaged.ack)
  assert.equal(world.hellos[1].dimension, 'world'); assert.equal(client.server.name, 'world build')
  assert.equal(runtime.sessions()[0].targetId, 'world')
})

test('no available defaults reject new arrivals while an established healthy world stays connected', async t => {
  const hall = await backend(t), world = await backend(t)
  const { runtime, socket, client } = await fixture(t, [target('world', world.port), target('hall', hall.port, false)])
  await wait(() => client.tswebManaged.ack)
  socket.write(Buffer.from([3, 0, 6])); await wait(() => client.state === 1)
  world.connections[0].write(mapAndSpawn()); await wait(() => runtime.sessions()[0]?.connected)
  socket.write(spawn(0)); await wait(() => runtime.sessions()[0].transfer.result === 'completed')
  const config = structuredClone(runtime.config); config.revision++
  config.targets[0].entry = false; config.targets[1].entry = true; config.targets[1].enabled = false
  await runtime.configure(config)
  assert.equal(runtime.chooseEntry(), null)
  const arrival = net.connect(runtime.listener.server.address().port, '127.0.0.1')
  t.after(() => arrival.destroy()); arrival.on('error', () => {}); arrival.resume()
  await once(arrival, 'close')
  assert.equal(socket.destroyed, false); assert.equal(runtime.sessions()[0].connected, true)
  assert.equal(runtime.clients.size, 1); assert.equal(world.connections.length, 1)
})

test('hall chat command reports same target and returns from another world', async t => {
  const hall = await backend(t), world = await backend(t)
  const { runtime, socket, client } = await fixture(t, [target('hall', hall.port), target('world', world.port, false)])
  await wait(() => client.tswebManaged.ack)
  socket.write(Buffer.from([3, 0, 6])); await wait(() => client.state === 1)
  hall.connections[0].write(mapAndSpawn()); await wait(() => runtime.sessions()[0]?.connected)
  socket.write(spawn(0)); await wait(() => runtime.sessions()[0].transfer.result === 'completed')
  const messages = []; client.sendChatMessage = message => messages.push(message)
  const say = text => {
    const packet = NetModuleLoadPacket.toBuffer({ TAG: 'ClientText', _0: 'Say', _1: text })
    assert.equal(packet.TAG, 'Ok'); socket.write(packet._0)
  }
  say('/hall'); await wait(() => messages.includes('你已在「hall」'))
  assert.equal(hall.connections.length, 1)
  say('/world'); await wait(() => world.hellos.length === 1 && client.tswebManaged.ack)
  assert.ok(messages.includes('正在前往「world」'))
  world.connections[0].write(mapAndSpawn()); await wait(() => runtime.sessions()[0]?.connected)
  socket.write(spawn(0)); await wait(() => runtime.sessions()[0].transfer.result === 'completed')
  say('/HALL\t'); await wait(() => hall.connections.length === 2 && client.tswebManaged.ack)
  assert.ok(messages.includes('正在前往「hall」'))
  hall.connections[1].write(mapAndSpawn()); await wait(() => runtime.sessions()[0]?.connected)
  assert.equal(runtime.sessions()[0].targetId, 'hall')
})

test('complete chat commands route distinct arguments; prefixes and extra arguments pass through unchanged', async t => {
  const hall = await backend(t), build = await backend(t), farm = await backend(t)
  const rows = [{ ...target('hall', hall.port), command: 'world' }, { ...target('build', build.port, false), command: 'world build' }, { ...target('farm', farm.port, false), command: 'world farm' }]
  const { runtime, socket, client } = await fixture(t, rows, 'hall', { connectTimeoutMs: 3000 })
  await wait(() => client.tswebManaged.ack); socket.write(Buffer.from([3, 0, 6])); await wait(() => client.state === 1)
  const finish = async server => {
    server.connections.at(-1).write(mapAndSpawn()); await wait(() => runtime.sessions()[0]?.connected)
    socket.write(spawn(0)); await wait(() => runtime.sessions()[0].transfer.result === 'completed')
  }
  await finish(hall)
  const say = text => {
    const packet = NetModuleLoadPacket.toBuffer({ TAG: 'ClientText', _0: 'Say', _1: text }); assert.equal(packet.TAG, 'Ok'); socket.write(packet._0); return packet._0
  }
  say('/WORLD \t BUILD  '); await wait(() => build.hellos.length === 1 && client.tswebManaged.ack)
  assert.equal(client.server.name, 'world build'); await finish(build)
  for (const text of ['/world build extra', '/world builder', '/world unknown']) {
    const original = say(text); await wait(() => build.packets.some(p => p.equals(original)))
    assert.equal(client.server.name, 'world build'); assert.equal(hall.connections.length, 1); assert.equal(farm.connections.length, 0)
  }
  say('/world farm'); await wait(() => farm.hellos.length === 1 && client.tswebManaged.ack)
  assert.equal(client.server.name, 'world farm'); await finish(farm)
  say('/world'); await wait(() => hall.connections.length === 2 && client.tswebManaged.ack)
  assert.equal(client.server.name, 'world')
})

test('wrong signed ACK fails closed and never reports connected', async t => {
  const hall = await backend(t, { bad: true }); const { runtime, socket } = await fixture(t, [target('hall', hall.port)])
  await once(socket, 'close'); assert.ok(runtime.sessions().every(row => !row.connected))
})
test('first backend refusal retries lobby with original greeting; no lobby disconnects', async t => {
  const hall = await backend(t)
  const probe = net.createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening'); const unused = probe.address().port; await new Promise(resolve => probe.close(resolve))
  const { runtime, client } = await fixture(t, [target('world', unused), target('hall', hall.port, false)])
  await wait(() => hall.hellos.length === 1); assert.equal(client.server.name, 'hall'); assert.equal(client.version, 'Terraria319')
  assert.equal(hall.packets.find(p => p[2] === 1).toString('hex'), greeting().toString('hex'))
  await runtime.close()
  const failed = await fixture(t, [target('world', unused)], 'missing')
  await once(failed.socket, 'close'); await wait(() => failed.runtime.sessions().length === 0)
})
test('switch RPC waits for complete join; failed target returns lobby and rejects operation', async t => {
  const hall = await backend(t), world = await backend(t)
  const { runtime, socket, client } = await fixture(t, [target('hall', hall.port), target('world', world.port, false)])
  await wait(() => client.tswebManaged.ack); socket.write(Buffer.from([3, 0, 6])); await wait(() => client.state === 1)
  hall.connections[0].write(mapAndSpawn()); await wait(() => runtime.sessions()[0]?.connected)
  socket.write(spawn(0)); await wait(() => runtime.sessions()[0].transfer.result === 'completed')
  let settled = false
  const operation = runtime.switch(client.ID, 'world').then(value => { settled = true; return value })
  await wait(() => world.hellos.length === 1 && client.tswebManaged.ack)
  assert.equal(settled, false)
  world.connections[0].write(mapAndSpawn()); await wait(() => runtime.sessions()[0].transfer.playerSpawnSelfSeen)
  assert.equal(settled, false, 'proxy-generated spawn12 must not complete the switch')
  socket.write(spawn(0))
  const result = await operation; assert.equal(result.targetId, 'world'); assert.equal(result.result, 'completed')
  assert.equal(client.server.name, 'world')
  world.connections[0].destroy(); await wait(() => hall.connections.length === 2 && client.tswebManaged.ack)
  assert.equal(client.server.name, 'hall')
  hall.connections[1].write(mapAndSpawn()); await wait(() => runtime.sessions()[0]?.connected)
  socket.write(spawn(0)); await wait(() => runtime.sessions()[0].transfer.result === 'completed')
  const bad = target('bad', 1, false); await runtime.configure({ ...runtime.config, revision: 2, targets: [...runtime.config.targets, bad] })
  await assert.rejects(runtime.switch(client.ID, 'bad'), /备用大厅/)
  await wait(() => hall.connections.length === 3 && client.tswebManaged.ack)
  assert.equal(client.server.name, 'hall')
})
test('missing ACK/handshake times out and fallback exhaustion closes connection', async t => {
  const hall = await backend(t, { ack: false }); const { socket, runtime } = await fixture(t, [target('hall', hall.port)])
  await once(socket, 'close'); await wait(() => runtime.sessions().length === 0)
})
test('unconfirmed spawn permits consecutive switches without falsely attributing late client12', async t => {
  const hall = await backend(t), world = await backend(t)
  const { runtime, socket, client } = await fixture(t, [target('hall', hall.port), target('world', world.port, false)])
  await wait(() => client.tswebManaged.ack); socket.write(Buffer.from([3, 0, 6])); await wait(() => client.state === 1)
  hall.connections[0].write(mapAndSpawn()); await wait(() => runtime.sessions()[0].transfer.playerSpawnSelfSeen)
  const firstAttempt = client.tswebManaged.attempt
  const operation = runtime.switch(client.ID, 'world')
  await wait(() => world.hellos.length === 1 && client.tswebManaged.ack)
  await assert.rejects(runtime.switch(client.ID, 'hall'), /正在连接/)
  world.connections[0].write(mapAndSpawn()); await wait(() => runtime.sessions()[0]?.connected)
  const nextOperation = runtime.switch(client.ID, 'hall')
  const superseded = await operation
  assert.equal(superseded.result, 'superseded_by_next_switch')
  assert.equal(firstAttempt.result, 'superseded_by_next_switch')
  assert.equal(firstAttempt.c2sSpawnConfirmed, false)
  await wait(() => hall.connections.length === 2 && client.tswebManaged.ack)
  hall.connections[1].write(mapAndSpawn()); await wait(() => runtime.sessions()[0]?.connected)
  socket.write(spawn(0)); await delay(25)
  assert.equal(runtime.sessions()[0].transfer.confirmationAmbiguous, true)
  const result = await nextOperation
  assert.equal(result.result, 'original_spawn_unconfirmed')
  assert.equal(runtime.sessions()[0].transfer.result, 'original_spawn_unconfirmed')
  assert.equal(runtime.sessions()[0].transfer.c2sSpawnConfirmed, false)
  assert.equal(runtime.sessions()[0].connected, true, 'a healthy connection is not dropped for uncertain client evidence')
})

test('switch clears projectiles from both directions using owner and identity, without clearing destroyed entries twice', async t => {
  const hall = await backend(t), world = await backend(t)
  const { runtime, socket, client } = await fixture(t, [target('hall', hall.port), target('world', world.port, false)])
  await wait(() => client.tswebManaged.ack); socket.write(Buffer.from([3, 0, 6])); await wait(() => client.state === 1)
  hall.connections[0].write(mapAndSpawn()); await wait(() => runtime.sessions()[0]?.connected)
  socket.write(spawn(0)); await wait(() => runtime.sessions()[0].transfer.result === 'completed')
  const projectile = (owner, projectileId) => {
    const result = ProjectileSyncPacket.toBuffer({ projectileId, owner, x: 100, y: 200, vx: 0, vy: 0, projectileType: 1, ai: [undefined, undefined, undefined] })
    assert.equal(result.TAG, 'Ok'); return result._0
  }
  socket.write(projectile(0, 51)); hall.connections[0].write(projectile(2, 51)); hall.connections[0].write(projectile(3, 99))
  await wait(() => client.tswebManaged.projectiles.size === 3)
  hall.connections[0].write(new PacketWriter().setType(29).packInt16(99).packByte(3).data)
  await wait(() => client.tswebManaged.projectiles.size === 2)
  const received = []; frames(socket, packet => received.push(packet))
  const operation = runtime.switch(client.ID, 'world')
  await wait(() => world.hellos.length === 1 && client.tswebManaged.ack)
  world.connections[0].write(mapAndSpawn()); await wait(() => runtime.sessions()[0]?.connected)
  socket.write(spawn(0)); await operation
  await wait(() => received.filter(p => p[2] === 29).length === 2)
  assert.deepEqual(received.filter(p => p[2] === 29).map(p => [p.readInt16LE(3), p[5]]).sort(), [[51, 0], [51, 2]])
  assert.equal(client.tswebManaged.projectiles.size, 0)
})

test('pylon removal preserves other coordinates and types, and repeated additions match client deduplication', async t => {
  const hall = await backend(t), { client } = await fixture(t, [target('hall', hall.port)])
  await wait(() => client.tswebManaged.ack)
  const pylon = (pylonAction, x, y, pylonType) => {
    const packet = NetModuleLoadPacket.toBuffer({ TAG: 'TeleportPylon', _0: { pylonAction, x, y, pylonType } })
    assert.equal(packet.TAG, 'Ok'); return packet._0
  }
  hall.connections[0].write(Buffer.concat([pylon('Added', 100, 200, 0), pylon('Added', 300, 400, 1), pylon('Added', 300, 400, 2), pylon('Added', 301, 400, 1)]))
  await wait(() => client.server.entityTracking.pylons.length === 4)
  hall.connections[0].write(pylon('Removed', 300, 400, 1))
  await wait(() => client.server.entityTracking.pylons.length !== 4)
  assert.deepEqual(client.server.entityTracking.pylons, [{ x: 100, y: 200, type: 0 }, { x: 300, y: 400, type: 2 }, { x: 301, y: 400, type: 1 }])
  hall.connections[0].write(Buffer.concat([pylon('Added', 100, 200, 0), pylon('Removed', 999, 999, 0), pylon('Added', 100, 200, 0)]))
  const barrier = pylon('Added', 900, 900, 8); hall.connections[0].write(barrier)
  await wait(() => client.server.entityTracking.pylons.some(p => p.x === 900))
  assert.equal(client.server.entityTracking.pylons.length, 4)
})

test('pylon map state clears remaining old-world markers on consecutive round trips before destination additions', async t => {
  const hall = await backend(t), world = await backend(t)
  const { runtime, socket, client } = await fixture(t, [target('hall', hall.port), target('world', world.port, false)])
  await wait(() => client.tswebManaged.ack)
  socket.write(Buffer.from([3, 0, 6])); await wait(() => client.state === 1)
  const visible = new Map(), events = []
  // Mirror Terraria 1.4.5.8 AddForClient / RemoveForClient equality: x, y and type.
  frames(socket, packet => {
    if (packet[2] !== 82) return
    const parsed = Parser.parse(packet, true)
    if (parsed.TAG !== 'Ok' || parsed._0.TAG !== 'NetModuleLoad' || parsed._0._0.TAG !== 'TeleportPylon') return
    const value = parsed._0._0._0, id = `${value.x}:${value.y}:${value.pylonType}`
    events.push({ ...value })
    if (value.pylonAction === 'Added') visible.set(id, value)
    else if (value.pylonAction === 'Removed') visible.delete(id)
  })
  const pylon = (pylonAction, x, y, pylonType) => {
    const packet = NetModuleLoadPacket.toBuffer({ TAG: 'TeleportPylon', _0: { pylonAction, x, y, pylonType } })
    assert.equal(packet.TAG, 'Ok'); return packet._0
  }
  hall.connections[0].write(mapAndSpawn()); await wait(() => runtime.sessions()[0]?.connected)
  socket.write(spawn(0)); await wait(() => runtime.sessions()[0].transfer.result === 'completed')
  hall.connections[0].write(Buffer.concat([pylon('Added', 100, 200, 0), pylon('Added', 300, 400, 1), pylon('Added', 500, 600, 2)]))
  await wait(() => visible.size === 3)
  hall.connections[0].write(pylon('Removed', 100, 200, 0)); await wait(() => visible.size === 2)
  for (const [targetId, destination, additions] of [
    ['world', world, [[300, 400, 1], [700, 800, 3]]],
    ['hall', hall, [[100, 200, 0], [500, 600, 2]]],
    ['world', world, [[700, 800, 3]]],
  ]) {
    const previous = [...visible.keys()].sort(), fromEvent = events.length
    const operation = runtime.switch(client.ID, targetId)
    await wait(() => client.server.name === targetId && client.tswebManaged.ack)
    await wait(() => events.slice(fromEvent).filter(e => e.pylonAction === 'Removed').length >= previous.length)
    assert.equal(visible.size, 0, 'all previous markers must be removed before destination sync')
    assert.deepEqual(events.slice(fromEvent).filter(e => e.pylonAction === 'Removed').map(e => `${e.x}:${e.y}:${e.pylonType}`).sort(), previous)
    const connection = destination.connections.at(-1)
    connection.write(Buffer.concat([...additions.map(args => pylon('Added', ...args)), mapAndSpawn()]))
    await wait(() => runtime.sessions()[0]?.connected)
    socket.write(spawn(0)); await operation
    await wait(() => visible.size === additions.length)
    assert.deepEqual([...visible.keys()].sort(), additions.map(([x, y, type]) => `${x}:${y}:${type}`).sort())
    assert.equal(client.server.entityTracking.pylons.length, additions.length)
  }
})

test('retryable initial refusal discards queued pylon additions and the remaining old-backend batch', async t => {
  const rejected = await backend(t), good = await backend(t)
  const { runtime, socket, client } = await fixture(t, [target('rejected', rejected.port), target('good', good.port)], 'good', { routingMode: 'fill', gameVersion: 'Terraria326', connectTimeoutMs: 5000 })
  await wait(() => client.tswebManaged.ack)
  const received = [], visible = new Set()
  frames(socket, packet => {
    received.push(Buffer.from(packet))
    if (packet[2] !== 82 || packet.readUInt16LE(3) !== 8) return
    const id = `${packet.readInt16LE(6)}:${packet.readInt16LE(8)}:${packet[10]}`
    if (packet[5] === 0) visible.add(id)
    else if (packet[5] === 1) visible.delete(id)
  })
  const oldPylon = Buffer.from([11, 0, 82, 8, 0, 0, 100, 0, 200, 0, 1])
  const stalePylon = Buffer.from([11, 0, 82, 8, 0, 0, 101, 0, 200, 0, 1])
  const newPylon = Buffer.from([11, 0, 82, 8, 0, 0, 44, 1, 144, 1, 2])
  const kick = DisconnectPacket.toBuffer({ reason: new NetworkText(2, 'Net.ServerFull') })
  assert.equal(kick.TAG, 'Ok')
  // Deliver one read deterministically: earlier additions are queued, while any
  // packets after the refusal must never reach handlers for the old connection.
  client.server.handleData(Buffer.concat([oldPylon, kick._0, stalePylon]))
  assert.deepEqual(client.server.entityTracking.pylons, [], 'stale suffix must not repopulate tracking after cleanup')
  await wait(() => good.hellos.length === 1 && client.tswebManaged.ack)
  good.connections[0].write(newPylon)
  await wait(() => received.some(packet => packet.equals(newPylon)))
  assert.equal(runtime.sessions()[0].targetId, 'good')
  assert.deepEqual([...visible], ['300:400:2'], 'only the destination world marker remains visible')
  assert.ok(!received.some(packet => packet.equals(oldPylon) || packet.equals(stalePylon)), 'discard pending old-backend packets')
  assert.deepEqual(client.server.entityTracking.pylons, [{ x: 300, y: 400, type: 2 }])
})

test('Terraria326 wire IDs track and clear pylons without rewriting real packets or losing teleport requests', async t => {
  const hall = await backend(t), world = await backend(t)
  const { runtime, socket, client } = await fixture(t, [target('hall', hall.port), target('world', world.port, false)], 'hall', { gameVersion: 'Terraria326', connectTimeoutMs: 5000 })
  await wait(() => client.tswebManaged.ack)
  socket.write(Buffer.from([3, 0, 6])); await wait(() => client.state === 1)
  hall.connections[0].write(mapAndSpawn()); await wait(() => runtime.sessions()[0]?.connected)
  socket.write(spawn(0)); await wait(() => runtime.sessions()[0].transfer.result === 'completed')
  const received = []; frames(socket, packet => received.push(Buffer.from(packet)))
  // Independent bytes from 1.4.5.8 NetworkInitializer + NetTeleportPylonModule.
  // Do not use the dependency's encoder or parser as the wire-format oracle.
  const pylon326 = (action, x, y, type) => {
    const packet = Buffer.alloc(11); packet.writeUInt16LE(11); packet[2] = 82
    packet.writeUInt16LE(8, 3); packet[5] = action; packet.writeInt16LE(x, 6); packet.writeInt16LE(y, 8); packet[10] = type
    return packet
  }
  const added = pylon326(0, 300, 400, 1), removed = pylon326(1, 100, 200, 0)
  const unlocks = Buffer.from([9, 0, 82, 5, 0, 1, 0, 2, 0])
  const report = Buffer.from([10, 0, 82, 7, 0, 1, 1, 0, 2, 0])
  hall.connections[0].write(Buffer.concat([pylon326(0, 100, 200, 0), added, added, removed, unlocks, report]))
  await wait(() => received.some(packet => packet.equals(report)))
  assert.deepEqual(client.server.entityTracking.pylons, [{ x: 300, y: 400, type: 1 }])
  for (const packet of [added, removed, unlocks, report]) assert.ok(received.some(value => value.equals(packet)), 'backend wire bytes pass through unchanged')
  const teleport = pylon326(2, 300, 400, 1)
  socket.write(teleport); await wait(() => hall.packets.some(p => p.equals(teleport)))
  assert.deepEqual(client.server.entityTracking.pylons, [{ x: 300, y: 400, type: 1 }])
  // A modern creative unlock/report must not be mistaken for a pylon or power.
  socket.write(report); await wait(() => hall.packets.some(p => p.equals(report)))
  const from = received.length, operation = runtime.switch(client.ID, 'world')
  await wait(() => world.hellos.length === 1 && client.tswebManaged.ack)
  world.connections[0].write(mapAndSpawn()); await wait(() => runtime.sessions()[0]?.connected)
  socket.write(spawn(0)); await operation
  await wait(() => received.slice(from).some(p => p.equals(pylon326(1, 300, 400, 1))))
  const generated = received.slice(from).filter(p => p[2] === 82)
  assert.equal(generated.filter(p => p.readUInt16LE(3) === 8).length, 1)
  assert.ok(generated.some(p => p.readUInt16LE(3) === 6), 'Journey cleanup uses actual creative-power ID 6')
  assert.equal(generated.some(p => p.readUInt16LE(3) === 5 || p.readUInt16LE(3) === 7), false)
  assert.equal(client.server.entityTracking.pylons.length, 0)
  // Destination reuse of exactly the same coordinates survives the return cleanup.
  world.connections[0].write(added); await wait(() => client.server.entityTracking.pylons.length === 1)
  const backFrom = received.length, back = runtime.switch(client.ID, 'hall')
  await wait(() => hall.connections.length === 2 && client.tswebManaged.ack)
  hall.connections[1].write(mapAndSpawn()); await wait(() => runtime.sessions()[0]?.connected)
  socket.write(spawn(0)); await back
  await wait(() => received.slice(backFrom).some(p => p.equals(pylon326(1, 300, 400, 1))))
  assert.equal(client.server.entityTracking.pylons.length, 0)
})

const loadoutFrame = (id, index) => new PacketWriter().setType(147).packByte(id).packByte(index).packUInt16(0).data
const equipmentFrame = (id, slot, itemType) => {
  const result = PlayerInventorySlotPacket.toBuffer({ playerId: id, slot, stack: itemType ? 1 : 0, prefix: 0, itemType, favorited: false, blocked: false })
  assert.equal(result.TAG, 'Ok'); return result._0
}

// Vanilla uploads the current character's entire buff list on a new slot,
// before the destination reveals whether it uses server-side characters.
function buffFrame(id, ...buffs) {
  const writer = new PacketWriter().setType(50).packByte(id)
  for (const buff of buffs) writer.packUInt16(buff)
  return writer.packUInt16(0).data
}
const sscInfo = Parser.parse(worldInfo, true)._0._0
const buffSSCWorld = WorldInfoPacket.toBuffer({ ...sscInfo, eventInfo: { ...sscInfo.eventInfo, serverSidedCharacters: true } })._0
async function buffTransfer(t, gameVersion, slot, fromSSC) {
  const hall = await backend(t), kh = await backend(t, { slot })
  const f = await fixture(t, [target('hall', hall.port), target('kh', kh.port, false)], 'hall', { gameVersion })
  await wait(() => f.client.tswebManaged.ack)
  f.socket.write(Buffer.from([3, 0, 6]))
  await wait(() => hall.packets.some(p => p[2] === 6))
  hall.connections[0].write(Buffer.concat([fromSSC ? buffSSCWorld : worldInfo, equipmentFrame(0, 90, 4811), Buffer.from([3, 0, 10, 3, 0, 49])]))
  await wait(() => f.received.some(p => p[2] === 49))
  f.socket.write(Buffer.concat([spawn(0), buffFrame(0, 298, 3)]))
  await wait(() => hall.packets.some(p => p.equals(buffFrame(0, 298, 3))))
  f.received.length = 0
  const transfer = f.runtime.switch(f.client.ID, 'kh')
  await wait(() => kh.hellos.length && f.client.tswebManaged.ack)
  f.socket.write(Buffer.concat([buffFrame(slot, 298, 3), Buffer.from([3, 0, 6])]))
  await wait(() => kh.packets.some(p => p[2] === 6))
  return { ...f, kh, transfer }
}
for (const [gameVersion, slot] of [['Terraria319', 4], ['Terraria326', 0], ['Terraria326', 4], ['Terraria329', 0], ['Terraria329', 4]]) {
  test(`SSC switch clears Fairy Queen and potion buffs after equipment, before destination buffs (${gameVersion}, slot ${slot})`, async t => {
    const { client, socket, received, kh, transfer } = await buffTransfer(t, gameVersion, slot, true)
    const other = buffFrame(7, 8), own = buffFrame(slot, 5), add = Buffer.from([10, 0, 55, slot, 2, 0, 60, 0, 0, 0])
    const emptyPet = equipmentFrame(slot, 90, 0)
    const prefix = [buffSSCWorld, other, ...(slot ? [own, add] : []), emptyPet]
    let earlyEffects = []
    if (slot) {
      kh.connections[0].write(Buffer.concat(prefix))
      await wait(() => received.some(p => p.equals(other)))
      earlyEffects = received.filter(p => p.equals(own) || p.equals(add))
    }
    client.server.handleData(Buffer.concat([...(slot ? [] : prefix), Buffer.from([3, 0, 10, 3, 0, 49])]))
    await wait(() => received.some(p => p[2] === 49))
    socket.write(spawn(slot)); await transfer
    assert.deepEqual(earlyEffects, [])
    assert.deepEqual(received.filter(p => [5, 7, 50].includes(p[2]) || p.equals(add)),
      [buffSSCWorld, other, emptyPet, buffFrame(slot), ...(slot ? [own, add] : [])])
    // Live updates in either direction and periodic WorldInfo remain untouched.
    received.length = 0
    kh.connections[0].write(Buffer.concat([buffSSCWorld, own]))
    socket.write(buffFrame(slot, 5, 2))
    await wait(() => received.some(p => p.equals(own)) && kh.packets.some(p => p.equals(buffFrame(slot, 5, 2))))
    assert.deepEqual(kh.packets.filter(p => p[2] === 50), [buffFrame(slot, 5, 2)])
    assert.deepEqual(received.filter(p => p[2] === 50), [own])
  })
}
for (const [fromSSC, toSSC] of [[true, false], [false, true], [false, false]]) {
  test(`switch isolates buff upload only across SSC boundaries (${fromSSC} -> ${toSSC})`, async t => {
    const { socket, received, kh, transfer } = await buffTransfer(t, 'Terraria326', 4, fromSSC)
    const info = toSSC ? buffSSCWorld : worldInfo
    kh.connections[0].write(Buffer.concat([info, Buffer.from([3, 0, 10, 3, 0, 49])]))
    await wait(() => received.some(p => p[2] === 49))
    socket.write(spawn(4)); await transfer
    await wait(() => kh.packets.some(p => p[2] === 12))
    assert.deepEqual(kh.packets.filter(p => p[2] === 50), fromSSC || toSSC ? [] : [buffFrame(4, 298, 3)])
    assert.deepEqual(received.filter(p => [7, 50].includes(p[2])),
      fromSSC ? [buffFrame(4), info] : toSSC ? [info, buffFrame(4)] : [info])
  })
}

for (const gameVersion of ['Terraria319', 'Terraria326']) for (const index of [0, 1, 2]) for (const combined of [false, true]) {
  test(`SSC equipment restore keeps world, loadout and slots in order (${gameVersion}, loadout ${index + 1}, ${combined ? 'combined' : 'split'} reads)`, async t => {
    const hall = await backend(t)
    const f = await fixture(t, [target('hall', hall.port)], 'hall', { gameVersion })
    await wait(() => f.client.tswebManaged.ack)
    f.socket.write(Buffer.from([3, 0, 6])); await wait(() => f.client.state === 1)
    const info = Parser.parse(worldInfo, true)._0._0
    const ssc = WorldInfoPacket.toBuffer({ ...info, eventInfo: { ...info.eventInfo, serverSidedCharacters: true } })._0
    // Actual network slot IDs: 326 expanded each bank from 40 to 200.
    const spareArmor = gameVersion === 'Terraria326' ? 900 : 260
    const snapshots = [index, (index + 1) % 3, index].flatMap(active => [
      loadoutFrame(0, active),
      equipmentFrame(0, 59, 100 + active), equipmentFrame(0, 69, 110 + active), equipmentFrame(0, 79, 120 + active),
      ...[0, 1, 2].flatMap(spare => [
        equipmentFrame(0, spareArmor + spare * 30, spare === active ? 0 : 100 + spare),
        equipmentFrame(0, spareArmor + spare * 30 + 10, spare === active ? 0 : 110 + spare),
        equipmentFrame(0, spareArmor + spare * 30 + 20, spare === active ? 0 : 120 + spare),
      ]),
    ])
    if (combined) {
      // Spawn completion flushes the equipment FIFO inside this same TCP read.
      f.client.server.handleData(Buffer.concat([ssc, ...snapshots, Buffer.from([3, 0, 49])]))
    } else {
      hall.connections[0].write(Buffer.concat([ssc, ...snapshots]))
      await wait(() => f.client.server.packetQueue.length === snapshots.length)
      await wait(() => f.received.some(packet => packet[2] === 7))
      assert.equal(f.received.some(packet => [5, 147].includes(packet[2])), false, 'both slot and loadout packets wait together for spawn')
      hall.connections[0].write(Buffer.from([3, 0, 49]))
    }
    await wait(() => f.received.some(packet => packet[2] === 49))
    const actual = f.received.filter(packet => [7, 147, 5].includes(packet[2]))
    assert.deepEqual(actual, [ssc, ...snapshots], 'SSC flag and each loadout must precede their equipment snapshot')
    // Repeated reconnects/character restores must not leave the previous FIFO.
    assert.equal(f.client.server.packetQueue.length, 0)
    const update = [loadoutFrame(0, (index + 1) % 3), equipmentFrame(0, 59, 101)]
    hall.connections[0].write(Buffer.concat(update))
    await wait(() => f.received.filter(packet => [5, 147].includes(packet[2])).length === snapshots.length + update.length)
    assert.deepEqual(f.received.filter(packet => [5, 147].includes(packet[2])).slice(-2), update, 'normal in-game switches remain immediate and in order')
  })
}

for (const gameVersion of ['Terraria319', 'Terraria326']) test(`SSC equipment queue follows assigned player slot and leaves other players immediate (${gameVersion})`, async t => {
  const hall = await backend(t)
  const f = await fixture(t, [target('hall', hall.port)], 'hall', { gameVersion })
  await wait(() => f.client.tswebManaged.ack)
  f.socket.write(Buffer.from([3, 0, 6])); await wait(() => f.client.state === 1)
  const own = [loadoutFrame(7, 2), equipmentFrame(7, 59, 102)]
  const other = [loadoutFrame(0, 1), equipmentFrame(0, 59, 101)]
  f.client.server.handleData(Buffer.concat([Buffer.from([5, 0, 3, 7, 0]), ...own, ...other]))
  await wait(() => f.received.some(packet => packet.equals(other[1])))
  assert.equal(f.client.player.id, 7)
  assert.deepEqual(f.received.filter(packet => [5, 147].includes(packet[2])), other)
  assert.equal(f.client.server.packetQueue.length, own.length)
  f.client.server.handleData(mapAndSpawn())
  await wait(() => f.received.some(packet => packet[2] === 49))
  assert.deepEqual(f.received.filter(packet => [5, 147].includes(packet[2])), [...other, ...own])
  assert.equal(f.client.server.packetQueue.length, 0)
})

test('SSC return restores current nonSSC inventory flags and angler/golf stats, isolates SSC updates and remaps player slot', async t => {
  const hall = await backend(t), world = await backend(t)
  const { runtime, socket, client } = await fixture(t, [target('hall', hall.port), target('world', world.port, false)])
  const stats = (id, angler, golf) => new PacketWriter().setType(76).packByte(id).packInt32(angler).packInt32(golf).data
  const item = (id, itemType, favorited) => {
    const result = PlayerInventorySlotPacket.toBuffer({ playerId: id, slot: 4, stack: 2, prefix: 0, itemType, favorited, blocked: true })
    assert.equal(result.TAG, 'Ok'); return result._0
  }
  await wait(() => client.tswebManaged.ack)
  socket.write(Buffer.concat([item(0, 100, false), stats(0, 1, 2), Buffer.from([3, 0, 6])]))
  await wait(() => client.state === 1)
  hall.connections[0].write(mapAndSpawn()); await wait(() => runtime.sessions()[0]?.connected)
  socket.write(spawn(0)); await wait(() => runtime.sessions()[0].transfer.result === 'completed')
  socket.write(Buffer.concat([item(0, 200, true), stats(0, 10, 20)]))
  await wait(() => client.player.questStats?.anglerQuestsFinished === 10)
  assert.equal(client.player.inventory[4].netID, 200)
  const ssc = Parser.parse(worldInfo, true); assert.equal(ssc.TAG, 'Ok'); assert.equal(ssc._0.TAG, 'WorldInfo')
  const sscWorld = WorldInfoPacket.toBuffer({ ...ssc._0._0, eventInfo: { ...ssc._0._0.eventInfo, serverSidedCharacters: true } })
  assert.equal(sscWorld.TAG, 'Ok')
  const toSSC = runtime.switch(client.ID, 'world')
  await wait(() => world.hellos.length === 1 && client.tswebManaged.ack)
  world.connections[0].write(Buffer.concat([sscWorld._0, Buffer.from([3, 0, 10, 3, 0, 49])]))
  await wait(() => runtime.sessions()[0]?.connected)
  assert.equal(client.server.isSSC, true)
  socket.write(spawn(0)); await toSSC
  socket.write(Buffer.concat([item(0, 999, false), stats(0, 999, 999)])); await delay(30)
  assert.equal(client.player.inventory[4].netID, 200); assert.equal(client.player.questStats.anglerQuestsFinished, 10)
  const received = []; frames(socket, packet => received.push(packet))
  const toHall = runtime.switch(client.ID, 'hall')
  await wait(() => hall.connections.length === 2 && client.tswebManaged.ack)
  hall.connections[1].write(Buffer.concat([Buffer.from([5, 0, 3, 7, 0]), mapAndSpawn()]))
  await wait(() => runtime.sessions()[0]?.connected)
  socket.write(spawn(7)); await toHall
  await wait(() => received.some(p => p[2] === 76))
  const restored = received.filter(p => [5, 76].includes(p[2])).map(p => Parser.parse(p, true)).filter(p => p.TAG === 'Ok').map(p => p._0)
  assert.deepEqual(restored.find(p => p.TAG === 'AnglerQuestsCompletedAmount')._0, { playerId: 7, anglerQuestsFinished: 10, golferScoreAccumulated: 20 })
  const restoredItem = restored.find(p => p.TAG === 'PlayerInventorySlot' && p._0.slot === 4)._0
  assert.equal(restoredItem.playerId, 7); assert.equal(restoredItem.itemType, 200); assert.equal(restoredItem.favorited, true); assert.equal(restoredItem.blocked, true)
})
for (const gameVersion of ['Terraria319', 'Terraria326', 'Terraria329']) {
  test(`SSC round trip isolates handshake, vitals and all storage and swaps loadouts exactly once (${gameVersion})`, async t => {
    const hall = await backend(t, { slot: 7 }), world = await backend(t), second = await backend(t, { slot: 4 })
    const f = await fixture(t, [target('hall', hall.port), target('world', world.port, false), target('second', second.port, false)], 'hall', { gameVersion })
    const { client, socket, runtime, received } = f
    const vital = (type, id, current, max) => new PacketWriter().setType(type).packByte(id).packInt16(current).packInt16(max).data
    const spare = gameVersion === 'Terraria319' ? 260 : 900
    const slots = [0, 49, 58, ...Array.from({length: 30}, (_, i) => 59 + i), 89, 98, 99, 138, ...(spare === 260
      ? [139, 178, 179, 180, 219, 220, 259] : [299, 338, 499, 500, 512, 539, 700, 739]),
      ...Array.from({length: 90}, (_, i) => spare + i)]
    const local = new Map(slots.map((slot, i) => [slot, slot >= spare && slot < spare + 30 ? 0 : 100 + i]))
    const items = (id, rows) => [...rows].map(([slot, item]) => equipmentFrame(id, slot, item))
    await wait(() => client.tswebManaged.ack)
    socket.write(Buffer.concat([vital(16, 7, 100, 100), vital(42, 7, 20, 20), loadoutFrame(7, 0), ...items(7, local)]))
    await finishMaintenanceBackend(f, hall)
    // Vanilla swaps active and spare equipment without resending each slot.
    socket.write(Buffer.concat([loadoutFrame(7, 1), loadoutFrame(7, 1), loadoutFrame(7, 2),
      vital(16, 7, 81, 120), vital(42, 7, 22, 40), equipmentFrame(7, 0, 0), equipmentFrame(2, 58, 999)]))
    local.set(0, 0)
    for (let i = 0; i < 30; i++) {
      local.set(spare + i, local.get(59 + i) ?? 0)
      local.set(59 + i, local.get(spare + 60 + i))
      local.set(spare + 60 + i, 0)
    }
    await wait(() => client.player.inventory[0]?.netID === 0)
    const ssc = Parser.parse(worldInfo, true)._0._0
    const sscWorld = WorldInfoPacket.toBuffer({ ...ssc, eventInfo: { ...ssc.eventInfo, serverSidedCharacters: true } })._0
    const go = runtime.switch(client.ID, 'world')
    await wait(() => world.hellos.length && client.tswebManaged.ack)
    world.connections[0].write(Buffer.concat([sscWorld, loadoutFrame(0, 1), equipmentFrame(0, 3, 999), Buffer.from([3, 0, 10, 3, 0, 49])]))
    await wait(() => runtime.sessions()[0].connected)
    socket.write(spawn(0)); await go
    const foreign = id => [vital(16, id, 333, 400), vital(42, id, 175, 200), loadoutFrame(id, 1), ...slots.map(s => equipmentFrame(id, s, 999))]
    socket.write(Buffer.concat([equipmentFrame(0, 6, 999), ...foreign(0)]))
    await wait(() => world.packets.some(p => p.equals(equipmentFrame(0, spare + 89, 999))))
    const next = runtime.switch(client.ID, 'second')
    await wait(() => second.hellos.length === 1 && client.tswebManaged.ack)
    socket.write(Buffer.concat([...foreign(4), Buffer.from([3, 0, 6])]))
    await wait(() => second.packets.some(p => p[2] === 6))
    assert.deepEqual(second.packets.filter(p => p[2] === 5), items(4, local))
    assert.deepEqual(second.packets.filter(p => p[2] === 147), [loadoutFrame(4, 2)])
    received.length = 0
    second.connections[0].write(Buffer.concat([sscWorld, loadoutFrame(4, 0), equipmentFrame(4, 59, 855), Buffer.from([3, 0, 10, 3, 0, 49])]))
    await wait(() => received.some(p => p[2] === 49))
    assert.deepEqual(received.filter(p => [147, 5].includes(p[2])), [loadoutFrame(4, 0), equipmentFrame(4, 59, 855)])
    socket.write(spawn(4)); await next
    const start = hall.packets.length, back = runtime.switch(client.ID, 'hall')
    await wait(() => hall.hellos.length === 2 && client.tswebManaged.ack)
    socket.write(Buffer.concat([...foreign(7), Buffer.from([3, 0, 6])]))
    await wait(() => hall.packets.slice(start).some(p => p[2] === 6))
    const check = frames => {
      assert.deepEqual(frames.filter(p => p[2] === 147), [loadoutFrame(7, 2)])
      assert.deepEqual(frames.filter(p => [16, 42].includes(p[2])), [vital(16, 7, 81, 120), vital(42, 7, 22, 40)])
      const inventory = frames.filter(p => p[2] === 5)
      assert.ok(frames.indexOf(inventory[0]) > frames.findIndex(p => p[2] === 147))
      for (const [slot, item] of local) assert.deepEqual(inventory.filter(p => p.readInt16LE(4) === slot), [equipmentFrame(7, slot, item)])
      assert.equal(inventory.some(p => p.readInt16LE(9) === 999), false)
    }
    const uploaded = hall.packets.slice(start)
    received.length = 0
    hall.connections[1].write(mapAndSpawn())
    await wait(() => received.some(p => p[2] === 49))
    socket.write(spawn(7)); await back
    check(uploaded)
    check(received)
    assert.ok(received.some(p => p.equals(equipmentFrame(7, 3, 0))))
    assert.ok(received.some(p => p.equals(equipmentFrame(7, 6, 0))))
    assert.ok(received.findIndex(p => p[2] === 42) < received.findIndex(p => p[2] === 7))
  })
}
test('explicit backend kick preserves server policy and never falls back', async t => {
  const world = await backend(t), hall = await backend(t)
  const { runtime, socket, client } = await fixture(t, [target('world', world.port), target('hall', hall.port, false)])
  await wait(() => client.tswebManaged.ack)
  const packet = DisconnectPacket.toBuffer({ reason: new NetworkText(0, '子服登录规则拒绝此连接') }); assert.equal(packet.TAG, 'Ok')
  world.connections[0].write(packet._0); await once(socket, 'close'); await wait(() => runtime.sessions().length === 0)
  assert.equal(hall.connections.length, 0)
})
test('maintenance reject cancels a switch, displays text and preserves the original socket and gameplay', async t => {
  const hall = await backend(t), world = await backend(t)
  const row = { ...target('world', world.port, false), maintenance: { ...maintenanceDefaults(), enabled: true, message: '升级中，请稍候' } }
  const f = await fixture(t, [target('hall', hall.port), row])
  await finishMaintenanceBackend(f, hall)
  const original = f.client.server.socket, received = []; frames(f.socket, p => received.push(p))
  const result = await f.runtime.switch(f.client.ID, 'world')
  assert.equal(result.rejected, true); assert.equal(result.result, 'maintenance_rejected'); assert.match(result.message, /升级中/)
  assert.equal(f.client.server.socket, original); assert.equal(world.connections.length, 0)
  assert.equal(f.runtime.sessions()[0].targetId, 'hall'); assert.equal(f.socket.destroyed, false)
  f.socket.write(chat('仍在大厅')); await wait(() => hall.packets.some(p => p.equals(chat('仍在大厅'))))
  await wait(() => received.some(p => p[2] === 82))
  assert.equal(received.some(p => p[2] === 2), false)
})

test('initial maintenance entry loads a virtual world without contacting an offline child', async t => {
  for (const gameVersion of ['Terraria326', 'Terraria329']) for (const mode of ['reject', 'world']) {
    const hall = await backend(t)
    const row = { ...target('hall', hall.port), backendReady: false, maintenance: { ...maintenanceDefaults(), enabled: true, mode } }
    const f = await fixture(t, [row], 'hall', { routingMode: 'fill', gameVersion })
    const received = []; frames(f.socket, p => received.push(p))
    f.socket.write(Buffer.from([3, 0, 6])); await wait(() => received.some(p => p[2] === 7))
    f.socket.write(new PacketWriter().setType(8).packInt32(-1).packInt32(-1).packByte(0).data)
    await maintenanceResident(f, received)
    assert.equal(hall.connections.length, 0)
    const info = Parser.parse(received.find(p => p[2] === 7), true)
    assert.equal(info._0._0.worldName, '维度 · 维护等待')
    f.socket.write(chat('普通聊天不会踢出')); await delay(30)
    assert.equal(f.socket.destroyed, false); assert.equal(f.client.tswebManaged.isolation.timer, null)
    await f.runtime.close()
  }
})

test('maintenance waits for the source stream and retains the player if it is not confirmed', async t => {
  const hall = await backend(t)
  const f = await fixture(t, [target('hall', hall.port)], 'hall', { gameVersion: 'Terraria326' })
  await finishMaintenanceBackend(f, hall)
  const row = { ...f.runtime.config.targets[0], maintenance: { ...maintenanceDefaults(), enabled: true } }
  await f.runtime.configure({ ...f.runtime.config, targets: [row] })
  const gate = Promise.withResolvers()
  f.runtime.beforeMaintenance = () => gate.promise
  const task = f.runtime.maintenanceTransfer([{ targetId: 'hall', destinationId: 'maintenance' }])
  assert.equal(f.runtime.sessions()[0].targetId, 'hall')
  gate.reject(Error('unconfirmed source'))
  const { results } = await task
  assert.equal(results[0].error, 'unconfirmed source')
  assert.equal(f.runtime.sessions()[0].maintenanceTargetId, '')
  assert.equal(f.runtime.sessions()[0].targetId, 'hall')
  assert.equal(f.socket.destroyed, false)
})

test('administrator maintenance transfer defaults to virtual waiting and disabling returns the actual resident', async t => {
  const hall = await backend(t)
  const f = await fixture(t, [target('hall', hall.port)], 'hall', { gameVersion: 'Terraria326' })
  await finishMaintenanceBackend(f, hall)
  const row = { ...f.runtime.config.targets[0], maintenance: { ...maintenanceDefaults(), enabled: true } }
  await f.runtime.configure({ ...f.runtime.config, targets: [row] })
  const received = []; frames(f.socket, p => received.push(p))
  const result = await f.runtime.maintenanceTransfer([{ targetId: 'hall', destinationId: 'maintenance' }])
  assert.equal(result.results[0].maintenance, true)
  await maintenanceResident(f, received)
  assert.equal(hall.connections.length, 1); assert.equal(f.runtime.sessions()[0].targetId, '')
  const virtualPetKey = projectileKey(0, 53, 4)
  const isolatedGameplay = [Buffer.from([5, 0, 70, 42, 0]), projectile326(projectileKey(0, 52, 3)), destroy326(projectileKey(0, 52, 3)), projectile326(virtualPetKey, { type: 623, flags: 16 })]
  const before = received.length
  f.socket.write(Buffer.concat([...isolatedGameplay, chat('/维度')]))
  await wait(() => received.slice(before).some(packet => packet.includes(Buffer.from('可前往'))))
  assert.equal(f.client.tswebManaged.projectiles.size, 0, 'virtual gameplay must not enter real-world tracking')
  await f.runtime.configure({ ...f.runtime.config, targets: [{ ...row, maintenance: { ...row.maintenance, enabled: false } }] })
  await wait(() => hall.connections.length === 2)
  await finishMaintenanceBackend(f, hall)
  assert.ok(received.some(p => p.equals(destroy326(virtualPetKey, NaN, NaN))), 'virtual pet is removed silently before returning to a real world')
  assert.equal(f.runtime.sessions()[0].targetId, 'hall'); assert.equal(f.runtime.sessions()[0].maintenanceTargetId, '')
  assert.ok(hall.packets.every(packet => !isolatedGameplay.some(discarded => discarded.equals(packet))), 'capture and projectile traffic from maintenance must not replay after return')
})

for (const gameVersion of ['Terraria326', 'Terraria329']) test(`${gameVersion} virtual maintenance world survives generation reuse and silently clears only the current pet`, async t => {
  const hall = await backend(t)
  const row = { ...target('hall', hall.port), backendReady: false, maintenance: { ...maintenanceDefaults(), enabled: true, mode: 'world' } }
  const f = await fixture(t, [row], 'hall', { gameVersion })
  f.socket.write(Buffer.from([3, 0, 6])); await wait(() => f.received.some(p => p[2] === 7))
  f.socket.write(new PacketWriter().setType(8).packInt32(-1).packInt32(-1).packByte(0).data)
  await maintenanceResident(f, f.received)
  const key = projectileKey(f.client.player.id, 53, 19999)
  const batch = Array.from({ length: 20000 }, (_, i) => projectile326(projectileKey(f.client.player.id, 53, i), { type: 623 }))
  const before = f.received.length
  f.socket.write(Buffer.concat([...batch, chat('/维度')]))
  await wait(() => f.received.slice(before).some(p => p.includes(Buffer.from('可前往'))))
  const gate = f.client.tswebManaged.isolation
  assert.equal(f.socket.destroyed, false); assert.equal(hall.connections.length, 0)
  assert.equal(gate.projectiles.size, 1); assert.equal(gate.projectiles.allocatedBytes, 5000)
  assert.equal(f.client.tswebManaged.projectiles.size, 0)
  gate.close()
  await wait(() => f.received.some(p => p.equals(destroy326(key, NaN, NaN))))
  assert.equal(gate.projectiles.allocatedBytes, 0)
})

test('virtual-world switch command clears a trailing local guardian in the same ingress batch', async t => {
  const hall = await backend(t), world = await backend(t)
  const f = await fixture(t, [target('hall', hall.port), target('world', world.port, false)], 'hall', { gameVersion: 'Terraria326', connectTimeoutMs: 5000 })
  await finishMaintenanceBackend(f, hall)
  const row = { ...f.runtime.config.targets[0], maintenance: { ...maintenanceDefaults(), enabled: true } }
  await f.runtime.configure({ ...f.runtime.config, targets: [row, f.runtime.config.targets[1]] })
  const received = []; frames(f.socket, packet => received.push(Buffer.from(packet)))
  await f.runtime.maintenanceTransfer([{ targetId: 'hall', destinationId: 'maintenance' }])
  await maintenanceResident(f, received)
  const key = projectileKey(0, 71, 9), late = projectile326(key, { type: 623, flags: 16 })
  f.socket.write(Buffer.concat([chat('/world'), late]))
  await wait(() => world.hellos.length === 1)
  await finishMaintenanceBackend(f, world)
  assert.ok(f.received.some(p => p.equals(destroy326(key, NaN, NaN))))
  assert.equal(world.packets.some(p => p.equals(late)), false)
})

test('retryable initial refusal enters maintenance without requiring a second client greeting', async t => {
  const hall = await backend(t, { refuse: new NetworkText(2, 'Net.ServerFull') }), world = await backend(t)
  const rows = [target('hall', hall.port), { ...target('world', world.port), maintenance: { ...maintenanceDefaults(), enabled: true, mode: 'world' } }]
  const f = await fixture(t, rows, 'hall', { routingMode: 'fill' })
  await wait(() => f.client.tswebManaged.isolation?.phase === 'inventory')
  assert.equal(f.client.version, 'Terraria319'); assert.equal(f.client.ingame, false)
  const received = []; frames(f.socket, p => received.push(p))
  f.socket.write(Buffer.from([3, 0, 6])); await wait(() => received.some(p => p[2] === 7))
  f.socket.write(new PacketWriter().setType(8).packInt32(-1).packInt32(-1).packByte(0).data)
  await maintenanceResident(f, received)
  assert.equal(hall.connections.length, 1); assert.equal(world.connections.length, 0)
})

test('maintenance evacuation during initial admission restarts inventory using the assigned slot', async t => {
  const hall = await backend(t)
  const f = await fixture(t, [target('hall', hall.port)])
  await wait(() => f.client.tswebManaged.ack)
  hall.connections[0].write(Buffer.from([5, 0, 3, 7, 0])); await wait(() => f.client.player.id === 7)
  const row = { ...f.runtime.config.targets[0], maintenance: { ...maintenanceDefaults(), enabled: true } }
  await f.runtime.configure({ ...f.runtime.config, targets: [row] })
  const received = []; frames(f.socket, p => received.push(p))
  await f.runtime.maintenanceTransfer([{ targetId: 'hall', destinationId: 'maintenance' }])
  await wait(() => received.some(p => p[2] === 3 && p[3] === 7))
  assert.equal(f.client.tswebManaged.isolation.phase, 'inventory')
  f.socket.write(Buffer.from([3, 0, 6])); await wait(() => received.some(p => p[2] === 7))
  f.socket.write(new PacketWriter().setType(8).packInt32(-1).packInt32(-1).packByte(0).data)
  await maintenanceResident(f, received, 7)
})

test('disabled custom maintenance targets never require terrain to configure healthy routes', async t => {
  const hall = await backend(t)
  const f = await fixture(t, [target('hall', hall.port), { ...target('disabled', 7778, false), enabled: false, maintenance: { ...maintenanceDefaults(), enabled: true, mode: 'world', world: { source: 'tsb' } } }])
  await finishMaintenanceBackend(f, hall)
  assert.equal(f.runtime.sessions()[0].targetId, 'hall')
})

test('maintenance validates the whole transfer batch before moving anyone and keep leaves online players alone', async t => {
  const hall = await backend(t)
  const f = await fixture(t, [target('hall', hall.port)])
  await finishMaintenanceBackend(f, hall)
  await f.runtime.configure({ ...f.runtime.config, targets: [{ ...f.runtime.config.targets[0], maintenance: { ...maintenanceDefaults(), enabled: true } }] })
  await assert.rejects(f.runtime.maintenanceTransfer([{ targetId: 'hall', destinationId: 'maintenance' }, { targetId: 'missing', destinationId: 'keep' }]), /配置已变化/)
  assert.equal(f.runtime.sessions()[0].targetId, 'hall')
  assert.deepEqual(await f.runtime.maintenanceTransfer([{ targetId: 'hall', destinationId: 'keep' }]), { results: [] })
  assert.equal(f.runtime.sessions()[0].maintenanceTargetId, '')
})

test('maintenance resident may switch manually and is not recalled when original maintenance expires', async t => {
  const hall = await backend(t), world = await backend(t)
  const f = await fixture(t, [target('hall', hall.port), target('world', world.port, false)])
  await finishMaintenanceBackend(f, hall)
  const row = { ...f.runtime.config.targets[1], maintenance: { ...maintenanceDefaults(), enabled: true, mode: 'world' } }
  await f.runtime.configure({ ...f.runtime.config, targets: [f.runtime.config.targets[0], row] })
  const received = []; frames(f.socket, p => received.push(p))
  await f.runtime.switch(f.client.ID, 'world'); await maintenanceResident(f, received)
  f.socket.write(chat('/hall')); await wait(() => hall.connections.length === 2)
  await finishMaintenanceBackend(f, hall)
  await f.runtime.configure({ ...f.runtime.config, targets: [f.runtime.config.targets[0], { ...row, maintenance: { ...row.maintenance, until: Date.now() - 1 } }] })
  f.runtime.returnMaintainedPlayers(); await delay(30)
  assert.equal(world.connections.length, 0); assert.equal(f.runtime.sessions()[0].targetId, 'hall')
})

test('expired maintenance returns residents, and refused returns keep the original custom virtual terrain', async t => {
  const hall = await backend(t), world = await backend(t, { refuse: true })
  const f = await fixture(t, [target('hall', hall.port), target('world', world.port, false)])
  await finishMaintenanceBackend(f, hall)
  const file = buildingFile(20, 12, (raw, i, x, y) => { raw.fill(0, i, i + 14); if (y === 11) { raw.writeUInt16LE(0x20, i + 5); raw.writeUInt16LE(1, i) } })
  const prepared = prepareCaptchaBuilding(file.bytes, { spawnX: 5, spawnY: 10 })
  const row = { ...f.runtime.config.targets[1], maintenancePreparedWorld: prepared, maintenance: { ...maintenanceDefaults(), enabled: true, mode: 'world', world: { source: 'tsb' } } }
  await f.runtime.configure({ ...f.runtime.config, targets: [f.runtime.config.targets[0], row] })
  const received = []; frames(f.socket, p => received.push(p))
  await f.runtime.switch(f.client.ID, 'world'); await maintenanceResident(f, received)
  const terrain = f.client.tswebManaged.isolation.terrain
  received.length = 0
  await f.runtime.configure({ ...f.runtime.config, targets: [f.runtime.config.targets[0], { ...row, maintenancePreparedWorld: undefined, maintenance: { ...row.maintenance, until: Date.now() - 1 } }] })
  await wait(() => world.connections.length === 1 && f.client.tswebManaged.maintenance)
  await maintenanceResident(f, received)
  assert.equal(f.client.tswebManaged.isolation.terrain, terrain)
  assert.equal(f.socket.destroyed, false); assert.ok(f.client.tswebManaged.maintenance.retryAt > Date.now())
  assert.equal(received.some(p => p[2] === 2), false)
})

test('maintenance waits for the original backend to become ready before returning residents', async t => {
  const hall = await backend(t)
  const f = await fixture(t, [target('hall', hall.port)])
  await finishMaintenanceBackend(f, hall)
  const row = { ...f.runtime.config.targets[0], maintenance: { ...maintenanceDefaults(), enabled: true } }
  await f.runtime.configure({ ...f.runtime.config, targets: [row] })
  const received = []; frames(f.socket, p => received.push(p))
  await f.runtime.maintenanceTransfer([{ targetId: 'hall', destinationId: 'maintenance' }]); await maintenanceResident(f, received)
  const restored = { ...row, backendReady: false, maintenance: { ...row.maintenance, enabled: false } }
  await f.runtime.configure({ ...f.runtime.config, targets: [restored] }); f.runtime.returnMaintainedPlayers()
  await delay(30)
  assert.equal(hall.connections.length, 1); assert.equal(f.runtime.sessions()[0].maintenanceTargetId, 'hall')
  await f.runtime.configure({ ...f.runtime.config, targets: [{ ...restored, backendReady: true }] })
  await wait(() => hall.connections.length === 2); await finishMaintenanceBackend(f, hall)
  assert.equal(f.runtime.sessions()[0].targetId, 'hall')
})

test('administrator real-world evacuation starts every player concurrently and does not recall successful moves', async t => {
  const hall = await backend(t), world = await backend(t)
  const f = await fixture(t, [target('hall', hall.port), target('world', world.port, false)], 'hall', { connectTimeoutMs: 5000 })
  await finishMaintenanceBackend(f, hall)
  const socket = net.connect(f.runtime.listener.server.address().port, '127.0.0.1'); socket.on('error', () => {}); socket.resume(); t.after(() => socket.destroy())
  await once(socket, 'connect'); socket.write(greeting()); await wait(() => f.runtime.clients.size === 2)
  const other = [...f.runtime.clients.values()].find(client => client !== f.client)
  await wait(() => other.tswebManaged.ack)
  socket.write(Buffer.from([3, 0, 6])); await wait(() => other.state === 1)
  hall.connections[1].write(mapAndSpawn()); await wait(() => other.tswebManaged.networkReady)
  socket.write(spawn(0)); await wait(() => other.tswebManaged.attempt.result === 'completed')
  const rows = f.runtime.config.targets.map(row => ({ ...row, maintenance: { ...maintenanceDefaults(), enabled: row.id === 'hall' } }))
  await f.runtime.configure({ ...f.runtime.config, targets: rows })
  const pending = f.runtime.maintenanceTransfer([{ targetId: 'hall', destinationId: 'world' }])
  await wait(() => world.hellos.length === 2 && [...f.runtime.clients.values()].every(c => c.tswebManaged.ack))
  for (const connection of world.connections) connection.write(mapAndSpawn())
  await wait(() => f.runtime.sessions().every(s => s.connected))
  f.socket.write(spawn(0)); socket.write(spawn(0))
  const result = await pending
  assert.equal(result.results.length, 2); assert.ok(result.results.every(row => row.result === 'completed'))
  await f.runtime.configure({ ...f.runtime.config, targets: rows.map(row => ({ ...row, maintenance: maintenanceDefaults() })) })
  f.runtime.returnMaintainedPlayers(); await delay(30)
  assert.ok(f.runtime.sessions().every(s => s.targetId === 'world' && !s.maintenanceTargetId))
  assert.equal(hall.connections.length, 2)
})

test('maintenance warm entry preserves the actual slot and restores SSC inventory without accepting virtual inventory edits', async t => {
  const hall = await backend(t)
  const f = await fixture(t, [target('hall', hall.port)])
  await finishMaintenanceBackend(f, hall)
  const item = PlayerInventorySlotPacket.toBuffer({ playerId: 0, slot: 4, stack: 2, prefix: 0, itemType: 200, favorited: true, blocked: true })._0
  f.socket.write(item); await wait(() => f.client.player.inventory[4]?.netID === 200)
  f.client.player.id = 7; f.client.server.isSSC = true
  const row = { ...f.runtime.config.targets[0], maintenance: { ...maintenanceDefaults(), enabled: true } }
  await f.runtime.configure({ ...f.runtime.config, targets: [row] })
  const received = []; frames(f.socket, p => received.push(p))
  await f.runtime.maintenanceTransfer([{ targetId: 'hall', destinationId: 'maintenance' }])
  await maintenanceResident(f, received, 7)
  assert.ok(received.findIndex(p => p.equals(buffFrame(7))) >= 0)
  assert.ok(received.findIndex(p => p.equals(buffFrame(7))) < received.findIndex(p => p[2] === 7))
  const restored = received.filter(p => p[2] === 5).map(p => Parser.parse(p, true)).find(p => p.TAG === 'Ok' && p._0._0.slot === 4)
  assert.equal(restored._0._0.playerId, 7); assert.equal(restored._0._0.itemType, 200)
  f.socket.write(PlayerInventorySlotPacket.toBuffer({ playerId: 7, slot: 4, stack: 1, prefix: 0, itemType: 999, favorited: false, blocked: false })._0)
  await delay(30)
  assert.equal(f.client.player.inventory[4].netID, 200)
  assert.ok(received.some(p => p[2] === 12 && p[3] === 7))
})

test('slow receiver is bounded instead of growing the socket write queue indefinitely', async t => {
  const hall = await backend(t); const { socket, client, runtime } = await fixture(t, [target('hall', hall.port)])
  await wait(() => client.tswebManaged.ack)
  Object.defineProperty(client.socket, 'writableLength', { value: 8 * 1024 * 1024, configurable: true })
  client.sendDirect(Buffer.alloc(1024)); assert.equal(client.disconnecting, true)
  await once(socket, 'close'); await wait(() => runtime.sessions().length === 0)
})

function textTree(value) {
  return { mode: value.mode, text: value.text, substitutions: (value.substitutionList ?? []).map(textTree) }
}
function displayText(value) {
  if (value.mode === 0) return value.text
  const children = (value.substitutionList ?? []).map(displayText)
  if (value.mode === 2) return `[${value.text}]${children.join('')}`
  return value.text.replace(/\{(\d+)\}/g, (match, index) => children[Number(index)] ?? match)
}
function kicked(f) {
  const packets = f.received.filter(p => p[2] === 2)
  assert.equal(packets.length, 1, 'exactly one final disconnect packet reaches the client')
  const parsed = Parser.parse(packets[0], true)
  assert.equal(parsed.TAG, 'Ok'); assert.equal(parsed._0.TAG, 'Disconnect')
  return parsed._0._0.reason
}
const closed = async socket => { if (!socket.destroyed) await once(socket, 'close') }

for (const version of ['Terraria319', 'Terraria326']) {
  test(`${version} wrong initial password preserves localized refusal and never tries another world`, async t => {
    const denial = new NetworkText(2, 'Net.WrongPassword')
    const secured = await backend(t, { password: true, passwordRefusal: denial }), alternate = await backend(t)
    const f = await fixture(t, [target('secured', secured.port), target('alternate', alternate.port)], 'alternate', { routingMode: 'fill', gameVersion: version })
    await wait(() => f.client.tswebManaged.passwordPending)
    const secret = 'private-native-password'
    f.socket.write(new PacketWriter().setType(38).packString(secret).data)
    await closed(f.socket)
    const result = kicked(f), text = displayText(result)
    assert.match(text, /secured/); assert.match(text, /Net.WrongPassword/)
    assert.ok(JSON.stringify(textTree(result)).includes('"mode":2,"text":"Net.WrongPassword"'))
    assert.doesNotMatch(text, /所有默认|暂无可用|\[object Object\]/)
    assert.equal(alternate.connections.length, 0)
    const failures = f.events.filter(event => event.type === 'connection.failed')
    assert.equal(failures.length, 1); assert.equal(failures[0].code, 'password_incorrect'); assert.equal(failures[0].stage, 'password')
    assert.ok(!JSON.stringify(f.events).includes(secret))
  })
}

test('unknown initial rejection is terminal and retains nested localized substitutions after backend close', async t => {
  const denial = new NetworkText(1, 'Access denied: {0}; {1}', [new NetworkText(2, 'CLI.Banned', [new NetworkText(0, 'moderator reason')]), new NetworkText(0, 'unknown third-party text')])
  const secured = await backend(t, { refuse: denial, closeAfterRefusal: true }), alternate = await backend(t)
  const f = await fixture(t, [target('secured', secured.port), target('alternate', alternate.port)], 'alternate', { routingMode: 'fill' })
  await closed(f.socket)
  const reason = kicked(f), encoded = JSON.stringify(textTree(reason))
  assert.ok(encoded.includes(JSON.stringify(textTree(denial))))
  assert.match(displayText(reason), /Access denied:.*moderator reason.*unknown third-party text/)
  assert.equal(alternate.connections.length, 0)
  assert.equal(f.events.filter(event => event.type === 'connection.failed').length, 1)
})

for (const version of ['Terraria319', 'Terraria326']) for (const suffix of ['', '（剩余 00:00:59:59）']) {
  test(`${version} ban tickets and reasons survive proxy rejection ${suffix ? 'with expiry' : 'permanently'}`, async t => {
    const message = '#42 - 你已被封禁：fixture ban reason' + suffix
    const secured = await backend(t, { refuse: new NetworkText(0, message), closeAfterRefusal: true }), alternate = await backend(t)
    const f = await fixture(t, [target('secured', secured.port), target('alternate', alternate.port)], 'alternate', { routingMode: 'fill', gameVersion: version })
    await closed(f.socket)
    assert.ok(displayText(kicked(f)).includes(message), 'the client receives the original ban number, reason and remaining duration')
    assert.equal(alternate.connections.length, 0, 'a ban must not silently redirect the player into another world')
    assert.equal(f.events.find(event => event.type === 'connection.failed').code, 'backend_rejected')
  })
}

test('literal password refusal is shown verbatim without heuristic classification or credential diagnostics', async t => {
  const secured = await backend(t, { password: true, passwordRefusal: new NetworkText(0, '密码不匹配，请联系管理员。') }), alternate = await backend(t)
  const f = await fixture(t, [target('secured', secured.port), target('alternate', alternate.port)], 'alternate', { routingMode: 'fill' })
  await wait(() => f.client.tswebManaged.passwordPending)
  f.socket.write(new PacketWriter().setType(38).packString('sensitive-value').data)
  await closed(f.socket)
  assert.match(displayText(kicked(f)), /secured.*密码不匹配，请联系管理员。/s)
  assert.equal(f.events.find(event => event.type === 'connection.failed').code, 'backend_rejected')
  assert.equal(alternate.connections.length, 0)
  assert.ok(!JSON.stringify(f.events).includes('sensitive-value'))
})

test('initial handshake timeout and fallback timeout retain both world names and exact causes', async t => {
  const first = await backend(t, { silent: true }), backup = await backend(t, { silent: true })
  const f = await fixture(t, [target('first', first.port), target('backup', backup.port, false)], 'backup', { routingMode: 'fill', connectTimeoutMs: 100 })
  await closed(f.socket)
  const text = displayText(kicked(f))
  assert.match(text, /世界「first」：连接超时/)
  assert.match(text, /备用世界「backup」：连接超时/)
  assert.match(text, /当前没有可接入/); assert.doesNotMatch(text, /所有默认世界均未接受/)
  assert.equal(first.connections.length, 1); assert.equal(backup.connections.length, 1)
  assert.deepEqual(f.events.filter(event => event.type === 'connection.failed').map(event => event.code), ['connect_timeout', 'connect_timeout'])
})

test('in-game connection loss plus fallback timeout preserves the original disconnect chain', async t => {
  const first = await backend(t), backup = await backend(t, { silent: true })
  const f = await fixture(t, [target('first', first.port), target('backup', backup.port, false)], 'backup', { connectTimeoutMs: 150 })
  await finishMaintenanceBackend(f, first)
  first.connections[0].destroy()
  await closed(f.socket)
  const text = displayText(kicked(f))
  assert.match(text, /游戏连接已中断/); assert.match(text, /世界「first」：连接已中断/)
  assert.match(text, /备用世界「backup」：连接超时/)
  assert.deepEqual(f.events.filter(event => event.type === 'connection.failed').map(event => event.stage), ['playing', 'connecting'])
})

test('fallback connection refusal is distinguished from a handshake timeout', async t => {
  const probe = net.createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening')
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve))
  const first = await backend(t)
  const f = await fixture(t, [target('first', first.port), target('backup', port, false)], 'backup')
  await finishMaintenanceBackend(f, first)
  first.connections[0].destroy(); await closed(f.socket)
  const text = displayText(kicked(f))
  assert.match(text, /first.*连接已中断/s); assert.match(text, /备用世界「backup」：连接被拒绝/)
  assert.equal(f.events.filter(event => event.type === 'connection.failed').at(-1).code, 'connect_refused')
})

test('fallback wrong password retains original world loss and the backup rejection', async t => {
  const first = await backend(t), backup = await backend(t, { password: true, passwordRefusal: new NetworkText(2, 'Net.WrongPassword') })
  const f = await fixture(t, [target('first', first.port), target('backup', backup.port, false)], 'backup')
  await finishMaintenanceBackend(f, first)
  first.connections[0].destroy(); await wait(() => f.client.tswebManaged.passwordPending)
  f.socket.write(new PacketWriter().setType(38).packString('backup-private-password').data)
  await closed(f.socket)
  const text = displayText(kicked(f))
  assert.match(text, /first.*连接已中断/s); assert.match(text, /备用世界「backup」：\[Net.WrongPassword\]/)
  assert.equal(first.connections.length, 1); assert.equal(backup.connections.length, 1)
  assert.ok(!JSON.stringify(f.events).includes('backup-private-password'))
})

test('a normal in-game kick remains terminal even with an explicit server-full reason', async t => {
  const first = await backend(t), backup = await backend(t)
  const f = await fixture(t, [target('first', first.port), target('backup', backup.port, false)], 'backup')
  await finishMaintenanceBackend(f, first)
  first.connections[0].end(DisconnectPacket.toBuffer({ reason: new NetworkText(2, 'Net.ServerFull') })._0)
  await closed(f.socket)
  assert.match(displayText(kicked(f)), /first.*Net.ServerFull/s)
  assert.equal(backup.connections.length, 0)
  assert.equal(f.events.find(event => event.type === 'connection.failed').retryable, false)
})

test('stale data/error/close callbacks cannot poison a successful fallback or its failure history', async t => {
  const first = await backend(t), backup = await backend(t)
  const f = await fixture(t, [target('first', first.port), target('backup', backup.port, false)], 'backup')
  await finishMaintenanceBackend(f, first)
  const oldData = f.client.ServerHandleData, oldError = f.client.ServerHandleError, oldClose = f.client.ServerHandleClose
  first.connections[0].destroy()
  await wait(() => backup.hellos.length === 1 && f.client.tswebManaged.ack)
  oldError(Object.assign(new Error('stale error'), { code: 'ECONNRESET' }))
  oldData(DisconnectPacket.toBuffer({ reason: new NetworkText(0, 'stale kick') })._0); oldClose()
  backup.connections[0].write(mapAndSpawn()); await wait(() => f.runtime.sessions()[0]?.connected)
  f.socket.write(spawn(0)); await delay(30)
  assert.equal(f.socket.destroyed, false); assert.equal(f.client.server.name, 'backup')
  assert.equal(f.events.filter(event => event.type === 'connection.failed').length, 1)
  assert.equal(f.client.tswebManaged.failures.length, 0)
  assert.equal(f.received.filter(packet => packet[2] === 2).length, 0)
})

test('unsolicited native password is never replayed into a retried default', async t => {
  const first = await backend(t, { silent: true }), backup = await backend(t)
  const f = await fixture(t, [target('first', first.port), target('backup', backup.port)], '', { routingMode: 'fill', connectTimeoutMs: 150 })
  f.socket.write(new PacketWriter().setType(38).packString('unrequested-secret').data)
  await wait(() => backup.hellos.length === 1 && f.client.tswebManaged.ack)
  assert.equal(first.packets.some(packet => packet[2] === 38), false)
  assert.equal(backup.packets.some(packet => packet[2] === 38), false)
})

test('manual switch precheck retains the original connection; later transport failure reports the actual fallback', async t => {
  const first = await backend(t), silent = await backend(t, { silent: true })
  const f = await fixture(t, [target('first', first.port), { ...target('unready', 1, false), backendReady: false }, target('silent', silent.port, false)], 'first', { connectTimeoutMs: 150 })
  await finishMaintenanceBackend(f, first)
  const originalSocket = f.client.server.socket
  await assert.rejects(f.runtime.switch(f.client.ID, 'unready'), /尚未完成对接/)
  assert.equal(f.client.server.socket, originalSocket); assert.equal(originalSocket.destroyed, false)
  await assert.rejects(f.runtime.switch(f.client.ID, 'silent'), /silent.*备用大厅「first」/)
  await wait(() => first.connections.length === 2 && f.client.tswebManaged.ack)
  first.connections[1].write(mapAndSpawn()); await wait(() => f.runtime.sessions()[0]?.connected)
  assert.equal(f.client.server.name, 'first'); assert.notEqual(f.client.server.socket, originalSocket)
})

test('in-game fallback password uses private chat and retains both failures in the final packet', async t => {
  const first = await backend(t), backup = await backend(t, { password: true, passwordRefusal: new NetworkText(0, '备用世界密码错误') })
  const f = await fixture(t, [target('first', first.port), target('backup', backup.port, false)], 'backup')
  await finishMaintenanceBackend(f, first)
  const messages = [], send = f.client.sendChatMessage.bind(f.client)
  f.client.sendChatMessage = (message, color) => { messages.push(message); send(message, color) }
  first.connections[0].destroy(); await wait(() => f.client.tswebManaged.passwordChatPending)
  assert.ok(messages.some(message => typeof message === 'string' && message.includes('【世界密码】')))
  assert.ok(!f.received.some(packet => packet[2] === 37), 'native password menu cannot open after entering the game')
  const secret = '/first secret-that-must-not-be-a-command'
  f.socket.write(Buffer.concat([chat(secret), chat('isolated-following-chat')]))
  await closed(f.socket)
  assert.equal(backup.packets.filter(packet => packet[2] === 38).length, 1)
  assert.equal(backup.packets.filter(packet => packet[2] === 82).length, 0)
  assert.equal(first.connections.length, 1)
  assert.match(displayText(kicked(f)), /first.*连接已中断.*备用世界「backup」：备用世界密码错误/s)
  assert.ok(!JSON.stringify(f.events).includes(secret))
})

test('bounded failure summaries retain the original world and the latest failed destination', async t => {
  const servers = []
  for (let i = 0; i < 10; i++) servers.push(await backend(t, { refuse: new NetworkText(2, 'Net.ServerFull') }))
  const f = await fixture(t, servers.map((server, i) => target('world' + i, server.port)), '', { routingMode: 'fill' })
  await closed(f.socket)
  const text = displayText(kicked(f))
  assert.match(text, /世界「world0」/); assert.match(text, /世界「world9」/)
  assert.equal(f.events.filter(event => event.type === 'connection.failed').length, 10)
  assert.ok(servers.every(server => server.connections.length === 1))
  assert.ok(f.received.find(packet => packet[2] === 2).length < 65535)
})

test('oversized backend rejection produces a bounded readable final packet instead of a broken translation', async t => {
  const first = await backend(t, { refuse: new NetworkText(1, '{0}', [new NetworkText(0, '文'.repeat(3000))]) })
  const f = await fixture(t, [target('first', first.port)])
  await closed(f.socket)
  const text = displayText(kicked(f))
  assert.match(text, /first.*拒绝原因过长/s)
  assert.doesNotMatch(text, /\{0\}|\[object Object\]/)
  assert.ok(f.received.find(packet => packet[2] === 2).length < 1024)
})

test('exhausted bridge validation failures preserve each target and specific error code', async t => {
  const a = await backend(t, { bad: true }), b = await backend(t, { bad: true })
  const f = await fixture(t, [target('first', a.port), target('backup', b.port, false)], 'backup', { routingMode: 'fill' })
  await closed(f.socket)
  const text = displayText(kicked(f))
  assert.match(text, /first.*子服身份验证失败.*backup.*子服身份验证失败/s)
  assert.deepEqual(f.events.filter(event => event.type === 'connection.failed').map(event => event.code), ['bridge_invalid', 'bridge_invalid'])
})

test('native password deadline includes the challenged world in the client disconnect packet', async t => {
  const secured = await backend(t, { password: true }), backup = await backend(t)
  const f = await fixture(t, [target('secured', secured.port), target('backup', backup.port)], 'backup', { routingMode: 'fill' })
  await wait(() => f.client.tswebManaged.passwordPending)
  const deadline = f.client.tswebManaged.timer
  // Invoke the actual deadline closure without waiting one minute. Existing
  // mocked-clock tests independently verify its exact 60-second duration.
  deadline._onTimeout()
  await closed(f.socket)
  assert.match(displayText(kicked(f)), /secured.*60 秒内未输入世界密码/s)
  assert.equal(backup.connections.length, 0)
  assert.equal(f.events.find(event => event.type === 'connection.failed').code, 'password_timeout')
})

test('accepted password followed by an unconfirmed client spawn is not reported as a connection timeout', async t => {
  const secured = await backend(t, { password: true }), backup = await backend(t)
  const f = await fixture(t, [target('secured', secured.port), target('backup', backup.port, false)], 'backup', { connectTimeoutMs: 3000 })
  await wait(() => f.client.tswebManaged.passwordPending)
  f.socket.write(new PacketWriter().setType(38).packString('correct-private-password').data)
  await wait(() => f.client.tswebManaged.ack)
  f.socket.write(Buffer.from([3, 0, 6])); await wait(() => f.client.state === 1)
  secured.connections[0].write(mapAndSpawn()); await wait(() => f.runtime.sessions()[0]?.connected)
  f.client.tswebManaged.timer._onTimeout()
  await delay(25)
  assert.equal(f.socket.destroyed, false); assert.equal(backup.connections.length, 0)
  assert.equal(f.events.filter(event => event.type === 'connection.failed').length, 0)
  assert.equal(f.client.tswebManaged.attempt.result, 'original_spawn_unconfirmed')
  assert.equal(f.received.filter(packet => packet[2] === 2).length, 0)
})

test('blank or malformed backend rejection has an explicit readable reason and does not retry', async t => {
  for (const text of ['', '  ', null]) {
    const first = await backend(t), backup = await backend(t)
    const f = await fixture(t, [target('first', first.port), target('backup', backup.port)], 'backup', { routingMode: 'fill' })
    await wait(() => f.client.tswebManaged.ack)
    first.connections[0].end(text === null ? Buffer.from([3, 0, 2]) : DisconnectPacket.toBuffer({ reason: new NetworkText(0, text) })._0)
    await closed(f.socket)
    assert.match(displayText(kicked(f)), /first.*子服未提供有效的拒绝原因/s)
    assert.equal(backup.connections.length, 0)
  }
})

test('inactive identity does not require saved virtual city terrain, active identity does', async t => {
  const runtime = new Runtime()
  t.after(() => runtime.close())
  const config = {
    revision: 1, listenHost: '127.0.0.1', listenPort: 0, targets: [target('hall', 27771)], fallbackId: 'hall',
    identity: { enabled: false, mainCity: { enabled: true, virtual: true, world: { source: 'tsb' } } },
  }
  await runtime.configure(config)
  assert.equal(runtime.chooseEntry().targetId, 'hall')
  await assert.rejects(runtime.configure({ ...config, identity: { ...config.identity, enabled: true } }), /虚拟主城建筑尚未完成校验/)
})

test('a rebound target cannot admit using the previous server population snapshot', async t => {
  const runtime = new Runtime()
  t.after(() => runtime.close())
  const first = { ...target('hall', 27771), serverId: 'one' }
  const config = { revision: 1, listenHost: '127.0.0.1', listenPort: 0, targets: [first], fallbackId: 'hall',
    requirePopulation: true, population: [{ id: 'hall', online: 2, sessions: [] }] }
  await runtime.configure(config)
  assert.equal(runtime.chooseEntry().targetId, 'hall')
  await runtime.configure({ ...config, revision: 2, population: [], targets: [{ ...first, serverId: 'two', port: 27772 }] })
  assert.equal(runtime.chooseEntry(), null)
  runtime.population([{ id: 'hall', online: 0, sessions: [] }])
  assert.equal(runtime.chooseEntry().serverPort, 27772)
})

async function handoffFixture(t, other, extra = {}) {
  const hall = await backend(t)
  const f = await identityFixture(t, hall, { state: 'authenticated', account: { id: 'center-account', name: '中心玩家' } }, {}, {
    targets: [target('hall', hall.port), target('other', other.port, false)], ...extra,
  })
  await finishMaintenanceBackend(f, hall)
  return { f, hall }
}

test('center authorization outage falls back to the original hall without connecting to the failed destination', async t => {
  const other = await backend(t), { f, hall } = await handoffFixture(t, other)
  const original = f.runtime.authority
  f.runtime.authority = async (method, data) => {
    if (method === 'prepare' && data.targetId === 'other') throw Object.assign(new Error('offline'), { routeUnavailable: true })
    return original(method, data)
  }
  await assert.rejects(f.runtime.switch(f.client.ID, 'other'), /other.*备用大厅「hall」/)
  await wait(() => hall.hellos.length === 2)
  await finishMaintenanceBackend(f, hall)
  assert.equal(other.connections.length, 0)
  assert.equal(f.events.filter(e => e.type === 'connection.failed' && e.targetId === 'other').length, 1)
})

test('old backend close during a slow center handoff cannot abort or start a second switch', async t => {
  const other = await backend(t), { f, hall } = await handoffFixture(t, other)
  const original = f.runtime.authority
  let resume
  const delayed = new Promise(resolve => { resume = resolve })
  f.runtime.authority = async (method, data) => {
    if (method === 'prepare' && data.targetId === 'other') await delayed
    return original(method, data)
  }
  const switching = f.runtime.switch(f.client.ID, 'other')
  hall.connections[0].destroy()
  await wait(() => f.client.server.socket.destroyed)
  await assert.rejects(f.runtime.switch(f.client.ID, 'hall'), /正在连接/)
  resume()
  await finishMaintenanceBackend(f, other, switching)
  assert.equal(f.events.filter(e => e.type === 'fallback').length, 0)
  assert.equal(f.runtime.sessions()[0].targetId, 'other')
})

test('fallback identifies only grants that were never sent to a backend', async t => {
  const other = await backend(t, { silent: true }), { f, hall } = await handoffFixture(t, other, { connectTimeoutMs: 350 })
  await assert.rejects(f.runtime.switch(f.client.ID, 'other'), /备用大厅/)
  await wait(() => hall.hellos.length === 2)
  await finishMaintenanceBackend(f, hall)
  const prepares = f.calls.filter(c => c.method === 'prepare')
  assert.deepEqual(prepares.map(c => c.data.unusedFence), [undefined, undefined, 7])
  assert.equal(other.hellos.length, 0)
})

test('a failed source save cannot be treated as a destination outage', async t => {
  const other = await backend(t), { f, hall } = await handoffFixture(t, other)
  const original = f.runtime.authority
  f.runtime.authority = async (method, data) => {
    if (method === 'prepare') throw new Error('存档未保存')
    return original(method, data)
  }
  await assert.rejects(f.runtime.switch(f.client.ID, 'other'), /连接已结束/)
  assert.equal(hall.connections.length, 1)
  assert.equal(other.connections.length, 0)
  assert.equal(f.events.filter(e => e.type === 'fallback').length, 0)
})
