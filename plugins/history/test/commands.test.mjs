import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

test('game commands use the real History queues, plans, persistence and authorization', { timeout: 300000 }, async t => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const folder = await mkdtemp(path.join(root, 'tmp/history-commands-checks-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const files = ['Models.cs','ChestModel.cs','ChestDays.cs','ChestPlans.cs','ChestJournal.cs','PlanBuilder.cs','HistoryStore.cs', 'HistorySplit.cs', 'HistoryCodec.cs','HistoryEngine.cs','HistoryEngine.Commands.cs','HistoryCommands.cs']
    .map(f => path.join(root,'plugins/history/plugin',f))
    .concat(['game.cs','command-api.cs','command-checks.cs'].map(f=>path.join(root,'plugins/history/test/fixtures',f)));
  const xml = v => v.replaceAll('&','&amp;').replaceAll('"','&quot;');
  const project = path.join(folder,'Commands.csproj');
  await writeFile(project, `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable><EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup><ItemGroup>${files.map(f=>`<Compile Include="${xml(f)}" />`).join('')}<PackageReference Include="Microsoft.Data.Sqlite" Version="9.0.0"/><PackageReference Include="Newtonsoft.Json" Version="13.0.3"/></ItemGroup></Project>`);
  const r = spawnSync('dotnet',['run','--project',project,'-c','Release','--',path.join(folder,'data')],{cwd:root,encoding:'utf8',timeout:240000});
  assert.equal(r.status,0,r.stdout+r.stderr);
  assert.match(r.stdout,/History command checks passed: /);
  console.log(r.stdout.trim());
});
