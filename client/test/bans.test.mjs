import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readBanResponse } from '../../plugins/base/ban-response.js';

test('ban reads reject REST errors inside HTTP 200 instead of reporting zero bans', () => {
  for (const data of [{ status: '403', error: '缺少 rest.viewbans' }, { status: '401', response: 'Invalid token' }]) {
    assert.throws(() => readBanResponse({ ok: true, status: 200, data }),
      err => err.status === (data.status === '401' ? 502 : Number(data.status)) && err.message === (data.error || data.response));
  }
});

test('ban reads distinguish missing or invalid lists from a successful empty list', () => {
  for (const data of [null, {}, { bans: {} }, { bans: 'invalid' }]) {
    assert.throws(() => readBanResponse({ ok: true, status: 200, data }), err => err.status === 502);
  }
  assert.deepEqual(readBanResponse({ ok: true, status: 200, data: { bans: [] } }), []);
  const bans = Array.from({ length: 25 }, (_, ticket_number) => ({ ticket_number }));
  assert.equal(readBanResponse({ ok: true, status: 200, data: { bans } }).length, 25);
});

test('ban reads preserve HTTP permission errors', () => {
  assert.throws(() => readBanResponse({ ok: false, status: 403, data: { error: '权限不足' } }),
    err => err.status === 403 && err.message === '权限不足');
});

test('game server authentication errors never become panel HTTP 401', () => {
  for (const result of [
    { ok: true, status: 200, data: { status: '401', response: 'Invalid token' } },
    { ok: false, status: 401, data: { error: 'Invalid token' } },
  ]) {
    assert.throws(() => readBanResponse(result), err => err.status === 502 && err.message === 'Invalid token');
  }
});
