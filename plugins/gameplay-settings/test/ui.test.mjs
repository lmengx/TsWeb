import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
// 整套界面用例在局域网 HTTP 能力下运行，覆盖保存、重置与重试的操作 ID。
Object.defineProperty(globalThis, 'crypto', { configurable: true, value: {
  getRandomValues: bytes => webcrypto.getRandomValues(bytes),
} });
import path from 'node:path';
import { JSDOM } from 'jsdom';
const dom = new JSDOM('<html><body><div id="tsweb-overlays"></div></body></html>', { url: 'http://localhost/' }).window;
for (const key of ['window','document','Document','ShadowRoot','Element','HTMLElement','SVGElement','Node','Event','localStorage','location','history'])
  Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom : dom[key] });
globalThis.confirm = () => true;
globalThis.getComputedStyle = dom.getComputedStyle.bind(dom);
let mount, flushPromises, reactive, component;
before(async () => {
  const { build } = await import('vite'), { default: vue } = await import('@vitejs/plugin-vue');
  await build({ configFile: false, plugins: [vue()], resolve: { alias: { '@tsweb/client': path.resolve('client/sdk.js') } },
    build: { outDir: 'tmp/gameplay-settings-ui-test', emptyOutDir: true,
      lib: { entry: path.resolve('plugins/gameplay-settings/ui/GameplaySettings.vue'), formats: ['es'], fileName: () => 'view.mjs' },
      rollupOptions: { external: ['vue','vue-router'] } } });
  ({ mount, flushPromises } = await import('@vue/test-utils')); ({ reactive } = await import('vue'));
  component = (await import('../../../tmp/gameplay-settings-ui-test/view.mjs')).default;
});

function snapshot(pvpMode='inherit') {
 return {config:{deathMode:'inherit',pvpMode,resetRandomTeamsOnWorldChange:true,mediumcoreDrops:{enabled:false,inventory:{range:1,keep:1},equipment:{range:0,keep:0}},hardcoreAccountDeath:false,enabledTeams:[1,2,3,4,5],spectatorAdmins:[]},revision:7,
  runtime:{worldId:'0',worldName:'测试世界',effectiveDeathMode:'inherit',effectivePvpMode:pvpMode,ready:true},
  teams:{generation:1,worldId:'0',lastResetAtUtc:null,rows:[1,2,3,4,5].map(team=>({team,total:3,online:1,enabled:true})),players:pvpMode==='randomTeams'?[{accountId:10,name:'Alice',team:1,online:true},{accountId:11,name:'Bob',team:2,online:false}]:[]}};
}
function fixture(override) {
 const calls=[],state=reactive({serverId:'a',disposing:[]});
 const host={state,leaveGuards:new Set(),async api(url,options={}) {
  calls.push({url,options});
  if(override) {const v=override(url,options);if(v!==undefined)return v;}
  return snapshot();
 }};
 const wrapper=mount(component,{attachTo:document.body,global:{provide:{[Symbol.for('tsweb.vue.host')]:host}}});
 return {wrapper,host,calls};
}
const button=(w,text)=>w.findAll('button').find(b=>b.text()===text);
async function confirmModal(){const nodes=[...document.querySelectorAll('#tsweb-overlays button')];nodes.find(n=>n.textContent.trim()==='确认').click();await flushPromises();}

