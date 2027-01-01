import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
test('C# recorder, bounded storage, real detours, profiler lifecycle and TCP socket telemetry', { timeout: 300000 }, async t => {
  const root=fileURLToPath(new URL('../../../',import.meta.url));
  await mkdir(path.join(root,'tmp'),{recursive:true});
  const folder=await mkdtemp(path.join(root,'tmp/performance-runtime-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const files=['Models','RecorderOptions','Recorder','NetworkCapture','TimingHooks','CallbackProfiler','TcpMetrics','LifecycleHooks','RequestParameters'].map(n=>path.join(root,`plugins/performance/plugin/${n}.cs`));
  files.push(path.join(root,'plugins/performance/test/fixtures/runtime.cs'));
  const project=path.join(folder,'Checks.csproj');
  await writeFile(project,`<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable><EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup><ItemGroup><PackageReference Include="MonoMod.RuntimeDetour" Version="25.2.3"/>${files.map(f=>`<Compile Include="${f}"/>`).join('')}</ItemGroup></Project>`);
  const result=spawnSync('dotnet',['run','--project',project,'-c','Release'],{cwd:root,encoding:'utf8',timeout: 240000});
  assert.equal(result.status,0,result.stdout+result.stderr);assert.match(result.stdout,/Performance runtime checks passed/);
  console.log(result.stdout.trim());
});
