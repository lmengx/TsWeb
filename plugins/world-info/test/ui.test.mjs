import test, { before } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
// 整套界面用例在局域网 HTTP 能力下运行，覆盖 NPC 生成请求。
Object.defineProperty(globalThis, 'crypto', { configurable: true, value: {
  getRandomValues: bytes => webcrypto.getRandomValues(bytes),
} });
import path from "node:path";
import { JSDOM } from "jsdom";
import { snapshot } from "./fixture.mjs";
const dom = new JSDOM(
  '<html><body><div id="tsweb-overlays"></div></body></html>',
  { url: "http://localhost/" },
).window;
for (const key of [
  "window",
  "document",
  "Document",
  "ShadowRoot",
  "Element",
  "HTMLElement",
  "SVGElement",
  "Node",
  "Event",
  "localStorage",
  "location",
  "history",
])
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value: key === "window" ? dom : dom[key],
  });
globalThis.confirm = () => true;
let mount, flushPromises, reactive, component;
before(async () => {
  const { build } = await import("vite"),
    { default: vue } = await import("@vitejs/plugin-vue");
  await build({
    configFile: false,
    plugins: [vue()],
    resolve: { alias: { "@tsweb/client": path.resolve("client/sdk.js") } },
    build: {
      outDir: "tmp/world-info-ui-test",
      emptyOutDir: true,
      lib: {
        entry: path.resolve("plugins/world-info/ui/WorldInfo.vue"),
        formats: ["es"],
        fileName: () => "view.mjs",
      },
      rollupOptions: { external: ["vue", "vue-router"] },
    },
  });
  ({ mount, flushPromises } = await import("@vue/test-utils"));
  ({ reactive } = await import("vue"));
  component = (await import("../../../tmp/world-info-ui-test/view.mjs"))
    .default;
});
function fixture(override, provide = {}) {
  const calls = [],
    state = reactive({ serverId: "one", disposing: [] }),
    host = {
      state,
      leaveGuards: new Set(),
      async api(url, options = {}) {
        calls.push({ url, options, serverId: state.serverId });
        const value = override?.(url, options, state.serverId);
        if (value !== undefined) return value;
        const next = snapshot();
        if (options.method === "POST") {
          Object.assign(next.fields, options.json.fields);
          return {
            applied: Object.keys(options.json.fields).length,
            results: Object.fromEntries(
              Object.keys(options.json.fields).map((k) => [k, "ok"]),
            ),
            snapshot: next,
          };
        }
        return next;
      },
    };
  return {
    wrapper: mount(component, {
      attachTo: document.body,
      global: { provide: { [Symbol.for("tsweb.vue.host")]: host, ...provide } },
    }),
    host,
    calls,
  };
}
const button = (w, text) => w.findAll("button").find((b) => b.text() === text);
async function choose(w, selector, value) {
  const trigger = w.get(selector);
  assert.equal(trigger.attributes("role"),"combobox");
  await trigger.trigger("click");
  const menu = document.getElementById(trigger.attributes("aria-controls"));
  assert.equal(menu.getAttribute("role"),"listbox");
  const option = menu.querySelector('[role="option"][data-value="'+value+'"]');
  assert.ok(option);
  option.click();
  await flushPromises();
  assert.equal(trigger.attributes("aria-expanded"),"false");
}
const settings = async w => w.findAll(".workspace-modes button")[1].trigger("click");
const home = async w => w.findAll(".workspace-modes button")[0].trigger("click");
test("boss shortcut focuses the loaded journal once without editing world flags", async () => {
  const { routeLocationKey } = await import("vue-router");
  const original = HTMLElement.prototype.scrollIntoView;
  const scrolled = [];
  HTMLElement.prototype.scrollIntoView = function () { scrolled.push(this); };
  try {
    for (const section of [undefined, "bosses"]) {
      let resolve;
      const pending = new Promise(done => { resolve = done; });
      const f = fixture(() => pending, { [routeLocationKey]: { query: { section } } });
      try {
        await flushPromises();
        assert.equal(f.wrapper.find(".journal").exists(), false);
        resolve(snapshot());
        await flushPromises();
        const journal = f.wrapper.get(".journal").element;
        assert.equal(document.activeElement === journal, section === "bosses");
        assert.deepEqual(scrolled, section ? [journal] : []);
        assert.equal(f.wrapper.get(".switcher button").attributes("aria-pressed"), "true");
        await settings(f.wrapper);
        await home(f.wrapper);
        await flushPromises();
        assert.equal(scrolled.length, section ? 1 : 0);
        assert.deepEqual(f.calls.map(c => c.url), ["/api/world-info/status"]);
        assert.ok(f.calls.every(c => !c.options.method || c.options.method === "GET"));
      } finally { f.wrapper.unmount(); }
    }
  } finally {
    if (original) HTMLElement.prototype.scrollIntoView = original;
    else delete HTMLElement.prototype.scrollIntoView;
  }
});
const nav = async (w, text) =>
  w
    .findAll(".categories button")
    .find((b) => b.text().includes(text))
    .trigger("click");
