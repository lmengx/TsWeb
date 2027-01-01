import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { rollout } from '../rollout.mjs'

const task = { id: 'update-1', from: '2.0.0-a', version: '2.0.0-b' }
async function fixture(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'dimensions-rollout-'))
  t.after(() => fs.rm(home, { recursive: true, force: true }))
  const backends = {},
    nodes = {}
  for (const id of ['a', 'b']) {
    backends[id] = { endpoint: 'http://' + id + '.invalid', token: 'test' }
    nodes[id] = { active: task.from, candidate: '', generation: 0 }
  }
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    const n = nodes[url.hostname.split('.')[0]]
    const version = body.get('version')
    if (n.offline) throw Error('unreachable')
    switch (body.get('action')) {
      case 'prepare':
        if (n.refuse) throw Error('rejected')
        if (n.active !== version) n.candidate = version
        break
      case 'activate':
        if (n.fail) {
          n.candidate = ''
          throw Error('incompatible')
        }
        if (n.active === version) break
        if (n.candidate !== version) throw Error('not staged')
        n.active = version
        n.candidate = ''
        n.generation++
        if (n.drop) throw Error('lost reply')
        break
      case 'abort':
        if (n.candidate === version) n.candidate = ''
        break
      case 'status':
        break
      default:
        throw Error('unexpected action')
    }
    return Response.json({ ...n, status: '200' })
  })
  return {
    nodes,
    load: () => rollout(home, backends),
    pending: () => fs.readFile(path.join(home, 'handover.json'), 'utf8').then(JSON.parse),
  }
}

test('拒绝预载后撤销其他节点，保留旧版本', async (t) => {
  const { nodes, load, pending } = await fixture(t)
  nodes.b.refuse = true
  await assert.rejects(load().prepare(task), /rejected/)
  assert.deepEqual(await pending(), task)
  await load().recover(task.from)
  assert.equal(nodes.a.candidate, '')
  assert.equal(nodes.a.generation, 0)
  await assert.rejects(pending(), { code: 'ENOENT' })
})
test('丢失激活回执时查询状态，不重复切换', async (t) => {
  const { nodes, load } = await fixture(t)
  nodes.a.drop = true
  await load().prepare(task)
  await load().activate(task.version)
  await load().recover(task.version)
  for (const n of Object.values(nodes)) {
    assert.equal(n.active, task.version)
    assert.equal(n.generation, 1)
  }
})
test('部分节点生效后失败，按旧决定回退。恢复失败时保留任务', async (t) => {
  const { nodes, load, pending } = await fixture(t)
  await load().prepare(task)
  nodes.b.fail = true
  await assert.rejects(load().activate(task.version))
  assert.equal(nodes.a.active, task.version)
  nodes.b.fail = false
  nodes.a.offline = true
  await assert.rejects(load().recover(task.from))
  assert.deepEqual(await pending(), task)
  nodes.a.offline = false
  await load().recover(task.from)
  assert.equal(nodes.a.generation, 2)
  assert.equal(nodes.b.generation, 0)
  for (const n of Object.values(nodes)) assert.equal(n.active, task.from)
})
test('恢复指针冲突时拒绝发布，不覆盖已有任务', async (t) => {
  const { nodes, load, pending } = await fixture(t)
  await load().prepare(task)
  await assert.rejects(load().recover('2.0.0-c'), /冲突/)
  assert.equal(nodes.b.active, task.from)
  assert.deepEqual(await pending(), task)
})
