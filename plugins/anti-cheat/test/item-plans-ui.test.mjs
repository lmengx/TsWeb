import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture,views,flushPromises } from './vue-fixture.mjs'
import {createDefaultPlans,defaultItemSettings} from '../item-plan-data.js'
async function chooseStage(wrapper,selector,stage){
 const picker=wrapper.get(selector);
 await picker.get('.stage-trigger').trigger('click');
 await flushPromises();
 const option=picker.get(`[data-stage="${stage}"]`);
 assert.ok(option.find('img').exists());
 await option.trigger('click');
 assert.equal(picker.find('.stage-grid').exists(),false);
}
const response=()=>({revision:'1',workspace:{plans:createDefaultPlans(),settings:{...defaultItemSettings},groups:{}}})
test('正式物品页读取服务器，修改及保存全部方案，不依赖浏览器本地副本',async t=>{
 let saved,fail=true;
 const {wrapper,host}=fixture(t,views.ItemPlans,async(url,options)=>{
   assert.equal(url,'/api/anticheat/item-config?plans=1');
   if(options.method==='POST'){
     if(fail)throw new Error('连接失败');
     saved=options.json; return {workspace:saved.workspace,revision:'2'};
   }
   return response();
 });
 await flushPromises();
 assert.equal(wrapper.findAll('.plan').length,5);
 assert.doesNotMatch(wrapper.text(),/本地预览|本地副本|保存到本地/);
 await wrapper.get('.plan .toggle').trigger('click');
 await wrapper.get('footer .primary').trigger('click');
 await flushPromises();
 assert.match(wrapper.text(),/连接失败/);
 assert.match(wrapper.get('.save-status').text(),/未保存/);
 fail=false;
 await wrapper.get('footer .primary').trigger('click');
 await flushPromises();
 assert.equal(saved.revision,'1');
 assert.equal(saved.workspace.plans[0].enabled,false);
 assert.equal(saved.workspace.plans[1].enabled,true);
 assert.equal(saved.workspace.plans.length,5);
 assert.match(wrapper.get('.save-status').text(),/已同步/);
 host.state.serverId='other';await flushPromises();
 assert.equal(wrapper.get('.plan .toggle').attributes('aria-checked'),'true');
});

test('仅手动调序，支持拖动、上下移动和撤销，保持其他时段原位',async t=>{
 let saved;
 const initial=response();
 const rules=[
 {target:2,stage:'史莱姆王',limit:10,action:'踢出'},
 {target:1,stage:'蜂后',limit:200,action:'记录'},
 {target:1,stage:'史莱姆王',limit:100,action:'记录'},
 {target:2,stage:'蜂后',limit:2,action:'封禁',duration:60}
 ];
 initial.workspace.plans=[{...initial.workspace.plans[0],rules}];
 const {wrapper}=fixture(t,views.ItemPlans,async(_,options)=>{
   if(options.method!=='POST')return initial;
   saved=options.json.workspace;return {revision:'2',workspace:saved};
 });
 await flushPromises();
 const click=selector=>wrapper.get(selector).trigger('click');
 const ids=()=>wrapper.findAll('.identity > small').map(node=>node.text());
 assert.equal(wrapper.findAll('.legend button').length,0);
 assert.deepEqual(ids(),['#2','#1','#1','#2']);
 await click('.manual-order');
 assert.equal(wrapper.find('.bulk-toggle').exists(),false);
 assert.equal(wrapper.find('.group-line .square').exists(),false);
 assert.equal(wrapper.find('.moving button.item-link').exists(),false);
 assert.ok(wrapper.get('.moving .ops button').element.disabled);
 assert.ok(wrapper.findAll('.moving .ops button')[3].element.disabled);
 const dataTransfer={setData(){}};
 const drag=async(from,to)=>{
   const rows=wrapper.findAll('.moving');
   await rows[from].get('.drag-handle').trigger('dragstart',{dataTransfer});
   await rows[to].trigger('dragover',{dataTransfer});
   await rows[to].trigger('drop',{dataTransfer});
 };
 await drag(0,2);
 assert.deepEqual(ids(),['#2','#1','#1','#2']);
 assert.match(wrapper.get('.save-status').text(),/已同步/);
 await drag(0,1);
 assert.deepEqual(ids(),['#1','#2','#1','#2']);
 assert.equal(wrapper.get('.moving.focused .identity > small').text(),'#2');
 assert.match(wrapper.get('.save-status').text(),/未保存/);
 await click('.history button');
 await flushPromises();
 assert.deepEqual(ids(),['#2','#1','#1','#2']);
 await chooseStage(wrapper,'.stage-filter','史莱姆王');
 await click('.manual-order');
 await wrapper.findAll('.moving .ops button')[1].trigger('click');
 assert.deepEqual(ids(),['#1','#2']);
 await wrapper.findAll('.moving .ops button')[2].trigger('click');
 assert.deepEqual(ids(),['#2','#1']);
 await wrapper.findAll('.moving .ops button')[1].trigger('click');
 await click('.manual-order');
 assert.ok(wrapper.find('.bulk-toggle').exists());
 await click('footer .primary');await flushPromises();
 assert.deepEqual(saved.plans[0].rules,[rules[2],rules[1],rules[0],rules[3]]);
});

