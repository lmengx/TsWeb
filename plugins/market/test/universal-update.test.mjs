import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import express from 'express'
import { Context } from '@deepseek-ai/cordis'
import { c as tarCreate } from 'tar'

const archived = 'dist/releases/20261031-receiver-hotreplace-r15/tsweb-0.1.1-win-lite-x64'
const baseline = path.resolve(process.env.TSWEB_BASELINE_ROOT || (await fs.stat(archived).catch(() => null) ? archived : '.'))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const releaseIndex = process.env.TSWEB_RELEASE_PACKAGES ? JSON.parse(await fs.readFile(path.join(process.env.TSWEB_RELEASE_PACKAGES, '../market.json'))) : null
const versionOf = (name, fallback) => releaseIndex?.packages.find(p => p.name === name)?.version || fallback
async function hashSources(root) {
  const files = (await fs.readdir(root, { recursive: true })).sort(), hashes = {}
  for (const file of files) if ((await fs.stat(path.join(root,file))).isFile()) hashes[file] = sha(await fs.readFile(path.join(root,file)))
  return hashes
}
const sourceFilter = file => !['test', 'node_modules', 'bin', 'obj'].some(part => file.split(path.sep).includes(part)) && !['.png', '.jpg', '.gif'].includes(path.extname(file))

