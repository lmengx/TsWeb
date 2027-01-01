// Isolated TSWeb host. Never opens the user's accounts, config or game servers.
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import express from 'express'
import { x as extract } from 'tar'

process.chdir(fileURLToPath(new URL('../../', import.meta.url)))
// A clean checkout has no dist/ directories. Build consumers before registration.
execFileSync(process.execPath, ['scripts/build-client.mjs', 'market', 'anti-cheat'], { stdio: 'inherit' })
const catalog = path.resolve('tmp/terraria-market')
const packages = JSON.parse(await fs.readFile(path.join(catalog, 'market.json'))).packages
const baseline = path.resolve(process.env.TSWEB_MARKET_DIR || '../../tsweb-plugins')
const previous = JSON.parse(await fs.readFile(path.join(baseline, 'market.json'))).packages
await fs.mkdir('tmp', { recursive: true })
const root = await fs.mkdtemp(path.resolve('tmp/tsweb-catalog-'))
console.log('TSWeb sandbox', root)
const pluginsDir = path.join(root, 'plugins'), dataDir = path.join(root, 'data')
const copy = file => fs.cp(path.resolve(file), path.join(root, file), {
  recursive: true, filter: f => !['node_modules', 'bin', 'obj', 'test', 'ui', '.git'].includes(path.basename(f))
})
await fs.writeFile(path.join(root, 'package.json'), '{"type":"module"}')
for (const file of ['src', 'shared', 'plugins/accounts', 'plugins/servers', 'plugins/market', 'plugins/anti-cheat']) await copy(file)
await fs.mkdir(path.join(dataDir, 'market'), { recursive: true })
await fs.writeFile(path.join(dataDir, 'market/config.json'), JSON.stringify({ localDir: catalog }))
const names = ['data-items', 'data-projectiles']
const hash = data => createHash('sha256').update(data).digest('hex')
for (const name of names) {
  const release = previous.find(pkg => pkg.name === name)
  assert.ok(release && /^\d+\.\d+\.\d+$/.test(release.version))
  assert.equal(release.url, 'packages/' + name + '-' + release.version + '.tgz')
  const file = path.join(baseline, release.url)
  assert.equal(hash(await fs.readFile(file)), release.sha256)
  await extract({ file, cwd: pluginsDir, strict: true })
}
const load = file => import(pathToFileURL(path.join(root, 'src', file)).href)
const { LoaderService } = await load('loader.js')
const { registryPlugin } = await load('registry.js')
const { pushPlugin } = await load('push.js')
const ctx = new Context(), app = express()
app.get('/', (_req, res) => res.sendFile(path.resolve('tmp/anti-cheat-shared/index.html')))
app.use((req, res, next) => {
  if (req.method === 'GET' && /^\/plugins\/data-(items|projectiles)\/client\//.test(req.path)) return next()
  res.sendStatus(404)
})
ctx.provide('webServer', { app })
ctx.provide('paths', { pluginsDir, dataDir, dataOf: name => path.join(dataDir, name) })
const commands = new Map()
ctx.provide('terminal', { register(name, _, fn) { commands.set(name, fn) }, unregister(name) { commands.delete(name) } })
const loader = new LoaderService(ctx, { pluginsDir })
await loader.enable('accounts')
await loader.enable('servers')
for (const name of names) {
  await loader.enable(name)
  await loader.loaded.get(name).handle.await()
}
await ctx.plugin(pushPlugin).await()
await ctx.plugin(registryPlugin).await()
for (const name of ['market', 'anti-cheat']) {
  await ctx.plugins.installFromDir(name, { enable: true })
  await loader.loaded.get(name).handle.await()
  assert.equal(loader.loaded.get(name).state, 'ready')
}
const available = await ctx.market.list(true)
assert.deepEqual(await ctx.market.syncCatalogs(), names)
assert.deepEqual(await ctx.market.syncCatalogs(), [])
for (const name of names) {
  const entry = available.find(x => x.name === name)
  assert.ok(entry.hasUpdate && entry.compatible && entry.installed, name + ' must have a compatible market update')
  assert.equal(ctx.plugins.get(name).version, entry.version)
  assert.equal(loader.loaded.get(name).state, 'ready')
}
assert.ok((await ctx.market.list(true)).every(x => !x.hasUpdate))
assert.equal((await ctx.itemData.catalog()).version, (await ctx.projectileData.catalog()).version)
assert.equal(await ctx.itemData.nameOf(1226), '叶绿双刃刀')
assert.equal(await ctx.projectileData.nameOf(1128), '叶绿孢子')
assert.deepEqual((await ctx.projectileData.sourcesOf(85)).items.map(x => x.id), [506, 1910])
assert.ok((await ctx.projectileData.projectilesOf(1226)).includes(1128))
assert.equal((await ctx.projectileData.sourcesOf(302)).items.length, 0)
assert.ok((await ctx.projectileData.projectilesOf(533, { includeCompatible: true })).includes(14))
assert.ok(!(await ctx.projectileData.projectilesOf(533)).includes(10))
const serve = process.argv.includes('--serve')
const port = serve ? Number(process.env.CATALOG_PORT || 4193) : 0
const http = app.listen(port, '127.0.0.1')
await new Promise((resolve, reject) => http.once('listening', resolve).once('error', reject))
const base = 'http://127.0.0.1:' + http.address().port
async function get(name, file) {
  const res = await fetch(base + '/plugins/' + name + '/client/' + file)
  assert.equal(res.status, 200, file)
  return Buffer.from(await res.arrayBuffer())
}
for (const name of names) {
  const meta = JSON.parse(await get(name, 'catalog.json'))
  assert.equal(meta.version, packages.find(p => p.name === name).version)
  assert.equal(hash(await get(name, meta.dictionary)), meta.sha256)
  if (meta.sourcesSha256) assert.equal(hash(await get(name, 'ProjectileSources.json')), meta.sourcesSha256)
}
for (const [name, key] of [['data-items', 'img/Item_1226'], ['data-projectiles', 'proj/proj_1128']]) {
  assert.equal((await get(name, 'img/' + key + '.png')).toString('ascii', 1, 4), 'PNG')
}
console.log('PASS market upgrade, service lookups, HTTP dictionaries, mapping and sprites', base + '/?theme=dark')
if (!serve) {
  await new Promise(resolve => http.close(resolve))
  for (const fiber of [...(ctx.registry.get(registryPlugin)?.fibers || [])]) await fiber.dispose()
  for (const name of [...loader.loaded.keys()].reverse()) await loader.disable(name)
}
