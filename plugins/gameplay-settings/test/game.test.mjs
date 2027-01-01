import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../../', import.meta.url));
test('production state, world identity, packet normalization and runtime controllers', { timeout: 300000 }, () => {
  const dir = fs.mkdtempSync(path.join(root, 'tmp/gameplay-checks-'));
  const files = ['../plugin/GameplayStateStore.cs','../../../shared/WorldIdentity.cs','../plugin/PlayerInfoPacket.cs','../plugin/DeathInventorySlots.cs','../plugin/MediumcoreRetention.cs','../plugin/RespawnCompatibility.cs','../plugin/DeathModeController.cs','../plugin/PvpModeController.cs','./fixtures/Stubs.cs','./fixtures/Program.cs','./fixtures/respawn-checks.cs','./fixtures/spectate-checks.cs'].map(f => fileURLToPath(new URL(f, import.meta.url)));
  fs.writeFileSync(path.join(dir, 'Checks.csproj'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup>${files.map(f => `<Compile Include="${f.replaceAll('&','&amp;')}" />`).join('')}<PackageReference Include="Newtonsoft.Json" Version="13.0.3" /></ItemGroup></Project>`);
  const r = spawnSync('dotnet', ['run','--project',path.join(dir,'Checks.csproj'),'-c','Release','--verbosity','quiet','--',dir], {cwd:root,encoding:'utf8',timeout: 240000});
  assert.equal(r.error, undefined); assert.equal(r.status, 0, r.stdout+r.stderr);
  assert.match(r.stdout, /gameplay checks passed/);
});


test('compiled game plugin: legacy conflict detection, idle REST queue, errors and shutdown', { timeout: 300000 },()=>{
 const dir=fs.mkdtempSync(path.join(root,'tmp/gameplay-main-'));
 const project=fileURLToPath(new URL('../plugin/GameplaySettings.csproj',import.meta.url));
 const program=fileURLToPath(new URL('./fixtures/main-checks.cs',import.meta.url));
 const api=(process.env.TsWebApiDir || process.env.TSWEB_API_DIR || path.resolve(root, '../../TsWeb/plugin/api'));
 const refs=['TShockAPI','TerrariaServer','OTAPI','HttpServer','ModFramework'].map(name=>`<Reference Include="${name}"><HintPath>${api}/${name}.dll</HintPath></Reference>`).join('');
 fs.writeFileSync(path.join(dir,'Checks.csproj'),`<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup><Compile Include="${program}"/><ProjectReference Include="${project}"/>${refs}</ItemGroup></Project>`);
 const r=spawnSync('dotnet',['run','--project',path.join(dir,'Checks.csproj'),'-c','Release','--verbosity','quiet'],{cwd:root,encoding:'utf8',timeout: 240000});
 assert.equal(r.error,undefined);assert.equal(r.status,0,r.stdout+r.stderr);assert.match(r.stdout,/gameplay main checks passed/);
});
