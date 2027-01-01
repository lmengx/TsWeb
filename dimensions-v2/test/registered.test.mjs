import test from 'node:test'
import assert from 'node:assert/strict'
import { authorize } from '../panel/scope.js'
import { binding, registered, syncRegistry, provision } from '../panel/registered.js'
import { privateIp } from '../panel/world.js'
import { inventory319 } from '../../plugins/dimensions/engine/slots319.ts'

test('委派管理须有模块、已停用世界与新增目标的完整范围', () => {
  const user = { usergroup: 'subadmin', username: 'user' }
  const targets = [{ serverId: 'a' }, { serverId: 'b', enabled: false }]
  const auth = {
    access: { module: (id) => id, hasModule: (u, id) => u === user && id === 'dimensions.manage' },
    canAccessServer: (u, id) => ['a', 'b'].includes(id),
  }
  assert.deepEqual(authorize(auth, user, 'config.save', targets).serverIds, ['a', 'b'])
  assert.throws(() => authorize(auth, user, 'worlds.prepare', targets, ['c']), { status: 403 })
  assert.throws(() => authorize(auth, user, 'stage', targets), { status: 403 })
  assert.throws(() => authorize(auth, { ...user }, 'kick', targets), { status: 403 })
  assert.throws(
    () => authorize({ ...auth, canAccessServer: (_, k) => k === 'a' }, user, 'reconcile', targets),
    { status: 403 },
  )
})

test('登记地址、回调地址和端口只接受独立、有效的内网端点', async () => {
  for (const value of ['localhost', '::1', '172.32.1.2', '100.3.4.13', '127.0.00.1', '0.0.0.0', '10.2.3.256'])
    assert.equal(privateIp(value), false)
  for (const value of ['127.0.0.1', '172.31.255.1', '192.168.10.2', '10.0.0.4'])
    assert.equal(privateIp(value), true)
  const server = { port: 7888, host: '10.0.1.2' }
  const input = { name: '新世界', serverId: 'srv-b', port: 7777, command: 'extra', sscMode: 'local' }
  const settings = { callbackHost: '10.0.1.1', controlPort: 17878 }
  assert.throws(() => binding(server, input, {}))
  assert.throws(() => binding(server, { ...input, allowDirect: true, backupUsers: false }, settings))
  assert.throws(() => binding(server, { ...input, group: 'group' }, settings))
  assert.throws(() => binding(server, { ...input, port: 7888 }, settings))
  const { target, backend } = binding(server, input, settings)
  assert.equal(backend.hook, 'http://10.0.1.1:17878')
  assert.equal(target.archiveGroupId, '')
  const ctx = { servers: { getRaw: () => ({ ...server, port: 8888 }) } }
  await assert.rejects(provision(ctx, target, backend, {}), /登记地址已变化/)
  assert.throws(() => registered({ servers: { getRaw: () => ({ ...server, enabled: false }) } }, 'srv-b'))
  const changes = await syncRegistry(ctx, (m, d) =>
    m === 'registeredNodes' ? [{ id: target.id, serverId: 'srv-b', endpoint: backend.endpoint }] : d,
  )
  assert.equal(changes.issues[0].reason, 'changed')
})

test('319 与 326 的 350 个实际槽位双向映射，不改写原缓冲', () => {
  const native = [
    ...Array.from({ length: 139 }, (_, i) => i),
    ...[299, 500, 700].flatMap((b) => Array.from({ length: 40 }, (_, i) => b + i)),
    499,
    ...Array.from({ length: 90 }, (_, i) => 900 + i),
  ].sort((a, b) => a - b)
  const frame = (slot) => {
    const b = Buffer.alloc(12)
    b.writeUInt16LE(12)
    b[2] = 5
    b.writeInt16LE(slot, 4)
    b[9] = 37
    return b
  }
  for (const [id, slot] of native.entries()) {
    const input = frame(id),
      packet = inventory319(input, true)
    assert.deepEqual(packet, frame(slot))
    assert.deepEqual(input, frame(id))
    assert.deepEqual(inventory319(packet, false), input)
  }
  assert.throws(() => inventory319(frame(350), true))
  assert.equal(inventory319(frame(139), false), null)
})
