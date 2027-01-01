import fs from 'node:fs/promises'
import { openSync, closeSync } from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import crypto from 'node:crypto'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const arg = name => process.argv[process.argv.indexOf(name) + 1]
assert.ok(process.argv.includes('--allow-game-processes'), 'Explicit --allow-game-processes is required')
for (const name of ['--tshock-dir', '--release-dir', '--world']) assert.ok(process.argv.includes(name), name + ' is required')
const source = path.resolve(arg('--tshock-dir')), release = path.resolve(arg('--release-dir'))
const preworld = process.argv.includes('--preworld')
const work = await fs.mkdtemp(path.resolve('tmp/packaged-hotload-'))
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const children = [], outputs = new Map()
const running = child => child.exitCode === null && child.signalCode === null
async function ps(source, input) {
  const blob = Buffer.from(JSON.stringify(input), 'utf8').toString('base64')
  const script = "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.Encoding]::UTF8;$d=([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + blob + "'))|ConvertFrom-Json);" + source
  const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, timeout: 15000 })
  return JSON.parse(stdout.trim())
}
async function startConsole(exe, args, cwd) {
  const snapshot = await ps("$env:DOTNET_EnableDiagnostics='0';$s=New-Object Diagnostics.ProcessStartInfo;$s.FileName=$d.exe;$s.WorkingDirectory=$d.cwd;$s.Arguments=$d.arguments;$s.UseShellExecute=$true;$s.WindowStyle='Hidden';$p=[Diagnostics.Process]::Start($s);@{pid=$p.Id;startedAt=$p.StartTime.ToUniversalTime().Ticks.ToString()}|ConvertTo-Json -Compress", { exe, cwd, arguments: args.map(value => '"' + value.replaceAll('"', '\\"') + '"').join(' ') })
  const probe = async input => {
    const text = await ps("Add-Type -Path $d.fixture;[TsWebHotloadTestConsole]::Operate([uint32]$d.pid,$d.input)|ConvertTo-Json -Compress", { fixture: path.resolve('scripts/fixtures/hotload-console.cs'), pid: snapshot.pid, input })
    outputs.set('game', text); return text
  }
  const child = { ...snapshot, exitCode: null, signalCode: null, probe,
    async kill() {
      await ps("$p=Get-Process -Id $d.pid -ErrorAction SilentlyContinue;if($p){if($p.Path -ine $d.exe -or $p.StartTime.ToUniversalTime().Ticks.ToString() -ne $d.startedAt){throw 'Owned process identity changed'};Stop-Process -Id $d.pid -Force;$p.WaitForExit(5000)|Out-Null};$true|ConvertTo-Json", { ...snapshot, exe })
      child.exitCode = 0
    } }
  children.push(child); outputs.set('game', '')
  return child
}
async function freePort() {
  const server = net.createServer()
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const port = server.address().port
  await new Promise(resolve => server.close(resolve))
  return port
}
async function listening(port) {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port })
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('error', () => resolve(false))
    socket.setTimeout(800, () => { socket.destroy(); resolve(false) })
  })
}
function start(name, exe, args, cwd, env, inputFile) {
  const input = inputFile ? openSync(inputFile, 'r') : 'pipe'
  const child = spawn(exe, args, { cwd, env, windowsHide: true, stdio: [input, 'pipe', 'pipe'] })
  if (inputFile) { closeSync(input); child.inputFile = inputFile }
  children.push(child); outputs.set(name, '')
  const append = data => outputs.set(name, (outputs.get(name) + data.toString()).slice(-200000))
  child.stdout.on('data', append); child.stderr.on('data', append); child.on('error', append)
  return child
}
async function sendInput(child, text) {
  if (child.probe) await child.probe(text)
  else if (child.inputFile) await fs.appendFile(child.inputFile, text)
  else child.stdin.write(text)
}
async function until(fn, timeout = 60000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const exited = children.find(child => !running(child))
    if (exited) throw new Error('Owned child exited: ' + exited.pid)
    if (await fn()) return
    await delay(200)
  }
  throw new Error('Verification timeout; inspect logs in ' + work)
}
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(TSWEB_|DOTNET_STARTUP_HOOKS$|CORECLR_|COR_|NODE_OPTIONS$|NODE_PATH$)/i.test(key)))
const evidence = { at: new Date().toISOString(), release, work, cases: [] }
let secrets = [], blocker
try {
  const game = path.join(work, 'game')
  await fs.cp(source, game, { recursive: true })
  assert.equal((await fs.readdir(path.join(game, 'ServerPlugins'))).some(name => /^TsWebHost/i.test(name)), false, 'Source must have no preinstalled Host')
  await fs.mkdir(path.join(game, 'worlds'), { recursive: true })
  const world = path.join(game, 'worlds/HotloadVerification.wld')
  await fs.copyFile(path.resolve(arg('--world')), world)
  const serverConfig = path.join(game, 'isolated-server.txt')
  await fs.writeFile(serverConfig, 'worldpath=' + path.dirname(world) + '\nlanguage=en-US\n')
  const inputFile = preworld ? path.join(work, 'game-input.txt') : undefined
  if (inputFile) await fs.writeFile(inputFile, '')
  const gamePort = await freePort(), restPort = await freePort(), panelPort = await freePort()
  const configFile = path.join(game, 'tshock/config.json')
  await fs.mkdir(path.dirname(configFile), { recursive: true })
  const config = JSON.parse(await fs.readFile(configFile, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error
    return '{"Settings":{}}'
  }))
  Object.assign(config.Settings, { RestApiEnabled: false, RestApiPort: restPort === 1 ? 2 : restPort - 1, RestApiBindAddress: '127.0.0.1', ApplicationRestTokens: {} })
  await fs.writeFile(configFile, JSON.stringify(config, null, 2))
  const exe = path.join(game, 'TShock.Server.exe')
  const gameArgs = ['-ip', '127.0.0.1', '-port', String(gamePort), '-config', serverConfig, ...(preworld ? [] : ['-world', world]), '-noupnp', '-configpath', path.join(game, 'tshock'), '-rest-enabled', 'false', '-rest-port', String(restPort)]
  const gameChild = preworld ? await startConsole(exe, gameArgs, game) : start('game', exe, gameArgs, game, { ...cleanEnv, DOTNET_EnableDiagnostics: '0' })
  if (preworld) {
    await until(async () => /选择世界|選擇世界|Choose World/i.test(await gameChild.probe(null)))
    assert.ok(!outputs.get('game').includes('2\t\t'), 'Menu must list ONLY the isolated copied world')
  }
  else await until(() => listening(gamePort))
  assert.equal(await listening(restPort), false)
  if (process.argv.includes('--rest-conflict')) {
    blocker = net.createServer()
    await new Promise((resolve, reject) => { blocker.once('error', reject); blocker.listen(restPort, '127.0.0.1', resolve) })
  }
  const panelExe = process.argv.includes('--node') ? path.resolve(arg('--node')) : path.join(release, 'runtime/node.exe')
  start('panel', panelExe, ['src/index.js'], release, { ...cleanEnv, TSWEB_PORT: String(panelPort), TSWEB_DATA_DIR: path.join(work, 'panel-data'), TSWEB_INCOMING_DIR: path.join(work, 'incoming'), TSWEB_PLUGINS_DIR: path.join(release, 'plugins'), TSWEB_HOST_DLL: path.join(release, 'resources/TsWebHost.dll'), TSWEB_NONINTERACTIVE: '1' })
  const origin = `http://127.0.0.1:${panelPort}`
  await until(async () => { try { return (await fetch(origin + '/api/setup/check', { signal: AbortSignal.timeout(1000) })).ok } catch { return false } })
  let bearer
  async function post(route, body) {
    const reply = await fetch(origin + route, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) })
    assert.equal(reply.status, 200, route + ': ' + await reply.clone().text())
    return reply.json()
  }
  const admin = await post('/api/auth/create-admin', { username: 'isolated-hotload-admin', password: crypto.randomBytes(32).toString('base64url') })
  bearer = admin.token; secrets.push(bearer)
  await until(async () => (await fetch(origin + '/api/setup/platform', { headers: { Authorization: 'Bearer ' + bearer }, signal: AbortSignal.timeout(2000) })).ok)
  const scanResponse = await fetch(origin + '/api/setup/probe?name=TShock.Server.exe', { headers: { Authorization: 'Bearer ' + bearer }, signal: AbortSignal.timeout(30000) })
  assert.equal(scanResponse.status, 200)
  const scan = await scanResponse.json()
  const selected = scan.instances?.find(instance => instance.pid === gameChild.pid)
  assert.ok(selected, 'Actual scanner must discover the owned game PID')
  assert.equal(path.win32.resolve(selected.path).toLowerCase(), path.win32.resolve(exe).toLowerCase())
  evidence.scanner = { pid: selected.pid, exactPathMatched: true }
  console.log('[hotload] original game running without REST or preinstalled Host; calling packaged onboarding')
  const input = { processPath: exe, pid: gameChild.pid }
  const [result, duplicate] = await Promise.all([post('/api/setup/auto-read', input), post('/api/setup/auto-read', input)])
  if (result.tokenKey) secrets.push(result.tokenKey)
  assert.equal(result.needsRestart, false)
  assert.equal(result.hotload.operationId, duplicate.hotload.operationId, 'Concurrent clicks must share one activation')
  assert.equal(gameChild.exitCode, null)
  assert.equal(await listening(gamePort), !preworld)
  if (blocker) {
    assert.equal(result.success, false, JSON.stringify(result))
    assert.equal(result.hotload.phase, 'activation-failed', JSON.stringify(result))
    const repeated = await post('/api/setup/auto-read', input)
    assert.equal(repeated.hotload.operationId, result.hotload.operationId)
    evidence.cases.push({ case: 'occupied REST port', rejectedWithoutRestart: true, noAutomaticRetry: true, pid: gameChild.pid, hotload: result.hotload })
  } else {
    assert.equal(result.success, true, JSON.stringify(result))
    assert.equal(result.restart.available, false)
    assert.equal(result.hotload.phase, 'host-ready')
    assert.equal(result.hotload.receiverInstances, 1)
    assert.equal(result.hotload.initializedOnGameThread, !preworld)
    assert.equal(result.hotload.activatedBeforeWorld, preworld)
    assert.equal(result.restPort, restPort, 'Runtime CLI override must win')
    const manifest = JSON.parse(await fs.readFile(path.join(release, 'resources/hotload/manifest.json'), 'utf8'))
    assert.equal(result.hotload.receiverModuleId, manifest.receiver.moduleId)
    let verification
    await until(async () => {
      verification = await post('/api/setup/auto-verify', { host: result.connectHost, port: result.restPort, apiKey: result.tokenKey, name: 'Isolated packaged hotload' })
      return verification.success === true && verification.ready === true
    }, 90000)
    const shipped = await fs.readFile(path.join(release, 'plugins/base/plugin/Base.dll'))
    const arrived = await fs.readFile(path.join(game, 'ServerPlugins/tsweb/Base.dll'))
    assert.ok(shipped.equals(arrived), 'Base bytes must match packaged DLL')
    const endpoints = {}
    async function api(route) {
      const url = new URL(route, `http://${result.connectHost}:${result.restPort}`)
      url.searchParams.set('token', result.tokenKey)
      const response = await fetch(url, { signal: AbortSignal.timeout(5000) })
      assert.equal(response.status, 200)
      const data = await response.json()
      assert.equal(String(data.status), '200', route)
      return data
    }
    for (const route of ['/v2/server/status', '/data/base/players/list', '/data/base/groups/list', '/data/base/console/logs']) {
      const data = await api(route)
      if (preworld && route === '/v2/server/status') assert.equal(data.world, '', 'Host and Base must work BEFORE selecting a world')
      endpoints[route] = data.status
    }
    let transition
    if (preworld) {
      assert.equal(await listening(gamePort), false, 'World must still be unselected when all APIs pass')
      console.log('[hotload] Host and Base ready at world selection; selecting the copied world in the SAME process')
      await sendInput(gameChild, '1\r\n16\r\n' + gamePort + '\r\nn\r\n\r\n')
      await until(() => listening(gamePort))
      const status = await api('/v2/server/status')
      assert.ok(status.world, 'World must start after pre-world injection')
      for (const route of ['/data/base/players/list', '/data/base/groups/list', '/data/base/console/logs']) await api(route)
      const after = await post('/api/setup/auto-verify', { host: result.connectHost, port: result.restPort, apiKey: result.tokenKey, name: 'Isolated packaged hotload' })
      assert.equal(after.ready, true)
      assert.equal(after.serverId, verification.serverId)
      transition = { samePid: gameChild.pid, world: status.world, apiReadyBeforeAndAfter: true, sameServerId: true }
    }
    assert.equal(gameChild.exitCode, null)
    assert.equal(await listening(gamePort), true)
    evidence.cases.push({ case: preworld ? 'first injection BEFORE world selection' : 'first injection into existing CLR', pid: gameChild.pid, noRestart: true, concurrentRequestsDeduplicated: true, cliPortPersisted: JSON.parse(await fs.readFile(configFile, 'utf8')).Settings.RestApiPort === restPort, hotload: result.hotload, verification, baseBytes: arrived.length, endpoints, transition })
  }
  evidence.passed = true
} catch (error) {
  evidence.passed = false; evidence.error = error.stack
  process.exitCode = 1
} finally {
  if (blocker) { blocker.closeAllConnections?.(); await new Promise(resolve => blocker.close(resolve)) }
  for (const child of [...children].reverse()) {
    if (!running(child)) continue
    child.stdin?.on('error', () => {})
    try { await sendInput(child, 'exit-nosave\n') } catch {}
    for (let i = 0; i < 30 && running(child); i++) await delay(100)
    if (running(child)) await child.kill()
    for (let i = 0; i < 30 && running(child); i++) await delay(100)
    if (running(child)) { evidence.cleanupFailed = child.pid; process.exitCode = 1 }
  }
  const redact = text => secrets.filter(Boolean).reduce((text, secret) => text.replaceAll(secret, '[redacted]'), text)
  for (const [name, output] of outputs) await fs.writeFile(path.join(work, name + '.log'), redact(output))
  await fs.writeFile(path.join(work, 'evidence.json'), redact(JSON.stringify(evidence, null, 2)))
  console.log(redact(JSON.stringify(evidence, null, 2)))
}
