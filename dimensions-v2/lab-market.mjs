// Isolated end-to-end test. Both indexes and the installer inputs live under tmp.
import fs from 'node:fs/promises'
import net from 'node:net'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { randomUUID, randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { connect } from './manage.mjs'
const pluginsRoot = path.resolve(process.env.DIMENSIONS_TEST_PLUGINS || 'plugins')
const { dimensionCommand } = await import(pathToFileURL(path.join(pluginsRoot, 'qq-serve/dimensions.js')))
const [source, first, last] = process.argv.slice(2).map((v) => path.resolve(v))
const work = await fs.mkdtemp(path.resolve('tmp/dim-market-'))
const plugins = work + '/plugins',
  data = work + '/data',
  store = work + '/local',
  base = data + '/dimensions-v2',
  home = base + '/service'
console.log('market lab', work)
const json = (file, obj) => fs.writeFile(file, JSON.stringify(obj), { mode: 0o600 })
const read = async (file) => JSON.parse(await fs.readFile(file))
const wait = async (fn, label, ms = 45000) => {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (await fn()) return
    await delay(300)
  }
  throw Error('timeout ' + label)
}
const port = async () => {
  const s = net.createServer()
  s.listen(0, '127.0.0.1')
  await once(s, 'listening')
  const p = s.address().port
  s.close()
  return p
}
let disposeDirectory
const tasks = []
function child(file, args, opts = {}) {
  const p = spawn(file, args, { ...opts, windowsHide: true, stdio: 'pipe' })
  p.output = ''
  for (const stream of [p.stdout, p.stderr])
    stream.on('data', (b) => (p.output = (p.output + b).slice(-8000)))
  p.stdin.on('error', () => {})
  tasks.push(p)
  return p
}
const server = work + '/game'
const report = { pass: false }
const market = async (release) => {
  await fs.cp(release + '/packages', store + '/packages', { recursive: true })
  await fs.copyFile(release + '/market.json', store + '/market.json')
  return (await read(store + '/market.json')).packages[0].version
}
const ts = await port(),
  game = await port(),
  rest = await port(),
  controlPort = await port(),
  listenPort = await port()
for (const dir of [plugins, base, data + '/market', store, server + '/tshock'])
  await fs.mkdir(dir, { recursive: true })
for (const dir of ['src', 'shared']) await fs.cp(dir, path.join(work, dir), { recursive: true })
for (const name of ['servers', 'accounts', 'market'])
  await fs.cp(path.join(pluginsRoot, name), plugins + '/' + name, {
    recursive: true,
    filter: (f) => !f.endsWith('test'),
  })
for (const file of [
  'bin',
  'x64',
  'TShock.Server.exe',
  'Verification.wld',
  'GeoIP.dat',
  'ServerPlugins/TShockAPI.dll',
])
  await fs.cp(path.join(source, file), server + '/' + file, { recursive: true })
await json(data + '/market/config.json', { localDir: store })
await json(server + '/tshock/config.json', {
  Settings: { ServerPort: game, MaxSlots: 16, AutoSave: false, SaveWorldOnLastPlayerExit: false },
})
const ssc = {
  Settings: {
    Enabled: true,
    ServerSideCharacterSave: 5,
    LogonDiscardThreshold: 250,
    StartingHealth: 100,
    StartingMana: 20,
    StartingInventory: [-15, -13, -16].map((netID) => ({ netID, stack: 1, prefix: 0, favorited: false })),
    WarnPlayersAboutBypassPermission: true,
    KeepPlayerAppearance: false,
  },
}
await json(server + '/tshock/sscconfig.json', ssc)
const relays = []
async function forward(port) {
  const server = net.createServer((client) => {
    const upstream = net.connect(port, '127.0.0.1')
    client.pipe(upstream).pipe(client)
    client.on('error', () => upstream.destroy())
    upstream.on('error', () => client.destroy())
    client.on('close', () => upstream.destroy())
    upstream.on('close', () => client.destroy())
  })
  relays.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server.address().port
}
const tunnel = process.argv.includes('--tunnel')
  ? { game: await forward(game), rest: await forward(rest), callback: await forward(controlPort) }
  : undefined
