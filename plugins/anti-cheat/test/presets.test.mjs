import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { AntiCheatPresets, presetConfig } from '../presets.js'
import { apply, getDefaultConfigEnabled } from '../index.js'
import access from '../access.js'
import { businessAuth } from '../../accounts/test/business-auth.mjs'

async function storeFixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'anticheat-presets-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return new AntiCheatPresets(dir)
}
const defaults = getDefaultConfigEnabled
const create = (store, kind, name, source = 'default', extra = {}) => store.create('a', kind, { name, source, ...extra }, defaults)

for (const kind of ['item', 'proj']) {
  test(`${kind}: selected ban duration persists through preset save, reload, copy and publish`, async t => {
    const store = await storeFixture(t), field = kind === 'item' ? '限制物品' : '限制弹幕';
    const value = { 没收违禁物品: false, ...defaults(kind), 限制列表: [{ 进度: '始终生效',
      [field]: [{ id: 1, ...(kind === 'item' ? { stack: 1 } : {}), method: 'ban', banDurationMinutes: 1440 }] }] };
    const state = await create(store, kind, '限时', 'copy', { config: value });
    const preset = state.presets[0];
    let published;
    await store.apply('a', kind, { id: preset.id, revision: 1, config: value }, async c => { published = c; });
    assert.equal(published.限制列表[0][field][0].banDurationMinutes, 1440);
    assert.equal((await store.read('a', kind)).presets[0].config.限制列表[0][field][0].banDurationMinutes, 1440);
    const copied = await create(store, kind, '副本', 'copy', { sourceId: preset.id });
    assert.equal(copied.presets[1].config.限制列表[0][field][0].banDurationMinutes, 1440);
    for (const invalid of [-1, 1.5, 5256001, null, '60', true]) {
      const bad = structuredClone(value); bad.限制列表[0][field][0].banDurationMinutes = invalid;
      assert.throws(() => presetConfig(kind, bad), { status: 400 });
    }
  });

  test(`${kind}: default/blank/copy are durable and isolated by server and kind`, async t => {
    const store = await storeFixture(t)
    const first = await create(store, kind, '内置方案')
    const original = first.presets[0]
    assert.ok(original.config.限制列表.length)
    assert.equal(first.selectedId, '', 'creation does not apply to game')
    const blank = await create(store, kind, '空白', 'blank')
    assert.deepEqual(blank.presets[1].config.限制列表, [])
    assert.equal(blank.presets[1].config.启用, false)
    const copy = await create(store, kind, '副本', 'copy', { sourceId: original.id })
    assert.notEqual(copy.createdId, original.id)
    assert.deepEqual(copy.presets[2].config, original.config)
    copy.presets[2].config.启用 = false
    assert.equal((await store.read('a', kind)).presets[0].config.启用, true)
    assert.equal((await store.read('b', kind)).presets.length, 0)
    assert.equal((await store.read('a', kind === 'item' ? 'proj' : 'item')).presets.length, 0)
    assert.deepEqual(await new AntiCheatPresets(store.dir).read('a', kind), await store.read('a', kind))
  })
}

test('applying each kind independently persists selection; concurrent stale saves cannot publish', async t => {
  const store = await storeFixture(t)
  const item = (await create(store, 'item', '物品')).presets[0]
  const proj = (await create(store, 'proj', '弹幕')).presets[0]
  let calls = 0
  const results = await Promise.allSettled([1, 2].map(() => store.apply('a', 'item', { id: item.id, revision: 1, config: item.config }, async () => { calls++ })))
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(results.find(r => r.status === 'rejected').reason.status, 409)
  assert.equal(calls, 1)
  await store.apply('a', 'proj', { id: proj.id, revision: 1, config: proj.config }, async () => {})
  assert.equal((await store.read('a', 'item')).selectedId, item.id)
  assert.equal((await store.read('a', 'proj')).selectedId, proj.id)
  await store.apply('a', 'item', { id: '', config: item.config }, async () => {})
  assert.equal((await store.read('a', 'item')).selectedId, '')
  assert.equal((await store.read('a', 'proj')).selectedId, proj.id)
})

test('failed publishing preserves the saved draft and previous selection, and allows retry with new revision', async t => {
  const store = await storeFixture(t)
  const a = (await create(store, 'proj', 'A')).presets[0]
  const b = (await create(store, 'proj', 'B', 'blank')).presets[1]
  await store.apply('a', 'proj', { id: a.id, revision: 1, config: a.config }, async () => {})
  const changed = { ...b.config, 启用: true }
  await assert.rejects(store.apply('a', 'proj', { id: b.id, revision: 1, config: changed }, async () => { throw new Error('离线') }), /预设已保存，但应用到游戏服失败：离线/)
  const state = await store.read('a', 'proj')
  assert.equal(state.selectedId, a.id)
  assert.equal(state.presets[1].config.启用, true)
  assert.equal(state.presets[1].revision, 2)
  await store.apply('a', 'proj', { id: b.id, revision: 2, config: changed }, async () => {})
  assert.equal((await store.read('a', 'proj')).selectedId, b.id)
})

