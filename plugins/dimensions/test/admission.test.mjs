import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'

test('production admission refreshes the trusted address country and preserves matched ban ticket, reason and expiry', {timeout:120000}, async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'dimension-admission-'))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  const project=path.join(dir,'Checks.csproj'),files=['plugins/dimensions/plugin/DimensionAdmission.cs','plugins/dimensions/test/fixtures/AdmissionChecks.cs']
  await fs.writeFile(project,`<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><OutputType>Exe</OutputType><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable><EnableDefaultCompileItems>false</EnableDefaultCompileItems><NoWarn>CS0649</NoWarn></PropertyGroup><ItemGroup>${files.map(p=>`<Compile Include="${path.resolve(p)}"/>`).join('')}</ItemGroup></Project>`)
  const {stdout}=await promisify(execFile)('dotnet',['run','--project',project,'-c','Release','--nologo'],{timeout:100000,maxBuffer:1048576})
  assert.match(stdout,/Dimension address and ban checks passed: 21/)
})
