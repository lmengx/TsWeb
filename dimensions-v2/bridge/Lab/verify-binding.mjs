// Isolated, disposable TShock test. Run from cordis-vue.
import fs from 'node:fs/promises'
import path from 'node:path'
import net from 'node:net'
import http from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { probeBridge } from '../../../plugins/dimensions/probe.js'
import * as packets from '../../../plugins/dimensions/node_modules/terraria-packet/dist/Export.js'

const [, , input, bundle, version] = process.argv
assert.ok(input && bundle && /^\d+\.\d+\.\d+(-[\w-]+)?$/.test(version))
const root = await fs.mkdtemp(path.resolve('tmp/bridge-check-'))
const data = path.join(root, 'tshock/tsweb/dimensions')
const file = path.join(data, 'bridge.json')
const key = randomBytes(32).toString('hex')
const token = randomBytes(32).toString('hex')
const host = '127.0.0.1'
const name = 'NativeCheck'
const report = {}
const write = (name, object) => fs.writeFile(name, JSON.stringify(object), { mode: 0o600 })
const read = async () => JSON.parse(await fs.readFile(file))
const until = async (label, fn, seconds = 12) => {
  const deadline = Date.now() + seconds * 1000
  while (Date.now() < deadline) {
    if (await fn()) return
    await wait(120)
  }
  throw Error('timeout ' + label)
}
async function listen(s) {
  s.listen(0, host)
  await once(s, 'listening')
  return s.address().port
}
async function freePort() {
  const s = net.createServer()
  const p = await listen(s)
  s.close()
  return p
}
const game = await freePort(),
  rest = await freePort()
let child,
  front,
  snapshots = 0
