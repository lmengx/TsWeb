import { businessAuth } from '../../accounts/test/business-auth.mjs'
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import { apply } from '../index.js';

async function fixture(result) {
  const ctx = new Context();
  const routes = new Map();
  const calls = [];
  ctx.auth = businessAuth({ verifyAuth: () => (_req, _res, next) => next(), requireServerManager: () => (_req, _res, next) => next() });
  ctx.webServer = { app: { get() {}, post: (path, ...handlers) => routes.set(path, handlers.at(-1)) } };
  ctx.servers = { list: async () => [{ id: 'selected' }], getRaw: id => ({ id, token: 'test' }) };
  ctx.tshock = { fetchFor: async (...args) => { calls.push(args); return result; } };
  await apply(ctx);
  return { calls, async request(body) {
    const res = { code: 200, body: null, status(code) { this.code = code; return this; }, json(value) { this.body = value; return this; } };
    await routes.get('/api/tshock/itemscan-by-id')({ headers: { 'x-server-id': 'selected' }, body }, res);
    return res;
  } };
}

test('item-holder proxy forwards selected server, item and online/all scope', async () => {
  for (const scope of ['online', 'all']) {
    const payload = { status: 200, scope, players: [{ accountName: 'Account', stack: 2 }] };
    const f = await fixture({ ok: true, status: 200, data: payload });
    const res = await f.request({ itemId: 42, ...(scope === 'all' ? { scope } : {}) });
    assert.equal(res.code, 200);
    assert.deepEqual(res.body, payload);
    assert.equal(f.calls[0][0].id, 'selected');
    assert.equal(f.calls[0][1], '/data/anticheat/item-config/scan-by-id');
    assert.deepEqual(f.calls[0][2], { itemId: 42, scope });
    assert.deepEqual(f.calls[0][3], { timeoutMs: scope === 'all' ? 30000 : 5000 });
  }
});

test('all-player query rejects old DLL results instead of labelling online data as all', async () => {
  for (const data of [{ status: 200, players: [] }, { players: [] }]) {
    const f = await fixture({ ok: true, status: 200, data });
    const res = await f.request({ itemId: 42, scope: 'all' });
    assert.equal(res.code, 502);
    assert.match(res.body.error, /更新游戏服/);
    const online = await f.request({ itemId: 42 });
    assert.equal(online.code, 200);
  }
});

test('holder query preserves failures and rejects invalid scope without contacting game server', async () => {
  const f = await fixture({ ok: false, status: 401, data: { response: 'Invalid token' } });
  const invalid = await f.request({ itemId: 42, scope: 'invalid' });
  assert.equal(invalid.code, 400);
  assert.equal(f.calls.length, 0);
  const failure = await f.request({ itemId: 42, scope: 'all' });
  assert.notEqual(failure.code, 401);
  assert.equal(failure.body.error, 'Invalid token');
  const business = await fixture({ ok: true, status: 200, data: { status: 500, error: '读取失败' } });
  assert.equal((await business.request({ itemId: 42, scope: 'all' })).body.error, '读取失败');
});
