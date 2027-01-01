import { businessAuth } from '../../accounts/test/business-auth.mjs'
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { apply } from '../index.js';

const config = { status: '200', multiChest: true, itemFlood: true, rangeViolationThreshold: 9, rangeDistanceTiles: 3, dropRateLimit: true, dropsPerSecond: 10, luckyCoinDropsPerSecond: 60, fishingReelLimit: true, fishingReelIntervalMs: 500 };
async function fixture(response = { ok: true, status: 200, data: config }) {
  const ctx = new Context(), routes = new Map(), calls = [];
  let auth = 0;
  ctx.auth = businessAuth({ verifyAuth: () => { auth++; return () => {}; }, requireServerManager: () => { auth++; return () => {}; } });
  ctx.webServer = { app: Object.fromEntries(['get', 'post'].map(method => [method, (url, ...handlers) => routes.set(`${method} ${url}`, handlers.at(-1))])) };
  ctx.servers = { list: async () => [{ id: 'alpha' }, { id: 'beta' }], getRaw: id => ['alpha', 'beta'].includes(id) ? { id, token: 'test' } : null };
  ctx.tshock = Object.fromEntries(['fetchFor', 'postFor'].map(method => [method, async (...args) => { calls.push([method, ...args]); return response; }]));
  await apply(ctx);
  return { calls, auth, async request(method, body, server = 'beta') {
    const res = { code: 200, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    await routes.get(`${method} /api/anticheat/item-abuse${method === 'post' ? '/set' : ''}`)({ body, headers: server ? { 'x-server-id': server } : {} }, res);
    return res;
  } };
}

test('item abuse routes use manager auth, selected server and query-only partial saves', async () => {
  const f = await fixture();
  assert.ok(f.auth >= 2);
  assert.deepEqual((await f.request('get')).body.config, config);
  const payload = { rangeViolationThreshold: 12, dropsPerSecond: 20, luckyCoinDropsPerSecond: 80, multiChest: false, fishingReelLimit: true, fishingReelIntervalMs: 750 };
  assert.equal((await f.request('post', payload)).code, 200);
  assert.equal(f.calls.length, 2);
  assert.ok(f.calls.every(([, server]) => server.id === 'beta'));
  const [, , url, body] = f.calls[1];
  const target = new URL(url, 'http://localhost');
  assert.equal(target.pathname, '/data/anticheat/item-abuse/set');
  assert.deepEqual(Object.fromEntries(target.searchParams), { rangeViolationThreshold: '12', dropsPerSecond: '20', luckyCoinDropsPerSecond: '80', multiChest: 'false', fishingReelLimit: 'true', fishingReelIntervalMs: '750' });
  assert.deepEqual(body, {});
});

test('item abuse rejects invalid values and ambiguous server without contacting the game', async () => {
  const f = await fixture();
  for (const body of [null, [], {}, { multiChest: 'false' }, { dropsPerSecond: '10' }, { dropsPerSecond: 0 }, { dropsPerSecond: 10001 }, { rangeViolationThreshold: 1.5 }, { rangeDistanceTiles: 1001 }, { fishingReelLimit: 'true' }, { fishingReelIntervalMs: 0 }, { fishingReelIntervalMs: 60001 }, { fishingReelIntervalMs: 1.5 }, { future: true }])
    assert.equal((await f.request('post', body)).code, 400, JSON.stringify(body));
  assert.equal((await f.request('get', undefined, null)).code, 500);
  assert.equal(f.calls.length, 0);
});

test('lucky coin rate validates integer bounds before forwarding', async () => {
  const f = await fixture();
  for (const value of [0, -1, 1.5, 10001, '60', null, true])
    assert.equal((await f.request('post', { luckyCoinDropsPerSecond: value })).code, 400);
  assert.equal(f.calls.length, 0);
  for (const value of [1, 60, 10000])
    assert.equal((await f.request('post', { luckyCoinDropsPerSecond: value })).code, 200);
  assert.equal(f.calls.length, 3);
});

test('item abuse upstream errors and old DLL routes cannot report success', async () => {
  for (const response of [
    { ok: false, status: 401, data: {} }, { ok: true, status: 200, data: { status: '400', error: '无效阈值' } },
    { ok: true, status: 200, data: { response: 'Route not found' } }, { ok: true, status: 200, data: { status: '500' } },
  ]) {
    const f = await fixture(response);
    assert.equal((await f.request('get')).code, 502);
    assert.equal((await f.request('post', { dropsPerSecond: 10 })).code, 502);
  }
});

test('C# actual protection handlers: thresholds, packet filtering, lifecycle, chest transitions and persisted config', { timeout: 300000 }, () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  mkdirSync(path.join(root, 'tmp'), { recursive: true });
  const dir = mkdtempSync(path.join(root, 'tmp/item-abuse-checks-'));
  const xml = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
  const files = ['../plugin/AutomaticDrops.cs','../plugin/HayHarvest.cs', '../plugin/ItemAbusePolicy.cs', '../plugin/ItemBalanceExtractinatorCatalog.cs', '../plugin/ItemAbuseProtection.cs', './fixtures/item-abuse.cs'].map(file => fileURLToPath(new URL(file, import.meta.url)));
  writeFileSync(path.join(dir, 'Checks.csproj'), `<Project Sdk="Microsoft.NET.Sdk">
    <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup>
    <ItemGroup>${files.map(file => `<Compile Include="${xml(file)}" />`).join('')}<PackageReference Include="Newtonsoft.Json" Version="13.0.3" /></ItemGroup>
  </Project>`);
  const result = spawnSync('dotnet', ['run', '--project', path.join(dir, 'Checks.csproj'), '-c', 'Release', '--verbosity', 'quiet', '--', dir], { encoding: 'utf8', timeout: 240000, cwd: root });
  assert.equal(result.error, undefined, String(result.error));
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /item abuse checks passed/);
});
