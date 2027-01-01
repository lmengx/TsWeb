import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { pair } from '../pair.mjs'
const fixture = new URL('./mirror-fixture.mjs', import.meta.url)

test('备用实例耗尽全部额度后活动实例退出，未核对的输出继续按序提交', { timeout: 8000 }, async (t) => {
  const done = Promise.withResolvers()
  const out = []
  const pool = pair(
    fixture,
    {},
    (msg) => {
      if (msg.type === 'ready') return
      out.push(msg.id)
      if (out.length === 1024) done.resolve()
    },
    () => {},
    done.reject,
  )
  t.after(() => pool.terminate())
  pool.send({ burst: 1024, hold: pool.leader })
  for (let n = 0; n < 300 && pool.peak < 256; n++) await sleep(10)
  assert.equal(pool.peak, 256)
  assert.deepEqual(out, [])
  await pool.eject()
  await done.promise
  assert.equal(pool.count, 1)
  assert.deepEqual(out, Array.from({ length: 1024 }, (_, i) => i))
})

test('活动 Worker 在消息队列中异常退出，存活实例按顺序仅提交一次', { timeout: 8000 }, async (t) => {
  const results = []
  const sizes = []
  const done = Promise.withResolvers()
  const pool = pair(
    fixture,
    {},
    (m) => {
      if (m.type === 'ready') return
      results.push(m.id)
      if (m.id === 100) done.resolve()
    },
    (size) => sizes.push(size),
    done.reject,
  )
  t.after(() => pool.terminate())
  for (let i = 0; i <= 100; i++) pool.send({ id: i, crash: i === 41 ? pool.leader : null })
  await done.promise
  assert.deepEqual(sizes, [1])
  assert.deepEqual(
    results,
    Array.from({ length: 101 }, (_, i) => i),
  )
})
test('两个实例输出不一致时，拒绝执行这笔外部操作', { timeout: 8000 }, async (t) => {
  const done = Promise.withResolvers()
  const results = []
  const pool = pair(
    fixture,
    {},
    (m) => results.push(m.type),
    () => {},
    done.resolve,
  )
  t.after(() => pool.terminate())
  pool.send({ id: 1, split: true })
  assert.match(await done.promise, /输出不一致/)
  assert.deepEqual(results, ['ready'])
})
test('一侧延迟时 8192 笔外部操作不丢不重，待核对队列不超过 256 条', { timeout: 10000 }, async (t) => {
  const done = Promise.withResolvers()
  const out = []
  const pool = pair(
    fixture,
    {},
    (msg) => {
      if (msg.type === 'ready') return
      out.push(msg.id)
      if (out.length === 8192) done.resolve()
    },
    () => {},
    done.reject,
  )
  t.after(() => pool.terminate())
  pool.send({ burst: 8192, slow: pool.leader })
  await done.promise
  assert.ok(pool.peak > 0 && pool.peak <= 256)
  assert.deepEqual(
    out,
    Array.from({ length: 8192 }, (_, i) => i),
  )
})
