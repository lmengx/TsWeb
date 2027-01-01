import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { probeLocal, preferredRestPort } from '../probe-local.js'
import { assemblyIdentity } from '../receiver-files.js'

// 本机扫描的单元测试全部走注入的 run/io，不执行真实 tasklist/netstat/PowerShell。
const receiverDll = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../tsweb-host/bin/Release/net9.0/TsWebHost.dll')

async function receiverIdentity(t) {
  try {
    const bytes = await fs.readFile(receiverDll)
    return { bytes, identity: assemblyIdentity(bytes) }
  } catch {
    t.skip('未构建 plugins/tsweb-host/bin/Release/net9.0/TsWebHost.dll，跳过接收端相关断言')
    return null
  }
}

function runner(table) {
  const calls = []
  const run = async (file, args) => {
    calls.push([path.basename(file), ...(args || [])])
    const value = table[path.basename(file).toLowerCase()]
    if (value === undefined) return ''
    return typeof value === 'function' ? value(args) : value
  }
  return { run, calls }
}

function fakeIo(files, dirs) {
  const writes = []
  return {
    writes,
    async readFile(file) {
      const value = files[file]
      if (value === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return value
    },
    async readdir(dir) {
      const value = dirs[dir]
      if (!value) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return value.map(entry => ({ name: entry, isDirectory: () => false }))
    },
    async writeFile(file, data) { writes.push([file, data]) },
  }
}

const netstat = [
  '  TCP    0.0.0.0:7777           0.0.0.0:0              LISTENING       42',
  '  TCP    0.0.0.0:7878           0.0.0.0:0              LISTENING       42',
  '  TCP    0.0.0.0:7778           0.0.0.0:0              LISTENING       43',
  '  TCP    0.0.0.0:9000           0.0.0.0:0              LISTENING       99',
  '  UDP    0.0.0.0:5353           *:*                                    77',
].join('\r\n')

// 名字模式用 -EncodedCommand 的批量查询（id/path 小写键），端口模式用 -Command 的 Get-Process -Id（Id/Path）
const processesByName = JSON.stringify([
  { id: 42, path: 'C:\\srvA\\TShock.Server.exe' },
  { id: 43, path: 'C:\\srvB\\TShock.Server.exe' },
])
const pathsById = JSON.stringify([
  { Id: 42, Path: 'C:\\srvA\\TShock.Server.exe' },
  { Id: 43, Path: 'C:\\srvB\\TShock.Server.exe' },
])
const powershell = args => (args.includes('-EncodedCommand') ? processesByName : pathsById)

function servers(identityBytes) {
  return {
    files: {
      'C:\\srvA\\tshock\\config.json': JSON.stringify({
        Settings: { RestApiPort: 7878, RestApiEnabled: true,
          ApplicationRestTokens: { token: { Username: 'TSWeb', UserGroupName: 'superadmin' } } },
      }),
      'C:\\srvB\\tshock\\config.json': JSON.stringify({ Settings: { RestApiPort: 7878, RestApiEnabled: false } }),
      'C:\\srvA\\ServerPlugins\\TsWebHost.dll': identityBytes,
    },
    dirs: {
      'C:\\srvA\\ServerPlugins': ['TsWebHost.dll'],
      'C:\\srvB\\ServerPlugins': [],
    },
  }
}

test('按程序名扫描：进程、端口、配置与接收端一次取齐，PowerShell 只起一次', async t => {
  const receiver = await receiverIdentity(t)
  if (!receiver) return
  const { files, dirs } = servers(receiver.bytes)
  const io = fakeIo(files, dirs)
  const { run, calls } = runner({ 'netstat.exe': netstat, 'powershell.exe': powershell })
  const result = await probeLocal({ mode: 'name', name: 'TShock.Server.exe', bundled: { ...receiver.identity, path: 'C:\\app\\resources\\TsWebHost.dll' }, platform: 'win32', run, io })

  assert.equal(result.found, true)
  assert.equal(result.instances.length, 2)
  const [a, b] = result.instances
  assert.equal(a.path, 'C:\\srvA\\TShock.Server.exe')
  assert.deepEqual(a.ports, ['7777', '7878'])
  assert.equal(a.restPort, 7878)
  assert.equal(a.restListening, true)
  assert.equal(a.restSource, 'listening')
  assert.equal(a.restConflict, false)
  assert.equal(a.tokenPresent, true)
  assert.equal(a.receiver.copies, 1)
  assert.equal(a.receiver.matches, true)

  // B 的配置也写着 7878，但 7878 是 A 在监听：要标成冲突，不能默认改 B 的端口
  assert.equal(b.restPort, 7878)
  assert.equal(b.restListening, false)
  assert.equal(b.restConflict, true)
  assert.equal(b.restSource, 'conflict')
  assert.equal(b.receiver.copies, 0)

  // 7877..9000 中 7878/7777/7778/9000 都被占用，建议端口必须是 7879
  assert.equal(result.suggestedRestPort, 7879)
  assert.equal(result.bundledReceiver.moduleId, receiver.identity.moduleId)

  // 扫描慢的根因是"每个 PID 各起一次 PowerShell"：这里固定为 1 次，与实例数无关；
  // 名字模式也不再额外起 tasklist（本机实测它比一次 Get-Process 还慢）。
  assert.equal(calls.filter(([file]) => file.toLowerCase() === 'powershell.exe').length, 1)
  assert.equal(calls.filter(([file]) => file === 'tasklist.exe').length, 0)
  assert.equal(calls.filter(([file]) => file === 'netstat.exe').length, 1)
})

test('按端口扫描复用实例自身配置的 REST 端口', async t => {
  const receiver = await receiverIdentity(t)
  if (!receiver) return
  const { files, dirs } = servers(receiver.bytes)
  const { run } = runner({ 'netstat.exe': netstat, 'powershell.exe': powershell })
  const result = await probeLocal({ mode: 'port', port: '7777', bundled: { ...receiver.identity }, platform: 'win32', run, io: fakeIo(files, dirs) })

  assert.equal(result.found, true)
  assert.equal(result.processes.length, 1)
  assert.equal(result.processes[0].pid, 42)
  assert.equal(result.processes[0].restPort, 7878)
  assert.equal(result.processes[0].restListening, true)
})

test('接收端版本不一致与多份副本都会在动手前标出', async t => {
  const receiver = await receiverIdentity(t)
  if (!receiver) return
  const { files, dirs } = servers(receiver.bytes)
  const stale = await probeLocal({ mode: 'name', name: 'TShock.Server.exe',
    bundled: { version: '9.9.9.9', moduleId: '00000000-0000-0000-0000-000000000000' },
    platform: 'win32', run: runner({ 'netstat.exe': netstat, 'powershell.exe': powershell }).run,
    io: fakeIo(files, dirs) })
  assert.equal(stale.instances[0].receiver.matches, false)
  assert.equal(stale.instances[0].receiver.version, receiver.identity.version)

  const duplicated = fakeIo(files, { ...dirs, 'C:\\srvA\\ServerPlugins': ['TsWebHost.dll', 'TsWebHost-old.dll'] })
  const copies = await probeLocal({ mode: 'name', name: 'TShock.Server.exe', bundled: { ...receiver.identity },
    platform: 'win32', run: runner({ 'netstat.exe': netstat, 'powershell.exe': powershell }).run,
    io: { ...duplicated, async readFile(file) { return file.endsWith('TsWebHost-old.dll') ? receiver.bytes : duplicated.readFile.call(this, file) } } })
  assert.equal(copies.instances[0].receiver.copies, 2)
  assert.equal(copies.instances[0].receiver.matches, false)
})

test('读不到配置时留空端口，不猜也不改写', async () => {
  const { run } = runner({ 'netstat.exe': netstat, 'powershell.exe': powershell })
  const result = await probeLocal({ mode: 'name', name: 'TShock.Server.exe', platform: 'win32', run, io: fakeIo({}, {}) })
  assert.equal(result.instances.length, 2)
  const [a] = result.instances
  assert.equal(a.configPath, null)
  assert.equal(a.restPort, null)
  assert.equal(a.restSource, null)
  assert.equal(a.receiver.copies, 0)
})

test('PowerShell 枚举失败时明确报错，而不是谎报"没有这个进程"', async () => {
  const { run } = runner({ 'netstat.exe': netstat, 'powershell.exe': { ok: false, stdout: '' } })
  const result = await probeLocal({ mode: 'name', name: 'TShock.Server.exe', platform: 'win32', run, io: fakeIo({}, {}) })
  assert.equal(result.found, false)
  assert.match(result.error, /PowerShell/)
  assert.deepEqual(result.instances, [])
})

test('netstat 失败时按端口扫描报错，不谎报"端口上没有进程"', async () => {
  const { run } = runner({ 'netstat.exe': { ok: false, stdout: '' } })
  const result = await probeLocal({ mode: 'port', port: '7777', platform: 'win32', run, io: fakeIo({}, {}) })
  assert.equal(result.found, false)
  assert.equal(result.portsUnavailable, true)
  assert.match(result.error, /监听端口/)
})

test('读不到进程路径时不臆断接收端状态', async () => {
  const { run } = runner({ 'netstat.exe': netstat, 'powershell.exe': JSON.stringify([{ id: 42, path: null }]) })
  const result = await probeLocal({ mode: 'name', name: 'TShock.Server.exe', platform: 'win32', run, io: fakeIo({}, {}) })
  const [instance] = result.instances
  assert.equal(instance.path, '')
  assert.equal(instance.receiver.known, false)
  assert.equal(instance.receiver.copies, 0)
  assert.equal(instance.configPath, null)
})

test('preferredRestPort 只在配置端口可用且合法时复用，越界值不采信', () => {
  assert.equal(preferredRestPort({ restPort: 7878, restListening: true }, 7930), 7878)
  assert.equal(preferredRestPort({ restPort: 7878, restConflict: true }, 7930), 7930)
  assert.equal(preferredRestPort({ restPort: null }, 7930), 7930)
  assert.equal(preferredRestPort(null, 7930), 7930)
  assert.equal(preferredRestPort({ restPort: 0 }, null), null)
  assert.equal(preferredRestPort({ restPort: 70000 }, 7930), 7930)
})

test('非法端口与程序名在扫描前就被拒绝', async () => {
  await assert.rejects(probeLocal({ mode: 'port', port: 'abc', platform: 'win32' }), error => error.status === 400)
  await assert.rejects(probeLocal({ mode: 'port', port: 70000, platform: 'win32' }), error => error.status === 400)
  await assert.rejects(probeLocal({ mode: 'name', name: '', platform: 'win32' }), error => error.status === 400)
  await assert.rejects(probeLocal({ mode: 'name', name: 'a"b', platform: 'win32' }), error => error.status === 400)
})
