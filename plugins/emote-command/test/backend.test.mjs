import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { apply } from '../index.js';
import { EmoteService } from '../service.js';
import { validateConfig } from '../config.js';
import { businessAuth } from '../../accounts/test/business-auth.mjs';
import { searchEmotes } from '../ui/search.js';
import { EMOTE_PRESETS } from '../ui/emotes.js';

const revision = 'a'.repeat(64);
const config = () => ({ cooldownMs: 700, emotes: [{ emojiId: 0, enabled: true, ignorePermission: false, remark: '回血', commands: [' /heal ', '', 'give {player} 3500 1'] }] });
const good = () => ({ ok: true, status: 200, data: { status: '200', revision, config: validateConfig(config()) } });
test('all old presets, Chinese/ID substring and fuzzy search, custom range and exact config semantics', () => {
  assert.equal(EMOTE_PRESETS.length, 151); assert.equal(new Set(EMOTE_PRESETS.map(x => x.id)).size, 151);
  assert.equal(searchEmotes('').length, 151); assert.equal(searchEmotes('爱心')[0].id, 0);
  assert.equal(searchEmotes('126')[0].name, '礼物'); assert.ok(searchEmotes('爱新').some(x => x.id === 0));
  assert.equal(validateConfig(config()).cooldownMs, 700); assert.deepEqual(validateConfig(config()).emotes[0].commands, ['/heal', 'give {player} 3500 1']);
  assert.equal(validateConfig({ cooldownMs: 0, emotes: [] }).cooldownMs, 0);
  for (const cooldownMs of [-1, 1.5, '', null, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => validateConfig({ ...config(), cooldownMs }), { status: 400 });
  for (const patch of [{ emojiId: -1 }, { emojiId: 256 }, { enabled: 'false' }, { ignorePermission: 1 }, { commands: [null] }])
    assert.throws(() => validateConfig({ ...config(), emotes: [{ ...config().emotes[0], ...patch }] }), { status: 400 });
  const custom = config(); custom.emotes[0].emojiId = 255; assert.equal(validateConfig(custom).emotes[0].emojiId, 255);
});
test('routes enforce module and server scope, post full config, propagate conflicts and do not confirm failed writes', async t => {
  const app = express(); app.use(express.json()); const calls = [], dispose = [];
  let result = good();
  const users = { root: { username: 'root', usergroup: 'superadmin' }, custom: { username: 'limited', usergroup: 'subadmin', serverPermissions: { one: ['emote-command.manage'] }, serverId: 'one' }, denied: { username: 'denied', usergroup: 'subadmin', serverId: 'one' } };
  const ctx = { webServer: { app }, auth: businessAuth({ authenticateToken: async token => { if (!users[token]) throw Error(); return users[token]; }, canAccessServer: (u, id) => u.usergroup === 'superadmin' || u.serverId === id }),
    servers: { getRaw: id => ['one', 'two'].includes(id) ? { id } : null },
    tshock: { fetchFor: async (...args) => { calls.push(['GET', ...args]); return result; }, postFor: async (...args) => { calls.push(['POST', ...args]); return result; } },
    on: (name, handler) => { if (name === 'dispose') dispose.push(handler); } };
  apply(ctx);
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const request = (token, method = 'GET', body, id = 'one') => fetch(`http://127.0.0.1:${server.address().port}/api/emote-command/config`, { method, headers: { authorization: `Bearer ${token}`, 'x-server-id': id, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  assert.equal((await request('invalid')).status, 401); assert.equal((await request('denied')).status, 403);
  assert.equal((await request('custom', 'GET', null, 'two')).status, 403);
  assert.equal((await request('custom', 'POST', { config: config(), expectedRevision: revision }, 'two')).status, 403);
  assert.equal(calls.length, 0);
  assert.equal((await request('custom')).status, 200);
  assert.equal((await request('custom', 'POST', { config: config(), expectedRevision: revision })).status, 200);
  assert.equal(calls.at(-1)[0], 'POST'); assert.equal(calls.at(-1)[2], '/data/emote-command/config/set');
  assert.deepEqual(JSON.parse(calls.at(-1)[3].config), validateConfig(config()));
  const before = calls.length;
  assert.equal((await request('custom', 'POST', { config: config(), expectedRevision: '' })).status, 400); assert.equal(calls.length, before);
  result = { ok: true, status: 200, data: { status: '409', error: '配置已被修改' } };
  assert.equal((await request('custom', 'POST', { config: config(), expectedRevision: revision })).status, 409);
  result = { ok: true, status: 200, data: { status: '500', error: '保存失败' } };
  assert.equal((await request('custom', 'POST', { config: config(), expectedRevision: revision })).status, 502);
  result = { ok: false, status: 404, data: {} }; assert.equal((await request('custom')).status, 501);
  result = { ok: false, status: 403, data: {} }; assert.match(await (await request('custom')).text(), /tsweb.emote-command.manage/);
  result = good(); result.data.config = {}; assert.equal((await request('custom')).status, 502);
  result = good(); dispose.forEach(fn => fn()); assert.equal((await request('root')).status, 503);
});
test('pending reads reject after unload or cancellation and invalid targets do not contact game server', async () => {
  let resolve;
  const ctx = { servers: { getRaw: id => id === 'one' ? {} : null }, tshock: { fetchFor: () => new Promise(r => resolve = r) } };
  const service = new EmoteService(ctx);
  await assert.rejects(service.call('', false), { status: 400 }); await assert.rejects(service.call('missing', false), { status: 404 });
  const pending = service.call('one', false); service.disposed = true; resolve(good()); await assert.rejects(pending, { status: 503 });
  service.disposed = false; const controller = new AbortController(), canceled = service.call('one', false, null, controller.signal);
  controller.abort(); resolve(good()); await assert.rejects(canceled, { name: 'AbortError' });
});