test('retention toggle expands four inputs, keeps zero, validates and saves off independently',async()=>{
 const f=fixture((url,o)=>o.method==='POST'?{...snapshot(),config:o.json.config,revision:8}:undefined);
 try{await flushPromises();assert.equal(f.wrapper.find('.drop-settings').exists(),false);
  await f.wrapper.get('input[value="mediumcore"]').setValue();assert.equal(f.wrapper.findAll('input[type="number"]').length,0);
  const toggle=f.wrapper.get('input[aria-label="保留部分物品"]');assert.equal(toggle.element.checked,false);
  await toggle.setValue(true);assert.equal(f.wrapper.findAll('input[type="number"]').length,4);
  const range=f.wrapper.get('input[aria-label="物品栏范围"]'),keep=f.wrapper.get('input[aria-label="物品栏随机保留"]');
  assert.equal(range.attributes('max'),'50');assert.equal(keep.element.value,'1');
  assert.equal(f.wrapper.get('input[aria-label="装备栏范围"]').attributes('max'),'10');
  await range.setValue('10');await keep.setValue('11');assert.equal(button(f.wrapper,'保存设置').element.disabled,true);
  assert.match(f.wrapper.text(),/随机保留格数须/);
  await keep.setValue('0');await f.wrapper.get('input[aria-label="装备栏范围"]').setValue('10');
  await f.wrapper.get('input[aria-label="装备栏随机保留"]').setValue('7');
  await button(f.wrapper,'保存设置').trigger('click');await flushPromises();
  const sent=f.calls.find(c=>c.options.method==='POST').options.json.config;
  assert.deepEqual(sent.mediumcoreDrops,{enabled:true,inventory:{range:10,keep:0},equipment:{range:10,keep:7}});
  assert.equal(range.element.value,'10');assert.equal(keep.element.value,'0');
  await keep.setValue('');assert.equal(button(f.wrapper,'保存设置').element.disabled,true);
  await toggle.setValue(false);assert.equal(f.wrapper.findAll('input[type="number"]').length,0);
  assert.equal(button(f.wrapper,'保存设置').element.disabled,false);
  await button(f.wrapper,'保存设置').trigger('click');await flushPromises();
  const off=f.calls.filter(c=>c.options.method==='POST').at(-1).options.json.config;
  assert.equal(off.mediumcoreDrops.enabled,false);assert.deepEqual(off.mediumcoreDrops.equipment,{range:10,keep:7});
 }finally{f.wrapper.unmount();}
});

test('modes are exclusive and random team controls appear only when selected',async()=>{
 const f=fixture();try {
  await flushPromises();assert.equal(f.wrapper.find('.teams-settings').exists(),false);
  await f.wrapper.get('input[value="randomTeams"]').setValue();assert.equal(f.wrapper.findAll('.team').length,5);
  await f.wrapper.get('input[value="forced"]').setValue();assert.equal(f.wrapper.find('.teams-settings').exists(),false);
  assert.equal(f.wrapper.get('input[value="randomTeams"]').element.checked,false);
  await f.wrapper.get('input[value="mediumcore"]').setValue();await f.wrapper.get('input[value="hardcore"]').setValue();
  assert.equal(f.wrapper.get('input[value="mediumcore"]').element.checked,false);
  assert.equal(f.calls.length,1);
 }finally{f.wrapper.unmount();}
});

test('enabled teams are validated and saved as the random allocation pool',async()=>{
 const f=fixture((url,o)=>{if(o.method==='POST'){const s=snapshot();s.config=o.json.config;s.revision=8;s.runtime.effectivePvpMode=s.config.pvpMode;return s;}});
 try{await flushPromises();await f.wrapper.get('input[value="randomTeams"]').setValue();
  const choices=f.wrapper.findAll('.team-choice input');assert.equal(choices.length,5);
  for(const n of [1,2,3,4])await choices[n-1].setValue(false);
  assert.match(f.wrapper.text(),/至少启用两支不同队伍/);assert.equal(button(f.wrapper,'保存设置').element.disabled,true);
  await choices[3].setValue(true);assert.equal(button(f.wrapper,'保存设置').element.disabled,false);
  await button(f.wrapper,'保存设置').trigger('click');await flushPromises();await flushPromises();
  const saved=f.calls.find(c=>c.options.method==='POST').options.json.config;
  assert.deepEqual(saved.enabledTeams,[4,5]);
 }finally{f.wrapper.unmount();}
});

test('spectator admins are managed independently of player team assignment',async()=>{
 const f=fixture((url,o)=>{if(o.method==='POST'){const s=snapshot('randomTeams');s.config=o.json.config;s.revision=8;return s;}return snapshot('randomTeams');});
 try{await flushPromises();const section=f.wrapper.get('[aria-label="观战管理员名单"]');
  const checkboxes=section.findAll('input[type="checkbox"]');assert.equal(checkboxes.length,2);
  await checkboxes[1].setValue(true);assert.deepEqual(f.wrapper.get('select[aria-label="调整 Bob 的队伍"]').element.value,'2');
  await button(f.wrapper,'保存设置').trigger('click');await flushPromises();
  const saved=f.calls.find(c=>c.options.method==='POST').options.json.config;
  assert.deepEqual(saved.spectatorAdmins,[11]);assert.deepEqual(saved.enabledTeams,[1,2,3,4,5]);
 }finally{f.wrapper.unmount();}
});

