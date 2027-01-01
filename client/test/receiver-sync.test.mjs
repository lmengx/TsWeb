import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { spawnSync, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { TshockService, ConnectionService } from './rest-transport-fixture.mjs'
import { pushPlugin } from '../../src/push.js'
import { PluginRegistryService } from '../../src/registry.js'
import { PluginSync } from '../../src/plugin-sync.js'
import { assemblyIdentity } from '../../plugins/init/receiver-files.js'
import { verifySetup } from '../../plugins/init/readiness.js'

test('actual receiver replaces plugins, preserves data, verifies releases and restores failed/crashed updates', { timeout: 300000 }, async t => {
  const root = fileURLToPath(new URL('../../', import.meta.url))
  await mkdir(path.join(root, 'tmp'), { recursive: true })
  const dir = await mkdtemp(path.join(root, 'tmp/receiver-sync-'))
  const cleanups = []
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup()
    await rm(dir, { recursive: true, force: true })
  })
  const xml = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  const files = ['plugins/tsweb-host/TsWebHost.cs', 'plugins/tsweb-host/RestTransport.cs', 'client/test/fixtures/rest-api.cs', 'plugins/tsweb-host/PluginSync.cs', 'plugins/tsweb-host/PluginReleaseStore.cs', 'client/test/fixtures/host-sync.cs']
  const project = path.join(dir, 'RuntimeChecks.csproj')
  await writeFile(project, `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable><EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup><ItemGroup>${files.map(f => `<Compile Include="${xml(path.join(root, f))}" />`).join('')}<Reference Include="HttpServer"><HintPath>${xml(path.resolve(process.env.TsWebApiDir || process.env.TSWEB_API_DIR || path.resolve(root, '../../TsWeb/plugin/api'), 'HttpServer.dll'))}</HintPath></Reference><PackageReference Include="Newtonsoft.Json" Version="13.0.3" /></ItemGroup></Project>`)
  function run(args) {
    const result = spawnSync('dotnet', args, { encoding: 'utf8', timeout: 240000, cwd: root })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    return result.stdout
  }
  run(['build', project, '-c', 'Release', '-v', 'quiet', '--nologo'])
  const dlls = []
  for (const name of ['first', 'second', 'broken']) {
    const fixture = path.join(dir, name)
    await mkdir(fixture)
    // Exercise multiple full-size HTTP chunks with a valid, loadable assembly.
    await writeFile(path.join(fixture, 'payload.bin'), Buffer.alloc(150000, 9))
    await writeFile(path.join(fixture, 'Business.csproj'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><AssemblyName>Business</AssemblyName><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><Reference Include="RuntimeChecks"><HintPath>${xml(path.join(dir, 'bin/Release/net9.0/RuntimeChecks.dll'))}</HintPath></Reference></ItemGroup></Project>`)
    await writeFile(path.join(fixture, 'Business.cs'), `using TerrariaApi.Server;
      [ApiVersion(2, 1)] public class BusinessPlugin(Terraria.Main game) : TerrariaPlugin(game) {
        private bool active;
        public override void Initialize() { active = true; FixtureState.Active.Add("${name}"); FixtureState.Initializations++; FixtureState.Thread = Environment.CurrentManagedThreadId; ${name === 'broken' ? 'throw new Exception("broken initialization");' : ''} }
        protected override void Dispose(bool disposing) { if(active) { FixtureState.Active.Remove("${name}"); active=false; } }
      }`)
    const fixtureProject = path.join(fixture, 'Business.csproj')
    await writeFile(fixtureProject, (await readFile(fixtureProject, 'utf8')).replace('</Project>', '<ItemGroup><EmbeddedResource Include="payload.bin" /></ItemGroup></Project>'))
    run(['build', path.join(fixture, 'Business.csproj'), '-c', 'Release', '-v', 'quiet', '--nologo'])
    dlls.push(path.join(fixture, 'bin/Release/net9.0/Business.dll'))
  }
  const output = run([path.join(dir, 'bin/Release/net9.0/RuntimeChecks.dll'), dir, ...dlls])
  assert.match(output, /receiver sync checks passed/)
  await protocolChecks(t, dir, dlls, cleanups)
})

async function protocolChecks(t, dir, dlls, cleanups) {
  const root = path.join(dir, 'protocol')
  const pluginsDir = path.join(root, 'plugins'), dataDir = path.join(root, 'data')
  await mkdir(path.join(pluginsDir, 'base/plugin'), { recursive: true })
  const manifest = path.join(pluginsDir, 'base/package.json')
  await writeFile(manifest, JSON.stringify({ name: 'base', version: '9.0.0', tsweb: { dll: ['./plugin/*.dll'] } }))
  const file = path.join(pluginsDir, 'base/plugin/Business.dll')
  await writeFile(file, await readFile(dlls[0]))
  const ctx = new Context()
  const servers = { servers: [], list: async () => servers.servers, getRaw: id => servers.servers.find(server => server.id === id) }
  ctx.provide('paths', { pluginsDir, dataDir })
  ctx.provide('servers', servers)
  const tshock = new TshockService(ctx), connection = new ConnectionService(ctx)
  connection.tshock = tshock
  connection.servers = servers
  const handle = ctx.plugin(pushPlugin)
  await handle.await()
  const registry = new PluginRegistryService(ctx)
  registry.servers = servers
  registry.push = ctx.push
  const uploadErrors = []
  const originalSend = ctx.push.send.bind(ctx.push)
  ctx.push.send = async (...args) => {
    try { return await originalSend(...args) }
    catch (error) { uploadErrors.push(error.stack); throw error }
  }
  registry.entries = [{ name: 'base', version: '9.0.0', enabled: true, dlls: [{ glob: './plugin/*.dll' }] }]
  const sync = registry.sync = new PluginSync(registry)
  ctx.on('push/report', report => sync.report(report))
  ctx.on('push/ack', ack => sync.ack(ack))
  ctx.on('push/connected', () => sync.poke())
  const child = spawn('dotnet', [path.join(dir, 'bin/Release/net9.0/RuntimeChecks.dll'), root, ...dlls, 'rest'],
    { stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', chunk => { output += chunk })
  child.stderr.on('data', chunk => { output += chunk })
  const exited = new Promise(resolve => child.once('exit', code => resolve(code)))
  cleanups.push(async () => {
    sync.stop()
    if (tshock.getServerInstance('game')) connection.disconnect('game')
    await handle.dispose()
    await writeFile(path.join(root, 'protocol-stop'), '')
    const code = await exited
    assert.equal(code, 0, output)
  })
  async function until(predicate) {
    const deadline = Date.now() + 15000
    while (!predicate()) {
      assert.equal(child.exitCode, null, output)
      assert.ok(Date.now() < deadline, `protocol timed out: ${JSON.stringify(registry.entries[0].sync)} ${uploadErrors.join("; ")} ${output}`)
      await new Promise(resolve => setTimeout(resolve, 10))
    }
  }
  await until(() => /protocol-ready:(\d+)/.test(output))
  const port = Number(/protocol-ready:(\d+)/.exec(output)[1])
  const base = `http://127.0.0.1:${port}`
  const raw = { id: 'game', host: '127.0.0.1', port, token: 'test-token', enabled: true }
  servers.servers.push(raw)
  tshock.registerServer(raw)
  // Native REST and SSE share one port; untrusted handshakes cannot create a session.
  for (const token of ['', 'invalid', 'read-only']) {
    const response = await fetch(`${base}/tsweb/stream?serverId=game&hookBase=http://127.0.0.1:1&token=${token}`)
    assert.ok([401, 403].includes(response.status), `unauthorized stream ${token}: ${response.status}`)
    assert.equal(ctx.push.hasChannel('game'), false)
    const upload = await fetch(`${base}/tsweb/plugins/task?token=${token}`, { method: 'POST', body: new URLSearchParams({ data: 'bad' }) })
    assert.ok([401, 403].includes(upload.status))
  }
  const expected = assemblyIdentity(await readFile(path.join(dir, 'bin/Release/net9.0/RuntimeChecks.dll')))
  const input = { host: raw.host, port: raw.port, apiKey: raw.token }
  const setup = { servers, tshock, plugins: registry }
  assert.equal((await verifySetup(setup, input, expected, { timeout: 0 })).success, false)
  assert.equal((await connection.connect('game')).success, true)
  sync.start()
  const state = () => registry.entries[0].sync?.game
  const added = await verifySetup(setup, input, expected, { timeout: 15000, interval: 20 })
  assert.equal(added.ready, true, JSON.stringify(added))
  assert.equal(servers.servers.length, 1, 'onboarding retries reuse the existing server')
  await until(() => state()?.phase === 'synced')
  const receiver = tshock.getServerInstance('game').receiverIdentity
  assert.equal(receiver.version, '2.3.5.0')
  assert.equal(receiver.instances, 1)
  assert.equal(receiver.moduleId, assemblyIdentity(await readFile(path.join(dir, 'bin/Release/net9.0/RuntimeChecks.dll'))).moduleId)
  const original = state().runningHash
  const activeSession = ctx.push.session('game')
  assert.equal((await fetch(`${base}/tsweb/plugins/task?token=test-token`)).status, 405)
  for (const form of [
    { sessionId: activeSession, transferId: 'bad', part: '0', parts: '1', data: 'bad' },
    { sessionId: activeSession, transferId: crypto.randomUUID(), part: '1', parts: '2', data: 'e30=' },
    { sessionId: activeSession, transferId: crypto.randomUUID(), part: '0', parts: '1', data: '!not-base64!' },
  ]) {
    const response = await fetch(`${base}/tsweb/plugins/task?token=test-token`, { method: 'POST', body: new URLSearchParams(form) })
    assert.equal(response.status, 400)
  }
  registry.entries[0].version = '0.1.0'
  await writeFile(manifest, JSON.stringify({ name: 'base', version: '0.1.0', tsweb: { dll: ['./plugin/*.dll'] } }))
  await writeFile(file, await readFile(dlls[1]))
  await sync.tick()
  await until(() => state()?.phase === 'synced' && state().runningHash !== original)
  assert.equal(state().runningHash, state().desiredHash)
  // An acknowledgement lost at the application boundary must be recovered by a fresh inventory.
  await writeFile(file, await readFile(dlls[0]))
  const realAck = sync.ack.bind(sync)
  let droppedAck = false
  sync.ack = async () => { droppedAck = true }
  await sync.tick()
  await until(() => droppedAck)
  sync.ack = realAck
  await ctx.push.send('game', 'plugin.inventory', { protocol: 2, sessionId: ctx.push.session('game') })
  // The old pending operation times out; inventory will then confirm the actual running bytes.
  state().task.deadline = 0
  await sync.tick()
  await until(() => state()?.phase === 'synced' && state().runningHash === original)
  assert.equal(state().installedHash, original)
  const oldSession = ctx.push.session('game')
  connection.disconnect('game')
  assert.equal(ctx.push.hasChannel('game'), false)
  assert.equal((await verifySetup(setup, input, expected, { timeout: 0 })).success, false)
  assert.equal((await connection.connect('game')).success, true)
  await until(() => ctx.push.session('game') && ctx.push.session('game') !== oldSession && state()?.phase === 'synced')
  const stale = await fetch(`${base}/tsweb/plugins/task?token=test-token`, { method: 'POST', body: new URLSearchParams({ sessionId: oldSession, data: 'bad' }) })
  assert.equal(stale.status, 409)
  // Withdrawal must remove the actual game DLL, not only the panel record.
  await sync.exclude('base', 'game')
  await until(() => state()?.phase === 'unloaded')
  assert.equal(state().runningHash, null)
  assert.equal(state().installedHash, null)
  // SSE revalidates native authorization; a revoked token cannot keep a channel.
  await fetch(`${base}/fixture/revoke`)
  await until(() => !ctx.push.hasChannel('game'))
}
