import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { JSDOM } from 'jsdom';
const dom = new JSDOM('<html><body><div id="tsweb-overlays"></div></body></html>', { url: 'http://localhost/' }).window;
for (const key of ['window', 'document', 'Document', 'ShadowRoot', 'Element', 'HTMLElement', 'SVGElement', 'Node', 'Event', 'localStorage', 'location', 'history'])
  Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom : dom[key] });
globalThis.confirm = () => true;
let mount, flushPromises, reactive, component;
before(async () => {
  const { build } = await import('vite'), { default: vue } = await import('@vitejs/plugin-vue');
  await build({ configFile: false, plugins: [vue()], resolve: { alias: { '@tsweb/client': path.resolve('client/sdk.js') } },
    build: { outDir: 'tmp/emote-ui-test', emptyOutDir: true, lib: { entry: path.resolve('plugins/emote-command/ui/EmoteCommands.vue'), formats: ['es'], fileName: () => 'view.mjs' }, rollupOptions: { external: ['vue', 'vue-router'] } } });
  ({ mount, flushPromises } = await import('@vue/test-utils')); ({ reactive } = await import('vue'));
  component = (await import('../../../tmp/emote-ui-test/view.mjs')).default;
});
const data = () => ({ revision: 'a'.repeat(64), warning: '', config: { cooldownMs: 700, emotes: [
  { emojiId: 0, enabled: true, commands: ['/heal', '/give {player} 3500 1'], remark: '爱心回血', ignorePermission: true },
  { emojiId: 89, enabled: false, commands: ['/spawn'], remark: '睡觉回城', ignorePermission: false },
] } });
function fixture(override, serverId = 'one') {
  const calls = [], state = reactive({ serverId, disposing: [] });
  const host = { state, leaveGuards: new Set(), async api(url, options = {}) {
    calls.push({ url, options, serverId: state.serverId });
    const value = override?.(url, options, state.serverId); if (value !== undefined) return value;
    return options.method === 'POST' ? { ...data(), revision: 'b'.repeat(64), config: options.json.config } : data();
  } };
  const wrapper = mount(component, { attachTo: document.body, global: { provide: { [Symbol.for('tsweb.vue.host')]: host } } });
  return { wrapper, host, calls };
}
const button = (w, text) => w.findAll('button').find(b => b.text() === text);
test('split editor preserves cooldown, all rules, permissions, command order, placeholders and saves actual payload', async () => {
  const f = fixture();
  try {
    await flushPromises(); assert.equal(f.wrapper.findAll('.rule-entry').length, 2);
    assert.equal(f.wrapper.get('input[aria-label="玩家触发间隔"]').element.value, '700');
    assert.equal(f.wrapper.get('input[aria-label="忽略指令权限"]').element.checked, true);
    assert.match(f.wrapper.get('.execution-preview').text(), /give 小明 3500 1/);
    await f.wrapper.get('input[aria-label="玩家触发间隔"]').setValue(0);
    await f.wrapper.get('button[aria-label="上移第 2 条指令"]').trigger('click');
    await f.wrapper.get('input[aria-label="规则备注"]').setValue('新备注');
    await f.wrapper.get('input[aria-label="忽略指令权限"]').setValue(false);
    await button(f.wrapper, '保存配置').trigger('click'); await flushPromises();
    const sent = f.calls.find(c => c.options.method === 'POST').options.json;
    assert.equal(sent.expectedRevision, 'a'.repeat(64)); assert.equal(sent.config.cooldownMs, 0);
    assert.equal(sent.config.emotes[0].commands[0], '/give {player} 3500 1'); assert.equal(sent.config.emotes[0].ignorePermission, false);
    assert.equal(sent.config.emotes[1].enabled, false); assert.equal('key' in sent.config.emotes[0], false);
    assert.match(f.wrapper.text(), /配置已保存/); assert.equal([...f.host.leaveGuards][0](), true);
  } finally { f.wrapper.unmount(); }
});
const query = selector => document.querySelector(selector);
async function clickDOM(selector) { const el = query(selector); assert.ok(el, selector); el.click(); await flushPromises(); }
async function inputDOM(selector, value) { const el = query(selector); el.value = value; el.dispatchEvent(new dom.Event('input', { bubbles: true })); await flushPromises(); }
test('atlas picker shows all originals and categories; preview requires confirmation; searches English, Chinese and IDs', async () => {
  const f = fixture();
  try {
    await flushPromises(); await f.wrapper.get('[aria-label="选择触发表情"]').trigger('click'); await flushPromises();
    assert.equal(document.querySelectorAll('.picker-tile').length, 151);
    assert.equal(document.querySelectorAll('.picker-group').length, 7);
    assert.equal(document.activeElement, query('[aria-label="搜索表情"]'));
    await clickDOM('[data-emote-id="126"]');
    assert.match(f.wrapper.get('[aria-label="选择触发表情"]').text(), /^0/);
    assert.match(query('.picker-description').textContent, /礼物/);
    await clickDOM('.picker-apply');
    assert.match(f.wrapper.get('[aria-label="选择触发表情"]').text(), /126/);
    assert.equal(document.activeElement, f.wrapper.get('.picker-trigger').element);
    await f.wrapper.get('.picker-trigger').trigger('click'); await flushPromises();
    await inputDOM('[aria-label="搜索表情"]', 'heart'); assert.ok(query('[data-emote-id="0"]'));
    await inputDOM('[aria-label="搜索表情"]', '礼物'); assert.ok(query('[data-emote-id="126"]'));
    await inputDOM('[aria-label="搜索表情"]', '150'); await clickDOM('[data-emote-id="150"]');
    const sprite = query('.picker-preview .emote-sprite');
    assert.equal(sprite.style.getPropertyValue('--glyph-position'), '-272px -2128px');
    assert.equal(sprite.style.getPropertyValue('--glyph-next'), '-340px -2128px');
    assert.equal(Number.parseFloat(sprite.style.getPropertyValue('--emote-cycle')), 1000 / 3);
    assert.equal(query('.picker-frame'), null);
    assert.doesNotMatch(query('.picker-description').textContent, /帧|切换/);
    query('.picker-tools button').click(); await flushPromises();
    await clickDOM('.picker-category'); assert.equal(document.querySelectorAll('.picker-group').length, 1);
    await clickDOM('.picker-tools button'); assert.equal(document.querySelectorAll('.picker-tile').length, 151);
    query('[aria-label="搜索表情"]').dispatchEvent(new dom.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await flushPromises();
    assert.equal(query('.picker-panel'), null); assert.match(f.wrapper.get('.picker-trigger').text(), /126/);
    await f.wrapper.get('.picker-trigger').trigger('click'); await flushPromises();
    query('.picker-advanced').open = true;
    await inputDOM('[aria-label="自定义表情 ID"]', '256');
    query('.picker-custom').dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true })); await flushPromises();
    assert.match(query('[role="alert"]').textContent, /0–255/);
    await inputDOM('[aria-label="自定义表情 ID"]', '255');
    query('.picker-custom').dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true })); await flushPromises();
    assert.match(f.wrapper.get('.picker-trigger').text(), /255.*自定义表情/);
    await f.wrapper.get('.picker-trigger').trigger('click'); await flushPromises();
    assert.match(query('.picker-description').textContent, /无原始图像预览/);
    assert.equal(query('.picker-preview .emote-sprite'), null); assert.equal(query('.picker-frame'), null);
    document.body.dispatchEvent(new dom.Event('pointerdown', { bubbles: true })); await flushPromises(); assert.equal(query('.picker-panel'), null);
  } finally { f.wrapper.unmount(); }
});
test('picker supports keyboard navigation and focus trap; server switch and unmount clean teleported dialog', async () => {
  const f = fixture();
  try {
    await flushPromises(); await f.wrapper.get('.picker-trigger').trigger('click'); await flushPromises();
    const input = query('[aria-label="搜索表情"]');
    input.dispatchEvent(new dom.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); await flushPromises();
    assert.equal(document.activeElement, query('.picker-tile'));
    document.activeElement.dispatchEvent(new dom.KeyboardEvent('keydown', { key: 'End', bubbles: true })); await flushPromises();
    assert.equal(document.activeElement, [...document.querySelectorAll('.picker-tile')].at(-1));
    const summary = query('.picker-advanced summary'); summary.focus();
    summary.dispatchEvent(new dom.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    assert.equal(document.activeElement, query('.picker-heading button'));
    document.activeElement.dispatchEvent(new dom.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })); assert.equal(document.activeElement, summary);
    f.host.state.serverId = 'two'; await flushPromises(); assert.equal(query('.picker-panel'), null);
    await f.wrapper.get('.picker-trigger').trigger('click'); await flushPromises(); assert.ok(query('.picker-panel'));
  } finally { f.wrapper.unmount(); }
  assert.equal(query('.picker-panel'), null);
});