test('player switching, persistent cooldown duration, and player search save together',async()=>{
 const f=fixture((url,o)=>{if(o.method==='POST'){const s=snapshot('randomTeams');s.config=o.json.config;s.revision=8;return s;}return snapshot('randomTeams');});
 try{await flushPromises();
  const allow=f.wrapper.get('input[aria-label="允许玩家自行切换队伍"]');assert.equal(allow.element.checked,false);await allow.setValue(true);
  const cooldown=f.wrapper.get('input[aria-label="启用换队冷却"]');await cooldown.setValue(true);
  const hours=f.wrapper.get('input[aria-label="换队冷却时长"]');assert.equal(hours.element.value,'60');await hours.setValue('3');
  const search=f.wrapper.get('input[aria-label="搜索分队玩家"]');await search.setValue('bob');
  assert.equal(f.wrapper.findAll('.player-row').length,1);assert.equal(f.wrapper.get('.player-row').text().includes('Bob'),true);
  await button(f.wrapper,'保存设置').trigger('click');await flushPromises();
  const saved=f.calls.find(c=>c.options.method==='POST').options.json.config;
  assert.equal(saved.allowPlayerTeamSwitch,true);assert.equal(saved.teamSwitchCooldownEnabled,true);assert.equal(saved.teamSwitchCooldownMinutes,3);
 }finally{f.wrapper.unmount();}
});

test('manual player assignment confirms and submits account and enabled team',async()=>{
 const f=fixture(()=>snapshot('randomTeams'));
 try{await flushPromises();const select=f.wrapper.get('select[aria-label="调整 Alice 的队伍"]');await select.setValue('3');
  await button(f.wrapper,'调整').trigger('click');assert.match(document.querySelector('#tsweb-overlays').textContent,/Alice.*蓝队/);
  await confirmModal();await flushPromises();const call=f.calls.find(c=>c.options.method==='POST');
  assert.equal(call.url,'/api/gameplay-settings/teams/assign');assert.equal(call.options.json.accountId,10);assert.equal(call.options.json.team,3);
  assert.match(f.wrapper.text(),/玩家队伍已调整/);
 }finally{f.wrapper.unmount();}
});
test('hardcore requires confirmation and sends exactly the expected config and revision',async()=>{
 const f=fixture();try {
  await flushPromises();await f.wrapper.get('input[value="hardcore"]').setValue();await button(f.wrapper,'保存设置').trigger('click');
  assert.equal(f.calls.length,1);assert.match(document.querySelector('#tsweb-overlays').textContent,/幽灵/);
  await confirmModal();const sent=f.calls.find(c=>c.options.method==='POST').options.json;
  assert.equal(sent.config.deathMode,'hardcore');assert.equal(sent.expectedRevision,7);assert.equal(sent.expectedWorldId,'0');
  assert.match(sent.operationId,/^[a-z0-9-]{36}$/);
 }finally{f.wrapper.unmount();}
});

test('hardcore account death explanation, explicit confirmation and saved checkbox',async()=>{
 const f=fixture((url,o)=>{
  const s=snapshot();s.config.deathMode='hardcore';s.runtime.effectiveDeathMode='hardcore';s.runtime.hardcoreDeadAccounts=3;
  if(o.method==='POST'){s.config=o.json.config;s.revision=8;}return s;
 });
 try{await flushPromises();assert.equal(f.wrapper.find('.hardcore-settings').exists(),true);
  assert.match(f.wrapper.text(),/重进可获得初始的空白角色/);
  const toggle=f.wrapper.get('input[aria-label="账号阵亡，世界重置后恢复"]');assert.equal(toggle.element.checked,false);
  await toggle.setValue(true);assert.match(f.wrapper.text(),/3 个阵亡账号/);
  await button(f.wrapper,'保存设置').trigger('click');assert.equal(f.calls.length,1);
  assert.match(document.querySelector('#tsweb-overlays').textContent,/更换世界 ID/);
  await confirmModal();assert.equal(f.calls.find(c=>c.options.method==='POST').options.json.config.hardcoreAccountDeath,true);
  assert.equal(toggle.element.checked,true);
  await f.wrapper.get('input[value="mediumcore"]').setValue();assert.equal(f.wrapper.find('.hardcore-settings').exists(),false);
 }finally{f.wrapper.unmount();}
});

