import test from 'node:test'
import assert from 'node:assert/strict'
import { maintenanceDefaults, maintenanceActive, validateMaintenance } from '../maintenance.js'
import { defaults, validateConfig } from '../config.js'
import { EntryRouter } from '../runtime/routing.mjs'

test('legacy maintenance is disabled and expiration is a timestamp boundary', () => {
  const row = { id: 'hall', name: 'hall', command: 'hall', serverId: 'hall', host: '127.0.0.1', port: 7777, enabled: true, entry: true, hidden: false }
  const config = validateConfig({ ...defaults(), listenPort: 17777, targets: [row], fallbackId: 'hall' })
  assert.deepEqual(config.targets[0].maintenance, maintenanceDefaults())
  assert.equal(maintenanceActive(row, 100), false)
  row.maintenance = { ...maintenanceDefaults(), enabled: true, until: 100 }
  assert.equal(maintenanceActive(row, 99), true)
  assert.equal(maintenanceActive(row, 100), false)
  row.maintenance.until = null
  assert.equal(maintenanceActive(row, 101), true)
})

test('maintenance validates mode, messages, deadlines and TSB resource identifiers', () => {
  const value = { ...maintenanceDefaults(), enabled: true, mode: 'world', message: '  请稍候  ', world: { source: 'tsb', assetId: 'a'.repeat(64), spawnX: 4, spawnY: 10 } }
  assert.equal(validateMaintenance(value).message, '请稍候')
  assert.equal(validateMaintenance(value).world.source, 'tsb')
  for (const patch of [{ enabled: 1 }, { mode: 'disconnect' }, { message: '' }, { message: 'a'.repeat(501) }, { until: -1 }, { until: 1.5 }, { until: Infinity }, { world: { ...value.world, assetId: '../secret' } }, { world: { ...value.world, spawnY: null } }]) {
    assert.throws(() => validateMaintenance({ ...value, ...patch }), { status: 400 })
  }
})

test('entry routing avoids maintenance and unready backends', () => {
  const rows = ['hall', 'world', 'other'].map(id => ({ id, enabled: true, entry: true, maintenance: maintenanceDefaults() }))
  rows[0].maintenance.enabled = true
  rows[1].backendReady = false
  const router = new EntryRouter()
  assert.equal(router.choose({ routingMode: 'fill', targets: rows }, new Map()).id, 'other')
  rows[2].maintenance.enabled = true
  assert.equal(router.choose({ routingMode: 'fill', targets: rows }, new Map()), null)
})
