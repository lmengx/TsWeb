import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {accountUuid} from '../uuid.js'
import {DimensionCenter} from '../center.js'
import {CenterCoordinator} from '../center-service.js'
import {identityDefaults} from '../identity-config.js'

const raw='00112233-4455-6677-8899-aabbccddeeff'
// Fixed vectors also checked by the production C# helper and native TShock.
const hash='DEBE8AA212D574798E0D9964E3CBDEC03D278249D84FDE69F8EB5D84FA3DDA8A976B0BD4E4914DFAFB52171E158CFA371E430E4E571B06BB065CC1818667190C'
const upperHash='0272D2DBF79A4675F08683BA978D77EAA98643D53535100A233D5C0AAB61E7C5E1D69F8B7B74E22C545316E1800B5A81C9C0CE83B98B8FCE3A15802C4C6B0B15'
test('TShock UUID hashing preserves exact GUID bytes and never rehashes stored hashes',()=>{
 assert.equal(accountUuid(raw),hash);assert.equal(accountUuid(raw.toUpperCase()),upperHash)
 assert.notEqual(hash,upperHash);assert.equal(accountUuid(hash),hash)
 assert.equal(accountUuid('legacy-device'), 'legacy-device');assert.equal(accountUuid(''), '')
})
async function fixture(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'dimension-uuid-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));return dir}
test('imported TShock hashes and historical raw GUIDs authenticate without resetting UUID slots or identity mappings',async t=>{
 const dir=await fixture(t),c=new DimensionCenter(dir,{policy:()=>({uuidLimit:1})});await c.init();t.after(()=>c.close())
 await c.import('original',[{ID:87,Username:'lmx',UUID:hash,Usergroup:'default',Registered:100,LastAccessed:200}])
 const a=c.find('lmx');assert.ok(c.trusted('lmx',raw));assert.ok(!c.trusted('lmx',raw.toUpperCase()))
 // Simulate a raw GUID persisted by a previous password login and a duplicate.
 a.uuids=[{value:raw,enrolledAt:100},{value:hash,enrolledAt:200}]
 assert.ok(c.trusted('lmx',hash));assert.equal(c.snapshot('original',true).accounts[0].uuids[0],hash)
 await c.login(a.id,{sessionId:'session',uuid:raw,ip:''})
 assert.deepEqual(c.get(a.id).uuids,[{value:hash,enrolledAt:100}]);assert.equal(c.snapshot('original').accounts[0].localId,87)
 const reload=new DimensionCenter(dir);await reload.init();t.after(()=>reload.close());assert.ok(reload.trusted('lmx',raw))
 const imported=c.normalizeImport({ID:99,Username:'另一个',UUID:raw,Usergroup:'default'});assert.equal(imported.uuids[0].value,hash)
})
test('center admission and child grant use TShock UUIDs while preserving imported local ID',async t=>{
 const dir=await fixture(t),calls=[],policy={...identityDefaults(),enabled:true}
 const service={ctx:{paths:{dataOf:()=>dir}},state:{config:{identity:policy,targets:[{id:'a',serverId:'original',enabled:true,archiveGroupId:'',backupUsers:false}]}},remote:async(_s,route,body)=>{calls.push({route,body});return {localId:87}}}
 const c=new CenterCoordinator(service);await c.init();t.after(()=>c.close())
 await c.center.import('original',[{ID:87,Username:'lmx',UUID:hash,Usergroup:'default'}])
 assert.equal((await c.begin({name:'lmx',uuid:raw,sessionId:'native-session',ip:''})).state,'authenticated')
 await c.prepare({sessionId:'native-session',targetId:'a'})
 const grant=JSON.parse(calls.find(x=>x.route.endsWith('/authorize')).body.grant)
 assert.equal(grant.uuid,hash);assert.equal(grant.localId,87);assert.equal(grant.name,'lmx')
 assert.deepEqual(c.center.get(grant.id).uuids.map(u=>u.value),[hash])
})
test('C# production UUID helper matches TerrariaApi.Server hashing', {timeout:120000},async t=>{
 const dir=await fixture(t),project=path.join(dir,'Checks.csproj')
 await fs.writeFile(project,`<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><OutputType>Exe</OutputType><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><Compile Include="${path.resolve('plugins/dimensions/plugin/DimensionUuids.cs')}" /></ItemGroup></Project>`)
 await fs.writeFile(path.join(dir,'Program.cs'),`using TsWebDimensions; if(DimensionUuids.Account("${raw}")!="${hash}"||DimensionUuids.Account("${raw.toUpperCase()}")!="${upperHash}"||DimensionUuids.Account("${hash}")!="${hash}") throw new Exception("UUID hash mismatch"); Console.WriteLine("UUID hash checks passed");`)
 const {stdout}=await promisify(execFile)('dotnet',['run','--project',project,'-c','Release','--nologo'],{timeout:100000});assert.match(stdout,/UUID hash checks passed/)
})
