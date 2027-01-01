import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {AntiCheatPresets} from "../presets.js";
import {getDefaultConfigEnabled} from "../index.js";
import {compileItemPlans,itemPlanRequest,ruleSignature} from "../item-plans.js";
import {builtIn,itemPlanTemplates,createItemPlan,defaultItemSettings,createDefaultPlans} from "../item-plan-data.js";

function graduation(){
 const template=itemPlanTemplates.at(-1);
 return {plans:[createItemPlan(template,template.name,template.cover,true)],settings:{...defaultItemSettings},groups:{}};
}
async function fixture(t){
 const dir=await mkdtemp(path.join(os.tmpdir(),"ac-plans-"));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const store=new AntiCheatPresets(dir);
 let live=getDefaultConfigEnabled("item");
 const read=async()=>({config:live});
 const publish=async c=>{live=c};
 const request=(body,send=publish)=>itemPlanRequest(store,"one",read,send,body);
 return {store,request,read,publish};
}
test("手持、存箱、丢弃和扫描独立保存并回读，旧工作区沿用原拦截行为",async t=>{
 const {request,read,publish}=await fixture(t);
 const old=graduation();
 delete old.settings.chest; delete old.settings.drop;
 const {config}=compileItemPlans(old);
 assert.equal(config.检测存箱,true);
 assert.equal(config.检测丢弃,true);
 for(const key of ["chest","drop"]) {
   assert.throws(()=>compileItemPlans({...old,settings:{...old.settings,[key]:"false"}}),{status:400});
 }
 for (const [held,chest,drop,auto] of [[false,true,false,false],[true,false,true,false],[false,false,false,true]]) {
   const r=await request();
   Object.assign(r.workspace.settings,{held,chest,drop,auto});
   await request(r);
   const {config:c}=await read();
   assert.deepEqual([c.实时审查手持物品,c.检测存箱,c.检测丢弃,c.自动扫描],[held,chest,drop,auto]);
   assert.deepEqual((await request()).workspace.settings,r.workspace.settings);
 }
 const legacy=await request();
 delete legacy.workspace.settings.chest;delete legacy.workspace.settings.drop;
 legacy.workspace.settings.interval=11;
 await request(legacy);
 const after=(await read()).config;
 assert.deepEqual([after.检测存箱,after.检测丢弃,after.扫描间隔],[false,false,11]);
 delete config.检测存箱;delete config.检测丢弃;
 await publish(config);
 const r=await request();
 assert.ok(r.workspace.settings.chest && r.workspace.settings.drop);
 r.workspace.settings.chest=false;
 let writes=0;
 await assert.rejects(request(r,async()=>{writes++}),{status:409});
 assert.equal(writes,0);
});
test("开荒模板与包内默认配置一致，毕业服只展开七个目标",()=>{
 const result=compileItemPlans({plans:createDefaultPlans(),settings:defaultItemSettings,groups:{}});
 assert.deepEqual(result.config,getDefaultConfigEnabled("item"));
 assert.equal(ruleSignature(result.config).split("\n").length,599);
 for (const stage of result.config.限制列表) {
   const ids=stage.限制物品.map(item=>item.id);
   assert.equal(new Set(ids).size,ids.length,stage.进度+"存在物品组与单条规则重复");
 }
 const workspace=graduation();
 workspace.plans.push({...createDefaultPlans()[0],enabled:false});
 const [row]=compileItemPlans(workspace).config.限制列表;
 assert.equal(row.进度,"始终生效");
 assert.deepEqual(row.限制物品,[4956,5358,5359,5360,5361,5437,5000].map(id=>({id,stack:100,method:"ban",banDurationMinutes:1440})));
 workspace.groups.shellphones={name:"指定电话",ids:[5358,5359],icon:5358};
 assert.deepEqual(compileItemPlans(workspace).config.限制列表[0].限制物品.map(x=>x.id),[4956,5358,5359,5000]);
 workspace.plans[0].enabled=false;
 assert.deepEqual(compileItemPlans(workspace).config.限制列表,[]);
});
test("保存时原子替代旧库，服务器隔离，拒绝旧版本请求",async t=>{
 const {store,request,read}=await fixture(t);
 const lib=await store.create("one","item",{name:"旧方案",source:"default"},getDefaultConfigEnabled);
 const before=await request();
 assert.equal(before.workspace.plans.length,6);
 const payload={revision:before.revision,workspace:graduation()};
 const [winner,loser]=await Promise.allSettled([request(payload),request(payload)]);
 assert.equal(winner.status,"fulfilled");
 assert.equal(loser.reason.status,409);
 assert.deepEqual(await request(),winner.value);
 assert.equal((await store.read("one","item")).presets.length,0);
 assert.equal((await store.read("two","item")).itemPlans,undefined);
 assert.equal((await store.read("one","proj")).itemPlans,undefined);
 assert.equal((await read()).config.限制列表[0].限制物品.length,7);
 assert.ok(lib.createdId);
});
test("非法组、错误命令、数量和时长在下发前拒绝",()=>{
 for(const change of [w=>w.plans[0].rules[0].limit=0,w=>w.plans[0].rules[0].duration=-1,w=>w.plans[0].rules[0].target="bad",w=>w.groups.shellphones={ids:[]},w=>w.plans[0].rules[0].action="触发命令",w=>w.plans[0].rules[0].stage="unknown"]){
 const w=graduation();change(w);assert.throws(()=>compileItemPlans(w),{status:400});}
});
test("下发失败、回读不一致、磁盘失败均不能报成功，旧配置可用",async t=>{
 const {store,request,read}=await fixture(t);
 const before=await request();
 const payload={revision:before.revision,workspace:graduation()};
 await assert.rejects(request(payload,async()=>{throw new Error("offline")}),/offline/);
 await assert.rejects(request(payload,async()=>{}),/回读/);
 store.write=async()=>{throw new Error("disk")};
 await assert.rejects(request(payload),/disk/);
 assert.deepEqual(await request(),before);
 assert.deepEqual((await read()).config,getDefaultConfigEnabled("item"));
});
test("检测游戏服外部修改并保留用户原有的多方案",async t=>{
 const {request,publish}=await fixture(t);
 const old=await request();
 const saved=await request({revision:old.revision,workspace:graduation()});
 await publish(getDefaultConfigEnabled("item"));
 await assert.rejects(request(saved),{status:409});
 const res=await request();
 assert.deepEqual(res.workspace.plans.map(p=>p.enabled),[true,false]);
});
test("新物品组可按组合时期展开并回读，不改变其他方案", async t=>{
  const {request,read}=await fixture(t);
  const {revision, workspace}=await request();
  const rows=[
    ["hardmodeWings","血肉墙",50],
    ["hallowedGear","任意三王",22],
    ["hardmodeOreGear","任意邪恶Boss",84],
    ["chlorophyteProducts","全部三王",23],
  ];
  workspace.plans=[{name:"装备", cover:493, enabled:true, rules:rows.map(([target,stage])=>({target,stage,action:"踢出",limit:1}))}];
  const saved=await request({revision,workspace});
  assert.deepEqual(await request(),saved);
  const {config}=await read();
  for(const [key,stage,size] of rows){
    const group=builtIn[key];
    const ids=config.限制列表.find(r=>r.进度===stage).限制物品.map(r=>r.id);
    assert.deepEqual(ids,group.ids);
    assert.equal(new Set(ids).size,size);
    assert.ok(ids.includes(group.icon));
  }
  const wings=builtIn.hardmodeWings.ids;
  assert.equal(builtIn.hardmodeOreGear.name, "任意新三矿物品");
  assert.ok([947,1006].every(id=>builtIn.chlorophyteProducts.ids.includes(id)));
  for(const id of [748,1866,3228,3580,4954,6140]) assert.ok(wings.includes(id));
  for(const id of [4978,5237,5661,5737,1520,1521]) assert.ok(!wings.includes(id));
  for(const id of [1225,5660,3207]) assert.ok(!builtIn.hallowedGear.ids.includes(id));
  for(const id of [156,960,524,525,1225]) assert.ok(!builtIn.hardmodeOreGear.ids.includes(id));
  for (const id of [364,381,1104,1184,365,382,1105,1191,366,391,1106,1198,371,1185,384,1213,993,1217]) assert.ok(builtIn.hardmodeOreGear.ids.includes(id));
});