test('account hardcore explains login prerequisite while allowing an invalid selected flag to be unchecked',async()=>{
 let selected=false;
 const f=fixture(()=>{const s=snapshot();s.config.deathMode='hardcore';s.config.hardcoreAccountDeath=selected;s.runtime.hardcoreAccountDeathUnavailable='请先开启 RequireLogin';return s;});
 try{await flushPromises();let toggle=f.wrapper.get('input[aria-label="账号阵亡，世界重置后恢复"]');
  assert.equal(toggle.element.disabled,true);assert.match(f.wrapper.text(),/RequireLogin/);
  selected=true;await button(f.wrapper,'重新读取').trigger('click');await flushPromises();toggle=f.wrapper.get('input[aria-label="账号阵亡，世界重置后恢复"]');
  assert.equal(toggle.element.disabled,false);await toggle.setValue(false);
 }finally{f.wrapper.unmount();}
});
test('known rejection preserves draft and does not become an uncertain operation',async()=>{
 const f=fixture((url,o)=>o.method==='POST'?Promise.reject(Object.assign(new Error('设置已变化'),{status:409})):undefined);
 try{await flushPromises();await f.wrapper.get('input[value="mediumcore"]').setValue();await button(f.wrapper,'保存设置').trigger('click');await flushPromises();
 assert.match(f.wrapper.text(),/设置已变化/);assert.equal(f.wrapper.get('input[value="mediumcore"]').element.checked,true);
 assert.equal(f.wrapper.find('.operation').exists(),false);assert.equal(button(f.wrapper,'保存设置').element.disabled,false);
 }finally{f.wrapper.unmount();}
});
test('transport failure retries same operation and successful query clears uncertainty',async()=>{
 const f=fixture((url,o)=>o.method==='POST'?Promise.reject(new Error('network lost')):undefined);
 try{await flushPromises();await f.wrapper.get('input[value="mediumcore"]').setValue();await button(f.wrapper,'保存设置').trigger('click');await flushPromises();
 const first=f.calls.find(c=>c.options.method==='POST').options.json;
 assert.equal(f.wrapper.find('.operation').exists(),true);await button(f.wrapper,'重试原操作').trigger('click');await flushPromises();
 assert.deepEqual(f.calls.filter(c=>c.options.method==='POST')[1].options.json,first);
 await button(f.wrapper,'核对结果').trigger('click');await flushPromises();
 assert.equal(f.calls.at(-1).url,'/api/gameplay-settings/operations/'+first.operationId);assert.equal(f.wrapper.find('.operation').exists(),false);
 }finally{f.wrapper.unmount();}
});
test('manual reset confirms and submits only operation metadata',async()=>{
 const f=fixture(()=>snapshot('randomTeams'));
 try{await flushPromises();await button(f.wrapper,'手动重置随机分队').trigger('click');assert.equal(f.calls.length,1);
 await confirmModal();const call=f.calls.find(c=>c.options.method==='POST');assert.equal(call.url,'/api/gameplay-settings/teams/reset');assert.equal(call.options.json.config,undefined);
 }finally{f.wrapper.unmount();}
});
test('unsupported worlds remain unavailable and delayed old-server response is ignored',async()=>{
 let reply;const f=fixture((url)=>{if(url.endsWith('/config')) {if(!reply)return new Promise(resolve=>reply=resolve);const d=snapshot();d.runtime.hardcoreUnavailable='旅途世界暂不支持强制角色难度';return d;}});
 try{await flushPromises();f.host.state.serverId='b';await flushPromises();assert.equal(f.wrapper.get('input[value="hardcore"]').element.disabled,true);
 const old=snapshot();old.config.deathMode='mediumcore';reply(old);await flushPromises();assert.equal(f.wrapper.get('input[value="inherit"][name="death-mode"]').element.checked,true);
 assert.match(f.wrapper.text(),/旅途世界暂不支持/);
 }finally{f.wrapper.unmount();}
});
test('polling cannot advance draft revision after another admin changes config',async()=>{
 const originalInterval=globalThis.setInterval;let refresh;
 globalThis.setInterval=fn=>{refresh=fn;return 999;};
 const f=fixture(url=>{if(url.endsWith('/status')){const s=snapshot();s.revision=9;s.config.deathMode='hardcore';return s;}});
 try{await flushPromises();await f.wrapper.get('input[value="mediumcore"]').setValue();await refresh();await flushPromises();
 await button(f.wrapper,'保存设置').trigger('click');await flushPromises();assert.equal(f.calls.find(c=>c.options.method==='POST').options.json.expectedRevision,7);
 }finally{f.wrapper.unmount();globalThis.setInterval=originalInterval;}
});


