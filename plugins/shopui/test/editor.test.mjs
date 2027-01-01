import {test} from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {mountEditor} from '../ui/editor.js';
import {fromGame} from '../ui/adapter.js';
import {webcrypto} from 'node:crypto';

// 配置转换和编辑器均运行在没有 randomUUID 的局域网 HTTP 能力下。
Object.defineProperty(globalThis,'crypto',{configurable:true,value:{
  getRandomValues:bytes=>webcrypto.getRandomValues(bytes),
}});

test('plain HTTP converts game items and controls to independent editor keys',()=>{
  const config=fromGame({enabled:true,summonItemId:1,unlockCondition:{type:'always'},
    shops:[{key:'shop',name:'商店',items:[{itemId:1,slot:0},{itemId:1,slot:1}]}],
    statueControls:[{slot:39,statueItemId:2,targetShopIndex:0,name:'入口'}]},[{itemId:1,name:'物品'}]);
  const keys=[...config.shops[0].items.map(item=>item.key),config.controls[0].key];
  assert.equal(new Set(keys).size,3);
  for(const key of keys)assert.match(key,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(config.controls[0].target,'shop');
});

function setup(t) {
  const dom=new JSDOM('<div id="app"></div>',{url:'http://localhost/'});
  const globals=['window','document','sessionStorage','AbortController','matchMedia','FormData'];
  const previous=new Map(globals.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  for(const key of globals)Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:key==='matchMedia'?()=>({matches:true}):dom.window[key]});
  dom.window.HTMLElement.prototype.scrollTo=function({top}){this.scrollTop=top;};
  const condition={type:'always'};
  const item=(key,slot)=>({key,slot,itemId:1,name:key,price:100,stack:1,condition:{...condition}});
  const config={enabled:true,summonItemId:1,unlockCondition:condition,shops:[
    {key:'a',name:'商店一',items:[item('a1',0)]},
    {key:'b',name:'商店二',items:[item('b1',0),item('b2',1)]},
  ],controls:[{key:'control',itemId:2,slot:39,target:'b',name:'分类二'}]};
  const app=dom.window.document.querySelector('#app');
  const cleanup=mountEditor(app,{catalog:[{itemId:1,name:'物品'},{itemId:2,name:'分类'}],bosses:[['downedSlimeKing','史莱姆王'],['downedBoss1','克苏鲁之眼']]},{config,revision:'test'},async()=>{throw new Error('This test must not save');},'editor-regression');
  t.after(()=>{cleanup();dom.window.close();for(const [key,descriptor] of previous){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}});
  const clickItem=slot=>app.querySelector(`[data-card-shop="b"] .has-item [data-slot="${slot}"]`).click();
  return {app,dom,clickItem};
}

test('plain HTTP can add a shop and persist a unique draft key',t=>{
  const {app}=setup(t);
  app.querySelector('[data-action="add-shop"]').click();
  assert.equal(app.querySelectorAll('.shop-card').length,3);
  const draft=JSON.parse(sessionStorage.getItem('editor-regression-draft'));
  assert.equal(draft.config.shops.length,3);
  assert.match(draft.config.shops[2].key,/^[0-9a-f-]{36}$/);
});

test('shop navigation highlight survives item selection, redraw, and clearing',t=>{
  const {app,clickItem}=setup(t);
  app.querySelector('[data-goto-shop="b"]').click();
  const check=()=>{
    assert.equal(app.querySelector('.mapping.is-current')?.dataset.gotoShop,'b');
    assert.equal(app.querySelector('.mapping.is-current')?.getAttribute('aria-current'),'true');
    assert.equal(app.querySelector('.shop-card.is-target')?.dataset.cardShop,'b');
  };
  check();clickItem(0);check();
  app.querySelector('[data-action="finish"]').click();check();
});

test('switching items resets details while preserving both inventory scroll positions',t=>{
  const {app,clickItem}=setup(t);
  clickItem(0);
  app.querySelector('.editor').scrollTop=120;
  app.querySelector('.controls-body').scrollTop=40;
  app.querySelector('.shop-stack').scrollTop=180;
  clickItem(1);
  assert.equal(app.querySelector('.editor').scrollTop,0);
  assert.equal(app.querySelector('.editor').dataset.selection,'b2');
  assert.equal(app.querySelector('.controls-body').scrollTop,40);
  assert.equal(app.querySelector('.shop-stack').scrollTop,180);
});

test('redrawing the same selected item preserves its detail scroll position',t=>{
  const {app,dom,clickItem}=setup(t);
  clickItem(0);app.querySelector('.editor').scrollTop=90;
  const condition=app.querySelector('[data-condition-scope="item"]');
  condition.value='boss';condition.dispatchEvent(new dom.window.Event('change',{bubbles:true}));
  assert.equal(app.querySelector('.editor').dataset.selection,'b1');
  assert.equal(app.querySelector('.editor').scrollTop,90);
  assert.ok(app.querySelector('[data-boss-scope="item"]'));
});

