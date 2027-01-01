import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

test('actual shop inventory guard: purchases, payment, put-back, packet rejection and lifecycle', { timeout: 120000 }, async t => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  fs.mkdirSync(path.join(root, 'tmp'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'tmp/shopui-inventory-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const xml = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
  const files = ['../../../shared/ShopPurchaseBridge.cs', '../plugin/ShopInventoryGuard.cs', '../plugin/ShopRefresh.cs', './fixtures/inventory-guard.cs']
    .map(file => fileURLToPath(new URL(file, import.meta.url)));
  fs.writeFileSync(path.join(dir, 'Checks.csproj'), `<Project Sdk="Microsoft.NET.Sdk">
    <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup>
    <ItemGroup>${files.map(file => `<Compile Include="${xml(file)}" />`).join('')}</ItemGroup>
  </Project>`);
  const child = spawn('dotnet', ['run', '--project', path.join(dir, 'Checks.csproj'), '-c', 'Release', '--verbosity', 'quiet'], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => output += chunk);
  child.stderr.on('data', chunk => output += chunk);
  const status = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
  assert.equal(status, 0, output);
  assert.match(output, /shopui inventory guard checks passed: \d+ scenarios/);
  t.diagnostic(output.trim());
});
