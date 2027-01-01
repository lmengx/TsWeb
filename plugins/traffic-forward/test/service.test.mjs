import test from 'node:test';
import assert from 'node:assert/strict';
import { validateConfig } from '../config.js';
import { ForwardService } from '../service.js';
import access from '../access.js';
const config = { enabled: true, httpEnabled: true, httpPort: 0, sshEnabled: false, terminalEnabled: false, sshPort: 22, detectTimeoutMs: 1500, handshakeTimeoutMs: 8000, maxSshSessions: 4, idleTimeoutSeconds: 900 };
const snapshot = () => ({ config: { ...config }, revision: 'a'.repeat(64), listenerActive: true, sessions: [] });
function fixture(handler) {
  const calls = [], server = { id: 'one' };
  const call = async (...args) => { calls.push(args); return handler?.(...args) ?? { ok: true, status: 200, data: snapshot() }; };
  return { service: new ForwardService({ servers: { getRaw: id => id === 'one' ? server : null }, tshock: { fetchFor: call, postFor: call } }), calls, server };
}
test('configuration validation enforces types, ranges and closed schema', () => {
  assert.deepEqual(validateConfig(config), config);
  for (const patch of [{ terminalEnabled: 'true' }, { sshPort: 0 }, { httpPort: -1 }, { detectTimeoutMs: 0 }, { maxSshSessions: 65 }, { idleTimeoutSeconds: 29 }, { targetHost: 'remote.example' }]) assert.throws(() => validateConfig({ ...config, ...patch }));
  assert.throws(() => validateConfig({ enabled: true }));
});
test('management routes share one server-scoped high privilege module and feature', () => {
  assert.deepEqual(access.modules[0].roles, ['superadmin']); assert.equal(access.modules[0].scope, 'server');
  assert.equal(access.actions.length, 5); assert.equal(access.modules.length, 1);
  for (const action of access.actions) { assert.equal(action.module, access.modules[0].id); assert.ok(access.features[0].requires.includes(action.id)); }
});
test('status resolves the selected server and requires a real compatible DLL response', async () => {
  const f = fixture(); await f.service.call('one', 'status'); assert.equal(f.calls[0][0], f.server); assert.equal(f.calls[0][1], '/data/traffic-forward/status');
  await assert.rejects(f.service.call('other', 'status'), /服务器不存在/); await assert.rejects(f.service.call('', 'status'), /先选择/);
  const missing = fixture(() => ({ ok: false, status: 404, data: { status: '404' } })); await assert.rejects(missing.service.call('one', 'status'), /DLL/);
  const malformed = fixture(() => ({ ok: true, status: 200, data: { config } })); await assert.rejects(malformed.service.call('one', 'status'), /结构不兼容/);
});
test('configuration and credential writes carry revision in POST form parameters, not URLs', async () => {
  const f = fixture(); await f.service.call('one', 'config', { config, expectedRevision: 'a'.repeat(64) });
  assert.equal(f.calls[0][1], '/data/traffic-forward/config'); assert.equal(f.calls[0][2].config, JSON.stringify(config));
  await f.service.call('one', 'credential', { expectedRevision: 'b'.repeat(64) }); assert.deepEqual(f.calls[1][2], { expectedRevision: 'b'.repeat(64) });
  await assert.rejects(f.service.call('one', 'credential', {}), /先读取/);
});
test('revision conflict and REST permission denial are reported explicitly', async () => {
  const f = fixture(() => ({ ok: true, status: 200, data: { status: '409', error: '配置冲突' } }));
  await assert.rejects(f.service.call('one', 'config', { config, expectedRevision: 'a'.repeat(64) }), error => error.status === 409);
  const denied = fixture(() => ({ ok: false, status: 403, data: {} })); await assert.rejects(denied.service.call('one', 'status'), /tshock.rest.manage/);
});
test('disposed and aborted requests do not publish late results', async () => {
  const f = fixture(); f.service.disposed = true; await assert.rejects(f.service.call('one', 'status'), /已停用/); assert.equal(f.calls.length, 0);
  const controller = new AbortController(); controller.abort(); const next = fixture(); await assert.rejects(next.service.call('one', 'status', {}, controller.signal), { name: 'AbortError' }); assert.equal(next.calls.length, 0);
});
