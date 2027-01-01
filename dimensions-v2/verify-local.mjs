// Run against a built, local package. Uses only new fixtures in tmp.
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { pack } from '../scripts/pack-plugin.mjs'
import { createHash } from 'node:crypto'
import { x } from 'tar'
import net from 'node:net'
import { once } from 'node:events'
async function port() {
  const s = net.createServer()
  s.listen(0, '127.0.0.1')
  await once(s, 'listening')
  const p = s.address().port
  s.close()
  return p
}
if (process.argv.length !== 3) throw Error('node dimensions-v2/verify-local.mjs <本地发行目录>')
const release = path.resolve(process.argv[2])
const tmp = await fs.mkdtemp(path.resolve('tmp/dim-acceptance-'))
const read = async (f) => JSON.parse(await fs.readFile(f))
const hash = async (f) =>
  createHash('sha256')
    .update(await fs.readFile(f))
    .digest('hex')
const report = {}
async function checkPackage(file, entry) {
  assert.equal(await hash(file), entry.sha256, '本地安装包摘要校验失败')
  assert.equal((await fs.stat(file)).size, entry.size, '本地安装包大小校验失败')
}
const entry = (await read(release + '/market.json')).packages.find((p) => p.name === 'dimensions-v2')
assert.match(entry.version, /^\d+\.\d+\.\d+(-[a-z0-9.-]+)?$/)
assert.equal(entry.url, 'packages/dimensions-v2-' + entry.version + '.tgz')
const tgz = path.join(tmp, 'fixture.tgz')
await fs.copyFile(path.join(release, entry.url), tgz)
await checkPackage(tgz, entry)
const repacked = await pack(path.join(release, 'dimensions-v2'), 'dimensions-v2', entry.version, tmp)
await checkPackage(repacked, entry)
report.package = entry.sha256
await x({ file: tgz, cwd: tmp })
await fs.appendFile(tgz, 'fixture')
await assert.rejects(checkPackage(tgz, entry), /摘要校验失败/)
report.corruptRejected = true
const { install, addWorld, stageUpdate, payload } = await import(
  pathToFileURL(tmp + '/dimensions-v2/deployment.js')
)
const plan = await read(tmp + '/dimensions-v2/worlds.example.json')
const file = tmp + '/plan.json',
  home = tmp + '/home',
  gw = tmp + '/gateway'
plan.worlds = plan.worlds.slice(0, 2)
Object.assign(plan.worlds[0], {
  serverId: 'f7bfd720-c068-4d82-ab27-15e8bc725ded',
  sscMode: 'local',
  group: '',
})
plan.publicGame = true
plan.listenPort = await port()
plan.controlPort = await port()
for (const w of plan.worlds) {
  w.game = await port()
  w.rest = await port()
  const root = path.join(tmp, w.directory)
  await fs.mkdir(root + '/tshock', { recursive: true })
  await fs.mkdir(root + '/ServerPlugins')
  await fs.writeFile(root + '/ServerPlugins/TShockAPI.dll', 'placeholder')
  await fs.writeFile(
    root + '/tshock/config.json',
    JSON.stringify({ Settings: { ServerPort: w.game, Keep: 'preserved' } }),
  )
  await fs.writeFile(
    root + '/tshock/sscconfig.json',
    JSON.stringify({ Settings: { Enabled: w.sscMode === 'local' || !!w.group } }),
  )
}
const write = () => fs.writeFile(file, JSON.stringify(plan))
plan.maxPlayers = -1
await write()
await assert.rejects(install(file, home, gw))
await assert.rejects(fs.stat(home), { code: 'ENOENT' })
report.limit = true
plan.maxPlayers = 470
await write()
const old = tmp + '/servers/a/ServerPlugins/DimensionsBridge.dll'
await fs.writeFile(old, 'old')
await assert.rejects(install(file, home, gw), /已装有/)
await assert.rejects(fs.stat(tmp + '/servers/hall/ServerPlugins/Dimensions.Loader.dll'), { code: 'ENOENT' })
await fs.unlink(old)
report.conflict = true
await install(file, home, gw)
const s = await read(home + '/service.json')
assert.equal(s.config.listenHost, '0.0.0.0')
for (const t of s.config.targets) {
  const { Settings: cfg } = await read(tmp + '/servers/' + t.id + '/tshock/config.json')
  assert.equal(cfg.RestApiBindAddress, '127.0.0.1')
  assert.equal(cfg.Keep, 'preserved')
  assert.equal(cfg.ApplicationRestTokens[s.backends[t.serverId].token].UserGroupName, 'dimensions_rest_v2')
  assert.equal(t.host, '127.0.0.1')
}
await assert.rejects(install(file, home, gw), /目标已有/)
await stageUpdate(home)
if (addWorld) {
  const dir = tmp + '/servers/extra'
  const game = await port(),
    rest = await port()
  await fs.mkdir(dir + '/ServerPlugins', { recursive: true })
  await fs.mkdir(dir + '/tshock')
  await fs.writeFile(dir + '/ServerPlugins/TShockAPI.dll', 'fixture')
  await fs.writeFile(dir + '/tshock/config.json', JSON.stringify({ Settings: { ServerPort: game } }))
  await fs.writeFile(dir + '/tshock/sscconfig.json', JSON.stringify({ Settings: { Enabled: true } }))
  const extra = {
    id: 'extra',
    name: '新增节点',
    directory: dir,
    sscMode: 'local',
    game,
    rest,
    stopped: true,
    allowDirect: true,
  }
  await fs.writeFile(file, JSON.stringify(extra))
  const previous = await read(home + '/service.json')
  await addWorld(file, home, gw)
  const expanded = await read(home + '/service.json')
  assert.deepEqual(expanded.config.targets.slice(0, -1), previous.config.targets)
  assert.equal(expanded.managementKey, previous.managementKey)
  assert.equal(expanded.config.targets.at(-1).enabled, false)
  assert.equal(expanded.config.targets.at(-1).allowDirect, true)
  await assert.rejects(addWorld(file, home, gw))
  await stageUpdate(home)
  report.addWorld = true
}
await fs.appendFile(home + '/kernel.mjs', ' // mismatch')
await assert.rejects(stageUpdate(home), /停服/)
const bundle = await read(tmp + '/dimensions-v2/bundle.json')
bundle.files['Dimensions.Core.dll'].content = 'AA=='
await fs.writeFile(tmp + '/dimensions-v2/bundle.json', JSON.stringify(bundle))
await assert.rejects(payload(), /摘要/)
report.installer = true
const companion = path.join(release, 'qq-local')
if (
  await fs.stat(companion).catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
) {
  const meta = (await read(path.join(companion, 'market.json'))).packages[0]
  await checkPackage(path.join(companion, meta.url), meta)
}
report.pass = true
await fs.mkdir(path.join(release, 'reports'), { recursive: true })
await fs.writeFile(release + '/reports/preflight.json', JSON.stringify(report, null, 2))
console.log(report)
