import { test } from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {apply} from '../index.js'
import {validate} from '../validation.js'
import access from '../access.js'
const fields=JSON.parse(readFileSync(new URL('../fields.json',import.meta.url)))
const defaults=Object.fromEntries(fields.map(f=>[f.id,f.default]))
const expectedRevision='a'.repeat(64)
function setup(){
  const h={}, calls=[]
  const mock={status:200,ok:true,data:{status:'200',plugin:'TsWebChallenger',revision:expectedRevision,version:'1.5.1',config:defaults}}
  const transport=(...args)=>{calls.push(args);return structuredClone(mock)}
  apply({
    on(name,fn){h[name]=fn},
    auth:{access:{policyApp(app,contract){
      assert.deepEqual(contract,access)
      return {get:(path,run)=>{h.get=run},post:(path,run)=>{h.post=run}}
    }}},
    webServer:{app:{}},servers:{getRaw:id=>id==='target'?{id}:null},
    tshock:{fetchFor:transport,postFor:transport}
  })
  async function call(method,body,id='target'){
    const res={code:200,status(n){this.code=n;return this},json(v){this.data=v}}
    await h[method]({headers:{'x-server-id':id},body},res)
    return res
  }
  return {call,calls,mock,dispose:h.dispose}
}

test('210 distinct fields, legacy keys and defaults',()=>{
  assert.equal(fields.length,210)
  assert.equal(new Set(fields.map(f=>f.key)).size,210)
  assert.equal(new Set(fields.map(f=>f.group)).size,41)
  assert.equal(validate(fields,defaults),'')
  for(const f of fields){
    const value=f.kind==='switch'?1:f.kind==='list'?[f.max+1]:f.min-1
    assert.ok(validate(fields,{...defaults,[f.id]:value}),f.id)
  }
})
test('server scope, exact panel paths, revisions and unload',async()=>{
  const {call,calls,dispose}=setup()
  assert.equal((await call('get',null,'')).code,400)
  assert.equal((await call('get',null,'missing')).code,404)
  assert.equal(calls.length,0)
  assert.deepEqual((await call('get')).data.config,defaults)
  assert.equal((await call('post',{config:defaults,expectedRevision})).code,200)
  assert.deepEqual(calls.map(c=>[c[0].id,c[1]]),[['target','/data/challenger/config'],['target','/data/challenger/config/set']])
  assert.deepEqual(JSON.parse(calls[1][2].config),defaults)
  assert.equal(calls[1][2].expectedRevision,expectedRevision)
  dispose()
  assert.equal((await call('get')).code,503)
})
test('reject invalid or incomplete snapshots before transmission',async()=>{
  const {call,calls}=setup()
  for(const config of [null,{},[1],{...defaults,unknown:1},{...defaults,RefillTime:0},{...defaults,RoyalGelList:[1,1]},
    {...defaults,EyeRageWays:6},{...defaults,TwinRecovery:1.1},{...defaults,lifeXnum:Infinity},{...defaults,JungleArmorEffect_3:801},{...defaults,enableChallenge:'true'}]){
    assert.equal((await call('post',{config,expectedRevision})).code,400)
  }
  assert.equal((await call('post',{config:defaults})).code,400)
  assert.equal(calls.length,0)
})
test('report stale edits, old DLL, rejected write and malformed success',async()=>{
  const {call,mock}=setup()
  for(const [n,code] of [[409,409],[404,503],[403,502],[504,504]]){
    mock.data.status=String(n)
    assert.equal((await call('post',{config:defaults,expectedRevision})).code,code)
  }
  mock.data.status='200'; mock.data.config={}
  assert.equal((await call('get')).code,502)
})


import {explain} from '../ui/explain.js'
test('field hints explain native damage, timer, probability and healing calculations',()=>{
  const hint=(id,num,config=defaults)=>explain(fields.find(f=>f.id===id),num,config)
  assert.match(hint('HivePack_Time1',3),/12 帧/)
  assert.match(hint('HivePack_Time1',4),/4 帧判定/)
  assert.match(hint('NinjaArmorEffect_2',0),/都触发/)
  assert.match(hint('BeeChance',70),/1\.429%/)
  assert.match(hint('RoyalGel_Timer',180),/12 秒/)
  assert.match(hint('FossilArmorEffect_Range',3750),/612\.4 px/)
  assert.match(hint('BeetleArmorEffect_3',.5),/30 点/)
  assert.match(hint('TikiHealAmount',65),/30 点/)
  assert.match(hint('JungleArmorEffect_4',572),/569 到 571/)
  assert.match(hint('JungleArmorEffect_4',569),/固定/)
  assert.match(hint('HallowedArmorEffect',.35),/35%/)
})

test('optional item-balance status comes only from the active server and never enters settings',async()=>{
  const {call,mock}=setup()
  assert.equal((await call('get')).data.itemBalanceConnected,null)
  for(const enabled of [true,false]){
    mock.data.itemBalanceConnected=enabled
    const result=(await call('get')).data
    assert.equal(result.itemBalanceConnected,enabled)
    assert.equal('itemBalanceConnected' in result.config,false)
  }
})
