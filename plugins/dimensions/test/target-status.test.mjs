import test from 'node:test'
import assert from 'node:assert/strict'
import { targetStatus } from '../ui/target-status.js'
const target = { enabled: true, maintenance: { enabled: false } }, running = { phase: 'running' }, ready = { ready: true }
test('a running entry and a ready bridge are both required for an available state', () => {
  assert.equal(targetStatus(target, { runtime: running, bridge: ready }).code, 'ready')
  assert.equal(targetStatus(target, { runtime: { phase: 'stopped' }, bridge: ready }).code, 'proxy')
  assert.equal(targetStatus(target, { bridge: ready }).code, 'unknown')
  assert.equal(targetStatus(target, { runtime: running }).code, 'bridge')
})
test('a degraded management connection never reports healthy even when trusted pairing remains', () => {
  for (const trusted of [true, false]) { const state = targetStatus(target, { runtime: running, bridge: { ready: trusted, degraded: true } }); assert.equal(state.tone, 'warn'); assert.equal(state.code, 'degraded') }
})
test('binding failures and disabled routes take precedence over a stale ready bridge', () => {
  assert.equal(targetStatus(target, { runtime: running, bridge: ready, issue: { reason: 'missing', message: '已删除' } }).code, 'binding')
  assert.equal(targetStatus({ ...target, enabled: false }, { runtime: running, bridge: ready }).code, 'disabled')
})
test('only maintenance that has not expired blocks normal admission', () => {
  assert.equal(targetStatus({ ...target, maintenance: { enabled: true, mode: 'world', until: Date.now() + 100000 } }, { runtime: running, bridge: ready }).code, 'maintenance')
  assert.equal(targetStatus({ ...target, maintenance: { enabled: true, mode: 'world', until: 1 } }, { runtime: running, bridge: ready }).code, 'ready')
})
