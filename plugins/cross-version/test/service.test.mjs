import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { AccessControl } from '../../accounts/access-control.js';
import contract from '../access.js';
import { CrossVersionService } from '../service.js';
import { DEFAULT_CONFIG, decide, supportedClients, validateConfig } from '../policy.js';
const runtime = { serverVersion: '1.4.5.8', serverProtocol: 326 };
const packages = [{ id: '326-319', serverVersion: '1.4.5.8', serverProtocol: 326, clientProtocol: 319, installed: true, enabled: true }];
test('rules: default strict, minimum only in open mode, higher than native, exact base version', () => {
  assert.deepEqual(DEFAULT_CONFIG, { allowAnyVersion: false, minimumProtocol: 319 });
  for (const [protocol, config, expected] of [
    [326, DEFAULT_CONFIG, 'native'], [319, DEFAULT_CONFIG, 'adapted'], [329, DEFAULT_CONFIG, 'unsupported'],
    [319, { allowAnyVersion: false, minimumProtocol: 999 }, 'adapted'],
    [319, { allowAnyVersion: true, minimumProtocol: 320 }, 'below-minimum'],
    [326, { allowAnyVersion: true, minimumProtocol: 327 }, 'below-minimum'],
    [330, { allowAnyVersion: true, minimumProtocol: 319 }, 'unadapted'],
  ]) assert.equal(decide(protocol, config, runtime, packages), expected);
  assert.equal(decide(319, DEFAULT_CONFIG, { ...runtime, serverVersion: '1.4.5.7' }, packages), 'unsupported');
  assert.equal(decide(319, DEFAULT_CONFIG, { serverVersion: '1.4.6.1', serverProtocol: 329 }, packages), 'unsupported');
  assert.equal(decide(319, DEFAULT_CONFIG, runtime, packages.map(p => ({ ...p, enabled: false }))), 'unsupported');
  assert.equal(decide(319, { allowAnyVersion: true, minimumProtocol: 319 }, runtime, packages.map(p => ({ ...p, enabled: false }))), 'unadapted');
});
test('enable, disable and delete use revisioned server-scoped operations and validate all identifiers', async () => {
  const calls = [], service = new CrossVersionService({ servers: { getRaw: id => ({ id }) }, tshock: {
    fetchFor: async (...args) => { calls.push(args); return { ok: true, data: { status: '200' } }; },
  } });
  for (const action of ['enable', 'disable', 'delete']) {
    await service.managePackage('selected-server', '326-319', action, { expectedRevision: 7 });
    const [server, path, params] = calls.at(-1);
    assert.equal(server.id, 'selected-server'); assert.equal(path, `/data/cross-version/packages/${action}`);
    assert.deepEqual(params, { expectedRevision: 7, packageId: '326-319' });
  }
  for (const [id, action, body] of [['../bad', 'enable', { expectedRevision: 0 }], ['326-319', 'run', { expectedRevision: 0 }], ['326-319', 'delete', {}]])
    assert.throws(() => service.managePackage('a', id, action, body), { status: 400 });
  assert.equal(calls.length, 3);
});
test('supported clients reflect effective packages and the saved admission floor', () => {
  const rows = [
    { clientProtocol: 329, clientVersion: '1.4.6.1', effective: true },
    { clientProtocol: 319, clientVersion: '1.4.5.6', enabled: true, effective: false },
  ];
  const snapshot = { config: DEFAULT_CONFIG, runtime, packages: rows };
  const summary = supportedClients(snapshot);
  assert.deepEqual(summary.map(({ protocol, kind }) => [protocol, kind]), [[326, 'native'], [329, 'adapted']]);
  assert.deepEqual(summary[1].versions, [{ version: '1.4.6.1' }, { version: '1.4.6.2', pending: true }]);
  const openConfig = { allowAnyVersion: true, minimumProtocol: 327 };
  assert.deepEqual(supportedClients({ ...snapshot, config: openConfig }).map(row => row.protocol), [329]);
  assert.deepEqual(supportedClients({ ...snapshot, config: { ...openConfig, minimumProtocol: 330 } }), []);
  assert.deepEqual(supportedClients({ ...snapshot, runtime: { serverProtocol: 330, serverVersion: '1.4.6.3' }, packages: [] }), [
    { protocol: 330, kind: 'native', versions: [{ version: '1.4.6.3' }] },
  ]);
});
test('reject invalid configs without coercion', () => {
  for (const value of [null, [], {}, { ...DEFAULT_CONFIG, extra: 1 }, { ...DEFAULT_CONFIG, allowAnyVersion: 'true' },
    ...[0, 2147483648, 1.5, '319', null, NaN].map(minimumProtocol => ({ ...DEFAULT_CONFIG, minimumProtocol }))])
    assert.throws(() => validateConfig(value), { status: 400 });
});
test('manual package download forwards only known integrity checked assets to chosen server', async () => {
  let called;
  const service = new CrossVersionService({ servers: { getRaw: id => id === 'a' ? { id } : null }, tshock: {
    fetchFor: async (...args) => { called = args; return { ok: true, data: { status: '200' } }; },
  } });
  for (const id of ['326-319', '326-329', '319-326', '319-329']) {
    await service.download('a', id, { expectedRevision: 0 });
    assert.equal(called[0].id, 'a'); assert.equal(called[1], '/data/cross-version/packages/install');
    const params = called[2], bytes = Buffer.from(params.payload, 'base64');
    assert.equal(params.sha256, createHash('sha256').update(bytes).digest('hex'));
    assert.equal(JSON.parse(bytes).id, id);
  }
  await assert.rejects(service.download('a', '../bad', { expectedRevision: 0 }), { status: 400 });
  await assert.rejects(service.download('a', '326-319', {}), { status: 400 });
  await assert.rejects(service.call('', 'status'), { status: 400 });
  await assert.rejects(service.call('b', 'status'), { status: 404 });
});
test('errors, auth failure, cancellation, stale revisions and disposal are visible', async () => {
  const ctx = { servers: { getRaw: id => ({ id }) }, tshock: {} }, service = new CrossVersionService(ctx);
  for (const [response, status] of [[{ ok: false, status: 404 }, 501], [{ ok: true, data: { status: '403' } }, 502],
    [{ ok: true, data: { status: '409', error: '版本冲突' } }, 409], [{ ok: false, status: 500 }, 502]]) {
    ctx.tshock.fetchFor = async () => response; await assert.rejects(service.call('a', 'status'), { status });
  }
  const c = new AbortController(); c.abort(); await assert.rejects(service.call('a', 'status', {}, c.signal), { name: 'AbortError' });
  ctx.tshock.fetchFor = async () => { throw new Error('offline'); }; await assert.rejects(service.call('a', 'status'), /offline/);
  service.disposed = true; await assert.rejects(service.call('a', 'status'), { status: 503 });
});
test('one server-scoped module owns the full configuration workflow', () => {
  const access = new AccessControl({ canAccessServer: () => true });
  access.policyApp({}, contract);
  assert.equal(contract.modules.length, 1);
  assert.ok(contract.actions.every(a => a.scope === 'server' && a.module === 'cross-version.manage'));
});
