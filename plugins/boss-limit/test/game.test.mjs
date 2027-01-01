import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const root = fileURLToPath(new URL('../../../', import.meta.url));
function run(name, sources, packages = '') {
  fs.mkdirSync(path.join(root, 'tmp'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'tmp/boss-limit-' + name + '-'));
  const xml = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
  const files = sources.map(file => fileURLToPath(new URL(file, import.meta.url)));
  fs.writeFileSync(path.join(dir, 'Checks.csproj'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup>${files.map(f => `<Compile Include="${xml(f)}" />`).join('')}${packages}</ItemGroup></Project>`);
  const result = spawnSync('dotnet', ['run','--project',path.join(dir,'Checks.csproj'),'-c','Release','--verbosity','quiet','--',dir], { cwd: root, encoding: 'utf8', timeout: 240000 });
  assert.equal(result.error, undefined, String(result.error));
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.stdout;
}
test('C# production config: default 60s, legacy preservation, atomic failure, SSC prerequisite and real calendar calculation', { timeout: 300000 }, () => {
  assert.match(run('config', ['../plugin/BossConfig.cs','../plugin/BossConfigManager.cs','../plugin/UnlockSchedule.cs','./fixtures/config-checks.cs'], '<PackageReference Include="Newtonsoft.Json" Version="13.0.3" />'), /boss config checks passed/);
});
test('C# production ghost lifecycle: reconnect, death packets, expiry, revive acknowledgement, manual release and unload', { timeout: 300000 }, () => {
  assert.match(run('ghost', ['../plugin/BossGhostMode.cs','./fixtures/ghost/Stubs.cs','./fixtures/ghost/Program.cs']), /通过 \d+ 项幽灵模式回归检查/);
});
test('compiled production assembly maps all 28 bosses and their constituent NPCs to shared manual rules', { timeout: 300000 }, () => {
  const project = fileURLToPath(new URL('../plugin/BossLimit.csproj', import.meta.url));
  const api = (process.env.TsWebApiDir || process.env.TSWEB_API_DIR || path.resolve(root, '../../TsWeb/plugin/api'));
  const references = ['TShockAPI','TerrariaServer','OTAPI','HttpServer','ModFramework'].map(name => `<Reference Include="${name}"><HintPath>${api}/${name}.dll</HintPath></Reference>`).join('');
  assert.match(run('policy', ['./fixtures/policy-checks.cs'], `<ProjectReference Include="${project}" />${references}`), /boss policy checks passed/);
});