const npcContext = () => ({ worldToken: '晨光之境:1', spawn:{x:150,y:80},world:{width:4200,height:1200},npcs:[{id:22,name:'向导',internalName:'Guide',town:true},{id:50,name:'史莱姆王',internalName:'KingSlime',boss:true}],players:[{id:0,name:'测试玩家',token:'a'.repeat(32),x:20,y:30}] });
test('NPC library filters the complete catalog, preserves selection and shows available boss artwork',async()=>{
 const f=fixture(url=>url.endsWith('/npcs')?{...npcContext(),npcs:[...npcContext().npcs,{id:2,name:'恶魔眼',internalName:'DemonEye'}]}:undefined);
 try{
  await flushPromises();await button(f.wrapper,'NPC 生成器').trigger('click');await flushPromises();
  assert.equal(f.wrapper.findAll('.npc-option').length,2);
  const boss=f.wrapper.findAll('.npc-option').find(b=>b.text().includes('KingSlime'));
  assert.equal(boss.get('img').attributes('src'),'/plugins/world-info/assets/boss/King_Slime.png');
  await boss.trigger('click');
  await button(f.wrapper,'城镇').trigger('click');assert.equal(f.wrapper.findAll('.npc-option').length,1);
  assert.match(f.wrapper.get('.selection-summary').text(),/史莱姆王/);
  assert.equal(f.wrapper.get('.spawn-button.primary').element.disabled,true);
  assert.equal(f.wrapper.find('.jump-settings').exists(),false);
  await button(f.wrapper,'全部').trigger('click');assert.equal(f.wrapper.findAll('.npc-option').length,3);
  assert.match(f.wrapper.get('.npc-option[aria-pressed="true"]').text(),/史莱姆王/);
  assert.equal(f.wrapper.get('.spawn-button.primary').element.disabled,false);
  await f.wrapper.get('[aria-label="搜索 NPC 名称或 ID"]').setValue('DemonEye');
  assert.equal(f.wrapper.findAll('.npc-option').length,1);
  await f.wrapper.get('.npc-option').trigger('click');
  assert.match(f.wrapper.get('.selection-summary').text(),/恶魔眼/);
  assert.equal(f.wrapper.get('.npc-option').find('img').exists(),false);
  assert.equal(f.calls.some(c=>c.url.endsWith('/spawn')),false);
 }finally{f.wrapper.unmount();}
});

