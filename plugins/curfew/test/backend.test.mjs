import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { apply } from '../index.js';
import { CurfewService } from '../service.js';
import { validateConfig } from '../config.js';
import { businessAuth } from '../../accounts/test/business-auth.mjs';
const revision = 'a'.repeat(64);
const config = () => ({ version: 1, defaultMessage: '{now} {endTime}', exemptGroups: ['owner'], entries: [{ id: 'night', name: '夜间', enabled: true, repeatDaily: true, startTime: '22:00', endTime: '06:00', exemptGroups: [], message: '' }] });
const good = () => ({ ok: true, status: 200, data: { status: '200', revision, now: '2026-10-24T18:00:00', activeCount: 0, recovery: null, config: validateConfig(config()) } });

test('routes enforce module and server scope, post full config, propagate conflicts and do not confirm failed writes', async t => {
  const app = express(); app.use(express.json()); const calls = [], dispose = [];
  let result = good();
  const users = { root: { username: 'root', usergroup: 'superadmin' }, custom: { username: 'limited', usergroup: 'subadmin', serverPermissions: { one: ['curfew.manage'] }, serverId: 'one' }, denied: { username: 'denied', usergroup: 'subadmin', serverId: 'one' } };
  const ctx = { webServer: { app }, auth: businessAuth({ authenticateToken: async token => { if (!users[token]) throw Error(); return users[token]; }, canAccessServer: (u, id) => u.usergroup === 'superadmin' || u.serverId === id }),
    servers: { getRaw: id => ['one', 'two'].includes(id) ? { id } : null },
    tshock: { fetchFor: async (...args) => { calls.push(['GET', ...args]); return result; }, postFor: async (...args) => { calls.push(['POST', ...args]); return result; } },
    on: (name, handler) => { if (name === 'dispose') dispose.push(handler); } };
  apply(ctx);
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const request = (token, method = 'GET', body, id = 'one') => fetch(`http://127.0.0.1:${server.address().port}/api/curfew/config`, { method, headers: { authorization: `Bearer ${token}`, 'x-server-id': id, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  assert.equal((await request('invalid')).status, 401); assert.equal((await request('denied')).status, 403);
  assert.equal((await request('custom', 'GET', null, 'two')).status, 403);
  assert.equal((await request('custom', 'POST', { config: config(), expectedRevision: revision }, 'two')).status, 403);
  assert.equal(calls.length, 0);
  assert.equal((await request('custom')).status, 200);
  assert.equal((await request('custom', 'POST', { config: config(), expectedRevision: revision })).status, 200);
  assert.equal(calls.at(-1)[0], 'POST'); assert.equal(calls.at(-1)[2], '/data/curfew/config/set');
  assert.deepEqual(JSON.parse(calls.at(-1)[3].config), validateConfig(config()));
  const before = calls.length;
  assert.equal((await request('custom', 'POST', { config: config(), expectedRevision: '' })).status, 400); assert.equal(calls.length, before);
  result = { ok: true, status: 200, data: { status: '409', error: '配置已被修改' } };
  assert.equal((await request('custom', 'POST', { config: config(), expectedRevision: revision })).status, 409);
  result = { ok: true, status: 200, data: { status: '500', error: '保存失败' } };
  assert.equal((await request('custom', 'POST', { config: config(), expectedRevision: revision })).status, 502);
  result = { ok: false, status: 404, data: {} }; assert.equal((await request('custom')).status, 501);
  result = { ok: false, status: 403, data: {} }; assert.match(await (await request('custom')).text(), /tsweb.curfew.manage/);
  result = good(); result.data.config = {}; assert.equal((await request('custom')).status, 502);
  result = good(); dispose.forEach(fn => fn()); assert.equal((await request('root')).status, 503);
});
test('pending reads reject after unload or cancellation and invalid targets do not contact game server', async () => {
  let resolve;
  const ctx = { servers: { getRaw: id => id === 'one' ? {} : null }, tshock: { fetchFor: () => new Promise(r => resolve = r) } };
  const service = new CurfewService(ctx);
  await assert.rejects(service.call('', false), { status: 400 }); await assert.rejects(service.call('missing', false), { status: 404 });
  const pending = service.call('one', false); service.disposed = true; resolve(good()); await assert.rejects(pending, { status: 503 });
  service.disposed = false; const controller = new AbortController(), canceled = service.call('one', false, null, controller.signal);
  controller.abort(); resolve(good()); await assert.rejects(canceled, { name: 'AbortError' });
});
