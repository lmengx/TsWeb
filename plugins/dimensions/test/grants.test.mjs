import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {CenterCoordinator} from '../center-service.js'
import {identityDefaults} from '../identity-config.js'

test('production grants preserve target IDs and decode local/shared direct claims without partial writes', {timeout:120000}, async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'dimension-grant-'))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  const files=['plugins/dimensions/plugin/DimensionGrant.cs','plugins/dimensions/test/fixtures/GrantChecks.cs'],project=path.join(dir,'Checks.csproj')
  await fs.writeFile(project,`<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><OutputType>Exe</OutputType><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable><EnableDefaultCompileItems>false</EnableDefaultCompileItems><NoWarn>CS0649</NoWarn></PropertyGroup><ItemGroup><PackageReference Include="Newtonsoft.Json" Version="13.0.3"/>${files.map(p=>`<Compile Include="${path.resolve(p)}"/>`).join('')}</ItemGroup></Project>`)
  const {stdout}=await promisify(execFile)('dotnet',['run','--project',project,'-c','Release','--nologo'],{timeout:100000,maxBuffer:1048576})
  assert.match(stdout,/Dimension grant checks passed: 6/)
  assert.match(stdout,/Dimension direct claim checks passed: 12/)
  assert.match(stdout,/Dimension handoff checks passed/)
})

test('first target visit sends an unmapped grant and commits only its resolved local ID for reconnects', async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'dimension-grant-center-'))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  const grants=[],service={ctx:{paths:{dataOf:()=>dir}},state:{config:{identity:{...identityDefaults(),enabled:true},targets:[{id:'target',serverId:'destination',enabled:true,archiveGroupId:'',backupUsers:false}]}},remote:async(_s,route,body)=>{
    if(route.endsWith('/authorize')){grants.push(JSON.parse(body.grant));return {localId:13}}
    return {}
  }}
  const c=new CenterCoordinator(service);await c.init();t.after(()=>c.close())
  await c.center.import('source',[{ID:87,Username:'first-visit',Usergroup:'default',UUID:'device'}])
  assert.equal((await c.begin({name:'first-visit',uuid:'device',sessionId:'first',ip:''})).state,'authenticated')
  await c.prepare({sessionId:'first',targetId:'target'})
  assert.equal(grants[0].localId,null)
  assert.equal(c.center.snapshot('source').accounts[0].localId,87)
  assert.equal(c.center.snapshot('destination').accounts[0].localId,13)
  await c.dispatch('depart',{sessionId:'first'})
  assert.equal((await c.begin({name:'first-visit',uuid:'device',sessionId:'again',ip:''})).state,'authenticated')
  await c.prepare({sessionId:'again',targetId:'target'})
  assert.equal(grants[1].localId,13)
})