test('a delayed poll cannot roll back an acknowledged save',async()=>{
 const originalInterval=globalThis.setInterval;let refresh,reply;
 globalThis.setInterval=fn=>{refresh=fn;return 999;};
 const f=fixture((url,o)=>{
  if(url.endsWith('/status'))return new Promise(resolve=>reply=resolve);
  if(o.method==='POST'){const s=snapshot();s.config=o.json.config;s.revision=8;return s;}
 });
 try{await flushPromises();const polling=refresh();await flushPromises();
 await f.wrapper.get('input[value="mediumcore"]').setValue();await button(f.wrapper,'保存设置').trigger('click');await flushPromises();
 reply(snapshot());await polling;await flushPromises();
 assert.equal(f.wrapper.get('input[value="mediumcore"]').element.checked,true);
 assert.match(f.wrapper.text(),/设置已保存/);
 }finally{f.wrapper.unmount();globalThis.setInterval=originalInterval;}
});

test('inline rules show both groups and save directly without a wizard',async()=>{
 const f=fixture((url,o)=>o.method==='POST'?{...snapshot(),config:o.json.config,revision:8}:undefined);
 try{await flushPromises();
  assert.equal(f.wrapper.get('[data-section="death"]').isVisible(),true);
  assert.equal(f.wrapper.get('[data-section="pvp"]').isVisible(),true);
  assert.equal(button(f.wrapper,'保存设置').isVisible(),true);assert.equal(button(f.wrapper,'保存设置').element.disabled,true);
  assert.equal(f.wrapper.find('.steps').exists(),false);assert.doesNotMatch(f.wrapper.text(),/上一步|下一步|核对修改|核对并保存/);
  await f.wrapper.get('input[value="mediumcore"]').setValue();await f.wrapper.get('input[value="randomTeams"]').setValue();
  assert.equal(f.calls.length,1);assert.match(f.wrapper.get('[aria-label="当前生效规则"]').text(),/不接管/);
  await button(f.wrapper,'保存设置').trigger('click');await flushPromises();
  assert.equal(f.calls.filter(c=>c.options.method==='POST').length,1);assert.equal(document.querySelector('#tsweb-overlays').textContent.trim(),'');
  assert.equal(button(f.wrapper,'保存设置').element.disabled,true);
 }finally{f.wrapper.unmount();}
});

test('cooldown is progressively revealed and closing it preserves valid values',async()=>{
 const f=fixture(()=>snapshot('randomTeams'));
 try{await flushPromises();
  assert.equal(f.wrapper.find('input[aria-label="启用换队冷却"]').exists(),false);
  await f.wrapper.get('input[aria-label="允许玩家自行切换队伍"]').setValue(true);
  assert.equal(f.wrapper.find('input[aria-label="启用换队冷却"]').exists(),true);
  assert.equal(f.wrapper.find('input[aria-label="换队冷却时长"]').exists(),false);
  await f.wrapper.get('input[aria-label="启用换队冷却"]').setValue(true);
  await f.wrapper.get('input[aria-label="换队冷却时长"]').setValue('8');
  await f.wrapper.get('input[aria-label="允许玩家自行切换队伍"]').setValue(false);
  assert.equal(f.wrapper.find('input[aria-label="换队冷却时长"]').exists(),false);
  await f.wrapper.get('input[aria-label="允许玩家自行切换队伍"]').setValue(true);
  assert.equal(f.wrapper.get('input[aria-label="换队冷却时长"]').element.value,'8');
  await f.wrapper.get('input[aria-label="换队冷却时长"]').setValue('');
  assert.equal(button(f.wrapper,'保存设置').element.disabled,true);
  assert.match(f.wrapper.text(),/1 至 10080 分钟/);
  assert.equal(f.wrapper.get('[data-section="pvp"]').isVisible(),true);
  await f.wrapper.get('input[aria-label="允许玩家自行切换队伍"]').setValue(false);
  assert.equal(button(f.wrapper,'保存设置').element.disabled,false);
 }finally{f.wrapper.unmount();}
});

