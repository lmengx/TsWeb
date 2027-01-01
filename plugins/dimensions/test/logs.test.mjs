import test from 'node:test'
import assert from 'node:assert/strict'
import { LogBuffer, safeLog } from '../logs.js'

test('console ring buffer has monotonic cursor, bounded retention and explicit gaps', () => {
  const buffer = new LogBuffer(3)
  for (let i = 0; i < 5; i++) buffer.append('info', 'line ' + i)
  assert.deepEqual(buffer.read().logs.map(row => row.id), [3, 4, 5])
  assert.equal(buffer.read(1).truncated, true)
  assert.deepEqual(buffer.read(4).logs.map(row => row.id), [5])
  assert.equal(buffer.read(5).logs.length, 0)
  assert.throws(() => buffer.read(NaN), { status: 400 }); assert.throws(() => buffer.read(0, 401), { status: 400 })
})

test('console log output strips secrets, terminal control sequences and excessive content', () => {
  const key = 'a'.repeat(64)
  const value = safeLog(`\x1b[31merror\x00 {"token":"not-for-browser", "password":"private"} bridgeKey=${key} eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature`)
  assert.ok(!value.includes('not-for-browser')); assert.ok(!value.includes('private')); assert.ok(!value.includes(key)); assert.ok(!value.includes('eyJ')); assert.ok(!value.includes('\x1b'))
  assert.equal(safeLog('x'.repeat(5000)).length, 2048)
})
