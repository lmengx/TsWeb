import test from 'node:test'
import assert from 'node:assert/strict'
import {apply} from '../index.js'
import access from '../access.js'

const route='/api/fake-death-guard/config'
const valid={mode:'auto',accounts:[2,9],expectedRevision:'a'.repeat(32)}
function fixture(response){
  const handlers={},calls=[]
  const app={get:(k,f)=>handlers['GET '+k]=f,post:(k,f)=>handlers['POST '+k]=f}
  const call=async(server,path,params)=>{
    calls.push({server,path,params})
    return response ?? {ok:true,data:{status:'200',mode:'observe',accounts:[],events:[],revision:valid.expectedRevision}}
  }
  apply({webServer:{app},auth:{access:{policyApp(raw,contract){assert.equal(contract,access);return raw}}},
    servers:{getRaw:id=>id==='A'?{id}:null},tshock:{fetchFor:call,postFor:call}})
  assert.deepEqual(Object.keys(handlers),access.actions.map(a=>a.method+' '+a.path))
  return {calls,async run(method,body,id='A'){
    const res={code:200,status(n){this.code=n;return this},json(value){this.data=value}}
    await handlers[method+' '+route]({headers:{'x-server-id':id},body},res)
    return res
  }}
}
test('server scope and form body',async()=>{
  const f=fixture()
  assert.equal((await f.run('GET')).code,200)
  assert.equal((await f.run('POST',valid)).code,200)
  assert.deepEqual(f.calls[1],{server:{id:'A'},path:'/data/fake-death-guard/config/set',
    params:{config:'{"mode":"auto","accounts":[2,9]}',expectedRevision:valid.expectedRevision}})
  assert.equal((await f.run('GET',null,'B')).code,400)
  assert.equal(f.calls.length,2)
})
test('malformed requests never reach TShock',async()=>{
  const f=fixture()
  for(const patch of [{mode:'bogus'},{accounts:undefined},{accounts:[1,1]},{accounts:[1.1]},{accounts:[-1]},
    {accounts:['2']},{accounts:[2147483648]},{expectedRevision:''},{accounts:Array.from({length:101},(_,i)=>i+1)}])
    assert.equal((await f.run('POST',{...valid,...patch})).code,400)
  assert.equal(f.calls.length,0)
})
test('stale revision, missing plugin and game token errors',async()=>{
  for(const status of [409,401,403,404,500]){
    const f=fixture({ok:false,status})
    assert.equal((await f.run('POST',valid)).code,status===409?409:502)
  }
})
