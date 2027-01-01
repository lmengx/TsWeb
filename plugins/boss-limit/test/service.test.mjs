import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { apply as accounts } from '../../accounts/index.js';
import { apply } from '../index.js';
import { BossLimitService, validateConfig } from '../service.js';

export const config = () => ({
  bossLimitMode: 'playerlimit', bossLimitMinPlayers: 7, ghostRespawnSeconds: 60,
  quitLimitEnabled: false, lateCompEnabled: false, timeLockEnabled: false,
  blockLockedBossSpawn: true, serverStartTime: '2026-10-17T12:00:00',
  summonRules: [{ name: '血肉墙', policy: 'auto' }],
  timeSchedule: [{ name: '血肉墙', day: 2, time: '12:00' }],
});

test('validates modes, seconds, schedules and duplicate policies before contacting the game server', () => {
  assert.equal(validateConfig(config()).ghostRespawnSeconds, 60);
  for (const patch of [
    { bossLimitMode: 'other' }, { ghostRespawnSeconds: 0 }, { ghostRespawnSeconds: 3601 },
    { bossLimitMinPlayers: 1.5 }, { timeLockEnabled: 'true' }, { serverStartTime: 'bad' },
    { timeSchedule: [{ name: '血肉墙', day: 2, time: '25:00' }] },
    { timeSchedule: Array(2).fill({ name: '血肉墙', day: 2, time: '12:00' }) },
    { summonRules: Array(2).fill({ name: '血肉墙', policy: 'auto' }) },
  ]) assert.throws(() => validateConfig({ ...config(), ...patch }), { status: 400 });
});

test('reports body errors, missing DLL, insufficient game permissions, transport and disposal honestly', async () => {
  const ctx = { servers: { getRaw: id => id === 'a' ? { id } : null }, tshock: {} };
  const service = new BossLimitService(ctx);
  for (const [response, expected] of [
    [{ ok: true, data: { status: '400', error: '保存被拒绝' } }, 400],
    [{ ok: true, data: { status: '500', error: '写盘失败' } }, 502],
    [{ ok: false, status: 404 }, 501], [{ ok: true, data: { status: '403' } }, 502],
  ]) {
    ctx.tshock.fetchFor = async () => response;
    await assert.rejects(service.call('a', 'config'), { status: expected });
  }
  await assert.rejects(service.call('', 'config'), { status: 400 });
  await assert.rejects(service.call('missing', 'config'), { status: 404 });
  ctx.tshock.fetchFor = async () => { throw new Error('timeout'); };
  await assert.rejects(service.call('a', 'config'), /timeout/);
  service.disposed = true;
  await assert.rejects(service.call('a', 'config'), { status: 503 });
});

test('HTTP module permission, explicit subadmin scope, grant, revocation and exact upstream', async t => {
  const dir = await fs.mkdtemp(path.resolve('tmp/boss-limit-auth-'));
  const ctx = new Context(), app = express().use(express.json());
  ctx.webServer = { app }; ctx.paths = { dataOf: name => path.join(dir, name) };
  ctx.terminal = { register() {} }; ctx.logger = { info() {}, warn() {}, error() {} };
  await accounts(ctx);
  ctx.servers = { list: async () => [{ id: 'a' }, { id: 'b' }], getRaw: id => ['a', 'b'].includes(id) ? { id } : null };
  ctx.auth.serverExists = id => !!ctx.servers.getRaw(id);
  const calls = [];
  ctx.tshock = { async fetchFor(server, endpoint, params) {
    calls.push({ id: server.id, endpoint, params });
    return { ok: true, status: 200, data: { status: '200', config: config() } };
  } };
  apply(ctx);
  const http = app.listen(0, '127.0.0.1'); await new Promise(resolve => http.once('listening', resolve));
  t.after(async () => {
    http.closeAllConnections(); await new Promise(resolve => http.close(resolve));
    await ctx.fiber.dispose(); await fs.rm(dir, { recursive: true, force: true });
  });
  const grant = { serverPermissions: { b: ['boss-limit.manage'] } };
  await ctx.auth.createAccount('limited', 'test-password', 'subadmin', grant);
  await ctx.auth.createAccount('custom', 'test-password', 'subadmin');
  const tokens = Object.fromEntries(await Promise.all(['limited', 'custom'].map(async name => [name, await ctx.auth.issueToken(await ctx.auth.getAccount(name))])));
  async function request(user, server = 'b', action = 'config', body) {
    const response = await fetch(`http://127.0.0.1:${http.address().port}/api/boss-limit/${action}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', 'x-server-id': server, ...(user ? { Authorization: 'Bearer ' + tokens[user] } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() };
  }
  assert.equal((await request(null)).status, 401);
  assert.equal((await request('custom')).status, 403);
  assert.equal((await request('limited', 'a')).status, 403);
  assert.equal(calls.length, 0);
  assert.equal((await request('limited')).status, 200);
  assert.equal((await request('limited', 'b', 'config', { config: config() })).status, 200);
  assert.deepEqual(calls.at(-1), { id: 'b', endpoint: '/data/boss-limit/config/set', params: { config: JSON.stringify(config()) } });
  assert.equal((await request('limited', 'b', 'release', { player: 'test' })).status, 200);
  assert.equal(calls.at(-1).endpoint, '/data/boss-limit/release');
  assert.equal((await request('limited', 'b', 'release', { player: '' })).status, 400);
  await ctx.auth.updateRole('custom', 'subadmin', 'b', grant);
  assert.equal((await request('custom')).status, 200);
  assert.equal(ctx.auth.access.context(await ctx.auth.authenticateToken(tokens.custom), 'b').features['boss-limit:manage'], true);
  await ctx.auth.updateRole('custom', 'subadmin', 'b', { serverPermissions: {} });
  assert.equal((await request('custom')).status, 403);
});