await json(work + '/install.json', {
  automaticStart: false,
  callbackHost: '127.0.0.2',
  automaticUpdate: true,
  controlPort,
  listenPort,
  fallbackId: 'a',
  worlds: [
    { id: 'a', name: '测试世界', game, rest, directory: server, group: 'shared', tunnel, stopped: true },
  ],
})
const v1 = await market(first)
const host = child(process.execPath, ['dimensions-v2/lab-host.mjs'], {
  env: {
    ...process.env,
    TSWEB_PLUGINS_DIR: plugins,
    TSWEB_DATA_DIR: data,
    TSWEB_INCOMING_DIR: work + '/incoming',
    TSWEB_PORT: String(ts),
    TSWEB_NONINTERACTIVE: '1',
  },
})
let token, rpc, gameServer, watcher, remoteGame, extraId
const request = async (route, body, verb) => {
  const r = await fetch('http://127.0.0.1:' + ts + '/api/' + route, {
    method: verb ?? (body ? 'POST' : 'GET'),
    headers: { 'content-type': 'application/json', authorization: token ? 'Bearer ' + token : '' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90000),
  })
  const obj = await r.json().catch(() => ({}))
  if (!r.ok) throw Error(route + ' ' + r.status + ' ' + String(obj.error || '').slice(0, 200))
  return obj
}
try {
  await wait(() => host.output.includes('http://localhost:'), 'host', 15000)
  token = (
    await request('auth/create-admin', { username: 'operator', password: randomBytes(24).toString('hex') })
  ).token
  await request('market/list?force=1')
  await request('market/install', { name: 'dimensions-v2', installDeps: true })
  assert.deepEqual(await request('dimensions/installation'), { configured: false, bundled: true })
  await request('plugins/dimensions-v2/disable', {})
  await fs.rename(work + '/install.json', base + '/install.json')
  await request('plugins/dimensions-v2/enable', {})
  assert.deepEqual(await request('dimensions/installation'), { configured: true, bundled: true })
  report.wizard = true
  await fs.access(base + '/gateway.json')
  console.log('installed', v1)
  await fs.copyFile(server + '/TShock.Server.exe', server + '/DimensionsLab.Server.exe')
  gameServer = child(
    server + '/DimensionsLab.Server.exe',
    ['-ip', '127.0.0.1', '-port', String(game), '-world', server + '/Verification.wld', '-noupnp'],
    { cwd: server },
  )
  await wait(() => /服务器已启动|Server started/.test(gameServer.output), 'game', 90000)
  watcher = child(process.execPath, ['watch.mjs'], { cwd: home })
  rpc = await connect(pathToFileURL(path.join(home, 'manage.mjs')))
  await wait(
    () =>
      rpc('status').then(
        () => true,
        () => false,
      ),
    'service',
  )
  const old = await request('dimensions/status')
  assert.equal(old.version, v1)
  report.install = old.version
  assert.ok(
    old.population.some((row) => row.id === 'a' && row.online === 0),
    'initial population',
  )
  report.initialPopulation = true
  const blocked = await fetch('http://127.0.0.2:' + controlPort + '/control', { method: 'POST' })
  assert.equal(blocked.status, 403)
  report.callbackIsolated = true
  if (old.connectedPlayers !== undefined) {
    assert.equal(old.maxPlayers, 0)
    const arrivals = Array.from({ length: 64 }, () =>
      net.connect(listenPort, '127.0.0.1').on('error', () => {}),
    )
    try {
      await Promise.all(arrivals.map((s) => once(s, 'connect')))
      const status = await rpc('status')
      assert.ok(status.connectedPlayers > 50, 'legacy global limit')
      report.burst = status.connectedPlayers
    } finally {
      for (const s of arrivals) s.destroy()
    }
    await wait(async () => !(await rpc('status')).connectedPlayers, 'burst cleanup')
  }
  if (process.argv.includes('--advanced')) {
    const { config } = await request('dimensions/config')
    assert.ok(!JSON.stringify(config).includes('bridgeKey'))
    assert.equal((await request('dimensions/workspace')).bridges.a.ready, true)
    assert.deepEqual((await request('dimensions/player-sessions?serverId=a')).players, [])
    assert.ok(Array.isArray((await request('dimensions/accounts')).accounts))
    assert.ok(Array.isArray((await request('dimensions/logs')).logs))
    assert.ok((await request('dimensions/admission?targetId=a')).maxSlots)
    for (const name of ['captcha', 'main-city', 'maintenance'])
      await request('dimensions/' + name + '-worlds')
    config.targets[0].command = 'build'
    config.captchaEnabled = true
    const next = await request('dimensions/config', config, 'PUT')
    assert.equal(next.config.targets[0].command, 'build')
    assert.equal(next.config.captchaEnabled, true)
    await assert.rejects(request('dimensions/config', config, 'PUT'), /409/)
    const quick = await request('dimensions/options')
    await request('dimensions/configure', {
      expectedEpoch: quick.epoch,
      operationId: crypto.randomUUID(),
      policy: { ...quick.policy, chatRate: 4 },
    })
    const after = await request('dimensions/config')
    assert.equal(after.config.identity.chatRate, 4)
    assert.equal(after.config.targets[0].command, 'build')
    assert.equal(after.config.captchaEnabled, true)
    if (tunnel) {
      const t = (await read(home + '/service.json')).config.targets[0]
      assert.equal(t.port, tunnel.game)
      const { probeBridge } = await import('./panel/resources.js')
      const info = await rpc('admin', {
        actor: { usergroup: 'superadmin' },
        action: 'node.status',
        body: { id: t.id },
      })
      await probeBridge(t, t.bridgeKey, { version: info.gameVersion })
      report.forwarding = true
    }
    const policyFile = server + '/tshock/tsweb/dimensions/bridge.json'
    const drift = await read(policyFile)
    drift.Policy.GuestGroup = 'drift'
    await json(policyFile, drift)
    await request('dimensions/reconcile', {})
    assert.equal((await read(policyFile)).Policy.GuestGroup, after.config.identity.guestGroup)
    const revision = (await request('dimensions/config')).config.revision
    const paused = await request('dimensions/process/stop', { revision, confirm: true })
    assert.equal(paused.runtime.phase, 'stopped')
    await assert.rejects(once(net.connect(listenPort, '127.0.0.1'), 'connect'), /ECONNREFUSED/)
    await json(policyFile, drift)
    await request('dimensions/reconcile', {})
    assert.equal((await read(policyFile)).Policy.GuestGroup, after.config.identity.guestGroup)
    const resumed = await request('dimensions/process/start', { revision })
    assert.equal(resumed.runtime.phase, 'running')
    report.pausedSync = true
    report.repair = true
    report.advanced = true
  }
  const owner = { provider: 'onebot', subject: '80000123' }
  const { legacyDirectory } = await import(pathToFileURL(plugins + '/dimensions-v2/legacy-qq.js'))
  const qq = await read(path.join(pluginsRoot, 'qq-serve/package.json'))
  const call = legacyDirectory(
    {
      plugins: { entries: [{ name: 'qq-serve', enabled: true, version: qq.version }] },
      effect(fn) {
        disposeDirectory = fn()
      },
    },
    await read(base + '/gateway.json'),
    (op, data) => rpc('directory', { op, ...data }),
  )
  const { Directory } = await import(pathToFileURL(plugins + '/dimensions-v2/accounts.js'))
  const adapter = Object.create(Directory.prototype)
  Object.assign(adapter, {
    call,
    targets: [{ serverId: 'a', enabled: true, archiveGroupId: 'shared' }],
    identity: { enabled: true, loginMethod: 'password' },
    center: { find: (name) => call('find', { name }) },
  })
  const password = randomBytes(12).toString('hex')
  const a = await request('dimensions/saveAccount', { name: 'Sandbox', password, group: 'default' })
  await request('dimensions/saveAccount', { id: a.id, group: 'guest' })
  await dimensionCommand(adapter, owner, '绑定', ['Sandbox'])
  await dimensionCommand(adapter, owner, '改密码', [randomBytes(12).toString('hex')], {
    privateMessage: true,
  })
  assert.equal((await adapter.owned(owner))[0].id, a.id)
  await assert.rejects(adapter.password({ ...owner, subject: '80000124' }, a.id, password), { status: 403 })
  const list = await request('dimensions/accounts', { query: 'Sandbox' })
  assert.equal(list.accounts[0].group, 'guest')
  assert.ok(!JSON.stringify(list).includes('passwordHash'))
  assert.deepEqual((await request('dimensions/archives/info')).archives, [])
  await assert.rejects(request('dimensions/archives/import', {}), /409/)
  assert.deepEqual(await adapter.pending(owner), [])
  if (qq.version === '2.6.6') assert.throws(() => adapter.confirm('expired', owner), /已过期|未能确认/)
  report.qq = qq.version
  report.accounts = true
  const plan = { id: randomUUID(), ids: ['a'], groups: adapter.automationGroups(['a']) }
  for (const step of ['backup', 'apply', 'restore', 'release']) await adapter.automationArchive(step, plan)
  report.automation = true
  const v2 = await market(last)
  await request('market/list?force=1')
  await request('market/update', { name: 'dimensions-v2', installDeps: true })
  const staged = await request('dimensions/stage', {})
  assert.equal(staged.version, v2)
  assert.equal((await rpc('status')).version, v2)
  assert.equal((await rpc('bridges'))[0].active, v2)
  report.switches = [v2]
  for (const version of [v1, v2]) {
    const current = await request('dimensions/status')
    assert.equal(current.pid, old.pid)
    const r = await request('dimensions/reload', {
      operationId: randomUUID(),
      expectedEpoch: current.epoch,
      version,
    })
    assert.equal(r.stage, 'complete')
    assert.equal((await request('dimensions/status')).version, version)
    assert.equal((await rpc('bridges'))[0].active, version)
    assert.equal((await adapter.owned(owner))[0].id, a.id)
    ;(report.switches ??= []).push(version)
    console.log('online', version)
  }
  if (process.argv.includes('--registered')) {
    let dest = work + '/registered'
    let rp = await port(),
      gp = await port(),
      rt = randomBytes(32).toString('hex')
    const prepareServer = async () => {
      for (const file of [
        'bin',
        'x64',
        'DimensionsLab.Server.exe',
        'Verification.wld',
        'GeoIP.dat',
        'ServerPlugins/TShockAPI.dll',
      ])
        await fs.cp(server + '/' + file, dest + '/' + file, { recursive: true })
      await fs.mkdir(dest + '/tshock')
      await fs.copyFile(
        pluginsRoot + '/file-manager/plugin/FileManager.dll',
        dest + '/ServerPlugins/FileManager.dll',
      )
      await json(dest + '/tshock/config.json', {
        Settings: {
          ServerPort: gp,
          MaxSlots: 16,
          AutoSave: false,
          SaveWorldOnLastPlayerExit: false,
          RestApiEnabled: true,
          RestApiPort: rp,
          RestApiBindAddress: '127.0.0.1',
          ApplicationRestTokens: { [rt]: { Username: 'lab', UserGroupName: 'superadmin' } },
        },
      })
      await json(dest + '/tshock/sscconfig.json', ssc)
    }
    await prepareServer()
    const start = async () => {
      remoteGame = child(
        dest + '/DimensionsLab.Server.exe',
        ['-ip', '127.0.0.1', '-port', String(gp), '-world', dest + '/Verification.wld', '-noupnp'],
        { cwd: dest },
      )
      await wait(() => /服务器已启动|Server started/.test(remoteGame.output), 'registered', 90000)
    }
    await start()
    const { server: node } = await request('servers', {
      name: '额外子服',
      host: '127.0.0.1',
      port: rp,
      token: rt,
    })
    extraId = node.id
    const { config } = await request('dimensions/config')
    const target = {
      name: '额外子服',
      serverId: node.id,
      command: 'additional',
      port: gp,
      sscMode: 'local',
      backupUsers: true,
      allowDirect: true,
    }
    const prepare = (target) => request('dimensions/worlds/prepare', { target, revision: config.revision })
    await assert.rejects(prepare({ ...target, sscMode: 'client' }), /SSC/)
    const job = await prepare(target)
    assert.equal(job.phase, 'deploying')
    assert.ok(!JSON.stringify(job).includes('bridgeKey'))
    assert.equal((await request('dimensions/config')).config.targets.length, 1)
    console.log('provisioned')
    const stopExtra = async () => {
      remoteGame.stdin.write('exit-nosave\n')
      await Promise.race([once(remoteGame, 'exit'), delay(4500, null, { ref: false })])
      if (remoteGame.exitCode === null && !remoteGame.signalCode) {
        const exit = once(remoteGame, 'exit')
        remoteGame.kill()
        await exit
      }
    }
    await stopExtra()
    await start()
    await delay(1300)
    const done = await request('dimensions/worlds/check', { jobId: job.id })
    assert.equal(done.phase, 'complete')
    assert.equal((await request('dimensions/config')).config.targets[1].serverId, node.id)
    assert.equal((await request('dimensions/reconcile', {})).bridges[job.target.id].ready, true)
    assert.equal((await request('dimensions/status')).pid, old.pid)
    await request('dimensions/stage', {})
    await request('servers/' + node.id, { enabled: false }, 'PUT')
    await assert.rejects(request('dimensions/reconcile', {}), /409/)
    assert.equal((await request('dimensions/workspace')).bridges[job.target.id].ready, false)
    await request('servers/' + node.id, { enabled: true }, 'PUT')
    assert.equal((await request('dimensions/reconcile', {})).bridges[job.target.id].ready, true)
    report.registered = true
    if (process.argv.includes('--parity')) {
      const current = async () => (await request('dimensions/config')).config
      const update = async (fn) => {
        console.log('checking', fn.toString().slice(0, 90))
        const cfg = await current()
        fn(cfg, cfg.targets[1])
        return (await request('dimensions/config', cfg, 'PUT')).config
      }
      const bridge = () => read(dest + '/tshock/tsweb/dimensions/bridge.json')
      const route = (await current()).targets[1]
      const sync = () => request('dimensions/reconcile', {})
      const alt = await forward(gp)
      await update((cfg, t) => {
        t.port = alt
        t.allowDirect = false
        t.backupUsers = false
        cfg.centerBaseUrl = 'http://127.0.0.1:' + ts
      })
      await sync()
      let state = (await bridge()).Policy
      assert.equal(state.AllowDirect, false)
      assert.equal(state.BackupUsers, false)
      assert.equal(state.HookBase, 'http://127.0.0.1:' + ts)
      await assert.rejects(
        update((cfg, t) => {
          t.port = game
        }),
      )
      assert.equal((await current()).targets[1].port, alt)
      await update((cfg, t) => {
        t.port = gp
        t.archiveGroupId = 'shared'
        cfg.centerBaseUrl = ''
      })
      await sync()
      assert.equal((await bridge()).Policy.SscMode, 'shared')
      await update((cfg, t) => {
        Object.assign(t, route)
        cfg.identity.enabled = false
      })
      await sync()
      state = (await bridge()).Policy
      assert.equal(state.Managed, false)
      assert.equal(state.SscMode, 'local')
      assert.equal(state.AllowDirect, true)
      assert.equal(state.BackupUsers, true)
      await update((cfg) => {
        cfg.identity.enabled = true
      })
      await sync()
      assert.equal((await bridge()).Policy.Managed, true)
      report.mutableBindings = true
      const nextPort = await port()
      await request('dimensions/process/stop', { revision: (await current()).revision, confirm: true })
      const moved = await update((cfg) => {
        cfg.listenPort = nextPort
      })
      assert.equal(
        (await request('dimensions/process/start', { revision: moved.revision })).runtime.phase,
        'running',
      )
      await request('dimensions/process/stop', { revision: moved.revision, confirm: true })
      const reverted = await update((cfg) => {
        cfg.listenPort = listenPort
      })
      await request('dimensions/process/start', { revision: reverted.revision })
      report.editListener = true
      await update((cfg, t) => {
        t.enabled = false
      })
      await sync()
      assert.equal((await bridge()).Enabled, false)
      await assert.rejects(
        update((cfg, t) => {
          t.enabled = true
          t.port = game
        }),
      )
      await wait(async () => !(await rpc('status')).pendingRevocations, 'undo probe')
      assert.equal((await bridge()).Enabled, false)
      await update((cfg, t) => {
        t.enabled = true
      })
      await sync()
      assert.equal((await bridge()).Enabled, true)
      report.reactivate = true
      const cold = async () => {
        const s = await rpc('status')
        assert.equal(s.pid, old.pid)
        assert.equal(s.connections, 0)
        process.kill(s.pid)
        await wait(
          () =>
            rpc('status').then(
              (r) => r.pid !== old.pid && r.version === v2 && r.listening,
              () => false,
            ),
          'partial startup',
        )
        const resumed = await rpc('status')
        old.pid = resumed.pid
        assert.ok(resumed.bridgeHealth.find((t) => t.id === 'a').ready)
        return resumed
      }
      await stopExtra()
      const isolated = await cold()
      assert.equal(isolated.bridgeHealth.find((t) => t.id === route.id).ready, false)
      report.partialStartup = true
      await update((cfg) => {
        cfg.targets.pop()
      })
      assert.equal((await rpc('status')).pendingRevocations, 1)
      assert.equal((await cold()).pendingRevocations, 1)
      await start()
      await delay(1200)
      await sync()
      assert.equal((await rpc('status')).pendingRevocations, 0)
      assert.equal((await bridge()).Enabled, false)
      const restored = await request('dimensions/worlds/prepare', {
        target,
        revision: (await current()).revision,
      })
      assert.equal(restored.target.id, route.id)
      const final = await request('dimensions/worlds/check', { jobId: restored.id })
      assert.equal(final.phase, 'complete')
      assert.equal((await sync()).bridges[route.id].ready, true)
      assert.equal((await bridge()).Enabled, true)
      report.deferredRevoke = true
      if (process.argv.includes('--rebind')) {
        const primary = remoteGame
        const previous = dest
        dest = work + '/replacement'
        rp = await port()
        gp = await port()
        rt = randomBytes(32).toString('hex')
        await prepareServer()
        await start()
        const replacement = (
          await request('servers', { name: '替换子服', host: '127.0.0.1', port: rp, token: rt })
        ).server
        const change = () =>
          update((cfg, t) => {
            t.serverId = replacement.id
            t.port = gp
          })
        await assert.rejects(change(), /重启新子服/)
        assert.equal((await current()).targets[1].serverId, extraId)
        await stopExtra()
        await start()
        await delay(1200)
        await change()
        assert.equal((await sync()).bridges[route.id].ready, true)
        assert.equal((await read(previous + '/tshock/tsweb/dimensions/bridge.json')).Enabled, false)
        assert.equal((await current()).targets[1].serverId, replacement.id)
        assert.equal((await current()).targets[1].id, route.id)
        await update((cfg, t) => Object.assign(t, route))
        await sync()
        assert.equal((await bridge()).Enabled, false)
        assert.equal((await current()).targets[1].serverId, extraId)
        assert.equal((await read(previous + '/tshock/tsweb/dimensions/bridge.json')).Enabled, true)
        await stopExtra()
        dest = previous
        remoteGame = primary
        report.rebind = true
      }
      if (process.argv.includes('--empty')) {
        const saved = await current()
        await update((cfg) => {
          cfg.targets = []
          cfg.enabled = false
          cfg.fallbackId = ''
        })
        assert.equal((await rpc('status')).listening, false)
        await sync()
        assert.equal((await bridge()).Enabled, false)
        assert.equal((await current()).targets.length, 0)
        assert.equal((await request('dimensions/servers')).servers.find((s) => s.id === 'a').staged, true)
        for (const t of [saved.targets[0], target]) {
          const task = await request('dimensions/worlds/prepare', {
            target: t,
            revision: (await current()).revision,
          })
          await request('dimensions/worlds/check', { jobId: task.id })
        }
        const back = await current()
        assert.equal(back.fallbackId, 'a')
        assert.equal(back.targets[0].entry, true)
        assert.equal(
          (await request('dimensions/process/start', { revision: back.revision })).runtime.phase,
          'running',
        )
        report.batchClear = true
      }
    }
  }
  host.stdin.write('exit\n')
  await wait(() => host.exitCode === 0, 'TSWeb exit', 10000)
  assert.equal((await rpc('status')).pid, old.pid)
  report.independent = true
  // There are no connected players here. Exercise the supervisor only on our own child.
  const session = await rpc('status')
  assert.equal(session.connections, 0)
  assert.equal(session.pid, old.pid)
  process.kill(session.pid)
  await wait(
    () =>
      rpc('status').then(
        (s) => s.pid !== old.pid && s.version === v2,
        () => false,
      ),
    'restart',
  )
  assert.equal((await adapter.owned(owner))[0].id, a.id)
  if (extraId) assert.equal((await rpc('configuration')).config.targets[1].serverId, extraId)
  report.watchdog = true
  await rpc('stop')
  await wait(() => watcher.exitCode === 0, 'planned stop')
  report.pass = true
} catch (e) {
  report.error = e.message
  console.error('failed', e.message)
  console.error(
    host.output
      .split('\n')
      .filter((l) => /dimension|error|失败|异常/i.test(l) && !/token|password|secret|key|授权/i.test(l))
      .slice(-9)
      .join('\n')
      .slice(-660),
  )
  if (watcher)
    console.error(
      (await fs.readFile(home + '/service.log', 'utf8').catch(() => ''))
        .split('\n')
        .filter((l) => /Error|exit/.test(l))
        .slice(-4)
        .join(' ')
        .slice(0, 220),
    )
  process.exitCode = 1
} finally {
  for (const relay of relays) relay.close()
  await disposeDirectory?.()
  if (watcher && watcher.exitCode === null && rpc) await rpc('stop').catch(() => {})
  if (remoteGame?.exitCode === null) remoteGame.stdin.write('exit-nosave\n')
  if (gameServer) gameServer.stdin.write('exit-nosave\n')
  for (const t of tasks.reverse())
    if (t.exitCode === null && !t.signalCode) {
      if (t === host) t.stdin.write('exit\n')
      await Promise.race([once(t, 'exit'), delay(4500, null, { ref: false })])
      if (t.exitCode === null && !t.signalCode) {
        const end = once(t, 'exit')
        t.kill()
        await end
      }
    }
  report.exited = tasks.every((t) => t.exitCode !== null || t.signalCode)
  await json(work + '/result.json', report)
  console.log(report)
}
