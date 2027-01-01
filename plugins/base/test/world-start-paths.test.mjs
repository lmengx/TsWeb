import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {spawnSync} from 'node:child_process'
import path from 'node:path'

test('world defaults use the live native n-menu resolver without changing game state', { timeout: 300000 },async t=>{
 const root=process.cwd(),dir=await mkdtemp(path.join(root,'tmp/world-start-paths-'))
 t.after(()=>rm(dir,{recursive:true,force:true}))
 const files=['plugins/base/plugin/WorldStartup.cs','plugins/base/test/fixtures/world-start-paths.cs']
 const project=path.join(dir,'Checks.csproj')
 await writeFile(project,`<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable><EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup><ItemGroup>${files.map(file=>`<Compile Include="${path.join(root,file)}" />`).join('')}<EmbeddedResource Include="${path.join(root,'plugins/base/world-seeds.json')}" LogicalName="TsWebBase.WorldSeeds" /><PackageReference Include="Newtonsoft.Json" Version="13.0.3" /></ItemGroup></Project>`)
 const result=spawnSync('dotnet',['run','--project',project,'-c','Release'],{encoding:'utf8',timeout: 240000})
 assert.equal(result.status,0,result.stdout+result.stderr)
 assert.match(result.stdout,/Native world directory checks passed/)
})
