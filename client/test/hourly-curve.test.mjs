import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hourlyCurve, hourlySegments } from '../core/hourly-curve.js'

test('hourly curve starts at midnight and stops at the last supplied hour', () => {
  const heightAt = count => 100 - count * 5
  assert.equal(hourlyCurve([], heightAt), '')
  assert.equal(hourlyCurve([3], heightAt), 'M5 85')
  assert.match(hourlyCurve([3, 8], heightAt), /^M5 85 C.* 15 60$/)
})

test('hourly curve preserves samples and continuous slopes without overshooting peaks or plateaus', () => {
  const values = [0, 2, 6, 7, 3, 3, 0, 8, 0]
  const segments = hourlyCurve(values, n => n).split(' C').slice(1)
  assert.equal(segments.length, values.length - 1)
  let previousSlope
  segments.forEach((segment, i) => {
    const [, start, , end, x, y] = segment.split(' ').map(Number)
    const a = values[i], b = values[i + 1]
    assert.equal(x, 15 + 10 * i)
    assert.equal(y, b)
    for (const control of [start, end])
      assert.ok(control >= Math.min(a, b) && control <= Math.max(a, b))
    if (i) assert.ok(Math.abs(start - a - previousSlope) < 1e-10)
    if (i === 1) assert.ok(start > a && end < b)
    previousSlope = b - end
  })
})

test('hourly chart splits at missing observations without discarding zero counts', () => {
  const segments = hourlySegments([null, 0, 5, null, null, 12, null], n => 100 - n)
  assert.deepEqual(segments.map(s => [s.first, s.single]), [[1,false],[5,true]])
  assert.match(segments[0].path, /^M5 100 C.* 15 95$/)
  assert.equal(segments[1].path, 'M5 88')
  assert.deepEqual(hourlySegments([null,null], n => n), [])
})
