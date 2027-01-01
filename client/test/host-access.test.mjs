import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { createHost } from '../host.js'

const dom = new JSDOM('', { url: 'http://localhost/' })
globalThis.localStorage = dom.window.localStorage
globalThis.document = dom.window.document
const response = (data, status = 200) => ({
  status,
  ok: status < 400,
  json: async () => data,
})
const context = (serverId, schema = 1) => ({
  schema,
  serverId,
  revision: '1:1',
  features: { page: true },
  actions: { read: true },
  endpoints: { read: { method: 'GET', path: '/api/item/:name' } },
})
function fixture(t) {
  localStorage.clear()
  const previous = globalThis.fetch
  t.after(() => {
    globalThis.fetch = previous
  })
  return createHost({})
}

test('server guard receives the requested destination without changing selection or access', t => {
  const host = fixture(t)
  host.state.serverId = 'alpha'
  host.state.access = context('alpha')
  const calls = []
  host.leaveGuards.add(action => { calls.push(action); return false })
  assert.equal(host.selectServer('alpha'), true)
  assert.equal(host.selectServer('beta'), false)
  assert.deepEqual(calls, [{ type: 'server', serverId: 'beta' }])
  assert.equal(host.state.serverId, 'alpha')
  assert.equal(host.canFeature('page'), true)
})

test('requests explicitly bound to a server keep their target when the global selection changes', async t => {
  const host = fixture(t), calls = []
  host.state.serverId = 'other'
  globalThis.fetch = async (_url, options) => { calls.push(options); return response({ success: true }) }
  await host.api('/api/file-manager/read', { headers: { 'x-server-id': 'target' } })
  await host.api('/api/file-manager/read')
  assert.equal(calls[0].headers.get('x-server-id'), 'target')
  assert.equal(calls[1].headers.get('x-server-id'), 'other')
})

test('server switches clear capabilities immediately and late contexts cannot restore them', async (t) => {
  const host = fixture(t),
    pending = []
  host.state.token = 'token'
  host.selectServer('a')
  globalThis.fetch = (_url, options) =>
    new Promise((resolve) => pending.push({ resolve, options }))
  const first = host.refreshAccess()
  assert.equal(host.state.accessPending, true)
  host.selectServer('b')
  assert.equal(host.canFeature('page'), false)
  const second = host.refreshAccess()
  pending[1].resolve(response(context('b')))
  assert.equal(await second, true)
  assert.equal(host.state.accessPending, false)
  pending[0].resolve(response(context('a')))
  assert.equal(await first, false)
  assert.equal(host.state.access.serverId, 'b')
  assert.equal(host.canFeature('page'), true)
  globalThis.fetch = async () => response(context('b', 2))
  await assert.rejects(host.refreshAccess(), /版本不兼容/)
  assert.equal(host.canFeature('page'), false)
  assert.equal(host.state.accessPending, false)
})

test('server synchronization ignores snapshots from before a mutation and skips polling throughout motion', async (t) => {
  const host = fixture(t);
  host.state.servers.push({ id: 'a', name: 'A' });
  const list = host.state.servers, first = list[0];
  let resolve;
  globalThis.fetch = () => new Promise(done => { resolve = done; });
  const pending = host.refreshServers();
  const release = host.deferServerSync();
  host.upsertServer({ id: 'new', name: 'New' });
  assert.equal(await host.refreshServers(), false);
  resolve(response({ servers: [{ id: 'a', name: 'Stale' }] }));
  await pending;
  assert.equal(first.name, 'A');
  assert.equal(list.length, 2);
  release();
  globalThis.fetch = async () => response({ servers: [{ id: 'a', name: 'A' }, { id: 'new', name: 'New' }] });
  await host.refreshServers();
  assert.equal(host.state.servers, list);
  assert.equal(list[0], first);
  host.removeServer('new');
  assert.equal(list.length, 1);
});

test('action calls use declared method and encoded parameters; denied actions never send a request', async (t) => {
  const host = fixture(t),
    calls = []
  host.state.access = context('a')
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options })
    return response({ ok: true })
  }
  await host.apiAction('read', {
    method: 'DELETE',
    params: { name: 'A / B' },
    query: { page: 2 },
  })
  assert.equal(calls[0].url, '/api/item/A%20%2F%20B?page=2')
  assert.equal(calls[0].options.method, 'GET')
  await assert.rejects(host.apiAction('read'), /缺少路径参数/)
  await assert.rejects(host.apiAction('write'), /无权/)
  assert.equal(calls.length, 1)
})

test('an expired old session response cannot log out a newer session', async (t) => {
  const host = fixture(t)
  host.state.token = 'old'
  host.state.user = { username: 'old' }
  let release
  globalThis.fetch = () =>
    new Promise((resolve) => {
      release = resolve
    })
  const request = host.api('/api/item')
  host.state.token = 'new'
  host.state.user = { username: 'new' }
  host.state.access = context('b')
  release(response({ error: 'expired' }, 401))
  await assert.rejects(request, /expired/)
  assert.equal(host.state.token, 'new')
  assert.equal(host.state.user.username, 'new')
  assert.equal(host.canFeature('page'), true)
})

test('refreshing an already empty server list preserves backend capabilities and an in-flight context', async (t) => {
  const host = fixture(t)
  host.state.access = context('')
  let releaseContext
  globalThis.fetch = async url => {
    if (url === '/api/ui/context') return new Promise(resolve => { releaseContext = resolve })
    return response({ servers: [] })
  }
  const pending = host.refreshAccess()
  await host.refreshServers()
  assert.equal(host.canFeature('page'), true)
  releaseContext(response(context('')))
  assert.equal(await pending, true)
  assert.equal(host.state.serverId, '')
  assert.equal(host.canFeature('page'), true)
})

test('deferred first-server refresh keeps selection and capabilities until arrival completes', async (t) => {
  const host = fixture(t)
  host.state.access = context('')
  globalThis.fetch = async () => response({ servers: [{ id: 'first', name: 'First' }] })
  await host.refreshServers({ preserveSelection: true })
  assert.equal(host.state.servers[0].id, 'first')
  assert.equal(host.state.serverId, '')
  assert.equal(host.canFeature('page'), true)
  assert.equal(localStorage.getItem('tsweb_server'), '')
  const release = host.deferServerSelection()
  await host.refreshServers()
  assert.equal(host.state.serverId, '')
  assert.equal(host.canFeature('page'), true)
  release()
  release()
  host.selectServer('first')
  assert.equal(host.state.serverId, 'first')
  assert.equal(host.canFeature('page'), false)
  host.state.serverId = ''
  await host.refreshServers()
  assert.equal(host.state.serverId, 'first')
})


test('API errors expose HTTP and game status for safe mutation retries', async t => {
  const host = fixture(t);
  globalThis.fetch = async () => response({ error: '版本冲突' }, 409);
  await assert.rejects(host.api('/api/gameplay-settings/config'), { status: 409, message: '版本冲突' });
  globalThis.fetch = async () => response({ status: '400', error: '规则无效' });
  await assert.rejects(host.api('/api/gameplay-settings/config'), { status: 400, message: '规则无效' });
  globalThis.fetch = async () => ({ status: 503, ok: false, json: async () => { throw new SyntaxError(); } });
  await assert.rejects(host.api('/api/gameplay-settings/config'), { status: 503 });
});
