import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { MarketService } from '../index.js'

function fixture() {
  const ctx = new Context(), calls = []
  const installed = { name: 'demo', version: '9.0.0', enabled: true, servers: { offline: 'offline' } }
  ctx.provide('plugins', {
    entries: [installed],
    async updateFromTgz(name, buffer) { calls.push(['update', name, buffer]); return { name, from: '9.0.0', to: '1.0.0' } },
    async installFromTgz(buffer) { calls.push(['install', buffer]); return { name: 'demo', version: '1.0.0' } },
    async deploy() { throw new Error('Market must not own deployment') },
    async dirExists() { return false },
  })
  const svc = new MarketService(ctx)
  svc.fetchIndex = async () => ({ packages: [{ name: 'demo', version: '1.0.0', deploy: 'manual', dll: ['./plugin/*.dll'] }] })
  svc.fetchPackage = async () => ({ buf: Buffer.from('package'), from: 'fixture' })
  return { ctx, svc, calls }
}

test('market allows lower/equal versions and delegates automatic synchronization to the host', async () => {
  const f = fixture()
  const result = await f.svc.update('demo', { serverIds: [] })
  assert.equal(result.to, '1.0.0')
  assert.equal(result.deployMode, 'auto')
  assert.equal(result.deploySkipped, false)
  assert.match(result.warning, /自动按哈希同步/)
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0][0], 'update')
  f.ctx.plugins.entries[0].version = '1.0.0'
  assert.equal((await f.svc.update('demo')).deployMode, 'auto')
})

test('market install ignores old manual/ask modes and cannot disable host synchronization', async () => {
  const f = fixture()
  const result = await f.svc.install('demo', { serverIds: [] })
  assert.equal(result.deployMode, 'auto')
  assert.equal(result.deploySkipped, false)
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0][0], 'install')
})

test('backend update errors remain visible', async () => {
  const f = fixture()
  f.ctx.plugins.updateFromTgz = async () => { throw new Error('backend rollback') }
  await assert.rejects(f.svc.update('demo'), /backend rollback/)
})

test('market update hint uses package hash, including equal versions with changed content', async () => {
  const f = fixture()
  f.ctx.plugins.entries[0].packageHash = 'a'.repeat(64)
  f.svc.fetchIndex = async () => ({ packages: [{ name: 'demo', version: '9.0.0', sha256: 'b'.repeat(64) }] })
  assert.equal((await f.svc.list())[0].hasUpdate, true)
  f.ctx.plugins.entries[0].packageHash = 'b'.repeat(64)
  assert.equal((await f.svc.list())[0].hasUpdate, false)
})

test('list marks the market itself and the core plugin so the page can present them differently', async () => {
  const f = fixture()
  f.svc.fetchIndex = async () => ({ packages: [
    { name: 'market', version: '2.0.4' },
    { name: 'base', version: '2.3.2', dll: ['./plugin/Base.dll'], bundled: true },
    { name: 'demo', version: '1.0.0' },
  ] })
  const rows = await f.svc.list()
  assert.deepEqual(rows.map((r) => [r.name, r.self, r.core]),
    [['market', true, false], ['base', false, true], ['demo', false, false]])
})
