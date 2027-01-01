import { test } from 'node:test'
import assert from 'node:assert/strict'
import { serverStartedAt } from '../uptime.js'

test('uptime normalization produces only a process start timestamp from .NET TimeSpan values', () => {
  const now = Date.UTC(2026, 9, 16)
  assert.equal(serverStartedAt('0.01:50:50', now), now - (3600 + 50 * 60 + 50) * 1000)
  assert.equal(serverStartedAt('2.03:04:05.1234567', now), now - 183845123)
  assert.equal(serverStartedAt('23:59:59', now), now - 86399000)
  assert.equal(serverStartedAt('00:00:00', now), now)
  for (const invalid of [null, '', 'bad', '24:00:00', '-1.00:00:00', '1:99:00', '1:00', 500, 'Infinity.00:00:00']) assert.equal(serverStartedAt(invalid, now), null)
})
