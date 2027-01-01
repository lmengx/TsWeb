import test from 'node:test'
import assert from 'node:assert/strict'
import { TransferGate } from '../transfer-gate.mjs'
import { readPolicy, applyPolicy } from '../policy.mjs'
import { storage, readStorage } from '../storage.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

test('排队期间断线或桥接未恢复时不允许重放原请求', async () => {
  const gate = new TransferGate()
  const executed = []
  const add = (id) => gate.submit({ sessionId: id, targetId: 'a' }, () => executed.push(id))
  gate.close()
  const first = add('old')
  const second = add('other')
  gate.cancel('old')
  await assert.rejects(first, /已离线/)
  gate.rejectAll('等待恢复')
  await assert.rejects(second, /等待恢复/)
  assert.equal(gate.open(), 0)
  await add('reconnected')
  assert.deepEqual(executed, ['reconnected'])
})

test('等待旧服操作，新目标按会话去重，失败后队列继续', async () => {
  const gate = new TransferGate(1),
    start = Promise.withResolvers(),
    trace = []
  const request = (id, target = 'b') =>
    gate.submit({ sessionId: id, targetId: target }, async () => {
      trace.push(id)
      if (id === 'one') await start.promise
      if (id === 'two') throw Error('已离线')
      return target
    })
  const running = request('one')
  gate.close()
  const pending = request('two')
  assert.equal(pending, request('two'))
  await assert.rejects(request('two', 'c'), { status: 409 })
  const last = request('three')
  start.resolve()
  await running
  assert.deepEqual(trace, ['one'])
  assert.equal(gate.open(), 2)
  await assert.rejects(pending, /已离线/)
  assert.equal(await last, 'b')
  assert.deepEqual(trace, ['one', 'two', 'three'])
  assert.equal(gate.running + gate.queued, 0)
})
test('面板不下发密钥，不允许修改存档组、目标或禁用全部入口', () => {
  const config = {
    connectionLimit: 20,
    connectionRate: 100,
    connectTimeoutMs: 16000,
    identity: { chatRate: 2 },
    fallbackId: 'a',
    targets: [
      {
        id: 'a',
        serverId: 's',
        enabled: true,
        entry: true,
        name: '大厅',
        bridgeKey: 'private',
        archiveGroupId: 'shared',
      },
    ],
  }
  const policy = readPolicy(config)
  assert.ok(!JSON.stringify(policy).includes('private'))
  policy.targets[0].archiveGroupId = 'solo'
  policy.targets[0].serverId = 'new'
  const live = applyPolicy(config, policy)
  assert.equal(live.targets[0].archiveGroupId, 'shared')
  assert.equal(live.targets[0].serverId, 's')
  policy.targets[0].entry = false
  assert.throws(() => applyPolicy(config, policy), /默认入口/)
})
test('新旧中心并存时只接受当前修订号，磁盘重开和跨组更新保持一致', (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'dimension-store-'))
  const empty = { revision: 0, archiveRows: [] }
  const first = storage(home, empty, true),
    second = storage(home, empty, false)
  t.after(() => {
    first.close()
    second.close()
    rmSync(home, { recursive: true, force: true })
  })
  const row = { accountId: 'a', groupId: 'solo', revision: 1, data: { bag: [1] } }
  const state = { revision: 1, archiveRows: [row] }
  first.commit(empty, state)
  assert.throws(() => second.commit(empty, { revision: 1, archiveRows: [] }), /过期/)
  assert.deepEqual(readStorage(home), state)
  const next = { revision: 2, archiveRows: [row, { ...row, groupId: 'shared', data: { bag: [] } }] }
  second.commit(state, next)
  assert.deepEqual(first.read(), next)
  assert.throws(() => first.verify(1))
})