test('inactive invalid fields do not trap users when choosing simpler modes',async()=>{
 const f=fixture((url,o)=>o.method==='POST'?{...snapshot(),config:o.json.config,revision:8}:undefined);
 try{await flushPromises();await f.wrapper.get('input[value="mediumcore"]').setValue();
  await f.wrapper.get('input[aria-label="保留部分物品"]').setValue(true);
  await f.wrapper.get('input[aria-label="物品栏范围"]').setValue('');
  await f.wrapper.get('input[value="inherit"][name="death-mode"]').setValue();
  await f.wrapper.get('input[value="randomTeams"]').setValue();
  for(const choice of f.wrapper.findAll('.team-choice input').slice(1))await choice.setValue(false);
  await f.wrapper.get('input[value="forced"]').setValue();
  assert.equal(button(f.wrapper,'保存设置').element.disabled,false);
  await button(f.wrapper,'保存设置').trigger('click');await flushPromises();
  const saved=f.calls.find(c=>c.options.method==='POST').options.json.config;
  assert.deepEqual(saved.enabledTeams,[1,2,3,4,5]);assert.equal(saved.mediumcoreDrops.inventory.range,1);
  assert.equal(saved.pvpMode,'forced');
 }finally{f.wrapper.unmount();}
});

test('management is separate, paginated, and retains spectator choices through search',async()=>{
 const f=fixture(()=>{const s=snapshot('randomTeams');s.teams.players=Array.from({length:45},(_,i)=>({accountId:i+1,name:`玩家${i+1}`,team:i%5+1,online:i%2===0}));return s;});
 try{await flushPromises();assert.equal(f.wrapper.get('.management-panel').isVisible(),false);
  await f.wrapper.get('.workspaces button:nth-child(2)').trigger('click');
  assert.equal(f.wrapper.get('.management-panel').isVisible(),true);assert.equal(f.wrapper.get('.rule-workspace').isVisible(),false);
  assert.equal(f.wrapper.findAll('.player-row').length,20);
  await button(f.wrapper,'下一页').trigger('click');assert.match(f.wrapper.get('.player-row').text(),/玩家21/);
  await f.wrapper.get('.management-tabs button:nth-child(2)').trigger('click');
  await f.wrapper.get('.admin-row input').setValue(true);
  await f.wrapper.get('input[aria-label="搜索分队玩家"]').setValue('玩家45');
  assert.equal(f.wrapper.findAll('.admin-row').length,1);
  await f.wrapper.get('.admin-row input').setValue(true);
  await f.wrapper.get('input[aria-label="搜索分队玩家"]').setValue('不存在');
  assert.match(f.wrapper.get('.spectator-admins').text(),/没有匹配的账号/);
  assert.equal(f.calls.length,1);
  await button(f.wrapper,'保存设置').trigger('click');await flushPromises();
  assert.deepEqual(f.calls.find(c=>c.options.method==='POST').options.json.config.spectatorAdmins,[1,45]);
  f.host.state.serverId='b';await flushPromises();
  assert.equal(f.wrapper.get('[data-section="death"]').isVisible(),true);
  assert.equal(f.wrapper.get('input[aria-label="搜索分队玩家"]').element.value,'');
  assert.equal(f.wrapper.find('.change-review').exists(),false);
 }finally{f.wrapper.unmount();}
});

test('workspace switching preserves spectator edits and saves in place',async()=>{
 const f=fixture(()=>snapshot('randomTeams'));
 try{await flushPromises();await f.wrapper.get('.workspaces button:nth-child(2)').trigger('click');
  await f.wrapper.get('.management-tabs button:nth-child(2)').trigger('click');await f.wrapper.get('.admin-row input').setValue(true);
  await f.wrapper.get('.workspaces button:nth-child(1)').trigger('click');await f.wrapper.get('.workspaces button:nth-child(2)').trigger('click');
  await f.wrapper.get('.management-tabs button:nth-child(2)').trigger('click');
  assert.equal(f.wrapper.get('.admin-row input').element.checked,true);assert.equal(button(f.wrapper,'保存设置').isVisible(),true);
  await button(f.wrapper,'保存设置').trigger('click');await flushPromises();
  assert.deepEqual(f.calls.find(c=>c.options.method==='POST').options.json.config.spectatorAdmins,[10]);
 }finally{f.wrapper.unmount();}
});

test('unconfirmed team selections are guarded and can be cancelled',async()=>{
 const f=fixture(()=>snapshot('randomTeams'));const oldConfirm=globalThis.confirm;
 try{await flushPromises();await f.wrapper.get('.workspaces button:nth-child(2)').trigger('click');
  await f.wrapper.get('select[aria-label="调整 Alice 的队伍"]').setValue('3');
  globalThis.confirm=()=>false;assert.equal([...f.host.leaveGuards][0](),false);
  await button(f.wrapper,'重新读取').trigger('click');assert.equal(f.calls.length,1);
  await button(f.wrapper,'取消调队选择').trigger('click');assert.equal([...f.host.leaveGuards][0](),true);
  assert.equal(f.wrapper.get('select[aria-label="调整 Alice 的队伍"]').element.value,'1');
 }finally{f.wrapper.unmount();globalThis.confirm=oldConfirm;}
});

