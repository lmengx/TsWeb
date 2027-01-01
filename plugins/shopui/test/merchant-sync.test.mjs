import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { npc326 } from '../../dimensions/test/fixtures/vanilla-326.mjs';

test('actual merchant sync: native 326 identities, recipient isolation, stationary AI and slot reuse', { timeout: 120000 }, async t => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  fs.mkdirSync(path.join(root, 'tmp'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'tmp/shopui-merchants-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fixtures = [];
  for (const slot of [0, 12, 199]) for (const generation of [0, 1, 127, 128, 255])
    fixtures.push({ slot, generation, wire: npc326(slot, generation).toString('hex') });
  fs.writeFileSync(path.join(dir, 'native.json'), JSON.stringify(fixtures));
  const xml = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
  const files = ['../plugin/ShopMerchantSync.cs', './fixtures/merchant-sync.cs']
    .map(file => fileURLToPath(new URL(file, import.meta.url)));
  fs.writeFileSync(path.join(dir, 'Checks.csproj'), `<Project Sdk="Microsoft.NET.Sdk">
    <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup>
    <ItemGroup>${files.map(file => `<Compile Include="${xml(file)}" />`).join('')}</ItemGroup>
  </Project>`);
  const child = spawn('dotnet', ['run', '--project', path.join(dir, 'Checks.csproj'), '-c', 'Release', '--verbosity', 'quiet', '--', path.join(dir, 'native.json')], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => output += chunk);
  child.stderr.on('data', chunk => output += chunk);
  const status = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
  assert.equal(status, 0, output);
  assert.match(output, /shopui merchant sync checks passed: \d+ scenarios/);
  t.diagnostic(output.trim());
});