test('shop visibility edits only its own shop and supports undo and NPC input',t=>{
  const {app,dom,clickItem}=setup(t);
  const draft=()=>JSON.parse(sessionStorage.getItem('editor-regression-draft')).config;
  const change=(selector,value,event='change')=>{
    const input=app.querySelector('[data-card-shop="a"] '+selector);
    input.value=value;
    input.dispatchEvent(new dom.window.Event(event,{bubbles:true}));
  };
  clickItem(0);
  change('[data-condition-scope="shop"]','beforeBoss');
  change('[data-boss-scope="shop"]','downedBoss1');
  assert.deepEqual(draft().shops[0].visibilityCondition,{type:'beforeBoss',flag:'downedBoss1'});
  assert.equal(draft().shops[1].visibilityCondition.type,'always');
  assert.equal(draft().shops[1].items[0].condition.type,'always');
  assert.equal(draft().unlockCondition.type,'always');
  app.querySelector('[data-action="undo"]').click();
  assert.equal(draft().shops[0].visibilityCondition.flag,'downedSlimeKing');
  change('[data-condition-scope="shop"]','kill');
  change('[data-npcs-scope="shop"]','5,6','input');
  assert.deepEqual(draft().shops[0].visibilityCondition.npcIds,[5,6]);
  change('[data-condition-scope="shop"]','never');
  assert.equal(app.querySelectorAll('.shop-card').length,2);
  assert.equal(draft().controls[0].slot,39);
});

test('1.1.2 layout keeps category zoom, inline periods and separate panes',t=>{
  const {app}=setup(t);
  assert.equal(app.querySelector('.editor').dataset.selection,'a1');
  assert.ok(app.querySelector('.controls-body > .control-mappings + .layout-label + .controls-grid'));
  assert.equal(app.querySelectorAll('.shop-head + .shop-visibility select[data-condition-scope="shop"]').length,2);
  app.querySelector('[data-action="zoom-grid"]').click();
  assert.equal(app.querySelectorAll('.controls-grid.large .slot').length,40);
  app.querySelector('[data-pane-link="details"]').click();
  assert.equal(app.querySelector('.page').dataset.pane,'details');
});

test('Escape on an option leaves the item or category dialog open',t=>{
  const {app,dom}=setup(t);
  const escape=target=>target.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  escape(app.querySelector('[data-condition-scope="item"] option'));
  assert.equal(app.querySelector('.editor').dataset.selection,'a1');
  app.querySelector('[data-edit-control]').click();
  escape(app.querySelector('#control-form select[name=target] option'));
  assert.ok(app.querySelector('#control-form'));
  escape(document);
  assert.equal(app.querySelector('#control-form'),null);
  assert.equal(app.querySelector('.editor').dataset.selection,'a1');
});

test('price fields split platinum without changing stored copper and enforce the total limit',t=>{
  const {app,dom,clickItem}=setup(t);
  const inputs=()=>[...app.querySelectorAll('[data-price-scope="item"]')];
  const draft=()=>JSON.parse(sessionStorage.getItem('editor-regression-draft')).config;
  const enter=(field,value)=>{
    field.value=String(value);
    field.dispatchEvent(new dom.window.Event('input',{bubbles:true}));
  };
  assert.deepEqual(inputs().map(el=>el.value),['0','0','1','0']);
  assert.deepEqual(inputs().map(el=>el.getAttribute('aria-label')),['价格铂币','价格金币','价格银币','价格铜币']);
  assert.equal(app.querySelector('.coin-platinum').textContent,'铂');
  clickItem(0);
  inputs().forEach((field,i)=>enter(field,[2,3,4,5][i]));
  assert.equal(draft().shops[1].items[0].price,2030405);
  assert.equal(app.querySelector('[data-price-summary]').textContent,'2铂 3金 4银 5铜');
  clickItem(1);clickItem(0);
  assert.deepEqual(inputs().map(el=>el.value),['2','3','4','5']);
  inputs().forEach((field,i)=>enter(field,[2147,48,36,47][i]));
  assert.equal(draft().shops[1].items[0].price,2147483647);
  enter(inputs()[3],48);
  assert.equal(inputs()[3].validity.valid,false);
  assert.equal(draft().shops[1].items[0].price,2147483647);
  enter(inputs()[0],1);
  assert.ok(inputs().every(el=>el.validity.valid));
  enter(inputs()[1],100);
  assert.equal(inputs()[1].validity.rangeOverflow,true);
});

test('batch price accepts platinum, leaves blanks untouched and supports explicit zero',t=>{
  const {app,clickItem}=setup(t);
  app.querySelector('[data-action="toggle-multi"]').click();
  clickItem(0);clickItem(1);
  const prices=()=>JSON.parse(sessionStorage.getItem('editor-regression-draft')).config.shops[1].items.map(item=>item.price);
  const apply=()=>app.querySelector('#batch-form [type="submit"]').click();
  const fields=()=>[...app.querySelectorAll('[data-price-scope="batch"]')];
  assert.deepEqual(fields().map(el=>el.value),['','','','']);
  fields()[0].value='3';fields()[1].value='20';apply();
  assert.deepEqual(prices(),[3200000,3200000]);
  app.querySelector('#batch-form [name=stack]').value='2';apply();
  assert.deepEqual(prices(),[3200000,3200000]);
  fields()[0].value='0';apply();
  assert.deepEqual(prices(),[0,0]);
});
