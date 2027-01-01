import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { c as pack } from 'tar'
import { syncCatalogs } from '../catalog-sync.js'

const digest = data => createHash('sha256').update(data).digest('hex')
const names = ['data-items', 'data-projectiles']
async function fixture(t, tamper = false) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'catalog-test-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const entries = [], packages = new Map(), states = {}, updated = []
  const version = '1.1.1'
  let itemsSha256
  for (const name of names) {
    const folder = path.join(dir, name)
    await fs.mkdir(path.join(folder, 'client'), { recursive: true })
    const pkg = JSON.parse(await fs.readFile('plugins/' + name + '/package.json'))
    await fs.writeFile(path.join(folder, 'package.json'), JSON.stringify({ ...pkg, version }))
    await fs.copyFile('plugins/' + name + '/index.js', path.join(folder, 'index.js'))
    if (tamper && name === 'data-projectiles') await fs.appendFile(path.join(folder, 'index.js'), '\n// changed')
    const item = name === 'data-items'
    const data = JSON.stringify({ list: [{ id: 1 }], dict: { 1: {} } })
    const meta = { schema: 1, version, gameVersion: '1.4.5.8', count: 1, sha256: digest(data) }
    const icon = item ? 'img/Item_1.png' : 'proj/proj_1.png'
    const bytes = await fs.readFile(path.join('plugins', name, 'client/img', icon))
    await fs.mkdir(path.join(folder, 'client/img', path.dirname(icon)), { recursive: true })
    await fs.writeFile(path.join(folder, 'client/img', icon), bytes)
    meta.iconsSha256 = digest(icon + digest(bytes))
    await fs.writeFile(path.join(folder, 'client', item ? 'ID.json' : 'ProjectileData.json'), data)
    if (item) itemsSha256 = meta.sha256
    else {
      const map = JSON.stringify({ schema: 1, version, gameVersion: meta.gameVersion,
        itemsSha256, projectilesSha256: meta.sha256, byProjectile: {}, compatible: {}, roles: {}, origins: {} })
      meta.sourcesSha256 = digest(map)
      await fs.writeFile(path.join(folder, 'client/ProjectileSources.json'), map)
    }
    await fs.writeFile(path.join(folder, 'client/catalog.json'), JSON.stringify(meta))
    const file = path.join(dir, name + '.tgz')
    await pack({ cwd: dir, file, gzip: true }, [name])
    const buf = await fs.readFile(file)
    packages.set(name, buf)
    entries.push({ name, version, url: 'packages/' + name + '-' + version + '.tgz',
      bundled: true, size: buf.length, sha256: digest(buf) })
    states[name] = { enabled: true, version: '1.1.0', source: 'builtin' }
  }
  const service = {
    config: {}, dataDir: dir, ctx: { plugins: { get: name => states[name] } },
    taskQueue: { jobs: [] }, listOperations: () => updated.map(() => ({ phase: 'done' })),
    fetchIndex: async () => ({ packages: entries }), fetchPackage: async entry => ({ buf: packages.get(entry.name) }),
    async update(name, { prepared }) {
      const entry = prepared.index.packages.find(x => x.name === name)
      assert.equal(digest(await fs.readFile(path.join(prepared.directory, entry.sha256 + '.tgz'))), entry.sha256)
      updated.push(name)
      states[name].version = entry.version
    },
  }
  service.taskQueue.service = service
  return { service, updated, entries, states }
}
test('已完成的进度条不阻塞第二个包，重复同步无写入', async t => {
  const { service, updated } = await fixture(t)
  assert.deepEqual(await syncCatalogs(service), names)
  assert.deepEqual(await syncCatalogs(service), [])
  assert.deepEqual(updated, names)
})
test('第二个包有未经审核的代码时，第一个包也不能更新', async t => {
  const { service, updated } = await fixture(t, true)
  await assert.rejects(syncCatalogs(service), /停止自动同步/)
  assert.deepEqual(updated, [])
})
test('不干扰人工任务，拒绝不同版与降级，可单独修复未完成的升级', async t => {
  const { service, entries, states } = await fixture(t)
  service.taskQueue.jobs.push({ state: 'waiting' })
  assert.deepEqual(await syncCatalogs(service), [])
  service.taskQueue.jobs.length = 0
  entries[1].version = '1.2.0'
  assert.deepEqual(await syncCatalogs(service), [])
  entries[1].version = entries[0].version
  states['data-items'].version = '1.3.0'
  assert.deepEqual(await syncCatalogs(service), [])
  states['data-items'].version = entries[0].version
  assert.deepEqual(await syncCatalogs(service), ['data-projectiles'])
})

test('下载期间另一份库发生变化时停止，不把同版本不同包当成可修复的一对', async t => {
  const { service, states, updated, entries } = await fixture(t)
  const download = service.fetchPackage
  service.fetchPackage = async entry => {
    states['data-projectiles'].version = '1.2.0'
    return download(entry)
  }
  assert.deepEqual(await syncCatalogs(service), [])
  states['data-projectiles'].version = entries[1].version
  states['data-projectiles'].packageHash = 'a'.repeat(64)
  service.fetchPackage = () => assert.fail('不能下载同版不同内容的包')
  assert.deepEqual(await syncCatalogs(service), [])
  assert.deepEqual(updated, [])
})
