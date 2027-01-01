import test from 'node:test'
import assert from 'node:assert/strict'
import { SpawnAttempt } from '../runtime/spawn-attempt.mjs'
test('spawn confirmation is per attempt, requires map/49, accepts sentinel and rejects wrong context/slot', () => {
  const attempt = new SpawnAttempt('attempt-1', 'hall', 100)
  const spawn = { playerId: 3, x: -1, y: -1, context: 'SpawningIntoWorld' }
  assert.equal(attempt.observeClient(spawn, 3), false)
  attempt.observeServer(7); attempt.observeServer(10); attempt.observeServer(49)
  assert.equal(attempt.snapshot().result, 'original_spawn_unconfirmed')
  assert.equal(attempt.observeClient(spawn, 2), false)
  assert.equal(attempt.observeClient({ ...spawn, context: 'ReviveFromDeath' }, 3), false)
  assert.equal(attempt.observeClient(spawn, 3, 200), true)
  assert.equal(attempt.snapshot().switchMs, 100)
  assert.equal(attempt.snapshot().result, 'completed')
})
test('late spawn never fills an expired/superseded attempt and tile count is not fixed at 15', () => {
  const previous = new SpawnAttempt('old', 'hall')
  previous.observeServer(7); previous.observeServer(10); previous.observeServer(49); previous.finish('superseded_by_next_switch')
  const next = new SpawnAttempt('new', 'world', Date.now(), true)
  const spawn = { playerId: 0, x: -1, y: -1, context: 'SpawningIntoWorld' }
  assert.equal(previous.observeClient(spawn, 0), false)
  assert.equal(next.observeClient(spawn, 0), false)
  next.observeServer(7); next.observeServer(10); next.observeServer(49)
  assert.equal(next.observeClient(spawn, 0), false, 'a delayed packet cannot be attributed after superseding an unresolved spawn')
  assert.equal(next.snapshot().confirmationAmbiguous, true)
  assert.equal(previous.snapshot().c2sSpawnConfirmed, false)
})