test('unchanged old host upgrades market then every builtin with authenticated queue and rollback', { timeout: 180000 }, async t => {
  const dir = await fs.mkdtemp(path.resolve('tmp/existing-servers-update-'))
  const pluginsDir = path.join(dir, 'plugins'), dataDir = path.join(dir, 'data'), catalog = path.join(dir, 'catalog')
  await fs.mkdir(catalog, { recursive: true })
  await fs.cp(path.join(baseline, 'src'), path.join(dir, 'src'), { recursive: true })
  await fs.cp(path.resolve('shared'), path.join(dir, 'shared'), { recursive: true })
  const sourceHashes = await hashSources(path.join(dir,'src'))
  await fs.writeFile(path.join(dir, 'package.json'), '{"type":"module"}')
  for (const name of ['servers', 'accounts', 'web', 'data-items', 'data-projectiles', 'base']) await fs.cp(path.join(baseline, 'plugins', name), path.join(pluginsDir, name), { recursive: true, filter: sourceFilter })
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
  for (const name of ['web', 'data-items', 'data-projectiles', 'base']) { await loader.enable(name); await loader.loaded.get(name).handle.await() }
  const { pushPlugin } = await import(pathToFileURL(path.join(dir, 'src/push.js')).href)
  push = ctx.plugin(pushPlugin); await push.await()
  await ctx.plugin(registryPlugin).await()
  await ctx.plugins.installFromDir('market', { enable: true })
  await loader.loaded.get('market').handle.await()
  await ctx.auth.createAccount('owner', 'test-password', 'superadmin')
  await ctx.auth.createAccount('legacy', 'test-password', 'subadmin', { serverId: 'a', extraServerIds: ['b'], extraPermissions: ['base.ui.player-tools'] })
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
      code = code.replace('export async function apply(', 'async function originalApply(').replace('export function apply(', 'function originalApply(')
      await fs.writeFile(file, code + '\nexport async function apply(ctx, options) { const dispose = await originalApply(ctx, options); if (typeof dispose === "function") ctx.effect(() => dispose); throw Error("fixture rejected new servers during startup") }\n')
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
  await publish('market', versionOf('market', '2.3.3'))
  const selfUpdate = await request('/api/market/update', { name: 'market' })
  assert.equal(selfUpdate.status, 200, selfUpdate.text)
  assert.equal(ctx.plugins.get('market').version, versionOf('market', '2.3.3'))
  const builtinNames = ['accounts', 'servers', 'data-items', 'data-projectiles', 'base']
  const contractIds = [...ctx.auth.access.contracts.keys()].sort()
  const oldSources = Object.fromEntries(builtinNames.map(name => [name, ctx.plugins.get(name).source]))
  for (const name of builtinNames) {
    const version = versionOf(name, name === 'accounts' ? '0.2.1' : name === 'web' ? '2.0.13' : name === 'servers' ? '0.1.3' : name === 'base' ? '2.4.2' : '1.0.1')
    for (const broken of [false, true, 'startup']) {
      await publish(name, broken ? version + (broken === true ? '-bad-import' : '-bad-startup') : version, broken)
      const queue = ctx.market.taskQueue
      await queue.enqueue({ name, action: 'update' }, await ctx.auth.authenticateToken(token))
      clearTimeout(queue.timer); queue.timer = null
      await queue.pump()
      const job = queue.jobs.at(-1)
      assert.equal(job.state, broken ? 'failed' : 'done', JSON.stringify(job))
      if (broken) assert.match(job.error, /已回滚.*fixture rejected/)
      assert.equal(ctx.plugins.get(name).version, version, name)
      assert.equal(ctx.plugins.get(name).source, oldSources[name], name)
      assert.equal(loader.loaded.get(name).state, 'ready', name)
      assert.equal(loader.loaded.get('market').state, 'ready')
      assert.equal((await ctx.auth.authenticateToken(token)).username, 'owner')
      assert.deepEqual([...ctx.auth.access.contracts.keys()].sort(), contractIds)
      for (const route of ['/api/plugins', '/api/market/tasks', '/api/me', '/api/auth/accounts']) {
        assert.equal(app.router.stack.filter(layer => layer.route?.path === route && layer.route.methods.get).length, 1, route)
      }
      assert.equal(sha(await fs.readFile(path.join(dir, 'src/registry.js'))), coreHash)
      assert.deepEqual(await fs.readdir(path.join(pluginsDir, '.transactions')), [])
      assert.equal(JSON.parse(await fs.readFile(path.join(dataDir, 'market/tasks.json'), 'utf8')).jobs.at(-1).state, job.state)
      if (broken) await queue.control({ action: 'resume' })
    }
  }
  const webBefore = { ...ctx.plugins.get('web') }
  const webHandle = loader.loaded.get('web').handle
  const backendFiles = ['index.js', 'package.json']
  const webBackend = await Promise.all(backendFiles.map(file => fs.readFile(path.join(pluginsDir, 'web', file))))
  const webVersion = versionOf('web', '2.0.14')
  await publish('web', webVersion)
  const queue = ctx.market.taskQueue
  await queue.enqueue({ name: 'web', action: 'update' }, await ctx.auth.authenticateToken(token))
  clearTimeout(queue.timer); queue.timer = null
  assert.equal(queue.jobs.at(-1).action, 'host-ui')
  await queue.pump()
  assert.equal(queue.jobs.at(-1).state, 'done', JSON.stringify(queue.jobs.at(-1)))
  assert.equal(queue.jobs.at(-1).refreshRequired, true)
  assert.equal(ctx.plugins.get('web').version, webBefore.version)
  assert.equal(ctx.plugins.get('web').source, webBefore.source)
  assert.equal(loader.loaded.get('web').handle, webHandle)
  for (const [i, file] of backendFiles.entries()) assert.deepEqual(await fs.readFile(path.join(pluginsDir, 'web', file)), webBackend[i])
  const front = ctx.market.hostUiState()
  assert.equal(front.version, webVersion)
  assert.ok(await fs.stat(path.join(front.backup, 'index.html')))
  const webListed = (await ctx.market.list()).find(p => p.name === 'web')
  assert.equal(webListed.installedVersion, webVersion)
  assert.equal(webListed.hasUpdate, false)
  assert.equal(typeof ctx.auth.authenticateActor, 'function')
  assert.equal((await ctx.auth.getAccount('owner')).permissionVersion, 2)
  const migrated = await ctx.auth.getAccount('legacy')
  assert.equal(migrated.permissionVersion, 2)
  assert.equal(migrated.legacyPermissionState.role, 'subadmin')
  assert.ok(migrated.serverPermissions.a.includes('base.ui.player-tools'))
  assert.ok(migrated.serverPermissions.b.includes('base.ui.player-tools'))
  assert.equal(migrated.serverPermissions.c, undefined)
  await ctx.auth.updateRole('legacy','subadmin',null,{ globalPermissions: [], serverPermissions: { a:['base.ui.players'], b:['base.ui.terminal'] } })
  const scoped = await ctx.auth.authenticateToken(await ctx.auth.issueToken(await ctx.auth.getAccount('legacy')))
  for (const [module, id, expected] of [['base.players','a',true],['base.players','b',false],['base.terminal','b',true],['base.terminal','a',false]])
    assert.equal(ctx.auth.access.hasModule(scoped,ctx.auth.access.module(module),id),expected)
  assert.deepEqual(await hashSources(path.join(dir,'src')),sourceHashes)
  const port = http.address().port
  const expectedVersions = Object.fromEntries(builtinNames.map(name => [name,ctx.plugins.get(name).version]))
  for (const fiber of [...(ctx.registry.get(registryPlugin)?.fibers || [])]) await fiber.dispose()
  await push.dispose(); push = null
  for (const name of [...loader.loaded.keys()].reverse()) await loader.disable(name)
  http.closeAllConnections(); await new Promise(resolve => http.close(resolve)); http = null
  const env = { ...process.env, TSWEB_PORT: String(port), TSWEB_PLUGINS_DIR: pluginsDir, TSWEB_DATA_DIR: dataDir, TSWEB_HOST_DLL: path.join(baseline,'resources/TsWebHost.dll'), TSWEB_NONINTERACTIVE:'1' }
  const child = spawn(process.execPath,[path.join(dir,'src/index.js')],{cwd:dir,env,stdio:['pipe','pipe','pipe'],windowsHide:true})
  let output = ''; child.stdout.on('data',b => {output += b}); child.stderr.on('data',b => {output += b})
  const exited = new Promise(resolve => child.once('exit',resolve))
  t.after(async() => { if(child.exitCode === null) child.kill(); await exited })
  let restarted
  for(let i=0;i<200;i++) {
    try { const res=await fetch('http://127.0.0.1:'+port+'/api/plugins',{headers:{Authorization:'Bearer '+token}}); if(res.ok) {restarted=await res.json();break} } catch {}
    if(child.exitCode !== null) break
    await new Promise(resolve => setTimeout(resolve,50))
  }
  assert.ok(restarted,output)
  for(const name of builtinNames) assert.equal(restarted.plugins.find(p => p.name===name)?.version,expectedVersions[name],name)
  assert.equal(restarted.plugins.find(p => p.name === 'web')?.version, webBefore.version)
  const restartedMarket = await (await fetch('http://127.0.0.1:' + port + '/api/market/list', { headers: { Authorization: 'Bearer ' + token } })).json()
  assert.equal(restartedMarket.hostUi.version, webVersion)
  assert.equal(restartedMarket.plugins.find(p => p.name === 'web').installedVersion, webVersion)
  assert.equal(restartedMarket.plugins.find(p => p.name === 'web').hasUpdate, false)
  assert.deepEqual(await hashSources(path.join(dir,'src')),sourceHashes)
  child.kill(); await exited

})

