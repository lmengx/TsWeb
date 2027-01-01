import test from 'node:test';
import assert from 'node:assert/strict';
import { validateConfig, ShopService } from '../service.js';
import { fromGame, toGame } from '../ui/adapter.js';
const config = () => ({ enabled:true,summonItemId:3500,unlockCondition:{type:'always'},shops:[
  {key:'a',name:'甲',items:[{slot:0,itemId:1,price:100,stack:1,condition:{type:'always'}}]},
  {key:'b',name:'乙',items:[]},{key:'c',name:'丙',items:[]}],
  statueControls:[{slot:39,statueItemId:463,targetShopIndex:2,name:'丙入口'}] });
test('deleting the middle shop preserves category target by stable key',()=>{
  const draft=fromGame(config(),[]);draft.shops.splice(1,1);
  assert.equal(draft.controls[0].target,'c');assert.equal(toGame(draft).statueControls[0].targetShopIndex,1);
  draft.shops.splice(1,1);assert.throws(()=>toGame(draft),/已删除/);
});
test('rejects item/slot conflicts, control collisions and numeric overflow',()=>{
  for (const edit of [
    c=>c.shops[0].items[0].stack=40000,c=>c.shops[0].items[0].price=2147483648,
    c=>c.shops[0].items[0].slot=39,c=>c.shops[0].items[0].itemId=463,
    c=>c.statueControls.push({...c.statueControls[0],slot:38}),c=>c.statueControls[0].targetShopIndex=3,
    c=>c.shops[0].items[0].condition={type:'typo'},c=>c.unlockCondition={type:'boss',flag:'typo'},
    c=>c.shops[0].items[0].condition={type:'kill',npcIds:[]},c=>c.shops[1].key='a',
  ]) { const c=config();edit(c);assert.throws(()=>validateConfig(c),e=>e.status===400); }
  assert.equal(validateConfig(config()).shops.length,3);
});
test('adapters preserve prices, placement, conditions and stable shop keys',()=>{
  const c=config();c.shops[0].items[0].condition={type:'kill',npcIds:[13,14,15]};
  assert.deepEqual(toGame(fromGame(c,[])),c);
});
test('service requires explicit server and never silently picks another',async()=>{
  const svc=new ShopService({servers:{getRaw:()=>{throw Error('must not resolve missing id');}}});
  await assert.rejects(svc.call('',false),e=>e.status===400);
});
test('service accepts only independent DLL acknowledgement',async()=>{
  const ctx={servers:{getRaw:id=>({id})},tshock:{fetchFor:async()=>({ok:true,status:200,data:{status:200,config:config()}})}};
  await assert.rejects(new ShopService(ctx).call('test',false),/旧版/);
  ctx.tshock.fetchFor=async()=>({ok:true,status:200,data:{status:200,config:config(),plugin:'TsWebShopUI',revision:'a'.repeat(64)}});
  assert.equal((await new ShopService(ctx).call('test',false)).applied,true);
});
test('save uses POST body and forwards concurrent-edit and disk failures',async()=>{
  let captured;
  const ctx={servers:{getRaw:id=>({id})},tshock:{postFor:async(...args)=>{captured=args;return{ok:true,status:200,data:{status:'409',error:'并发修改'}};}}};
  const svc=new ShopService(ctx);
  await assert.rejects(svc.call('test',true,{config:config(),expectedRevision:'b'.repeat(64)}),e=>e.status===409);
  assert.equal(captured[1],'/data/shopui/config/set');assert.deepEqual(JSON.parse(captured[2].config),validateConfig(config()));
  ctx.tshock.postFor=async()=>({ok:true,status:200,data:{status:'500',error:'磁盘写入失败'}});
  await assert.rejects(svc.call('test',true,{config:config(),expectedRevision:'b'.repeat(64)}),/磁盘写入失败/);
});

test('shop visibility survives the editor round trip and rejects invalid periods',()=>{
  const c=config();
  assert.equal(validateConfig(c).shops[0].visibilityCondition.type,'always');
  for(const value of [{type:'prehardmode'},{type:'hardmode'},{type:'beforeBoss',flag:'downedBoss1'},
    {type:'boss',flag:'downedBoss1'},{type:'kill',npcIds:[13,14]},{type:'never'},{type:'always'}]){
    c.shops[1].visibilityCondition=value;
    const saved=validateConfig(toGame(fromGame(c,[])));
    assert.deepEqual(saved.shops[1].visibilityCondition,value);
    assert.deepEqual(saved.statueControls,c.statueControls);
  }
  for(const invalid of [null,{type:'typo'},{type:'beforeBoss',flag:'typo'},{type:'kill',npcIds:'13'}]){
    c.shops[1].visibilityCondition=invalid;
    assert.throws(()=>validateConfig(c),e=>e.status===400);
  }
});

test('an older game server dropping shop visibility cannot acknowledge a successful edit',async()=>{
  const edit=config();
  edit.shops[0].visibilityCondition={type:'hardmode'};
  const ctx={servers:{getRaw:id=>({id})},tshock:{postFor:async()=>({ok:true,status:200,
    data:{plugin:'TsWebShopUI',revision:'a'.repeat(64),config:config()}})}};
  await assert.rejects(new ShopService(ctx).call('test',true,{config:edit,expectedRevision:'b'.repeat(64)}),/未应用商店显示时期/);
});
