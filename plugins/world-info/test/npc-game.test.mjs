import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
test('production NPC generator uses live positions, world bounds, session identity, deduplication and partial receipts',{ timeout: 300000 },async t=>{
 const root=fileURLToPath(new URL('../../../',import.meta.url)),dir=fs.mkdtempSync(path.join(root,'tmp/world-npc-game-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const files=['../plugin/NpcGenerator.cs','./fixtures/NpcStubs.cs','./fixtures/NpcProgram.cs'].map(file=>fileURLToPath(new URL(file,import.meta.url)));
 fs.writeFileSync(path.join(dir,'Checks.csproj'),`<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup>${files.map(file=>`<Compile Include="${file.replaceAll('&','&amp;')}"/>`).join('')}<PackageReference Include="Newtonsoft.Json" Version="13.0.3"/></ItemGroup></Project>`);
 const child=spawn('dotnet',['run','--project',path.join(dir,'Checks.csproj'),'-c','Release','--verbosity','quiet'],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']});
 let output='';child.stdout.on('data',c=>output+=c);child.stderr.on('data',c=>output+=c);
 const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});
 assert.equal(code,0,output);assert.match(output,/NPC generator checks passed/);console.log(output.trim());
});