test('IME Enter, arrows and Escape do not select or close until composition finishes', async () => {
  const f = fixture();
  try {
    await flushPromises(); await f.wrapper.get('.picker-trigger').trigger('click'); await flushPromises();
    await inputDOM('[aria-label="搜索表情"]', '礼物');
    const input = query('[aria-label="搜索表情"]');
    const send = (key, flags = {}) => {
      const event = new dom.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...flags });
      input.dispatchEvent(event); return event;
    };
    for (const flags of [{ isComposing: true }, { keyCode: 229 }]) {
      for (const key of ['Enter', 'Escape', 'ArrowDown']) assert.equal(send(key, flags).defaultPrevented, false);
      await flushPromises(); assert.ok(query('.picker-panel')); assert.equal(document.activeElement, input);
    }
    input.dispatchEvent(new dom.CompositionEvent('compositionstart', { bubbles: true }));
    for (const key of ['Enter', 'Escape', 'ArrowDown']) assert.equal(send(key).defaultPrevented, false);
    await flushPromises(); assert.ok(query('.picker-panel')); assert.equal(document.activeElement, input);
    assert.match(f.wrapper.get('.picker-trigger').text(), /^0/);
    input.dispatchEvent(new dom.CompositionEvent('compositionend', { bubbles: true, data: '礼物' }));
    await flushPromises(); assert.equal(send('Enter').defaultPrevented, true); await flushPromises();
    assert.equal(query('.picker-panel'), null); assert.match(f.wrapper.get('.picker-trigger').text(), /126/);
    assert.equal(f.calls.filter(call => call.options.method === 'POST').length, 0);
  } finally { f.wrapper.unmount(); }
});

