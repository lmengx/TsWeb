import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
// 整套界面用例在局域网 HTTP 能力下运行，覆盖新建规则及实际保存。
Object.defineProperty(globalThis, 'crypto', { configurable: true, value: {
  getRandomValues: bytes => webcrypto.getRandomValues(bytes),
} });
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../../', import.meta.url));
import { JSDOM } from 'jsdom';
const dom = new JSDOM('<html><body><div id="tsweb-overlays"></div></body></html>', { url: 'http://localhost/' }).window;
for (const key of ['window','document','Document','ShadowRoot','Element','HTMLElement','SVGElement','Node','Event','localStorage','location','history']) Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom : dom[key] });
globalThis.confirm = () => true;
let mount, flushPromises, reactive, component;
before(async () => {
  const { build } = await import('vite'), { default: vue } = await import('@vitejs/plugin-vue');
  await build({ configFile: false, plugins: [vue()], resolve: { alias: { '@tsweb/client': path.join(root, 'client/sdk.js') } }, build: { outDir: path.join(root, 'tmp/curfew-ui-test'), emptyOutDir: true, lib: { entry: path.join(root, 'plugins/curfew/ui/Curfew.vue'), formats: ['es'], fileName: () => 'view.mjs' }, rollupOptions: { external: ['vue','vue-router'] } } });
  ({ mount, flushPromises } = await import('@vue/test-utils')); ({ reactive } = await import('vue'));
  component = (await import('../../../tmp/curfew-ui-test/view.mjs')).default;
});
const data = () => ({ revision: 'a'.repeat(64), now: '2026-10-24T18:00:00', activeCount: 0, recovery: null, warning: '', config: { version: 1, defaultMessage: '{now} {endTime}', exemptGroups: ['owner','superadmin'], entries: [
  { id: 'night', name: '夜间宵禁', enabled: true, repeatDaily: true, startTime: '22:00', endTime: '06:00', startDate: '', endDate: '', message: '', exemptGroups: [] },
  { id: 'update', name: '更新维护', enabled: true, repeatDaily: false, startTime: '00:00', endTime: '08:00', startDate: '2026-10-25', endDate: '2026-10-25', message: '维护 {endTime}', exemptGroups: ['owner'] },
] } });
function fixture(override, serverId = 'one') {
  const calls = [], state = reactive({ serverId, disposing: [] });
  const host = { state, leaveGuards: new Set(), async api(url, options = {}) { calls.push({ url,options,serverId: state.serverId }); const result = override?.(url, options, state.serverId); if (result !== undefined) return result; return options.method === 'POST' ? { ...data(), revision: 'b'.repeat(64), config: options.json.config } : data(); } };
  const wrapper = mount(component, { attachTo: document.body, global: { provide: { [Symbol.for('tsweb.vue.host')]: host } } });
  return { wrapper,host,calls };
}
const button = (w,text) => w.findAll('button').find(b => b.text() === text);
async function fill(selector,value) { const el = document.querySelector(selector); assert.ok(el,selector); el.value=value; el.dispatchEvent(new dom.Event('input',{ bubbles:true })); await flushPromises(); }
async function applyDialog() { document.querySelector('.editor').dispatchEvent(new dom.Event('submit',{ bubbles:true,cancelable:true })); await flushPromises(); }
test('groups daily and dated schedules; displays overnight union and keeps future/out-of-window rules', async () => {
  const f=fixture(); try {
    await flushPromises(); assert.equal(f.wrapper.findAll('.schedule-section').length,2); assert.equal(f.wrapper.findAll('.rule').length,2);
    assert.match(f.wrapper.get('.combined-text').text(),/次日 08:00/); assert.match(f.wrapper.get('.once').text(),/2026-10-25 00:00/);
    assert.equal(f.wrapper.findAll('.once .time-bar').length,1);
    await f.wrapper.get('[aria-label="预览日期"]').setValue('2026-10-26');
    assert.equal(f.wrapper.findAll('.once .time-bar').length,0); assert.match(f.wrapper.get('.once').text(),/该晚没有排期/);
    assert.match(f.wrapper.get('.combined-text').text(),/次日 06:00/);
    assert.equal(button(f.wrapper,'保存配置').element.disabled,true);
  } finally { f.wrapper.unmount(); }
});
test('edit supports recurring/once fields, groups, template, validation and actual save payload', async () => {
  const f=fixture(); try {
    await flushPromises(); await f.wrapper.get('[aria-label="编辑 夜间宵禁"]').trigger('click'); await flushPromises();
    assert.equal(document.querySelector('[aria-label="开始日期"]'),null);
    await fill('[aria-label="规则名称"]','新宵禁'); await fill('[aria-label="结束时间"]','07:00');
    await fill('[aria-label="单独可进服组"]','VIP, owner'); await fill('[aria-label="单独拦截消息"]','恢复 {endTime}'); await applyDialog();
    assert.match(f.wrapper.get('.rule').text(),/新宵禁/);
    await f.wrapper.get('[aria-label="编辑 更新维护"]').trigger('click'); await flushPromises();
    assert.ok(document.querySelector('[aria-label="开始日期"]'));
    await fill('[aria-label="结束时间"]','00:00'); await applyDialog(); assert.match(document.querySelector('.editor [role="alert"]').textContent,/结束须晚于开始/);
    await fill('[aria-label="结束时间"]','09:00'); await applyDialog();
    await f.wrapper.get('[aria-label="默认可进服组"]').setValue('superadmin, owner');
    await button(f.wrapper,'保存配置').trigger('click'); await flushPromises();
    const sent=f.calls.find(c=>c.options.method==='POST').options.json;
    assert.equal(sent.expectedRevision,'a'.repeat(64)); assert.equal(sent.config.entries[0].endTime,'07:00'); assert.deepEqual(sent.config.entries[0].exemptGroups,['VIP','owner']); assert.equal(sent.config.entries[1].endTime,'09:00'); assert.equal(sent.config.entries[1].startDate,'2026-10-25');
    assert.deepEqual(sent.config.exemptGroups,['superadmin','owner']); assert.match(f.wrapper.text(),/配置已保存/);
  } finally { f.wrapper.unmount(); }
});
test('empty real configuration has no fixtures; add, cancel and delete affect draft only', async () => {
  const value=data(); value.config.entries=[]; const f=fixture((url,o)=>o.method ? undefined : value); try {
    await flushPromises(); assert.equal(f.wrapper.findAll('.rule').length,0);
    await button(f.wrapper,'＋ 添加长期规则').trigger('click'); await flushPromises(); await fill('[aria-label="规则名称"]','日常'); await applyDialog();
    assert.equal(f.wrapper.findAll('.rule').length,1); assert.equal(f.calls.length,1);
    await f.wrapper.get('[aria-label="删除 日常"]').trigger('click'); await flushPromises();
    [...document.querySelectorAll('.modal-actions button')].find(b=>b.textContent==='确认删除').click(); await flushPromises();
    assert.equal(f.wrapper.findAll('.rule').length,0); assert.equal(f.calls.length,1);
  } finally { f.wrapper.unmount(); }
});
test('failed save retains draft, conflict offers re-read; server switch ignores late saves and cleans dialogs', async () => {
  let resolveSave; const f=fixture((url,o)=>o.method==='POST' ? new Promise(resolve=>resolveSave=resolve) : undefined); try {
    await flushPromises(); await f.wrapper.get('[aria-label="启用 夜间宵禁"]').setValue(false); await button(f.wrapper,'保存配置').trigger('click');
    f.host.state.serverId='two'; await flushPromises(); resolveSave({...data(),warning:'OLD RESPONSE'}); await flushPromises();
    assert.equal(f.wrapper.get('[aria-label="启用 夜间宵禁"]').element.checked,true); assert.doesNotMatch(f.wrapper.text(),/OLD RESPONSE|配置已保存/);
    await f.wrapper.get('[aria-label="编辑 夜间宵禁"]').trigger('click'); await flushPromises(); assert.ok(document.querySelector('.editor'));
    f.host.state.serverId='three'; await flushPromises(); assert.equal(document.querySelector('.editor'),null);
  } finally { f.wrapper.unmount(); }
  const failed=fixture((url,o)=>o.method==='POST' ? Promise.reject(Object.assign(new Error('版本冲突'),{status:409})) : undefined); try {
    await flushPromises(); await failed.wrapper.get('[aria-label="启用 夜间宵禁"]').setValue(false); await button(failed.wrapper,'保存配置').trigger('click'); await flushPromises();
    assert.match(failed.wrapper.text(),/版本冲突.*重新读取/); assert.equal(failed.wrapper.get('[aria-label="启用 夜间宵禁"]').element.checked,false); assert.doesNotMatch(failed.wrapper.text(),/配置已保存/);
  } finally { failed.wrapper.unmount(); }
});
test('load failures and no server show explicit states without sample content', async () => {
  const f=fixture(()=>Promise.reject(new Error('游戏服不可用'))); try { await flushPromises(); assert.match(f.wrapper.text(),/游戏服不可用/); assert.equal(f.wrapper.findAll('.rule').length,0); } finally { f.wrapper.unmount(); }
  const none=fixture(undefined,''); try { await flushPromises(); assert.equal(none.calls.length,0); assert.match(none.wrapper.text(),/请先选择/); } finally { none.wrapper.unmount(); }
});
