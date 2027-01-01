import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import express from 'express'
import { Context } from '@deepseek-ai/cordis'
import { c as tarCreate } from 'tar'

const archived = 'dist/releases/20261031-receiver-hotreplace-r15/tsweb-0.1.1-win-lite-x64'
const baseline = path.resolve(process.env.TSWEB_BASELINE_ROOT || (await fs.stat(archived).catch(() => null) ? archived : '.'))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const sourceFilter = file => !['test', 'node_modules'].some(part => file.split(path.sep).includes(part))

test('production host updates existing market then servers, persists queue and rolls back failed replacement', { timeout: 45000 }, async t => {
  const dir = await fs.mkdtemp(path.resolve('tmp/existing-servers-update-'))
  const pluginsDir = path.join(dir, 'plugins'), dataDir = path.join(dir, 'data'), catalog = path.join(dir, 'catalog')
  await fs.mkdir(catalog, { recursive: true })
  await fs.cp(path.join(baseline, 'src'), path.join(dir, 'src'), { recursive: true })
  await fs.writeFile(path.join(dir, 'package.json'), '{"type":"module"}')
  for (const name of ['servers', 'accounts']) await fs.cp(path.join(baseline, 'plugins', name), path.join(pluginsDir, name), { recursive: true, filter: sourceFilter })
  // On source-only checkouts exercise the same previous-version upgrade intent.
  const previousPackageFile = path.join(pluginsDir, 'servers/package.json')
  const previousPackage = JSON.parse(await fs.readFile(previousPackageFile, 'utf8'))
  previousPackage.version = '0.1.1'
  await fs.writeFile(previousPackageFile, JSON.stringify(previousPackage))
  await fs.cp(path.resolve('plugins/market'), path.join(pluginsDir, 'market'), { recursive: true, filter: sourceFilter })
  // Exact old market index/package downloaded from the running production host.
  for (const file of ['index.js', 'package.json']) {
    const production = path.resolve('tmp/server-management-market-production/market-' + file)
    await fs.copyFile(await fs.stat(production).catch(() => null) ? production : path.join(baseline, 'plugins/market', file), path.join(pluginsDir, 'market', file))
  }
  const coreHash = sha(await fs.readFile(path.join(dir, 'src/registry.js')))
  await fs.mkdir(path.join(dataDir, 'servers'), { recursive: true })
  await fs.mkdir(path.join(dataDir, 'market'), { recursive: true })
  const records = ['a', 'b', 'c'].map(id => ({ id, name: id, host: '127.0.0.1', port: 7878, token: 'secret-' + id, enabled: false, updatedAt: 'unchanged' }))
  await fs.writeFile(path.join(dataDir, 'servers/servers.json'), JSON.stringify({ servers: records }))
  await fs.writeFile(path.join(dataDir, 'market/config.json'), JSON.stringify({ localDir: catalog }))
  const { LoaderService } = await import(pathToFileURL(path.join(dir, 'src/loader.js')).href)
  const { registryPlugin } = await import(pathToFileURL(path.join(dir, 'src/registry.js')).href)
  const { canUpdate } = await import(pathToFileURL(path.join(dir, 'src/plugin-gates.js')).href)
  const ctx = new Context(), app = express().use(express.json()), commands = new Map()
  for (const [name, value] of Object.entries({ webServer: { app }, paths: { pluginsDir, dataDir, dataOf: name => path.join(dataDir, name) },
    terminal: { register(name, description, handler) { if (commands.has(name)) throw Error('duplicate command ' + name); commands.set(name, handler) }, unregister(name) { commands.delete(name) } }
  })) ctx.provide(name, value)
  const loader = new LoaderService(ctx, { pluginsDir })
  let http, push
  t.after(async () => {
    for (const fiber of [...(ctx.registry.get(registryPlugin)?.fibers || [])]) await fiber.dispose()
    await push?.dispose()
    for (const name of [...loader.loaded.keys()].reverse()) await loader.disable(name)
    if (http) { http.closeAllConnections(); await new Promise(resolve => http.close(resolve)) }
    await fs.rm(dir, { recursive: true, force: true })
  })
  await loader.enable('accounts')
  await loader.enable('servers')
  const { pushPlugin } = await import(pathToFileURL(path.join(dir, 'src/push.js')).href)
  push = ctx.plugin(pushPlugin); await push.await()
  await ctx.plugin(registryPlugin).await()
  await ctx.plugins.installFromDir('market', { enable: true })
  await loader.loaded.get('market').handle.await()
  await ctx.auth.createAccount('owner', 'test-password', 'superadmin')
  const token = await ctx.auth.issueToken(await ctx.auth.getAccount('owner'))
  http = app.listen(0, '127.0.0.1'); await new Promise(resolve => http.once('listening', resolve))
  const request = async (route, body) => {
    const response = await fetch(`http://127.0.0.1:${http.address().port}${route}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    return { status: response.status, text: await response.text() }
  }
  async function publish(name, version, broken = false) {
    const source = path.join(catalog, 'source', name)
    await fs.rm(source, { recursive: true, force: true })
    await fs.cp(path.resolve('plugins', name), source, { recursive: true, filter: sourceFilter })
    const pkg = JSON.parse(await fs.readFile(path.join(source, 'package.json'), 'utf8')); pkg.version = version
    await fs.writeFile(path.join(source, 'package.json'), JSON.stringify(pkg))
    if (broken === 'startup') {
      const file = path.join(source, 'index.js')
      let code = await fs.readFile(file, 'utf8')
      code = code.replace('export async function apply(', 'async function originalApply(')
      await fs.writeFile(file, code + '\nexport async function apply(ctx, options) { const dispose = await originalApply(ctx, options); ctx.effect(() => dispose); throw Error("fixture rejected new servers during startup") }\n')
    } else if (broken) await fs.appendFile(path.join(source, 'index.js'), '\nthrow Error("fixture rejected new servers")\n')
    const file = path.join(catalog, name + '-' + version + '.tgz')
    if (process.env.TSWEB_RELEASE_PACKAGES && !broken) await fs.copyFile(path.join(process.env.TSWEB_RELEASE_PACKAGES, path.basename(file)), file)
    else await tarCreate({ file, cwd: path.dirname(source), gzip: true }, [name])
    const bytes = await fs.readFile(file)
    await fs.writeFile(path.join(catalog, 'market.json'), JSON.stringify({ packages: [{ name, version, url: path.basename(file), sha256: sha(bytes), size: bytes.length, accessApi: 1 }] }))
    await ctx.market.fetchIndex(true)
  }
  assert.equal(canUpdate('servers', ctx.plugins.get('servers')), false)
  const hadSorting = (await fs.readFile(path.join(pluginsDir, 'servers/index.js'), 'utf8')).includes('async reorder(ids)')
  assert.equal((await request('/api/servers/order', { ids: ['b', 'a', 'c'] })).status, hadSorting ? 200 : 404)
  await publish('market', '2.3.3')
  const selfUpdate = await request('/api/market/update', { name: 'market' })
  assert.equal(selfUpdate.status, 200, selfUpdate.text)
  assert.equal(ctx.plugins.get('market').version, '2.3.3')
  const deployed = [], originalDeploy = ctx.market.deployToServers
  ctx.market.deployToServers = async (name, ids) => { deployed.push({ name, ids }); return {} }
  try {
    assert.equal((await request('/api/market/deploy', { name: 'base', serverIds: ['a'] })).status, 200)
    assert.equal((await request('/api/market/deploy', { name: 'base', serverIds: ['missing'] })).status, 403)
    assert.equal((await request('/api/market/deploy', { name: 'base', serverIds: [''] })).status, 403)
    assert.deepEqual(deployed, [{ name: 'base', ids: ['a'] }])
  } finally { ctx.market.deployToServers = originalDeploy }
  const source = ctx.plugins.get('servers').source
  for (const [version, broken] of [['0.1.3', false], ['0.1.4', true], ['0.1.5', 'startup']]) {
    await publish('servers', version, broken)
    assert.equal((await ctx.market.installedOverview()).items.find(p => p.name === 'servers').canUpdate, true)
    const queue = ctx.market.taskQueue
    const enqueued = await queue.enqueue({ name: 'servers', action: 'update' }, await ctx.auth.authenticateToken(token))
    clearTimeout(queue.timer); queue.timer = null
    await queue.pump()
    const job = queue.jobs.at(-1)
    assert.equal(job.state, broken ? 'failed' : 'done', JSON.stringify(job))
    if (broken) assert.match(job.error, /已回滚.*fixture rejected/)
    else assert.equal(job.refreshRequired, true)
    assert.equal(ctx.plugins.get('servers').version, '0.1.3')
    assert.equal(ctx.plugins.get('servers').source, source)
    assert.equal(canUpdate('servers', ctx.plugins.get('servers')), false)
    assert.equal(loader.loaded.get('market').state, 'ready')
    for (const route of ['/api/plugins', '/api/market/tasks', '/api/servers/order']) assert.equal(app.router.stack.filter(layer => layer.route?.path === route && layer.route.methods[route === '/api/servers/order' ? 'post' : 'get']).length, 1, route)
    assert.equal(JSON.parse(await fs.readFile(path.join(dataDir, 'market/tasks.json'), 'utf8')).jobs.at(-1).state, job.state)
    const sorted = await request('/api/servers/order', { ids: ['b', 'c', 'a'] })
    assert.equal(sorted.status, 200, sorted.text)
    assert.ok(!sorted.text.includes('secret-'))
    assert.deepEqual(ctx.servers.servers.map(s => s.id), ['b', 'c', 'a'])
    assert.ok(ctx.servers.servers.every(s => s.token === 'secret-' + s.id && s.updatedAt === 'unchanged'))
    assert.equal(sha(await fs.readFile(path.join(dir, 'src/registry.js'))), coreHash)
    assert.deepEqual(await fs.readdir(path.join(pluginsDir, '.transactions')), [])
    if (broken) await queue.control({ action: 'resume' })
  }
})

test('the unchanged old host recovers an interrupted servers transaction before loading plugins', async t => {
  const dir = await fs.mkdtemp(path.resolve('tmp/servers-crash-recovery-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const pluginsDir = path.join(dir, 'plugins'), registryFile = path.join(dir, 'data/plugins.json')
  const snapshot = { name: 'servers', version: '0.1.1', enabled: true, source: 'builtin', servers: { a: 'no-dll' } }
  const journalDir = path.join(pluginsDir, '.transactions')
  await fs.mkdir(journalDir, { recursive: true })
  await fs.mkdir(path.dirname(registryFile), { recursive: true })
  await fs.writeFile(registryFile, JSON.stringify({ plugins: [{ ...snapshot, version: '0.1.3' }, { name: 'market', version: '2.3.3' }] }))
  for (const name of ['servers', 'servers.bak-test', 'servers.tmp']) await fs.mkdir(path.join(pluginsDir, name))
  await fs.writeFile(path.join(pluginsDir, 'servers/index.js'), 'uncommitted new plugin')
  await fs.writeFile(path.join(pluginsDir, 'servers.bak-test/index.js'), 'previous working plugin')
  await fs.writeFile(path.join(journalDir, 'servers.json'), JSON.stringify({ name: 'servers', backup: 'servers.bak-test', stage: 'servers.tmp', snapshot, keepBackup: false }))
  const { recoverPluginTransactions } = await import(pathToFileURL(path.join(baseline, 'src/plugin-transactions.js')).href)
  await recoverPluginTransactions(pluginsDir, registryFile)
  assert.equal(await fs.readFile(path.join(pluginsDir, 'servers/index.js'), 'utf8'), 'previous working plugin')
  assert.deepEqual(JSON.parse(await fs.readFile(registryFile, 'utf8')).plugins, [snapshot, { name: 'market', version: '2.3.3' }])
  assert.deepEqual((await fs.readdir(pluginsDir)).sort(), ['.transactions', 'servers'])
  assert.deepEqual(await fs.readdir(journalDir), [])
})