test('a single tile is tabbable; focus alone preserves selection; arrows and filtering update the tab stop', async () => {
  const f = fixture();
  const stops = () => [...document.querySelectorAll('.picker-tile')].filter(el => el.tabIndex === 0);
  try {
    await flushPromises(); await f.wrapper.get('.picker-trigger').trigger('click'); await flushPromises();
    assert.deepEqual(stops().map(el => el.dataset.emoteId), ['0']);
    await clickDOM('[data-emote-id="60"]');
    assert.deepEqual(stops().map(el => el.dataset.emoteId), ['60']);
    query('[data-emote-id="133"]').focus(); await flushPromises();
    assert.match(query('.picker-description').textContent, /#60/);
    query('[data-emote-id="60"]').focus();
    query('[data-emote-id="60"]').dispatchEvent(new dom.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); await flushPromises();
    assert.equal(document.activeElement.dataset.emoteId, '133');
    assert.deepEqual(stops().map(el => el.dataset.emoteId), ['133']);
    assert.match(query('.picker-description').textContent, /#133/);
    await clickDOM('[data-emote-id="60"]');
    await inputDOM('[aria-label="搜索表情"]', '礼物');
    assert.deepEqual(stops().map(el => el.dataset.emoteId), ['126']);
    query('[data-emote-id="126"]').focus(); await flushPromises();
    assert.match(query('.picker-description').textContent, /#60/);
    await clickDOM('.picker-tools button'); assert.deepEqual(stops().map(el => el.dataset.emoteId), ['60']);
    query('.picker-apply').focus(); await clickDOM('.picker-apply');
    assert.match(f.wrapper.get('.picker-trigger').text(), /60/);
  } finally { f.wrapper.unmount(); }
});

test('rule create, duplicate emote, reordering, delete confirmation and empty save', async () => {
  const f = fixture();
  try {
    await flushPromises(); await button(f.wrapper, '＋ 新增规则').trigger('click');
    assert.equal(f.wrapper.findAll('.rule-entry').length, 3);
    await f.wrapper.get('input[aria-label="规则备注"]').setValue('第二条爱心'); await button(f.wrapper, '上移规则').trigger('click');
    assert.match(f.wrapper.findAll('.rule-entry')[1].text(), /第二条爱心/);
    for (let i = 0; i < 3; i++) {
      await button(f.wrapper, '删除规则').trigger('click');
      const confirmButton = [...document.querySelectorAll('[role=dialog] button')].find(b => b.textContent === '确认删除'); confirmButton.click(); await flushPromises();
    }
    assert.match(f.wrapper.text(), /还没有表情规则/);
    await button(f.wrapper, '保存配置').trigger('click'); await flushPromises(); assert.deepEqual(f.calls.at(-1).options.json.config.emotes, []);
  } finally { f.wrapper.unmount(); }
});
test('conflicts and network failures retain draft; refresh asks before discarding; invalid cooldown blocks writes', async () => {
  let fail = true;
  const f = fixture((_, options) => options.method === 'POST' && fail ? Promise.reject(Object.assign(new Error('配置已变化'), { status: 409 })) : undefined);
  try {
    await flushPromises(); await f.wrapper.get('input[aria-label="规则备注"]').setValue('保留草稿');
    await button(f.wrapper, '保存配置').trigger('click'); await flushPromises();
    assert.match(f.wrapper.text(), /配置已变化/); assert.equal(f.wrapper.get('input[aria-label="规则备注"]').element.value, '保留草稿');
    globalThis.confirm = () => false; const count = f.calls.length; await button(f.wrapper, '重新读取').trigger('click'); await flushPromises(); assert.equal(f.calls.length, count);
    assert.equal([...f.host.leaveGuards][0](), false); globalThis.confirm = () => true;
    await f.wrapper.get('input[aria-label="玩家触发间隔"]').setValue(-1); assert.equal(button(f.wrapper, '保存配置').element.disabled, true);
    await f.wrapper.get('input[aria-label="玩家触发间隔"]').setValue(1500); fail = false;
    await button(f.wrapper, '保存配置').trigger('click'); await flushPromises(); assert.match(f.wrapper.text(), /配置已保存/);
  } finally { globalThis.confirm = () => true; f.wrapper.unmount(); }
});
test('late reads and saves cannot overwrite newly selected server; unload cancels writes and cleans guard', async () => {
  let replyRead, replySave;
  const f = fixture((_, options, id) => {
    if (id === 'one' && options.method !== 'POST' && !replyRead) return new Promise(resolve => replyRead = resolve);
    if (options.method === 'POST') return new Promise(resolve => replySave = resolve);
  });
  await flushPromises(); f.host.state.serverId = 'two'; await flushPromises();
  const old = data(); old.config.cooldownMs = 9000; replyRead(old); await flushPromises();
  assert.equal(f.wrapper.get('input[aria-label="玩家触发间隔"]').element.value, '700');
  await f.wrapper.get('input[aria-label="规则备注"]').setValue('服务器二'); await button(f.wrapper, '保存配置').trigger('click');
  const pending = f.calls.at(-1); f.host.state.serverId = 'three'; await flushPromises(); assert.equal(pending.options.signal.aborted, true);
  replySave({ ...data(), config: { ...data().config, cooldownMs: 5000 } }); await flushPromises();
  assert.equal(f.wrapper.get('input[aria-label="玩家触发间隔"]').element.value, '700');
  await f.wrapper.get('input[aria-label="规则备注"]').setValue('卸载时'); await button(f.wrapper, '保存配置').trigger('click');
  const last = f.calls.at(-1); f.wrapper.unmount(); assert.equal(last.options.signal.aborted, true); assert.equal(f.host.leaveGuards.size, 0);
  replySave(data()); await flushPromises();
});
test('no server or failed read never offers a writable default config', async () => {
  const f = fixture(undefined, '');
  try { await flushPromises(); assert.equal(f.calls.length, 0); assert.equal(f.wrapper.find('button.primary').exists(), false); } finally { f.wrapper.unmount(); }
  const g = fixture(() => Promise.reject(new Error('游戏服未启用')));
  try { await flushPromises(); assert.match(g.wrapper.text(), /游戏服未启用/); assert.equal(g.wrapper.find('button.primary').exists(), false); } finally { g.wrapper.unmount(); }
});