test('validation rejects duplicate names, invalid IDs and empty commands; corrupt files remain intact', async t => {
  const store = await storeFixture(t)
  await create(store, 'item', '方案')
  await assert.rejects(create(store, 'item', ' 方案 '), { status: 409 })
  await assert.rejects(create(store, 'other', '方案'), { status: 400 })
  await assert.rejects(create(store, 'item', ' '), { status: 400 })
  await assert.rejects(create(store, 'item', '失效副本', 'copy', { sourceId: 'missing' }), { status: 404 })
  for (const interval of [0, -1, 1.5, 3601]) {
    assert.throws(() => presetConfig('item', { 没收违禁物品: false, ...defaults('item'), 扫描间隔: interval }), { status: 400 })
  }
  for (const method of ['', ' ', 'command']) {
    assert.throws(() => presetConfig('proj', { 启用: true, 限制列表: [{ 进度: '始终生效', 限制弹幕: [{ id: 1, method }] }] }), { status: 400 })
  }
  const file = store.file('a', 'item')
  await writeFile(file, '{broken')
  await assert.rejects(create(store, 'item', '不得覆盖'))
  assert.equal(await readFile(file, 'utf8'), '{broken')
})

test('preset routes use server permissions, preserve projectile damage fields, and propagate upstream failures', async t => {
  const store = await storeFixture(t)
  const ctx = new Context(), routes = new Map(), writes = []
  ctx.paths = { dataOf: name => { assert.equal(name, 'anti-cheat'); return store.dir } }
  ctx.auth = businessAuth({ verifyAuth: () => (_req, _res, next) => next(), requireServerManager: () => (_req, _res, next) => next() })
  ctx.webServer = { app: Object.fromEntries(['get', 'post'].map(method => [method, (url, ...handlers) => routes.set(`${method} ${url}`, handlers.at(-1))])) }
  ctx.servers = { list: async () => [{ id: 'a' }, { id: 'b' }], getRaw: id => ['a', 'b'].includes(id) ? { id, token: 'test' } : null }
  let rejectWrite = false
  ctx.tshock = {
    fetchFor: async () => ({ ok: true, data: { config: { 启用: false, 限制列表: [], 伤害上限: 9876, future: 'keep' } } }),
    postFor: async (server, url) => { writes.push({ server, config: JSON.parse(new URL(url, 'http://localhost').searchParams.get('config')) }); return rejectWrite ? { ok: false, status: 500, data: { error: '写入失败' } } : { ok: true, data: { status: '200' } } },
  }
  await apply(ctx)
  async function request(method, route, body, serverId = 'a', query = {}) {
    const res = { code: 200, status(code) { this.code = code; return this }, json(body) { this.body = body; return this } }
    await routes.get(`${method} ${route}`)({ headers: { 'x-server-id': serverId }, body, query }, res)
    return res
  }
  for (const [key] of routes) {
    if (!key.includes('/presets')) continue
    const [method, path] = key.split(' ')
    const action = access.actions.find(a => a.method === method.toUpperCase() && a.path === path)
    assert.equal(action.scope, 'server')
    assert.ok(access.modules.find(m => m.id === action.module).requires.includes(action.id))
  }
  const made = await request('post', '/api/anticheat/presets/create', { kind: 'proj', source: 'default', name: '弹幕方案' })
  assert.equal(made.code, 200)
  const p = made.body.library.presets[0]
  assert.equal(Object.hasOwn(p.config, '伤害上限'), false)
  assert.equal(writes.length, 0)
  const applied = await request('post', '/api/anticheat/presets/apply', { kind: 'proj', id: p.id, revision: p.revision, config: p.config })
  assert.equal(applied.code, 200)
  assert.equal(writes[0].server.id, 'a')
  assert.equal(writes[0].config.伤害上限, 9876)
  assert.equal(writes[0].config.future, 'keep')
  assert.equal((await request('get', '/api/anticheat/presets', null, 'b', { kind: 'proj' })).body.library.presets.length, 0)
  const conflict = await request('post', '/api/anticheat/presets/apply', { kind: 'proj', id: p.id, revision: 1, config: p.config })
  assert.equal(conflict.code, 409)
  assert.equal(writes.length, 1)
  rejectWrite = true
  const failed = await request('post', '/api/anticheat/presets/apply', { kind: 'proj', id: p.id, revision: 2, config: p.config })
  assert.equal(failed.code, 500)
  assert.match(failed.body.error, /应用到游戏服失败/)
})
