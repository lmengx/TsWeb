import { businessAuth } from '../../accounts/test/business-auth.mjs'
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Context } from '@deepseek-ai/cordis';
import { apply } from '../index.js';

test('log tags: multi-select, exclusion and active-ban options reach the selected server', async () => {
  const ctx = new Context(), routes = new Map(), calls = [];
  ctx.auth = businessAuth({ verifyAuth: () => () => {}, requireServerManager: () => () => {} });
  ctx.webServer = { app: { get: (url, ...handlers) => routes.set(url, handlers.at(-1)), post() {} } };
  ctx.servers = { list: async () => [{ id: 'alpha' }, { id: 'beta' }], getRaw: id => ({ id }) };
  const payload = { rows: [], total: 0, facets: { players: [{ value: 'A', count: 10 }], categories: [] } };
  ctx.tshock = { fetchFor: async (...args) => { calls.push(args); return { ok: true, status: 200, data: payload }; } };
  await apply(ctx);
  const filters = { players: '["A","B"]', playerMode: 'exclude', categories: '["item-balance"]', categoryMode: 'include', hideBanned: 'true', timeFrom: '2026-10-16 00:00:00', page: '2', pageSize: '20' };
  const res = { status() { return this; }, json(data) { this.body = data; } };
  await routes.get('/api/anticheat/logs')({ query: { ...filters, unknown: 'ignored' }, headers: { 'x-server-id': 'beta' } }, res);
  assert.deepEqual(calls, [[{ id: 'beta' }, '/data/anticheat/logs', filters]]);
  assert.deepEqual(res.body.facets, payload.facets);
});

test('log tags: real SQLite facets, pagination, date boundaries and current bans', { timeout: 300000 }, () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  mkdirSync(path.join(root, 'tmp'), { recursive: true });
  const dir = mkdtempSync(path.join(root, 'tmp/log-filter-checks-'));
  const xml = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
  const files = ['../plugin/AntiCheatLog.cs', './fixtures/log-filters.cs'].map(file => fileURLToPath(new URL(file, import.meta.url)));
  writeFileSync(path.join(dir, 'Checks.csproj'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup>${files.map(file => `<Compile Include="${xml(file)}" />`).join('')}<PackageReference Include="Microsoft.Data.Sqlite" Version="9.0.0" /></ItemGroup></Project>`);
  const result = spawnSync('dotnet', ['run', '--project', path.join(dir, 'Checks.csproj'), '-c', 'Release', '--verbosity', 'quiet', '--', dir], { encoding: 'utf8', timeout: 240000, cwd: root });
  assert.equal(result.error, undefined, String(result.error));
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /log filter checks passed/);
});
