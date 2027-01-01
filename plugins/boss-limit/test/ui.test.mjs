import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { JSDOM } from 'jsdom';
const dom = new JSDOM('<html><body></body></html>', { url: 'http://localhost/' }).window;
for (const key of ['window','document','Document','ShadowRoot','Element','HTMLElement','SVGElement','Node','Event','localStorage','location','history'])
  Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom : dom[key] });
globalThis.confirm = () => true;
let mount, flushPromises, reactive, component;
before(async () => {
  const { build } = await import('vite'), { default: vue } = await import('@vitejs/plugin-vue');
  await build({ configFile: false, plugins: [vue()], resolve: { alias: { '@tsweb/client': path.resolve('client/sdk.js') } },
    build: { outDir: 'tmp/boss-limit-ui-test', emptyOutDir: true,
      lib: { entry: path.resolve('plugins/boss-limit/ui/BossLimit.vue'), formats: ['es'], fileName: () => 'view.mjs' },
      rollupOptions: { external: ['vue','vue-router'] } } });
  ({ mount, flushPromises } = await import('@vue/test-utils')); ({ reactive } = await import('vue'));
  component = (await import('../../../tmp/boss-limit-ui-test/view.mjs')).default;
});
function snapshot() {
  const names = ['血肉墙','双子魔眼','世纪之花',...Array.from({ length: 15 }, (_, i) => `Boss ${i}`)];
  return { config: { bossLimitMode: 'disabled', bossLimitMinPlayers: 7, ghostRespawnSeconds: 60,
    quitLimitEnabled: false, lateCompEnabled: false, timeLockEnabled: false,
    blockLockedBossSpawn: true, serverStartTime: '2026-10-17T12:00:00',
    summonRules: [...names, '南瓜王'].map(name => ({ name, policy: 'auto' })), timeSchedule: [] },
    bossNames: names, runtime: { sscEnabled: true, worldId: '100' }, scheduleStatus: [] };
}
function fixture(override) {
  const calls = [], state = reactive({ serverId: 'a', disposing: [] });
  const host = { state, leaveGuards: new Set(), async api(url, options = {}) {
    calls.push({ url, options });
    if (override) { const value = override(url, options); if (value !== undefined) return value; }
    if (url.endsWith('/status')) return { battle: { trackedBosses: 1, trackedPlayers: 1, ghosts: [{ player: 'tester', bossName: '血肉墙', remainSeconds: 58 }], activeBosses: [] } };
    if (url.endsWith('/release')) return { status: '200' };
    return snapshot();
  } };
  const wrapper = mount(component, { global: { provide: { [Symbol.for('tsweb.vue.host')]: host } } });
  return { wrapper, host, calls };
}
const button = (wrapper, text) => wrapper.findAll('button').find(b => b.attributes('aria-label') === text || b.text() === text);

test('compact modes expose only relevant inputs, search/group filters and all rules without pagination', async () => {
  const f = fixture();
  try {
    await flushPromises();
    assert.equal(f.wrapper.findAll('.rule-row').length, 19);
    assert.equal(f.wrapper.find('input[aria-label="最低在线人数"]').exists(), false);
    await button(f.wrapper, '按在线人数').trigger('click');
    assert.equal(f.wrapper.get('input[aria-label="最低在线人数"]').element.value, '7');
    await button(f.wrapper, '需击败过').trigger('click');
    assert.equal(f.wrapper.find('input[aria-label="最低在线人数"]').exists(), false);
    assert.equal(f.wrapper.find('#boss-panel-time').exists(), false);
    assert.equal(f.wrapper.find('.ui-pager').exists(), false);
    assert.equal(button(f.wrapper, '下一页'), undefined);
    await f.wrapper.get('input[type=search]').setValue('血肉墙'); assert.equal(f.wrapper.findAll('.rule-row').length, 1);
    await f.wrapper.get('.rule-policy button.allow').trigger('click');
    assert.equal(f.wrapper.get('.rule-policy button.allow').attributes('aria-pressed'), 'true');
    assert.equal(f.wrapper.get('.rule-policy button.auto').attributes('aria-pressed'), 'false');
    assert.equal(f.calls.some(c => c.options.method === 'POST'), false);
    await f.wrapper.get('input[type=search]').setValue('');
    await f.wrapper.get('select[aria-label="Boss 分类"]').setValue('event');
    assert.equal(f.wrapper.findAll('.rule-row').length, 1); assert.match(f.wrapper.get('.rule-row').text(), /南瓜王/);
  } finally { f.wrapper.unmount(); }
});

