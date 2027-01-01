import { businessAuth } from '../../accounts/test/business-auth.mjs'
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Context } from '@deepseek-ai/cordis';
import { apply } from '../index.js';

test('balance category and keyword filters reach only the selected server with complete details', async () => {
  const ctx = new Context(), routes = new Map(), calls = [];
  const rows = [{ category: 'item-balance', method: 'log', itemId: 9, itemName: '木材', detail: '前缀：3；净变化：+15；来源：槽 800' }];
  ctx.auth = businessAuth({ verifyAuth: () => () => {}, requireServerManager: () => () => {} });
  ctx.webServer = { app: { get: (url, ...handlers) => routes.set(url, handlers.at(-1)), post() {} } };
  ctx.servers = { list: async () => [{ id: 'alpha' }, { id: 'beta' }], getRaw: id => ({ id }) };
  ctx.tshock = { fetchFor: async (...args) => { calls.push(args); return { ok: true, status: 200, data: { status: '200', rows, total: 1 } }; } };
  await apply(ctx);
  const query = { category: 'item-balance', method: 'log', q: '木材', player: '测试玩家', page: '2', pageSize: '20' };
  const res = { status() { return this; }, json(data) { this.body = data; } };
  await routes.get('/api/anticheat/logs')({ query, headers: { 'x-server-id': 'beta' } }, res);
  assert.deepEqual(calls, [[{ id: 'beta' }, '/data/anticheat/logs', query]]);
  assert.deepEqual(res.body.rows, rows);
});

test('item balance: actual handlers, intermediate events, receipts and bounded SQLite snapshots', { timeout: 300000 }, () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  mkdirSync(path.join(root, 'tmp'), { recursive: true });
  const dir = mkdtempSync(path.join(root, 'tmp/item-balance-checks-'));
  const xml = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
  const files = ['../../../shared/ShopPurchaseBridge.cs', '../../../shared/ChallengerBalanceBridge.cs', '../plugin/ItemBalanceChallenger.cs', '../plugin/ItemReview.cs', '../plugin/ItemCoverage.cs', '../plugin/ItemAudit.cs', '../plugin/ItemAuditWindow.cs', '../plugin/ItemAuditSources.cs', '../plugin/ItemAuditGrowth.cs', '../plugin/ItemBalanceNativeHooks.cs', '../plugin/ItemBalanceCraftingHook.cs', '../plugin/ItemBalanceGiveHook.cs', '../plugin/ItemBalanceMonitor.cs', '../plugin/AntiCheatLog.cs', './fixtures/item-balance.cs']
    .map(file => fileURLToPath(new URL(file, import.meta.url)));
  writeFileSync(path.join(dir, 'Checks.csproj'), `<Project Sdk="Microsoft.NET.Sdk">
    <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup>
    <ItemGroup>
      <EmbeddedResource Include="${xml(path.join(root,'plugins/anti-cheat/plugin/review-catalog.json'))}" LogicalName="AntiCheat.review-catalog.json"/>
      <EmbeddedResource Include="${xml(path.join(root,'plugins/anti-cheat/resources/container-loot.json'))}" LogicalName="AntiCheat.container-loot.json"/>
    </ItemGroup>
    <ItemGroup>${files.map(file => `<Compile Include="${xml(file)}" />`).join('')}<PackageReference Include="Microsoft.Data.Sqlite" Version="9.0.0" /><PackageReference Include="MonoMod.RuntimeDetour" Version="25.2.3" /></ItemGroup>
  </Project>`);
  const result = spawnSync('dotnet', ['run', '--project', path.join(dir, 'Checks.csproj'), '-c', 'Release', '--verbosity', 'quiet', '--', dir],
    { encoding: 'utf8', timeout: 240000, cwd: root });
  assert.equal(result.error, undefined, String(result.error));
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /item balance checks passed/);
});

test('native item balance hooks observe real accepted pickups and instanced recipients', { timeout: 300000 }, () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  mkdirSync(path.join(root, 'tmp'), { recursive: true });
  const dir = mkdtempSync(path.join(root, 'tmp/item-balance-native-'));
  const api = (process.env.TsWebApiDir || process.env.TSWEB_API_DIR || path.resolve(root, '../../TsWeb/plugin/api'));
  const xml = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
  const files = ['../plugin/ItemBalanceNativeHooks.cs', './fixtures/item-balance-native.cs']
    .map(file => fileURLToPath(new URL(file, import.meta.url)));
  writeFileSync(path.join(dir, 'Checks.csproj'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup>
    ${files.map(file => `<Compile Include="${xml(file)}"/>`).join('')}
    ${['OTAPI', 'ModFramework'].map(name => `<Reference Include="${name}"><HintPath>${xml(path.join(api, name + '.dll'))}</HintPath></Reference>`).join('')}
    <PackageReference Include="Newtonsoft.Json" Version="13.0.3"/><PackageReference Include="MonoMod.RuntimeDetour" Version="25.2.3"/>
    <PackageReference Include="Steamworks.NET" Version="2024.8.0"/>
  </ItemGroup></Project>`);
  const result = spawnSync('dotnet', ['run', '--project', path.join(dir, 'Checks.csproj'), '-c', 'Release', '--verbosity', 'quiet'],
    { cwd: root, encoding: 'utf8', timeout: 240000 });
  assert.equal(result.error, undefined, String(result.error));
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /native item balance checks passed:/);
});