const callbacks = http.createServer((req, res) => {
  if (req.url === '/route/tsweb/dimensions/a' && req.headers.authorization === 'Bearer ' + key) snapshots++
  req.resume()
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify({ accounts: [], characters: [], directSessions: [] }))
})
const hook = 'http://' + host + ':' + (await listen(callbacks)) + '/route'
const peer = { dimension: 'a', serverId: 'server-a', keyId: createHash('sha256').update(key).digest('hex') }
const base = {
  ...peer,
  enabled: true,
  managed: true,
  storage: 'auto',
  group: '',
  direct: false,
  backup: false,
  hook,
  guest: 'guest',
}
const target = { id: 'a', host, port: game }
const api = async (route, form) => {
  const url = new URL('http://' + host + ':' + rest + '/data/dimensions/' + route)
  url.searchParams.set('token', token)
  const response = await fetch(url, {
    signal: AbortSignal.timeout(6500),
    redirect: 'error',
    ...(form && {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form),
    }),
  })
  return response.json()
}
const configure = async (body, expect = 200) => {
  const result = await api('configure', body)
  assert.equal(Number(result.status), expect, result.error)
  return result
}
const stop = async () => {
  if (!child || child.exitCode !== null || child.signalCode) return
  const exit = once(child, 'exit')
  child.stdin.write('exit-nosave\n')
  await Promise.race([exit, wait(4000, null, { ref: false })])
  if (child.exitCode === null && !child.signalCode) child.kill()
  await exit
}
async function start() {
  child = spawn(
    path.join(root, 'DimensionsLab.Server.exe'),
    ['-ip', host, '-port', String(game), '-world', path.join(root, 'Verification.wld'), '-noupnp'],
    { cwd: root, stdio: 'pipe', windowsHide: true, env: { ...process.env, DIMENSIONS_INVENTORY_LAB: '1' } },
  )
  let ready = false
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (text) => {
      if (/服务器已启动|Server started/.test(text)) ready = true
    })
  child.stdin.on('error', () => {})
  await until(
    'TShock ready',
    async () => {
      if (child.exitCode !== null) throw Error('local TShock exited early')
      return ready && (await api('release').catch(() => null))?.active === version
    },
    90,
  )
}
function enc(packet, body) {
  const result = packets[packet].toBuffer(body)
  assert.equal(result.TAG, 'Ok')
  return result._0
}
async function nativeLogin() {
  front = net.connect(game, host)
  let buf = Buffer.alloc(0),
    requested = false,
    spawned = false,
    chat = false
  const expected = 'local-check-' + randomUUID()
  front.on('error', () => {})
  front.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk])
    while (buf.length >= 3 && buf.length >= buf.readUInt16LE()) {
      const p = buf.subarray(0, buf.readUInt16LE())
      assert.ok(p.length >= 3)
      buf = buf.subarray(p.length)
      if (p[2] === 3) {
        const playerId = p[3]
        const ch = {
          playerId,
          name,
          skinVariant: 0,
          voiceVariant: 1,
          voicePitchOffset: 0,
          hair: 0,
          hairDye: 0,
          hideVisuals: 0,
          hideVisuals2: 0,
          hideMisc: 0,
          difficulty: 'Softcore',
          mode: 'Classic',
          extraAccessory: false,
        }
        for (const key of [
          'hairColor',
          'skinColor',
          'eyeColor',
          'shirtColor',
          'underShirtColor',
          'pantsColor',
          'shoeColor',
        ])
          ch[key] = { R: 128, G: 128, B: 128 }
        front.write(
          Buffer.concat([
            enc('PlayerInfoPacket', ch),
            enc('ClientUuidPacket', { uuid: randomUUID() }),
            enc('PlayerHealthPacket', { playerId, health: 100, maxHealth: 100 }),
            enc('PlayerManaPacket', { playerId, mana: 20, maxMana: 20 }),
            enc('PlayerBuffsSetPacket', { playerId, buffs: Array(44).fill(0) }),
            Buffer.from([3, 0, 6]),
          ]),
        )
      }
      if (p[2] === 7 && !requested) {
        requested = true
        front.write(Buffer.from([12, 0, 8, 255, 255, 255, 255, 255, 255, 255, 255, 0]))
      }
      if (p[2] === 49) {
        spawned = true
        front.write(
          enc('PlayerSpawnPacket', {
            playerId: 0,
            x: -1,
            y: -1,
            context: 'SpawningIntoWorld',
            timeRemaining: 0,
            numberOfDeathsPve: 0,
            numberOfDeathsPvp: 0,
            team: 0,
          }),
        )
      }
      if (p[2] === 82 && p.includes(expected)) chat = true
    }
  })
  await once(front, 'connect')
  front.write(enc('ConnectRequestPacket', { version: 'Terraria326' }))
  await until('native spawn', () => spawned)
  await wait(500)
  const send = (text) => front.write(enc('NetModuleLoadPacket', { TAG: 'ClientText', _0: 'Say', _1: text }))
  const secret = randomBytes(12).toString('hex')
  send('/register ' + secret)
  const db = new DatabaseSync(path.join(root, 'tshock/tshock.sqlite'), { readOnly: true })
  try {
    await until('native registration', () => db.prepare('SELECT ID FROM Users WHERE Username=?').get(name))
    send('/login ' + secret)
    await until('native login', async () =>
      JSON.parse((await api('lab')).state || '{}').players?.some((p) => p.name === name),
    )
    send(expected)
    await until('native chat', () => chat)
    await configure({ ...peer, enabled: false }, 409)
    await configure(base, 409)
    assert.equal((await read()).Policy.Managed, false)
    assert.equal(db.prepare('SELECT count(*) AS n FROM DimensionIdentities').get().n, 0)
    front.destroy()
    await until('native logout', async () => (await api('status')).online === 0)
    await until('native SSC persisted', () =>
      db.prepare('SELECT Account FROM tsCharacter JOIN Users ON Account=ID WHERE Username=?').get(name),
    )
    report.nativeLogin = report.nativeChat = report.nativeSSC = report.busyGuard = true
  } finally {
    db.close()
  }
}