test('NPC generator defaults to spawn tiles, validates inputs, confirms and submits independently of world drafts',async()=>{
 const f=fixture((url,options)=>{
  if(url.endsWith('/npcs'))return npcContext();
  if(url.endsWith('/spawn'))return {requestId:options.json.requestId,spawned:options.json.count,requested:options.json.count,npcIds:[1],message:'已生成',x:150,y:80};
 });
 try{
  await flushPromises();await f.wrapper.get('#world-name').setValue('未提交草稿');
  await button(f.wrapper,'NPC 生成器').trigger('click');await flushPromises();
  assert.equal(f.wrapper.get('[aria-label="X 坐标"]').element.value,'150');
  assert.equal(f.wrapper.get('[aria-label="Y 坐标"]').element.value,'80');
  await f.wrapper.get('[aria-label="X 坐标"]').setValue('-1');assert.equal(f.wrapper.get('.spawn-button.primary').element.disabled,true);
  await button(f.wrapper,'使用出生点').trigger('click');
  await f.wrapper.get('.spawn-button.primary').trigger('click');
  assert.equal(f.calls.filter(c=>c.url.endsWith('/spawn')).length,0);
  await f.wrapper.get('.spawn-button.primary').trigger('click');await flushPromises();
  const sent=f.calls.find(c=>c.url.endsWith('/spawn')).options.json;assert.equal(sent.npcId,22);assert.equal(sent.x,150);assert.equal(sent.target,'coordinates');
  assert.equal(f.calls.some(c=>c.url.endsWith('/apply')),false);
  await home(f.wrapper);await flushPromises();
  assert.equal(f.wrapper.get('#world-name').element.value,'未提交草稿');
 }finally{f.wrapper.unmount();}
});
test('NPC generator submits player session, rejects ambiguous repeats, and discards responses after changing servers',async()=>{
 let resolve;
 const f=fixture((url,options)=>{
  if(url.endsWith('/npcs'))return npcContext();
  if(url.endsWith('/spawn'))return new Promise(r=>resolve=r);
 });
 try{
  await flushPromises();await button(f.wrapper,'NPC 生成器').trigger('click');await flushPromises();
  await button(f.wrapper,'跟随玩家').trigger('click');await choose(f.wrapper,'[aria-label="目标玩家"]',0);
  await f.wrapper.get('.spawn-button.primary').trigger('click');await f.wrapper.get('.spawn-button.primary').trigger('click');
  const sent=f.calls.find(c=>c.url.endsWith('/spawn')).options.json;assert.equal(sent.playerId,0);assert.equal(sent.playerToken,'a'.repeat(32));assert.equal(Object.hasOwn(sent,'x'),false);
  assert.equal(f.wrapper.findAll('.workspace-modes button')[0].element.disabled,true);
  f.host.state.serverId='two';await flushPromises();resolve({spawned:1,requested:1,message:'迟到结果',x:0,y:0});await flushPromises();assert.equal(f.wrapper.text().includes('迟到结果'),false);
 }finally{f.wrapper.unmount();}
 const failed=fixture(url=>url.endsWith('/npcs')?npcContext():url.endsWith('/spawn')?Promise.reject(new Error('超时')):undefined);
 try{
  await flushPromises();await button(failed.wrapper,'NPC 生成器').trigger('click');await flushPromises();
  await failed.wrapper.get('.spawn-button.primary').trigger('click');await failed.wrapper.get('.spawn-button.primary').trigger('click');await flushPromises();
  assert.match(failed.wrapper.text(),/生成结果未确认/);assert.equal(failed.wrapper.get('.spawn-button.primary').element.disabled,true);
  assert.equal(failed.calls.filter(c=>c.url.endsWith('/spawn')).length,1);
 }finally{failed.wrapper.unmount();}
});
const modal = () => document.querySelector('[role="dialog"]');
test("parameters exclude all overview editors and search across remaining groups", async () => {
  const f = fixture();
  try {
    await flushPromises();
    await settings(f.wrapper);
    const keys = [];
    for (const b of f.wrapper.findAll(".categories button")) {
      await b.trigger("click");
      keys.push(...f.wrapper.findAll(".field [id]").map(i=>i.attributes("id")));
    }
    assert.deepEqual(keys.sort(),["world-downedTowerSolar","world-read-isStorming","world-uuid","world-worldId"]);
    const query = f.wrapper.get(".search input");
    for (const [term,key] of [["ISSTORMING","read-isStorming"],["日耀","downedTowerSolar"],["UUID","uuid"]]) {
      await query.setValue(term);
      assert.equal(f.wrapper.findAll(".field").length,1);
      assert.ok(f.wrapper.find("#world-"+key).exists());
    }
    await query.setValue("世界名称");
    assert.equal(f.wrapper.findAll(".field").length,0);
    assert.equal(f.calls.length,1);
  } finally { f.wrapper.unmount(); }
});
test("review shows all differences and can discard one without skipping a dangerous confirmation", async () => {
  const f = fixture();
  try {
    await flushPromises();
  await f.wrapper.get("#world-name").setValue("改名");
    await choose(f.wrapper,"#world-mode",3);
    assert.equal(f.wrapper.get("#world-name").element.value,"改名");
    await f.wrapper.get("#world-eclipse").trigger("click");
    await f.wrapper.get(".review-link").trigger("click");
    assert.equal(modal().querySelectorAll("li").length, 3);
    modal().querySelector('[aria-label="撤销世界名称"]').click();
    await flushPromises();
    await modalClick("应用更改");
    assert.match(modal().textContent, /确认世界修改/);
    assert.match(modal().textContent, /专家.*大师/);
    assert.equal(f.calls.length, 1);
    await modalClick("确认应用 2 项");
    assert.deepEqual(f.calls.at(-1).options.json.fields, {mode:3,eclipse:true});
  } finally { f.wrapper.unmount(); }
});
test("completion filters track local edits before submitting", async () => {
  const f = fixture();
  try {
    await flushPromises();
    await choose(f.wrapper,".filter","todo");
    assert.equal(f.wrapper.findAll(".portrait").length,3);
    await f.wrapper.get(".portrait").trigger("click");
    assert.equal(modal(), null);
    assert.equal(f.wrapper.findAll(".portrait").length,1);
    assert.match(f.wrapper.get(".completion").text(), /3\s*\/\s*4/);
    assert.equal(f.calls.length, 1);
    await button(f.wrapper, "事件").trigger("click");
    assert.equal(f.wrapper.get(".filter").element.value, "all");
  } finally { f.wrapper.unmount(); }
});
test("NPC quick quantities cancel confirmation and default search includes uncommon entries", async () => {
  const data = npcContext();
  data.npcs.push({id:2,name:"恶魔眼",internalName:"DemonEye"});
  const f = fixture(url => url.endsWith("/npcs") ? data : undefined);
  try {
    await flushPromises();
    await button(f.wrapper, "NPC 生成器").trigger("click");
    await flushPromises();
    await f.wrapper.get(".search input").setValue("DemonEye");
    await flushPromises();
    await f.wrapper.get(".npc-option").trigger("click");
    await f.wrapper.get(".spawn-button.primary").trigger("click");
    await f.wrapper.get('[aria-label="设为 5 个"]').trigger("click");
    assert.equal(f.wrapper.get('[aria-label="生成数量"]').element.value,"5");
    assert.equal(f.wrapper.find(".spawn-confirm").exists(),false);
    assert.equal(f.calls.some(c => c.url.endsWith("/spawn")),false);
  } finally { f.wrapper.unmount(); }
});
async function modalClick(text) {
  [...modal().querySelectorAll("button")]
    .find((b) => b.textContent.trim() === text)
    .click();
  await flushPromises();
}
test("inline editing submits only dirty fields with correct world and baseline", async () => {
  const f = fixture();
  try {
    await flushPromises();
  await f.wrapper.get("#world-name").setValue("改名");
    await choose(f.wrapper,"#world-mode",3);
    assert.match(f.wrapper.get(".apply-bar").text(), /2 项待应用/);
    await button(f.wrapper, "应用更改").trigger("click");
    await flushPromises();
    const sent = f.calls.find((c) => c.options.method === "POST").options.json;
    assert.deepEqual(sent.fields, { name: "改名", mode: 3 });
    assert.deepEqual(sent.expected, { name: "晨光之境", mode: 2 });
    assert.equal(sent.worldToken, "晨光之境:1");
    assert.equal([...f.host.leaveGuards][0](), true);
  } finally {
    f.wrapper.unmount();
  }
});
test("shared boss flag, kill records, eclipse and dangerous confirmation stay independent", async () => {
  const f = fixture();
  try {
    await flushPromises();
    const cards = f.wrapper.findAll(".portrait");
    await cards[1].trigger("click");
    assert.equal(modal(),null);
    assert.match(f.wrapper.get(".tip").text(), /共享/);
    assert.equal(f.wrapper.findAll(".portrait.pending.done").length,2);
    assert.match(cards[2].get(".kills").text(), /3 次/);
    await cards[2].trigger("click");
    assert.equal(f.wrapper.find(".apply-bar").exists(),false);
    await cards[1].trigger("click");
    await button(f.wrapper, "事件").trigger("click");
    await f.wrapper.get(".portrait").trigger("click");
    assert.equal(document.activeElement.id,"world-eclipse");
    assert.equal(f.wrapper.get("#world-eclipse").attributes("aria-checked"),"false");
    await f.wrapper.get("#world-eclipse").trigger("click");
    assert.equal(f.wrapper.get(".portrait").attributes("aria-pressed"),"true");
    await button(f.wrapper, "应用更改").trigger("click");
    assert.match(modal().textContent, /确认世界修改/);
    assert.equal(f.calls.filter((c) => c.options.method === "POST").length, 0);
    await modalClick("返回检查");
    assert.equal(modal(), null);
    await button(f.wrapper, "应用更改").trigger("click");
    await modalClick("确认应用 2 项");
    assert.deepEqual(
      f.calls.find((c) => c.options.method === "POST").options.json.fields,
      { downedBoss2: true, eclipse: true },
    );
  } finally {
    f.wrapper.unmount();
  }
});
test("partial success clears successful changes and keeps failed draft plus current baseline", async () => {
  const f = fixture((url, options) => {
    if (options.method === "POST") {
      const next = snapshot();
      next.fields.name = "新名字";
      next.fields.mode = 4;
      return {
        applied: 1,
        results: { name: "ok", mode: "error: 字段已变化" },
        snapshot: next,
      };
    }
  });
  try {
    await flushPromises();
  await f.wrapper.get("#world-name").setValue("新名字");
    await choose(f.wrapper,"#world-mode",3);
    await button(f.wrapper, "应用更改").trigger("click");
    await flushPromises();
    assert.equal(f.wrapper.get("#world-mode").element.value, "3");
    assert.match(f.wrapper.get(".apply-bar").text(), /1 项待应用/);
    assert.match(f.wrapper.text(), /字段已变化/);
    await button(f.wrapper, "撤销更改").trigger("click");
    assert.equal(f.wrapper.get("#world-mode").element.value, "4");
  } finally {
    f.wrapper.unmount();
  }
});
test("late save from previous server cannot overwrite new world; unmount removes guards", async () => {
  let resolve;
  const f = fixture((url, options, id) =>
    options.method === "POST"
      ? new Promise((r) => (resolve = r))
      : snapshot(id === "two" ? "第二世界" : "第一世界"),
  );
  await flushPromises();
await f.wrapper.get("#world-name").setValue("旧草稿");
  await button(f.wrapper, "应用更改").trigger("click");
  f.host.state.serverId = "two";
  await flushPromises();
  resolve({
    applied: 1,
    results: { name: "ok" },
    snapshot: snapshot("迟到世界"),
  });
  await flushPromises();
  assert.equal(f.wrapper.get("#world-name").element.value, "第二世界");
  assert.equal(f.wrapper.text().includes("迟到世界"), false);
  f.wrapper.unmount();
  assert.equal(f.host.leaveGuards.size, 0);
});
test("uncertain writes require reread, numeric validation and readonly fields work", async () => {
  const f = fixture((url, options) => {
    if (options.method === "POST") throw Error("超时");
  });
  try {
    await flushPromises();
    await settings(f.wrapper);
    await nav(f.wrapper, "世界与地形");
    await f.wrapper.get("#world-worldId").setValue("");
    assert.equal(button(f.wrapper, "应用更改").attributes("disabled"), "");
    await button(f.wrapper, "撤销更改").trigger("click");
    await home(f.wrapper);
    await f.wrapper.get("#world-name").setValue("改名");
    await button(f.wrapper, "应用更改").trigger("click");
    await flushPromises();
    assert.equal(button(f.wrapper, "应用更改").attributes("disabled"), "");
    assert.match(f.wrapper.text(), /重新读取核对/);
    await button(f.wrapper, "重新读取").trigger("click");
    await flushPromises();
    await settings(f.wrapper);
    await nav(f.wrapper, "时间与环境");
    assert.equal(f.wrapper.find("#world-isStorming").exists(), false);
    assert.match(f.wrapper.text(), /只读/);
  } finally {
    f.wrapper.unmount();
  }
});
test("overview presets stage changes, honor warnings, and submit only changed values", async () => {
 const f=fixture();
 try {
  await flushPromises();
  assert.equal(f.wrapper.get(".workspace-modes button").attributes("aria-pressed"),"true");
  assert.equal(f.wrapper.findAll(".portrait").length,4);
  assert.equal(f.wrapper.find(".apply-bar").exists(),false);
  await button(f.wrapper,"中雨").trigger("click");
  await f.wrapper.get('[aria-label="亏凸月"]').trigger("click");
  assert.match(f.wrapper.get(".weather").text(),/60%/);
  assert.match(f.wrapper.get(".metrics").text(),/亏凸月/);
  assert.equal(f.wrapper.get("#world-rainIntensity").element.value,"0.6");
  await settings(f.wrapper);
  assert.equal(f.wrapper.find("#world-rainIntensity").exists(),false);
  await home(f.wrapper);
  assert.equal(f.wrapper.get("#world-rainIntensity").element.value,"0.6");
  await button(f.wrapper,"应用更改").trigger("click");
  assert.match(modal().textContent,/切换至夜晚/);
  assert.equal(f.calls.length,1);
  await modalClick("确认应用 2 项");
  assert.deepEqual(f.calls.at(-1).options.json.fields,{rainIntensity:0.6,moonPhase:1});
  assert.equal(f.wrapper.find(".apply-bar").exists(),false);
 } finally { f.wrapper.unmount(); }
});
test("Wall of Flesh and inline hard mode share one reversible change and require confirmation", async () => {
 const f=fixture();
 try {
  await flushPromises();
  const hard=f.wrapper.get("#world-hardMode"),wall=f.wrapper.findAll(".portrait")[3];
  await wall.trigger("click");
  assert.equal(hard.attributes("aria-checked"),"true");
  assert.match(f.wrapper.get(".apply-bar").text(), /1 项待应用/);
  await hard.trigger("click");
  assert.equal(wall.attributes("aria-pressed"),"false");
  assert.equal(f.wrapper.find(".apply-bar").exists(),false);
  await hard.trigger("click");
  assert.equal(wall.attributes("aria-pressed"),"true");
  await button(f.wrapper,"应用更改").trigger("click");
  assert.match(modal().textContent,/地形/);
  assert.equal(f.calls.length,1);
  await modalClick("确认应用 1 项");
  assert.deepEqual(f.calls.at(-1).options.json.fields,{hardMode:true});
 } finally { f.wrapper.unmount(); }
});
test("difficulty and moon style menus support keyboard dismissal and numeric edits",async()=>{
  const f=fixture(()=>{
    const data=snapshot();
    data.fields.moonType=0;
    data.meta.moonType={label:"月亮样式",type:"select",group:"moon",options:{0:"正常",1:"火星样式"}};
    return data;
  });
  try{
    await flushPromises();
    const mode=f.wrapper.get("#world-mode");
    await mode.trigger("keydown",{key:"Enter"});
    assert.equal(document.querySelector('[role="option"][aria-selected="true"]').textContent.trim(),"专家模式");
    await mode.trigger("keydown",{key:"ArrowDown"});
    await mode.trigger("keydown",{key:"Escape"});
    assert.equal(document.querySelector('[role="listbox"]'),null);
    assert.equal(f.wrapper.find(".apply-bar").exists(),false);
    await settings(f.wrapper);
    await nav(f.wrapper,"时间与环境");
    await choose(f.wrapper,"#world-moonType",1);
    assert.match(f.wrapper.get("#world-moonType").text(),/火星样式/);
    await button(f.wrapper,"应用更改").trigger("click");
    await modalClick("确认应用 1 项");
    assert.deepEqual(f.calls.at(-1).options.json.fields,{moonType:1});
  } finally {f.wrapper.unmount();}
});
test("overview search jumps to the correct shared portrait and editing control without toggling",async()=>{
 const f=fixture(),w=f.wrapper;
 try{
  await flushPromises();
  await settings(w);
  await w.get(".search input").setValue("克苏鲁之脑");
  await w.get(".shortcut-list button").trigger("click");
  await flushPromises();
  assert.equal(document.activeElement.getAttribute("data-boss"),"266");
  assert.equal(w.find(".apply-bar").exists(),false);
  await settings(w);
  assert.equal(w.get(".search input").element.value,"克苏鲁之脑");
  await w.get(".search input").setValue("改名");
  await w.get(".shortcut-list button").trigger("click");
  await flushPromises();
  assert.equal(document.activeElement.id,"world-name");
  assert.equal(f.calls.length,1);
 }finally{w.unmount()}
});
test("bounds, review navigation and undo recovery work across workspaces",async()=>{
 const f=fixture(()=>{
   const s=snapshot();
   s.fields.numClouds=12;
   s.meta.numClouds={label:"云量（0~200）",type:"number",group:"weather"};
   return s;
 }),w=f.wrapper;
 try{
  await flushPromises();
  await w.get("#world-name").setValue("修改");
  await settings(w);
  await nav(w,"时间与环境");
  await w.get("#world-numClouds").setValue("201");
  await home(w);
  assert.equal(button(w,"应用更改").element.disabled,true);
  assert.match(w.get(".issue").text(),/云量.*200/);
  await w.get(".issue").trigger("click");
  await flushPromises();
  assert.equal(document.activeElement.id,"world-numClouds");
  await w.get("#world-numClouds").setValue("20");
  await button(w,"撤销更改").trigger("click");
  assert.equal(w.get("#world-numClouds").element.value,"12");
  await button(w,"恢复草稿").trigger("click");
  assert.equal(w.get("#world-numClouds").element.value,"20");
  await w.get(".review-link").trigger("click");
  modal().querySelector('[aria-label="定位世界名称"]').click();
  await flushPromises();
  assert.equal(modal(),null);
  assert.equal(document.activeElement.id,"world-name");
  assert.equal(w.get("#world-name").element.value,"修改");
  assert.equal(f.calls.length,1);
 }finally{w.unmount()}
});
test("failed reread keeps the active draft but a server change clears it",async()=>{
 let reads=0;
 const f=fixture(()=>{
  if(++reads>1)throw Error("断开连接");
  return snapshot();
 }),w=f.wrapper;
 try{
  await flushPromises();
  await w.get("#world-name").setValue("暂存");
  await button(w,"重新读取").trigger("click");
  await flushPromises();
  assert.equal(w.get("#world-name").element.value,"暂存");
  assert.match(w.text(),/已保留上次数据/);
  f.host.state.serverId="two";
  await flushPromises();
  assert.equal(w.find("#world-name").exists(),false);
  assert.ok(!w.text().includes("暂存"));
 }finally{w.unmount()}
});
test("NPC search supports zero-padded IDs, explains bad inputs and can cancel a pending spawn",async()=>{
 const f=fixture(url=>url.endsWith("/npcs")?{...npcContext(),npcs:[...npcContext().npcs,{id:150,name:"其他",internalName:"Other"}]}:undefined),w=f.wrapper;
 try{
  await flushPromises();
  await button(w,"NPC 生成器").trigger("click");
  await flushPromises();
  for(const term of ["#050","50","050"]){
    await w.get(".search input").setValue(term);
    assert.equal(w.findAll(".npc-option").length,1);
    assert.match(w.get(".npc-option").text(),/史莱姆王/);
  }
  await w.get(".npc-option").trigger("click");
  await w.get('[aria-label="X 坐标"]').setValue("4199");
  assert.match(w.get(".spawn-issue").text(),/4198/);
  await button(w,"使用出生点").trigger("click");
  await w.get(".spawn-button.primary").trigger("click");
  w.get(".spawn-button.primary").element.dispatchEvent(new dom.MouseEvent("click",{detail:2,bubbles:true}));
  await flushPromises();
  assert.ok(w.find(".spawn-confirm").exists());
  await button(w,"取消").trigger("click");
  assert.equal(w.find(".spawn-confirm").exists(),false);
  await w.get(".spawn-button.primary").trigger("click");
  await w.get(".search input").setValue("向导");
  assert.equal(w.find(".spawn-confirm").exists(),false);
  assert.ok(!f.calls.some(c=>c.url.endsWith("/spawn")));
 }finally{w.unmount()}
});
test("overlong world edits are blocked locally before a request",async()=>{
 const f=fixture();
 try {
  await flushPromises();
  await f.wrapper.get("#world-name").setValue("界".repeat(4097));
  assert.match(f.wrapper.get(".issue").text(),/世界名称.*4096/);
  assert.equal(button(f.wrapper,"应用更改").element.disabled,true);
  await f.wrapper.get("#world-name").setValue("界".repeat(4096));
  assert.equal(button(f.wrapper,"应用更改").element.disabled,false);
  assert.equal(f.calls.length,1);
 } finally {f.wrapper.unmount();}
});
