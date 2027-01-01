import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { JSDOM } from 'jsdom';
const dom = new JSDOM('<html><body><div id="tsweb-overlays"></div></body></html>', { url: 'http://localhost/' }).window;
for (const key of ['window', 'document', 'Document', 'ShadowRoot', 'Element', 'HTMLElement', 'SVGElement', 'Node', 'Event', 'DOMException', 'history', 'location'])
  Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom : dom[key] });
let mount, flushPromises, reactive, Component, createRouter, createMemoryHistory;
before(async () => {
  const { build } = await import('vite'), { default: vue } = await import('@vitejs/plugin-vue');
  await build({ configFile: false, logLevel: 'error', plugins: [vue()],
    resolve: { alias: { '@tsweb/client': path.resolve('client/sdk.js') } },
    build: { outDir: 'tmp/risk-control-ui-test', emptyOutDir: true,
      lib: { entry: path.resolve('plugins/risk-control/ui/RiskControl.vue'), formats: ['es'], fileName: () => 'view.mjs' },
      rollupOptions: { external: ['vue', 'vue-router'] } } });
  ({ mount, flushPromises } = await import('@vue/test-utils'));
  ({ reactive } = await import('vue'));
  ({ createRouter, createMemoryHistory } = await import('vue-router'));
  Component = (await import('../../../tmp/risk-control-ui-test/view.mjs')).default;
});
const copy = x => JSON.parse(JSON.stringify(x));
const defaults = () => ({ revision: 'r1', blockEnter: { enabled: false, targets: [] }, blockChat: { enabled: false, targets: [] },
  qqBindExempt: true, exemptGroups: ['owner', 'superadmin'], proxy: { enabled: true, includeUnknown: true, cacheTtlHours: 24, allowIsps: ['中国电信'], proxyKeywords: ['hosting'] } });