test("2.7.5 旧矿物组保留原成员、顺序和自定处罚，升级后同一时期矿锭不重复", async t=>{
  const {store,request,read,publish}=await fixture(t);
  const plans=createDefaultPlans();
  const source=plans[0].rules.find(r=>r.target==="chlorophyteProducts");
  plans[0].rules.push({...source,target:947,limit:10},{...source,target:1006});
  const workspace={settings:defaultItemSettings,groups:{},plans};
  const legacy=structuredClone(workspace);
  for(const [key,additions] of [["chlorophyteProducts",[947,1006]],["hardmodeOreGear",[364,365,366,1104,1105,1106,381,382,391,1184,1191,1198]]]){
    const group=builtIn[key];
    legacy.groups[key]={...group,ids:group.ids.filter(id=>!additions.includes(id))};
  }
  await store.write("one","item",{version:1,selectedId:"",presets:[],itemPlans:workspace});
  await publish(compileItemPlans(legacy).config);
  const before=await request();
  assert.deepEqual(before.workspace,legacy);
  assert.deepEqual((await read()).config,compileItemPlans(before.workspace).config);
  const saved=await request({revision:before.revision,workspace:{...workspace,plans:createDefaultPlans()}});
  assert.deepEqual(await request(),saved);
  const live=(await read()).config;
  for(const stage of live.限制列表){
    const ids=stage.限制物品.map(i=>i.id);
    assert.equal(ids.length,new Set(ids).size);
  }
});

test("旧物品处罚名大小写兼容，修改开关不丢限时，完整保留命令参数", async t => {
 const {request,publish,read}=await fixture(t);
 for (const method of ["BAN","Ban","ban"]) {
  await publish({...getDefaultConfigEnabled("item"),限制列表:[{进度:"始终生效",限制物品:[
   {id:29,stack:10,method,banDurationMinutes:60},{id:74,stack:1,method:"/bc CaseABC {playername}"}]}]});
  const r=await request();
  const [ban,cmd]=r.workspace.plans[0].rules;
  assert.equal(ban.action,"封禁");
  assert.equal(ban.duration,60);
  assert.equal(cmd.command,"/bc CaseABC {playername}");
  r.workspace.settings.enabled=false;
  await request(r);
  assert.deepEqual((await read()).config.限制列表[0].限制物品[0],{id:29,stack:10,method:"ban",banDurationMinutes:60});
 }
});
test("同一目标跨方案重叠后游戏端另有改动，回读保留所有规则并可原样保存",async t=>{
 const {request,publish,read}=await fixture(t);
 const draft=await request();
 const p=draft.workspace.plans[0];
 draft.workspace.plans.push({...p,name:"重叠",rules:p.rules.slice(0,1)});
 await request(draft);
 const external=structuredClone((await read()).config);
 external.限制列表.at(-1).限制物品[0].method="log";
 await publish(external);
 const current=await request();
 assert.equal(ruleSignature(compileItemPlans(current.workspace).config),ruleSignature(external));
 await request(current,()=>assert.fail("原样保存不应写入游戏端"));
});
