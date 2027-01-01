import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { storageMode } from '../panel/world.js'

test('独立 SSC 不落入客户端角色，只有共享 SSC 可指定存档组', () => {
  assert.equal(storageMode({}), 'client')
  assert.equal(storageMode({ group: 'one' }), 'shared')
  assert.equal(storageMode({ sscMode: 'local' }), 'local')
  for (const entry of [
    { sscMode: 'local', group: 'one' },
    { sscMode: 'shared' },
    { sscMode: 'client', group: 'one' },
    { sscMode: 'invalid' },
  ])
    assert.throws(() => storageMode(entry))
})

test('本机草稿校验端口，不覆盖已生成配置，面板和桥接仅获得各自密钥', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'dimensions-init-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const src = fileURLToPath(new URL('../worlds.example.json', import.meta.url))
  const cli = fileURLToPath(new URL('../init-local.mjs', import.meta.url))
  const out = path.join(root, 'new')
  const read = async (name) => JSON.parse(await readFile(path.join(out, name), 'utf8'))
  const run = (file) => execFileSync(process.execPath, [cli, file, out], { windowsHide: true, stdio: 'pipe' })
  const bad = JSON.parse(await readFile(src, 'utf8'))
  bad.worlds[1].rest = bad.listenPort
  const invalid = path.join(root, 'bad.json')
  await writeFile(invalid, JSON.stringify(bad))
  assert.throws(() => run(invalid), /端口无效或重复/)
  const repeated = JSON.parse(await readFile(src, 'utf8'))
  for (const w of repeated.worlds) w.serverId = 'same-server'
  await writeFile(invalid, JSON.stringify(repeated))
  assert.throws(() => run(invalid), /服务器 ID 无效或重复/)
  const remote = JSON.parse(await readFile(src, 'utf8'))
  const direct = structuredClone(remote)
  direct.callbackHost = '10.0.1.5'
  direct.maxPlayers = 0
  Object.assign(direct.worlds[1], {
    managed: true,
    serverId: 'building',
    game: direct.listenPort,
    host: '172.16.0.43',
  })
  await writeFile(invalid, JSON.stringify(direct))
  execFileSync(process.execPath, [cli, invalid, out + '-lan'], { windowsHide: true, stdio: 'pipe' })
  const lan = JSON.parse(await readFile(out + '-lan/service.json'))
  const peer = JSON.parse(await readFile(out + '-lan/server-a/bridge.json'))
  assert.equal(lan.config.maxPlayers, 0)
  assert.equal(lan.backends.building.endpoint, 'http://172.16.0.43:7882')
  assert.equal(peer.ServiceToken, lan.backends.building.token)
  assert.equal(peer.Policy.HookBase, 'http://10.0.1.5:7878')
  assert.equal(lan.config.targets[1].port, 7777)
  delete direct.callbackHost
  await writeFile(invalid, JSON.stringify(direct))
  assert.throws(() => run(invalid), /回调地址/)
  const second = remote.worlds[1]
  second.game = remote.listenPort
  second.tunnel = { game: 21341, rest: 21342, callback: 21343 }
  second.allowDirect = true
  second.backupUsers = false
  await writeFile(invalid, JSON.stringify(remote))
  assert.throws(() => run(invalid), /Users/)
  second.backupUsers = true
  await writeFile(invalid, JSON.stringify(remote))
  execFileSync(process.execPath, [cli, invalid, out + '-remote'], { windowsHide: true, stdio: 'pipe' })
  const service = JSON.parse(await readFile(out + '-remote/service.json', 'utf8'))
  const bridge = JSON.parse(await readFile(out + '-remote/server-' + second.id + '/bridge.json', 'utf8'))
  assert.equal(service.config.targets[1].port, 21341)
  assert.equal(service.config.targets[1].allowDirect, true)
  assert.equal(service.backends[second.id].endpoint, 'http://127.0.0.1:21342')
  assert.equal(bridge.Policy.HookBase, 'http://127.0.0.1:21343')
  assert.equal(bridge.Policy.AllowDirect, true)
  assert.equal(bridge.Policy.BackupUsers, true)
  run(src)
  const main = await read('service.json')
  assert.throws(() => run(src), /EEXIST/)
  assert.deepEqual(await read('service.json'), main)
  assert.deepEqual(await read('gateway.json'), {
    controlPort: main.controlPort,
    managementKey: main.managementKey,
  })
  const keys = new Set([main.managementKey])
  for (const target of main.config.targets) {
    const local = await read('server-' + target.id + '/bridge.json')
    assert.equal(local.Key, target.bridgeKey)
    assert.equal(local.Policy.ArchiveGroupId, target.archiveGroupId)
    assert.equal(local.Policy.ServerId, target.id)
    assert.equal(local.Policy.HookBase, 'http://127.0.0.1:' + main.controlPort)
    keys.add(local.Key)
    keys.add(main.backends[target.id].token)
  }
  assert.equal(keys.size, 1 + 2 * main.config.targets.length)
})