const players = [
  { id: 1, name: 'Alice', ip: '192.0.2.1', targets: ['all', 'proxy', 'register-under-1h'], protectedPlayer: false, proxyStatus: 'proxy' },
  { id: 2, name: 'Admin', ip: '192.0.2.2', targets: ['all', 'proxy'], protectedPlayer: true, proxyStatus: 'proxy' },
  { id: 3, name: 'Guest', ip: '192.0.2.3', targets: ['all', 'not-logged-in'], protectedPlayer: false, proxyStatus: 'normal' },
];
async function fixture(custom) {
  let config = defaults(), revision = 1;
  const calls = [], state = reactive({ serverId: 'one', disposing: [] });
  const host = { state, leaveGuards: new Set(), api: async (url, options = {}) => {
    calls.push({ url, options, server: state.serverId });
    const handler = async () => {
      if (url.endsWith('/config') && options.method === 'POST') { config = { ...config, ...copy(options.json.patch), revision: 'r' + ++revision }; return { config: copy(config) }; }
      if (url.endsWith('/config')) return { config: copy(config) };
      if (url.endsWith('/kick')) return { kicked: 1, skipped: 1, failed: 0 };
      return { players: copy(players), revision: config.revision, qqAvailable: true, apiHealth: 'ok' };
    };
    return custom ? custom(url, options, handler) : handler();
  } };
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { template: '<div/>' } }] });
  await router.push('/'); await router.isReady();
  const w = mount(Component, { attachTo: document.body, global: { plugins: [router], provide: { [Symbol.for('tsweb.vue.host')]: host } } });
  await flushPromises();
  return { w, calls, state, host };
}
const button = (w, label) => w.findAll('button').find(b => b.text() === label);
const select = (w, key) => w.find(`input[value="${key}"]`).setValue(true);
test('preserves four legacy sections, five cohort rows, list expansion and two switches', async () => {
  const { w } = await fixture();
  try {
    assert.deepEqual(w.findAll('h2').map(x => x.text()), ['选择玩家群体', '执行操作', '代理检测状态', '高级设置']);
    assert.equal(w.findAll('.target-row').length, 5);
    assert.equal(w.findAll('.action-row').length, 3);
    assert.equal(w.findAll('.switch').length, 2);
    await w.findAll('.target-meta button')[1].trigger('click');
    assert.match(w.find('.target-list').text(), /Alice/);
    assert.match(w.find('.target-list').text(), /Admin.*保护/);
  } finally { w.unmount(); }
});
test('cohorts union without duplicate players; protections shown before kicking', async () => {
  const { w, calls } = await fixture();
  try {
    await select(w, 'proxy'); await select(w, 'register-under-1h');
    assert.match(w.find('footer').text(), /命中 2 人.*保护 1 人.*可踢出 1 人/);
    await button(w, '执行踢出').trigger('click');
    assert.equal(calls.filter(c => c.url.endsWith('/kick')).length, 0);
    assert.match(document.querySelector('[role="dialog"]').textContent, /Alice/);
    document.dispatchEvent(new dom.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await flushPromises();
    assert.equal(document.querySelector('[role="dialog"]'), null);
    await button(w, '执行踢出').trigger('click');
    document.querySelector('.kick-dialog .danger').click(); await flushPromises();
    assert.equal(calls.filter(c => c.url.endsWith('/kick')).length, 1);
    assert.match(w.text(), /已踢出 1 人，保护 1 人，失败 0 人/);
  } finally { w.unmount(); }
});
test('switch saves frozen targets; later selection requires explicit update; stop needs no selection', async () => {
  const { w, calls } = await fixture();
  try {
    await select(w, 'proxy'); await w.find('input[aria-label="禁止进入"]').setValue(true); await flushPromises();
    assert.match(w.findAll('.action-row')[1].text(), /拦截中：海外\/代理玩家/);
    await w.find('input[value="proxy"]').setValue(false); await select(w, 'register-under-1h');
    assert.equal(calls.filter(c => c.options.method === 'POST').length, 1);
    assert.match(w.findAll('.action-row')[1].text(), /拦截中：海外\/代理玩家.*当前选区已变化/);
    await button(w, '更新为当前选区').trigger('click'); await flushPromises();
    assert.match(w.findAll('.action-row')[1].text(), /拦截中：注册不足1小时/);
    await w.find('input[value="register-under-1h"]').setValue(false);
    await w.find('input[aria-label="禁止进入"]').setValue(false); await flushPromises();
    assert.match(w.findAll('.action-row')[1].text(), /未开启/);
  } finally { w.unmount(); }
});
test('failed save never presents enabled state or success', async () => {
  const { w } = await fixture((url, options, next) => {
    if (options.method === 'POST') throw new Error('disk full'); return next();
  });
  try {
    await select(w, 'proxy'); await w.find('input[aria-label="禁止进入"]').setValue(true); await flushPromises();
    assert.equal(w.find('input[aria-label="禁止进入"]').element.checked, false);
    assert.match(w.find('.notice.error').text(), /disk full/);
    assert.ok(!w.find('.notice.success').exists());
  } finally { w.unmount(); }
});
test('guest entry disabled, guest chat allowed and all-entry warning explicit', async () => {
  const { w } = await fixture();
  try {
    await select(w, 'not-logged-in');
    assert.ok(w.find('input[aria-label="禁止进入"]').element.disabled);
    assert.equal(w.find('input[aria-label="禁言"]').element.disabled, false);
    await select(w, 'all');
    assert.equal(w.find('input[aria-label="禁止进入"]').element.disabled, false);
    assert.match(w.text(), /全员禁入在连接阶段拦截/);
  } finally { w.unmount(); }
});
test('server change discards late writes and resets selection and confirmations', async () => {
  let resolve;
  const { w, state } = await fixture((url, options, next) => {
    if (options.method === 'POST') return new Promise(r => { resolve = () => r({ config: { ...defaults(), blockEnter: { enabled: true, targets: ['proxy'] } } }); });
    return next();
  });
  try {
    await select(w, 'proxy'); await w.find('input[aria-label="禁止进入"]').setValue(true); await flushPromises();
    state.serverId = 'two'; await flushPromises(); resolve(); await flushPromises();
    assert.equal(w.find('input[aria-label="禁止进入"]').element.checked, false);
    assert.equal(w.find('input[value="proxy"]').element.checked, false);
    assert.ok(!w.find('.notice.success').exists());
  } finally { w.unmount(); }
});
test('polling continues after completed detection and never restarts after unmount', async () => {
  const timers = new Map(); let id = 0;
  const originalSet = globalThis.setTimeout, originalClear = globalThis.clearTimeout;
  globalThis.setTimeout = (fn, ms) => { if (ms === 5000 || ms === 2000) { timers.set(++id, fn); return id; } return originalSet(fn, ms); };
  globalThis.clearTimeout = timer => { if (timers.has(timer)) timers.delete(timer); else originalClear(timer); };
  let w;
  try {
    const result = await fixture(); w = result.w;
    assert.equal(timers.size, 1);
    const tick = timers.values().next().value; await tick(); await flushPromises();
    assert.ok(result.calls.filter(c => c.url.endsWith('/players')).length >= 2);
    assert.equal(timers.size, 1);
    w.unmount(); w = null; assert.equal(timers.size, 0);
  } finally { w?.unmount(); globalThis.setTimeout = originalSet; globalThis.clearTimeout = originalClear; }
});
test('advanced settings persist independently of frozen rules', async () => {
  const { w, calls } = await fixture();
  try {
    await w.find('input[type="number"]').setValue(12);
    await button(w, '保存高级设置').trigger('click'); await flushPromises();
    const patch = calls.find(c => c.options.method === 'POST').options.json.patch;
    assert.equal(patch.proxy.cacheTtlHours, 12);
    assert.equal('blockEnter' in patch, false);
    assert.equal('blockChat' in patch, false);
    assert.ok(!w.text().includes('尚未保存'));
  } finally { w.unmount(); }
});
test('an active rule can always be stopped when player-list reads fail', async () => {
  let failList = false;
  const { w } = await fixture((url, options, next) => {
    if (url.endsWith('/players') && failList) throw new Error('players unavailable');
    return next();
  });
  try {
    await select(w, 'proxy'); await w.find('input[aria-label="禁言"]').setValue(true); await flushPromises();
    failList = true; await button(w, '刷新名单').trigger('click'); await flushPromises();
    assert.match(w.text(), /名单刷新失败/);
    assert.equal(w.find('input[aria-label="禁言"]').element.disabled, false);
    await w.find('input[aria-label="禁言"]').setValue(false); await flushPromises();
    assert.equal(w.find('input[aria-label="禁言"]').element.checked, false);
  } finally { w.unmount(); }
});

test('remote advanced-setting changes block a dirty draft until explicitly reloaded', async () => {
  let remote = false;
  const { w, calls } = await fixture((url, options, next) => {
    if (remote && options.method !== 'POST') {
      if (url.endsWith('/config')) return { config: { ...defaults(), revision: 'remote-r2', proxy: { ...defaults().proxy, includeUnknown: false } } };
      if (url.endsWith('/players')) return { players: copy(players), revision: 'remote-r2', qqAvailable: true, apiHealth: 'ok' };
    }
    return next();
  });
  try {
    await w.find('.field input[type="text"]').setValue('owner,superadmin,moderator');
    remote = true; await button(w, '刷新名单').trigger('click'); await flushPromises();
    assert.match(w.text(), /当前草稿不能覆盖新设置/);
    assert.equal(button(w, '保存高级设置').element.disabled, true);
    await button(w, '保存高级设置').trigger('click'); await flushPromises();
    assert.equal(calls.filter(c => c.options.method === 'POST').length, 0);
    await button(w, '放弃草稿并载入最新设置').trigger('click'); await flushPromises();
    assert.equal(w.find('.field input[type="text"]').element.value, 'owner, superadmin');
    assert.equal(w.findAll('.setting-check input')[2].element.checked, false);
    await w.find('.field input[type="text"]').setValue('owner,superadmin,moderator');
    await button(w, '保存高级设置').trigger('click'); await flushPromises();
    const saved = calls.find(c => c.options.method === 'POST').options.json;
    assert.equal(saved.revision, 'remote-r2');
    assert.equal(saved.patch.proxy.includeUnknown, false);
  } finally { w.unmount(); }
});

test('unrelated rule saves safely advance a dirty draft revision without losing edits', async () => {
  const { w, calls } = await fixture();
  try {
    await w.find('input[type="number"]').setValue(12);
    await select(w, 'proxy'); await w.find('input[aria-label="禁言"]').setValue(true); await flushPromises();
    assert.ok(!w.text().includes('当前草稿不能覆盖新设置'));
    assert.equal(w.find('input[type="number"]').element.value, '12');
    await button(w, '保存高级设置').trigger('click'); await flushPromises();
    const saved = calls.filter(c => c.options.method === 'POST')[1].options.json;
    assert.equal(saved.revision, 'r2'); assert.equal(saved.patch.proxy.cacheTtlHours, 12);
    assert.match(w.findAll('.action-row')[2].text(), /拦截中/);
  } finally { w.unmount(); }
});

test('an unseen concurrent update uses the editing revision and preserves draft on rejection', async () => {
  let changed = false;
  const { w, calls } = await fixture((url, options, next) => {
    if (changed && options.method === 'POST') throw new Error('配置版本已变化，请重新读取');
    if (changed && url.endsWith('/config')) return { config: { ...defaults(), revision: 'remote-r2', qqBindExempt: false } };
    if (changed && url.endsWith('/players')) return { players: copy(players), revision: 'remote-r2' };
    return next();
  });
  try {
    await w.find('input[type="number"]').setValue(12); changed = true;
    await button(w, '保存高级设置').trigger('click'); await flushPromises();
    assert.equal(calls.find(c => c.options.method === 'POST').options.json.revision, 'r1');
    assert.equal(w.find('input[type="number"]').element.value, '12');
    assert.equal(button(w, '保存高级设置').element.disabled, true);
    assert.match(w.text(), /当前草稿不能覆盖新设置/);
    assert.equal(calls.filter(c => c.options.method === 'POST').length, 1);
  } finally { w.unmount(); }
});