try {
  await fs.mkdir(data, { recursive: true })
  await fs.mkdir(path.join(root, 'ServerPlugins'))
  for (const name of ['bin', 'x64', 'GeoIP.dat', 'Verification.wld', 'ServerPlugins/TShockAPI.dll'])
    await fs.cp(path.join(input, name), path.join(root, name), { recursive: true })
  await fs.copyFile(path.join(input, 'TShock.Server.exe'), path.join(root, 'DimensionsLab.Server.exe'))
  await fs.copyFile(
    path.join(bundle, 'Dimensions.Loader.dll'),
    path.join(root, 'ServerPlugins/Dimensions.Loader.dll'),
  )
  await fs.copyFile(
    'dimensions-v2/bridge/Lab/bin/Release/net9.0/Dimensions.Lab.dll',
    path.join(root, 'ServerPlugins/Dimensions.Lab.dll'),
  )
  await fs.cp(path.join(bundle, 'releases'), path.join(data, 'releases'), { recursive: true })
  await fs.writeFile(path.join(data, 'active.txt'), version)
  await write(file, {
    Key: key,
    ServiceToken: token,
    Enabled: true,
    Dimension: 'a',
    Policy: {
      Managed: true,
      HookBase: hook,
      ServerId: peer.serverId,
      SscMode: 'local',
      GuestGroup: 'guest',
      AllowDirect: false,
      BackupUsers: false,
      ArchiveGroupId: '',
    },
  })
  await write(path.join(root, 'tshock/config.json'), {
    Settings: {
      ServerPort: game,
      RestApiEnabled: true,
      RestApiPort: rest,
      RestApiBindAddress: host,
      MaxSlots: 16,
      RequireLogin: false,
      AutoSave: false,
      SaveWorldOnLastPlayerExit: false,
      EnableWhitelist: false,
    },
  })
  await write(path.join(root, 'tshock/sscconfig.json'), {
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
  })
  await start()
  await until('callback path', () => snapshots > 0)
  assert.equal((await configure(base)).storage, 'local')
  await configure({ ...base, hook: 'https://127.0.0.1/prefix', dryRun: true, backup: true, direct: true })
  assert.equal((await read()).Policy.HookBase, hook)
  await configure({ ...base, backup: true, direct: true })
  assert.equal((await read()).Policy.AllowDirect, true)
  await configure({ ...base, direct: true }, 400)
  await configure({ ...base, storage: 'client' }, 409)
  await configure({ ...base, hook: hook + '?q=1' }, 400)
  await configure({ ...peer, enabled: false, serverId: 'other' }, 409)
  report.direct = report.callback = report.identityGuard = true
  const pending = path.join(data, 'local-checkpoints/10000.json.pending')
  await write(pending, { marker: true })
  const shared = { ...base, storage: 'shared', group: 'shared' }
  await configure(shared, 409)
  await configure({ ...peer, enabled: false }, 409)
  await fs.unlink(pending)
  assert.equal((await configure(shared)).storage, 'shared')
  assert.equal((await read()).Policy.ArchiveGroupId, 'shared')
  assert.equal((await configure(base)).storage, 'local')
  assert.equal((await read()).Policy.ArchiveGroupId, '')
  report.ownership = report.pendingGuard = true
  const revoke = { ...peer, enabled: false }
  assert.equal((await configure({ ...revoke, dryRun: true })).enabled, false)
  assert.equal((await read()).Enabled, true)
  assert.equal((await configure(revoke)).enabled, false)
  assert.equal((await read()).Enabled, false)
  await stop()
  await start()
  await assert.rejects(probeBridge(target, key, { version: 'Terraria326' }))
  await configure(revoke)
  const { enabled, ...implicit } = base
  await configure(implicit, 409)
  const result = await configure({ ...base, managed: false })
  assert.equal(result.managed, false)
  assert.equal(result.enabled, true)
  assert.ok((await probeBridge(target, key, { version: 'Terraria326' })).verified)
  report.revoke = report.restart = report.reactivate = true
  await nativeLogin()
  assert.equal((await configure(base)).managed, true)
  assert.ok((await probeBridge(target, key, { version: 'Terraria326' })).verified)
  // Acquiring a probe must not leave a half-joined game session behind.
  await wait(900)
  assert.equal((await configure(shared)).storage, 'shared')
  assert.equal((await configure(base)).storage, 'local')
  report.probeReleased = true
  report.pass = true
} finally {
  front?.destroy()
  await stop()
  callbacks.close()
  await write(path.join(root, 'result.json'), report)
  console.log(path.basename(root), report)
}