test('reselecting the same team pool creates no phantom unsaved changes',async()=>{
 const f=fixture(()=>snapshot('randomTeams'));
 try{await flushPromises();
  const red=f.wrapper.get('.team-choice input');await red.setValue(false);await red.setValue(true);
  assert.equal(button(f.wrapper,'保存设置').element.disabled,true);
  assert.equal(f.wrapper.find('.change-review').exists(),false);
 }finally{f.wrapper.unmount();}
});

test('confirming one player assignment preserves other pending player choices',async()=>{
 const f=fixture((url,o)=>{const s=snapshot('randomTeams');if(o.method==='POST'){s.teams.players[0].team=3;s.revision=8;}return s;});
 try{await flushPromises();await f.wrapper.get('.workspaces button:nth-child(2)').trigger('click');
  await f.wrapper.get('select[aria-label="调整 Alice 的队伍"]').setValue('3');
  await f.wrapper.get('select[aria-label="调整 Bob 的队伍"]').setValue('4');
  await button(f.wrapper,'调整').trigger('click');await confirmModal();
  assert.equal(f.wrapper.get('select[aria-label="调整 Bob 的队伍"]').element.value,'4');
  assert.match(f.wrapper.text(),/1 个调队选择尚未确认/);
 }finally{f.wrapper.unmount();}
});

test('checking an uncertain assignment keeps other player choices',async()=>{
 const f=fixture((url,o)=>{if(o.method==='POST')throw new Error('network lost');const s=snapshot('randomTeams');if(url.includes('/operations/')){s.teams.players[0].team=3;s.revision=8;}return s;});
 try{await flushPromises();await f.wrapper.get('.workspaces button:nth-child(2)').trigger('click');
  await f.wrapper.get('select[aria-label="调整 Alice 的队伍"]').setValue('3');
  await f.wrapper.get('select[aria-label="调整 Bob 的队伍"]').setValue('4');
  await button(f.wrapper,'调整').trigger('click');await confirmModal();
  assert.equal(f.wrapper.find('.operation').exists(),true);
  await button(f.wrapper,'核对结果').trigger('click');await flushPromises();
  assert.equal(f.wrapper.find('.operation').exists(),false);
  assert.equal(f.wrapper.get('select[aria-label="调整 Bob 的队伍"]').element.value,'4');
  assert.match(f.wrapper.text(),/1 个调队选择尚未确认/);
 }finally{f.wrapper.unmount();}
});

function automaticSnapshot(pvpMode = 'inherit') {
 const s = snapshot(pvpMode);
 const ssc = { file: 'sscconfig.json', key: 'Enabled', value: true };
 const login = { file: 'config.json', key: 'RequireLogin', value: true };
 const pvp = { file: 'config.json', key: 'PvPMode', value: 'normal' };
 Object.assign(s.runtime, { automaticSetup: true, sscEnabled: false, requireLogin: false,
  serverSettings: { Enabled: false, RequireLogin: false, PvPMode: 'normal' },
  setupRequirements: { mediumcore: [ssc], hardcore: [ssc], hardcoreAccountDeath: [ssc, login], forced: [pvp], randomTeams: [pvp, login] } });
 return s;
}

