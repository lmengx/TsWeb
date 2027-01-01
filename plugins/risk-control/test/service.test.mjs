import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { apply } from '../index.js';
import access from '../access.js';

async function fixture(run) {
  const app = express(); app.use(express.json());
  const calls = [], routes = [], events = {};
  let response = { ok: true, status: 200, data: { status: '200', players: [] } };
  const ctx = {
    webServer: { app },
    auth: { filterServers: (_u, list) => list.filter(s => s.id === 'one'), access: {
      policyApp(actual, contract) {
        assert.equal(contract, access);
        return Object.fromEntries(['get', 'post'].map(method => [method, (path, handler) => {
          assert.ok(access.actions.some(a => a.path === path && a.method.toLowerCase() === method));
          routes.push(path); actual[method](path, (req, res) => { req.user = { username: 'tester' }; return handler(req, res); });
        }]));
      },
    } },
    servers: { list: async () => [{ id: 'one' }, { id: 'other' }, { id: 'off', enabled: false }], getRaw: id => ({ id, token: 'test-only-token' }) },
    tshock: Object.fromEntries(['fetchFor', 'postFor'].map(method => [method, async (...args) => { calls.push({ method, args }); return response; }])),
    on: (event, fn) => { events[event] = fn; },
  };
  apply(ctx);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.on('listening', resolve));
  const request = async (path, json, id = 'one') => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/risk-control/${path}`, {
      method: json === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', 'x-server-id': id },
      body: json === undefined ? undefined : JSON.stringify(json),
    });
    return { status: res.status, body: await res.json() };
  };
  try { await run({ request, calls, routes, events, setResponse: x => { response = x; } }); }
  finally { await new Promise(resolve => server.close(resolve)); }
}
test('one module protects all five endpoints and feature', async () => {
  assert.equal(access.modules.length, 1);
  assert.equal(access.modules[0].permission, 'risk-control.manage');
  assert.equal(access.actions.length, 5);
  assert.deepEqual(access.features[0].requires, access.modules[0].requires);
  await fixture(async ({ routes }) => assert.equal(routes.length, 5));
});
test('server authorization happens before any game request', async () => fixture(async ({ request, calls }) => {
  for (const id of ['other', 'off', 'missing']) assert.equal((await request('players', undefined, id)).status, 403);
  assert.equal(calls.length, 0);
  assert.equal((await request('players')).status, 200);
  assert.equal(calls[0].args[0].id, 'one');
}));
test('mutations use POST form to game and preserve patch plus revision', async () => fixture(async ({ request, calls }) => {
  const patch = { blockChat: { enabled: true, targets: ['proxy'] } };
  assert.equal((await request('config', { patch, revision: 'old' })).status, 200);
  assert.equal(calls[0].method, 'postFor');
  assert.equal(calls[0].args[1], '/data/risk-control/config/set');
  assert.deepEqual(JSON.parse(calls[0].args[2].patch), patch);
  assert.equal(calls[0].args[2].revision, 'old');
  assert.equal((await request('kick', { targets: ['proxy', 'proxy'], revision: 'old', confirmed: true })).status, 200);
  assert.equal(calls[1].args[2].targets, 'proxy');
  assert.equal((await request('kick', { targets: ['all'], revision: 'old' })).status, 400);
  assert.equal((await request('kick', { targets: ['wrong'], revision: 'old', confirmed: true })).status, 400);
  assert.equal((await request('config', { patch })).status, 400);
  assert.equal(calls.length, 2);
}));
test('game write failure, stale revisions and absent DLL never return success', async () => fixture(async ({ request, setResponse }) => {
  for (const status of [400, 409, 500, 503, 404, 403]) {
    setResponse({ ok: true, status: 200, data: { status: String(status), error: '拒绝保存' } });
    const r = await request('config', { revision: 'x', patch: {} });
    assert.equal(r.status, [400, 409, 503].includes(status) ? status : 502);
    assert.ok(r.body.error);
  }
}));
test('disposed plugin performs no further game operations', async () => fixture(async ({ request, calls, events }) => {
  events.dispose();
  assert.equal((await request('proxy/refresh', {})).status, 503);
  assert.equal(calls.length, 0);
}));