test('HTTP 缺少 randomUUID 时，新建自定义物品组仍生成安全的 v4 标识并保存',async t=>{
 const secureRandom = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
 const prev = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
 Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { getRandomValues: secureRandom } });
 t.after(() => Object.defineProperty(globalThis, 'crypto', prev));
 const initial=response();
 let saved;
 const {wrapper}=fixture(t,views.ItemPlans,async(_,options)=>{
   if(options.method!=='POST')return initial;
   saved=options.json.workspace;return {revision:'2',workspace:saved};
 });
 await flushPromises();
 for(const dialog of wrapper.findAll('dialog')){
   dialog.element.showModal=function(){this.open=true};
   dialog.element.close=function(){this.open=false};
 }
 const click=selector=>wrapper.get(selector).trigger('click');
 await click('.manager-link');
 await click('.group-new');
 await wrapper.get('.group-name').setValue('HTTP 兼容测试组');
 await click('.group-items button');
 await click('.group-confirm');
 await flushPromises();
 await click('footer .primary');await flushPromises();
 const id=Object.keys(saved.groups).find(key=>saved.groups[key].name==='HTTP 兼容测试组');
 assert.match(id,/^custom-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('新增物品组与组合时期支持添加、批量切换和保存',async t=>{
 const initial=response();
 let saved;
 const {wrapper}=fixture(t,views.ItemPlans,async(_,options)=>{
   if(options.method!=='POST')return initial;
   saved=options.json.workspace;return {revision:'2',workspace:saved};
 });
 await flushPromises();
 for(const dialog of wrapper.findAll('dialog')){
   dialog.element.showModal=function(){this.open=true};
   dialog.element.close=function(){this.open=false};
 }
 const click=selector=>wrapper.get(selector).trigger('click');
 await click('.add-rule');await flushPromises();
 assert.equal(wrapper.find('.group-options').exists(),false);
 const switchPane=async i=>wrapper.findAll('.picker-switch [aria-pressed]')[i].trigger('click');
 assert.ok(wrapper.find('.results .item-result').exists());
 await wrapper.get('.rule-picker input[type=search]').setValue('任意神圣');
 assert.equal(wrapper.findAll('.group-options button').length,1);
 await wrapper.get('.rule-picker input[type=search]').setValue('');
 const groups=wrapper.findAll('.group-options button');
 for(const name of ['任意肉后翅膀','任意神圣装备','任意新三矿物品']){
   const group=groups.find(x=>x.text().includes(name));
   assert.ok(group);
   await group.trigger('click');
 }
 await switchPane(0);
 assert.equal(wrapper.findAll('.basket button').length,3);
 assert.ok(wrapper.find('.item-result').exists());
 await switchPane(1);
 assert.equal(wrapper.findAll('.group-options [aria-pressed="true"]').length,3);
 await chooseStage(wrapper,'.rule-fields-preview .stage-picker','全部三王');
 assert.match(wrapper.get('.stage-hint').text(),/全部被击败/);
 await chooseStage(wrapper,'.rule-fields-preview .stage-picker','任意三王');
 assert.match(wrapper.get('dialog[open] .form-end').text(),/任意神圣装备在该时段已配置/);
 assert.match(wrapper.get('.stage-hint').text(),/毁灭者、双子魔眼、机械骷髅王/);
 await chooseStage(wrapper,'.rule-fields-preview .stage-picker','哥布林入侵');
 await wrapper.get('dialog[open] form').trigger('submit');
 await flushPromises();
 await chooseStage(wrapper,'.stage-filter','哥布林入侵');
 assert.equal(wrapper.findAll('.rule-row').length,3);
 await click('.bulk-toggle');
 await wrapper.get('.bulk-bar input').setValue(true);
 await click('.bulk-bar .primary');await flushPromises();
 assert.match(wrapper.get('.batch-stage').text(),/保持各自原值/);
 await chooseStage(wrapper,'.batch-stage','任意邪恶Boss');
 assert.match(wrapper.get('.stage-hint').text(),/世界吞噬者、克苏鲁之脑/);
 await wrapper.get('dialog[open] form').trigger('submit');await flushPromises();
 await click('footer .primary');await flushPromises();
 const added=saved.plans[0].rules.filter(r=>r.stage==='任意邪恶Boss');
 assert.deepEqual(added.map(r=>r.target).sort(),['hallowedGear','hardmodeOreGear','hardmodeWings']);
});
