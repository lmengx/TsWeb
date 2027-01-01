import { businessAuth } from '../../accounts/test/business-auth.mjs'
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import { readFile, mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { x as extract } from 'tar';
import { apply, getDefaultConfigEnabled } from '../index.js';
import { pack } from '../../../scripts/pack-plugin.mjs';

async function fixture({ read = { ok: true, status: 200, data: {} }, write = { ok: true, status: 200, data: { status: '200' } } } = {}) {
  const ctx = new Context(), routes = new Map(), calls = [];
  ctx.auth = businessAuth({ verifyAuth: () => (_req, _res, next) => next(), requireServerManager: () => (_req, _res, next) => next() });
  ctx.webServer = { app: { get() {}, post: (url, ...handlers) => routes.set(url, handlers.at(-1)) } };
  ctx.servers = { list: async () => [{ id: 'selected' }], getRaw: id => id === 'selected' ? { id, token: 'test' } : null };
  ctx.tshock = {
    fetchFor: async (...args) => { calls.push(['read', ...args]); return read; },
    postFor: async (...args) => { calls.push(['write', ...args]); return write; },
  };
  await apply(ctx);
  return { calls, async request(kind) {
    const res = { code: 200, body: null, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    await routes.get('/api/anticheat/reset-defaults')({ headers: { 'x-server-id': 'selected' }, body: { kind } }, res);
    return res;
  } };
}

for (const kind of ['item', 'proj']) {
  test(`${kind}: every reset sends bundled defaults even when rules already exist`, async () => {
    const f = await fixture();
    for (let count = 0; count < 2; count++) {
      const response = await f.request(kind);
      assert.equal(response.code, 200);
      assert.deepEqual(response.body.config, getDefaultConfigEnabled(kind));
    }
    assert.equal(f.calls.length, 4);
    assert.deepEqual(f.calls.filter(([op])=>op==='read').map(call=>call[2]),Array(2).fill('/data/anticheat/penalties'));
    for (const [operation, server, url, body] of f.calls.filter(([op])=>op==='write')) {
      assert.equal(operation, 'write');
      assert.equal(server.id, 'selected');
      const target = new URL(url, 'http://localhost');
      assert.equal(target.pathname, `/data/anticheat/${kind === 'item' ? 'item' : 'proj'}-config/save${kind === 'item' ? 'item' : 'proj'}config`);
      assert.deepEqual(JSON.parse(target.searchParams.get('config')), getDefaultConfigEnabled(kind));
      assert.deepEqual(body, {});
    }
  });
}

test('damage reset reads the latest server config and preserves rules, disabled state and unknown fields', async () => {
  const config = { 启用: false, 伤害上限: 12345, damageLimit: 12345, 限制列表: [{ 进度: '自定义', 限制弹幕: [{ id: 9, method: 'kick' }] }], future: 'keep' };
  const f = await fixture({ read: { ok: true, status: 200, data: { status: '200', config } } });
  const response = await f.request('damage');
  assert.equal(response.code, 200);
  assert.deepEqual(response.body.config, { ...config, 伤害上限: 20000, damageLimit: 20000 });
  assert.equal(f.calls[0][0], 'read');
  assert.deepEqual(JSON.parse(new URL(f.calls[1][2], 'http://localhost').searchParams.get('config')), response.body.config);
});

test('reset rejects invalid types and propagates upstream failures without false success', async () => {
  const invalid = await fixture();
  assert.equal((await invalid.request('unknown')).code, 400);
  assert.equal(invalid.calls.length, 0);
  for (const write of [
    { ok: false, status: 401, data: { response: 'Invalid token' } },
    { ok: true, status: 200, data: { status: '500', error: '拒绝下发' } },
  ]) {
    const f = await fixture({ write });
    assert.equal((await f.request('proj')).code, 502);
  }
  const f = await fixture({ read: { ok: true, status: 200, data: { status: '500', error: '读取失败' } } });
  assert.equal((await f.request('damage')).code, 500);
  assert.equal(f.calls.length, 1);
});

test('actual plugin archive contains both default JSON files and loads them without the old project', async () => {
  const pluginDir = fileURLToPath(new URL('..', import.meta.url));
  const root = path.resolve(pluginDir, '../../tmp');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(path.join(root, 'anti-cheat-defaults-'));
  const tgz = await pack(pluginDir, 'anti-cheat', 'test', dir);
  await extract({ file: tgz, cwd: dir });
  for (const name of ['物品违禁.json', '弹幕违禁.json']) {
    assert.deepEqual(await readFile(path.join(dir, 'anti-cheat/resources', name)), await readFile(path.join(pluginDir, 'resources', name)));
  }
  const packaged = await import(new URL(`../../../tmp/${path.basename(dir)}/anti-cheat/index.js`, import.meta.url));
  assert.deepEqual(packaged.getDefaultConfigEnabled('item'), getDefaultConfigEnabled('item'));
  assert.deepEqual(packaged.getDefaultConfigEnabled('proj'), getDefaultConfigEnabled('proj'));
});

test("分级存储异常时拒绝静默切回固定处罚",async()=>{
 const f=await fixture({read:{ok:true,status:200,data:{status:400,error:"分级处罚存储不可用"}}});
 assert.ok((await f.request('item')).code>=400);
 assert.equal(f.calls.filter(([op])=>op==="write").length,0);
});