test('default 60 seconds, SSC prerequisite, release uses the returned player identity', async () => {
  const f = fixture();
  try {
    await flushPromises(); await button(f.wrapper, '防逃课').trigger('click'); await flushPromises();
    assert.equal(f.wrapper.get('input[aria-label="幽灵复活倒计时"]').element.value, '60');
    assert.match(f.wrapper.get('.ghost-row').text(), /tester/);
    await button(f.wrapper, '解除幽灵').trigger('click'); await flushPromises();
    assert.equal(f.calls.find(c => c.url.endsWith('/release')).options.json.player, 'tester');
  } finally { f.wrapper.unmount(); }
  const g = fixture((url) => { if (url.endsWith('/config')) { const v = snapshot(); v.runtime.sscEnabled = false; return v; } });
  try {
    await flushPromises(); await button(g.wrapper, '防逃课').trigger('click'); await flushPromises();
    assert.equal(g.wrapper.get('input[aria-label="死亡幽灵模式"]').element.disabled, true);
    assert.match(g.wrapper.text(), /需要先在游戏服启用 SSC/);
  } finally { g.wrapper.unmount(); }
});

test('unsaved draft survives save failure, stale replies after server change cannot overwrite new settings', async () => {
  let reply, reject = true;
  const f = fixture((url, options) => {
    if (options.method === 'POST') {
      if (reject) return Promise.reject(new Error('写盘失败'));
      return new Promise(resolve => reply = resolve);
    }
  });
  try {
    await flushPromises(); await button(f.wrapper, '按在线人数').trigger('click');
    await button(f.wrapper, '保存设置').trigger('click'); await flushPromises();
    assert.match(f.wrapper.text(), /写盘失败/);
    assert.equal(f.wrapper.find('input[aria-label="最低在线人数"]').exists(), true);
    assert.equal([...f.host.leaveGuards][0](), true);
    reject = false; await button(f.wrapper, '保存设置').trigger('click'); await flushPromises();
    assert.equal(f.wrapper.get('fieldset').element.disabled, true);
    f.host.state.serverId = 'b'; await flushPromises();
    const late = snapshot(); late.config.ghostRespawnSeconds = 300; reply(late); await flushPromises();
    await button(f.wrapper, '防逃课').trigger('click'); await flushPromises();
    assert.equal(f.wrapper.get('input[aria-label="幽灵复活倒计时"]').element.value, '60');
    assert.equal(f.wrapper.text().includes('已保存并生效'), false);
  } finally { f.wrapper.unmount(); }
});

test('batch applies only filtered rules and schedule changes require explicit save', async () => {
  const f = fixture();
  try {
    await flushPromises(); await f.wrapper.get('input[type=search]').setValue('血肉墙');
    await button(f.wrapper, '禁止').trigger('click');
    await button(f.wrapper, '保存设置').trigger('click'); await flushPromises();
    const sent = f.calls.find(c => c.options.method === 'POST').options.json.config;
    assert.equal(sent.summonRules.filter(r => r.policy === 'deny').length, 1);
    await button(f.wrapper, '时间解锁').trigger('click');
    await button(f.wrapper, '添加计划').trigger('click'); assert.equal(f.wrapper.findAll('.schedule-row').length, 1);
    await button(f.wrapper, '添加计划').trigger('click'); assert.match(f.wrapper.text(), /已有解锁计划/);
    assert.equal(f.wrapper.findAll('.schedule-row').length, 1);
  } finally { f.wrapper.unmount(); }
});
