import test from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { randomId } from '../core/ids.js'

const v4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

test('secure contexts keep the native randomUUID value', () => {
  const first = randomId(webcrypto), second = randomId(webcrypto)
  assert.match(first, v4)
  assert.notEqual(first, second)
})

test('plain HTTP origins fall back to v4 ids built from getRandomValues', () => {
  // A LAN address over plain HTTP exposes getRandomValues but no randomUUID and no subtle.
  const provider = { getRandomValues(bytes) { return webcrypto.getRandomValues(bytes) } }
  const ids = new Set(Array.from({ length: 200 }, () => randomId(provider)))
  assert.equal(ids.size, 200)
  for (const id of ids) {
    assert.match(id, v4)
    assert.equal(id.length, 36)
  }
})

test('every id is long enough for the game-server idempotency check', () => {
  const provider = { getRandomValues(bytes) { return webcrypto.getRandomValues(bytes) } }
  // WorldStartup rejects requestId shorter than 16 characters.
  assert.ok(randomId(provider).length >= 16)
  assert.ok(randomId(provider).replaceAll('-', '').length === 32)
})

test('a provider without secure randomness fails clearly instead of using Math.random', () => {
  assert.throws(() => randomId({}), /不支持安全随机数/)
  assert.throws(() => randomId(null), /不支持安全随机数/)
})
