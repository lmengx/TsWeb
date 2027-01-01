import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const window = new JSDOM('<html><body></body></html>', { url: 'http://127.0.0.1/' }).window;
for (const key of ['window', 'document', 'Document', 'ShadowRoot', 'Element', 'HTMLElement', 'SVGElement', 'Node', 'Event', 'location']) Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? window : window[key] });
let mount, flushPromises, reactive, component;
before(async () => {
  const { build } = await import('vite'), { default: vue } = await import('@vitejs/plugin-vue');
  await build({ configFile: false, logLevel: 'error', plugins: [vue()], resolve: { alias: { '@tsweb/client': path.join(root, 'plugins/traffic-forward/test/preview/sdk.js') } }, build: { outDir: path.join(root, 'tmp/traffic-forward-ui-test'), emptyOutDir: true, lib: { entry: path.join(root, 'plugins/traffic-forward/ui/TrafficForward.vue'), formats: ['es'], fileName: () => 'view.mjs' }, rollupOptions: { external: ['vue'] } } });
  ({ mount, flushPromises } = await import('@vue/test-utils')); ({ reactive } = await import('vue'));
  component = (await import('../../../tmp/traffic-forward-ui-test/view.mjs')).default;
});
const data = () => ({ config: { enabled: true, httpEnabled: true, httpPort: 0, sshEnabled: false, terminalEnabled: false, sshPort: 22, detectTimeoutMs: 1500, handshakeTimeoutMs: 8000, maxSshSessions: 4, idleTimeoutSeconds: 900 }, revision: 'a'.repeat(64), credentialConfigured: false, listenerActive: true, restartRequired: false, gamePort: 7777, httpTarget: '127.0.0.1:7878', sshTarget: '127.0.0.1:22', platform: 'Windows', terminalFingerprint: 'b'.repeat(64), processIdentity: 'process-user', processDirectory: '/test', counters: { http: 12, ssh: 0, rejected: 0, bytesUp: 200, bytesDown: 300 }, sessions: [], events: [] });
function fixture(handler, id = 'one') {
  const calls = [], state = reactive({ serverId: id });
  const host = { state, async api(url, options = {}) { calls.push({ url, options }); return handler?.(url, options) ?? data(); } };
  return { host, calls, wrapper: mount(component, { attachTo: document.body, global: { provide: { [Symbol.for('tsweb.vue.host')]: host } } }) };
}
const button = (wrapper, text) => wrapper.findAll('button').find(b => b.text().includes(text));
test('overview shows real counters, routing state and both maintenance modes', async () => {
  const f = fixture(); try { await flushPromises(); assert.match(f.wrapper.text(), /路由运行中/); assert.match(f.wrapper.text(), /TShock 进程终端/); assert.match(f.wrapper.text(), /127.0.0.1:7878/); assert.equal(f.wrapper.findAll('.metrics article').length, 4); } finally { f.wrapper.unmount(); }
});
test('HTTP config edits persist as complete validated configuration', async () => {
  let posted; const f = fixture((url, options) => { if (url.endsWith('/config')) { posted = options.json; return { ...data(), config: options.json.config, revision: 'c'.repeat(64) }; } });
  try {
    await flushPromises(); await button(f.wrapper, '转发配置').trigger('click'); await f.wrapper.get('input[role="switch"]').setValue(false); await f.wrapper.get('form').trigger('submit'); await flushPromises();
    assert.equal(posted.config.enabled, false); assert.equal(posted.config.terminalEnabled, false); assert.equal(posted.expectedRevision, 'a'.repeat(64)); assert.match(f.wrapper.text(), /配置已保存并应用/);
  } finally { f.wrapper.unmount(); }
});
test('failed config save keeps the draft and visible error after background refresh', async () => {
  const f = fixture((url) => { if (url.endsWith('/config')) throw new Error('配置已被其他管理员修改'); });
  try { await flushPromises(); await f.wrapper.get('input[role="switch"]').setValue(false); await f.wrapper.get('form').trigger('submit'); await flushPromises(); assert.equal(f.wrapper.get('input[role="switch"]').element.checked, false); assert.match(f.wrapper.text(), /配置已被其他管理员修改/); } finally { f.wrapper.unmount(); }
});
test('credential is shown once and cleared on server change; late action is ignored', async () => {
  let resolve; const f = fixture((url) => url.endsWith('/credential') ? new Promise(done => { resolve = done; }) : undefined);
  try {
    await flushPromises(); await button(f.wrapper, '运维接入').trigger('click'); await button(f.wrapper, '生成接入凭据').trigger('click'); await button(f.wrapper, '确认生成').trigger('click'); await flushPromises();
    f.host.state.serverId = 'two'; await flushPromises(); resolve({ secret: 'DO-NOT-RETAIN-OLD-SECRET', snapshot: data() }); await flushPromises();
    assert.doesNotMatch(f.wrapper.text(), /DO-NOT-RETAIN/); assert.equal(f.wrapper.find('[aria-label="新 运维接入凭据"]').exists(), false);
  } finally { f.wrapper.unmount(); }
});
test('missing server and DLL errors show explicit unavailable state without invented counters', async () => {
  const none = fixture(undefined, ''); try { await flushPromises(); assert.equal(none.calls.length, 0); assert.match(none.wrapper.text(), /请先选择服务器/); assert.equal(none.wrapper.find('.metrics').exists(), false); } finally { none.wrapper.unmount(); }
  const failed = fixture(() => { throw new Error('DLL 未加载'); }); try { await flushPromises(); assert.match(failed.wrapper.text(), /DLL 未加载/); assert.equal(failed.wrapper.find('.metrics').exists(), false); } finally { failed.wrapper.unmount(); }
});
