import test from 'node:test';
import assert from 'node:assert/strict';
import { validateConfig, day } from '../config.js';
import { intervals, union, bar, label, windowFor } from '../ui/schedule.js';
const rule = patch => ({ id: 'night', name: '夜间', enabled: true, repeatDaily: true, startTime: '22:00', endTime: '06:00', ...patch });
const config = entries => ({ version: 1, entries, exemptGroups: [' owner ', 'OWNER', 'superadmin'] });
test('validation preserves legacy inheritance and all-day semantics; rejects invalid and duplicate rules', () => {
  const value = validateConfig(config([rule({ startTime: '2:00', endTime: '2:00', exemptGroups: null })]));
  assert.deepEqual(value.exemptGroups, ['owner', 'superadmin']); assert.deepEqual(value.entries[0].exemptGroups, []);
  assert.equal(value.entries[0].startTime, '02:00');
  for (const patch of [{ startTime: '24:00' }, { endTime: '11:60' }, { enabled: 'false' }, { repeatDaily: false, startDate: '2026-02-30', endDate: '2026-03-02' }, { repeatDaily: false, startDate: '2026-10-24', endDate: '2026-10-23' }]) assert.throws(() => validateConfig(config([rule(patch)])), { status: 400 });
  assert.throws(() => validateConfig(config([rule(), rule()])), { status: 400 });
  assert.throws(() => day('0000-01-01'), { status: 400 });
});
test('server civil time projection crosses midnight, clips long spans, supports daytime and disabled states', () => {
  const date = '2026-10-24'; const [start,end] = windowFor(date);
  const spans = intervals(rule(), date); assert.equal(spans.length, 1);
  assert.equal(label(spans[0][0], date), '22:00'); assert.equal(label(spans[0][1], date), '次日 06:00');
  assert.deepEqual(bar(spans[0], date), { left: '25%', width: '50%' });
  assert.deepEqual(intervals(rule({ enabled: false }), date), []);
  assert.deepEqual(intervals(rule({ startTime: '12:00', endTime: '13:30' }), date), []);
  assert.deepEqual(union(intervals(rule({ startTime: '00:00', endTime: '00:00' }), date)), [[start,end]]);
  const once = rule({ repeatDaily: false, startDate: '2026-10-23', endDate: '2026-10-26', startTime: '00:00', endTime: '08:00' });
  assert.deepEqual(intervals(once, date), [[start,end]]);
});
test('final projection merges overlaps and touching rules without erasing gaps', () => {
  assert.deepEqual(union([[5,8],[1,3],[3,6],[10,11]]), [[1,8],[10,11]]);
  const date = '2026-10-24', daily = intervals(rule(), date);
  const once = intervals(rule({ repeatDaily: false, startDate: '2026-10-25', endDate: '2026-10-25', startTime: '00:00', endTime: '08:00' }), date);
  const merged = union([...daily, ...once]); assert.equal(merged.length, 1); assert.equal(label(merged[0][1], date), '次日 08:00');
});
