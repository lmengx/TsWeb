import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
test('production C# schedule and persistence: legacy migration, atomic failure, overlap, inheritance and expiration', { timeout: 300000 }, async t => {
  const root = fileURLToPath(new URL('../../../', import.meta.url)); fs.mkdirSync(path.join(root, 'tmp'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'tmp/curfew-game-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const files = ['CurfewConfig.cs', 'CurfewSchedule.cs', 'CurfewStore.cs', 'CurfewPlugin.cs'].map(f => new URL('../plugin/' + f, import.meta.url));
  files.push(new URL('./GameChecks.cs', import.meta.url), new URL('./fixtures/Stubs.cs', import.meta.url));
  const httpServer = [path.resolve(process.env.TsWebApiDir || process.env.TSWEB_API_DIR || path.resolve(root, '../../TsWeb/plugin/api'), 'HttpServer.dll'), path.resolve(root, '../TsWeb/plugin/api/HttpServer.dll')].find(f => fs.existsSync(f));
  assert.ok(httpServer, 'Local HttpServer.dll required for game REST API checks');
  fs.writeFileSync(path.join(dir, 'Checks.csproj'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup>${files.map(f => `<Compile Include="${fileURLToPath(f).replaceAll('&', '&amp;')}" />`).join('')}<Reference Include="HttpServer"><HintPath>${httpServer.replaceAll('&', '&amp;')}</HintPath></Reference><PackageReference Include="Newtonsoft.Json" Version="13.0.3" /></ItemGroup></Project>`);
  const child = spawn('dotnet', ['run', '--project', path.join(dir, 'Checks.csproj'), '-c', 'Release', '--verbosity', 'quiet', '--', dir], { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = ''; child.stdout.on('data', c => output += c); child.stderr.on('data', c => output += c);
  const code = await new Promise((resolve,reject) => { child.once('error', reject); child.once('exit', resolve); });
  assert.equal(code, 0, output); assert.match(output, /curfew game checks passed/); console.log(output.trim());
});
