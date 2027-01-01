import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../../', import.meta.url));
test('account hardcore: persistence, reconnect, handshake, packet protection, world reset and storage failures', { timeout: 300000 },()=>{
 const dir=fs.mkdtempSync(path.join(root,'tmp/gameplay-hardcore-'));
 const sources=['../plugin/GameplayStateStore.cs','../../../shared/WorldIdentity.cs','../plugin/MediumcoreRetention.cs',
   '../plugin/HardcoreAccountController.cs','../plugin/DeathModeController.cs','../plugin/RespawnCompatibility.cs','../plugin/PlayerInfoPacket.cs','../plugin/DeathInventorySlots.cs',
   './fixtures/Stubs.cs','./fixtures/hardcore-checks.cs'].map(f=>fileURLToPath(new URL(f,import.meta.url)));
 fs.writeFileSync(path.join(dir,'Checks.csproj'),`<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup>${sources.map(f=>`<Compile Include="${f}"/>`).join('')}<PackageReference Include="Newtonsoft.Json" Version="13.0.3"/></ItemGroup></Project>`);
 const r=spawnSync('dotnet',['run','--project',path.join(dir,'Checks.csproj'),'-c','Release','--verbosity','quiet','--',dir],{cwd:root,encoding:'utf8',timeout: 240000});
 assert.equal(r.error,undefined);assert.equal(r.status,0,r.stdout+r.stderr);assert.match(r.stdout,/hardcore account checks passed/);
});
