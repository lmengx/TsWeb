import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { normalizeConfig } from '../config.js'
test('real snapshot endpoints use the TShock RestObject and survive stale/repeated/concurrent requests and restarts', async t => {
 const root = fileURLToPath(new URL('../../../', import.meta.url))
 await mkdir(path.join(root, 'tmp'), {recursive:true})
 const dir = await mkdtemp(path.join(root,'tmp/status-panel-snapshot-'))
 t.after(() => rm(dir,{recursive:true,force:true}))
 const rows = [
   { typeName:'DynamicText', text:'string interval', updateInterval:'60' },
   { typeName:'StaticText', text:'decimal interval', updateInterval:'61.9' },
   {},
   { typeName:null, text:null, updateInterval:null },
   { typeName:'DynamicText', text:'bad interval', updateInterval:'bad', enabled:'true', pluginName:null, metadata:{nested:{keep:true}} },
   { typeName:'StaticText', text:'limits', updateInterval:-1 },
   { typeName:'DynamicText', text:'upper limit', updateInterval:2000000 },
   { typeName:'DynamicText', text:true, updateInterval:false, overrideInterval:'false' },
 ]
 const cases=rows.map((row,index)=>{const input={panels:{default:[row]}};return {name:'row-'+index,input,expected:normalizeConfig(input)}})
 await mkdir(path.join(dir,'data'),{recursive:true})
 await writeFile(path.join(dir,'data/normalization-cases.json'),JSON.stringify(cases))
 const xml = value => value.replaceAll('&','&amp;').replaceAll('"','&quot;')
 const files = ['plugins/status-panel/plugin/StatusPanelEndpoints.cs','plugins/status-panel/plugin/StatusPanelConfig.cs',
   'plugins/status-panel/test/fixtures/snapshot.cs','../../TsWeb/参考源码/TShock-general-devel/TShockAPI/Rest/RestObject.cs']
 await writeFile(path.join(dir,'SnapshotChecks.csproj'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><OutputType>Exe</OutputType><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup><PackageReference Include="Newtonsoft.Json" Version="13.0.3"/>${files.map(file=>`<Compile Include="${xml(path.resolve(root,file))}"/>`).join('')}</ItemGroup></Project>`)
 for(const args of [['build',path.join(dir,'SnapshotChecks.csproj'),'-c','Release','--nologo','-v:q'], [path.join(dir,'bin/Release/net9.0/SnapshotChecks.dll'),path.join(dir,'data')]]) {
   const result=spawnSync('dotnet',args,{encoding:'utf8',timeout: 240000})
   assert.equal(result.status,0,result.stdout+'\n'+result.stderr)
   if(args[0]!=='build') assert.match(result.stdout,/snapshot runtime checks passed/)
 }
})