test('saving gameplay automatically prepares SSC and login in one direct request', async () => {
 const f = fixture((url, o) => {
  const s = automaticSnapshot();
  if (o.method === 'POST') { s.config = o.json.config; s.revision++;
   Object.assign(s.runtime, { sscEnabled: true, requireLogin: true, effectiveDeathMode: 'mediumcore', effectivePvpMode: 'randomTeams',
    serverSettings: { Enabled: true, RequireLogin: true, PvPMode: 'normal' } }); }
  return s;
 });
 try {
  await flushPromises();
  assert.equal(f.wrapper.get('input[value="mediumcore"]').element.disabled, false);
  assert.equal(f.wrapper.get('input[value="randomTeams"]').element.disabled, false);
  await f.wrapper.get('input[value="mediumcore"]').setValue();
  await f.wrapper.get('input[value="randomTeams"]').setValue();

  const review = f.wrapper.get('[aria-label="自动同步的服务器设置"]');
  assert.match(review.text(), /SSC/); assert.match(review.text(), /RequireLogin/);
  assert.match(review.text(), /写入配置并重新加载到内存/);
  assert.equal(f.calls.length, 1, 'selection and navigation never write');
  await button(f.wrapper, '保存设置').trigger('click'); await flushPromises();
  assert.equal(document.querySelector('#tsweb-overlays').textContent.trim(), '', 'ordinary saves require no second confirmation');
  const writes = f.calls.filter(c => c.options.method === 'POST');
  assert.equal(writes.length, 1); assert.equal(writes[0].url, '/api/gameplay-settings/config');
  assert.equal(writes[0].options.json.config.deathMode, 'mediumcore');
  assert.equal(writes[0].options.json.config.pvpMode, 'randomTeams');
  assert.equal(f.wrapper.find('[aria-label="自动同步的服务器设置"]').exists(), false);
  assert.match(f.wrapper.text(), /依赖已落盘并加载生效/);
 } finally { f.wrapper.unmount(); }
});

test('account hardcore can be selected without login and deduplicates automatic settings', async () => {
 const f = fixture(() => automaticSnapshot());
 try {
  await flushPromises(); await f.wrapper.get('input[value="hardcore"]').setValue();
  const toggle = f.wrapper.get('input[aria-label="账号阵亡，世界重置后恢复"]');
  assert.equal(toggle.element.disabled, false); await toggle.setValue(true);
  await f.wrapper.get('input[value="randomTeams"]').setValue();
  assert.equal(f.wrapper.get('[aria-label="自动同步的服务器设置"]').findAll('li').length, 2);
  assert.equal(f.calls.length, 1);
 } finally { f.wrapper.unmount(); }
});

test('saved gameplay with drifted prerequisites can be saved again without changing its rules', async () => {
 const f = fixture(() => { const s = automaticSnapshot(); s.config.deathMode = 'mediumcore'; return s; });
 try {
  await flushPromises();
  assert.equal(button(f.wrapper, '保存设置').element.disabled, false);
  await button(f.wrapper, '保存设置').trigger('click'); await flushPromises();
  const sent = f.calls.find(c => c.options.method === 'POST');
  assert.equal(sent.options.json.config.deathMode, 'mediumcore');
 } finally { f.wrapper.unmount(); }
});

test('automatic setup failure preserves the draft and exposes the failure while checking the receipt', async () => {
 const f = fixture((url, o) => o.method === 'POST'
  ? Promise.reject(Object.assign(new Error('依赖配置回滚失败'), { status: 503 })) : automaticSnapshot());
 try {
  await flushPromises(); await f.wrapper.get('input[value="mediumcore"]').setValue();
   await button(f.wrapper, '保存设置').trigger('click'); await flushPromises();
  assert.match(f.wrapper.text(), /依赖配置回滚失败/);
  assert.equal(f.wrapper.get('input[value="mediumcore"]').element.checked, true);
  assert.equal(f.wrapper.find('.operation').exists(), true);
  assert.doesNotMatch(f.wrapper.text(), /设置已保存，服务器依赖已落盘/);
 } finally { f.wrapper.unmount(); }
});

test('minute input accepts short cooldowns and preserves legacy hours on read',async()=>{
 const f=fixture((url,o)=>{const s=snapshot('randomTeams');s.config.allowPlayerTeamSwitch=true;s.config.teamSwitchCooldownEnabled=true;s.config.teamSwitchCooldownHours=2;
  if(o.method==='POST'){s.config=o.json.config;s.revision=8;}return s;});
 try{await flushPromises();const input=f.wrapper.get('input[aria-label="换队冷却时长"]');
  assert.equal(input.element.value,'120');assert.equal(input.attributes('min'),'1');assert.equal(input.attributes('max'),'10080');
  assert.match(input.element.parentElement.textContent,/分钟/);assert.equal(button(f.wrapper,'保存设置').element.disabled,true);
  await input.setValue('5');await button(f.wrapper,'保存设置').trigger('click');await flushPromises();
  const sent=f.calls.find(c=>c.options.method==='POST').options.json.config;assert.equal(sent.teamSwitchCooldownMinutes,5);assert.equal(Object.hasOwn(sent,'teamSwitchCooldownHours'),false);
 }finally{f.wrapper.unmount();}
});
