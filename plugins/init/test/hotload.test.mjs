import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLocalHotload } from '../local-hotload.js'
import { assemblyIdentity } from '../receiver-files.js'

const receiverDll = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../tsweb-host/bin/Release/net9.0/TsWebHost.dll')
const bundle = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/hotload-bundle')
const dataDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/data')
const executablePath = 'C:\\srv\\TShock.Server.exe'
const configPath = 'C:\\srv\\tshock\\config.json'
const pluginDirectory = 'C:\\srv\\ServerPlugins'
const components = ['TsWeb.LocalHotload.Injector.exe', 'TsWeb.LocalHotload.Injector.dll',
  'TsWeb.LocalHotload.Injector.runtimeconfig.json', 'TsWeb.LocalHotload.Native.dll',
  'TsWeb.LocalHotload.Bootstrap.dll', 'TsWeb.LocalHotload.Adapter.dll']
const sha = data => crypto.createHash('sha256').update(data).digest('hex')

async function fixture(t, config) {
  let hostBytes
  try { hostBytes = await fs.readFile(receiverDll) } catch {
    t.skip('未构建 plugins/tsweb-host/bin/Release/net9.0/TsWebHost.dll')
    return null
  }
  const identity = assemblyIdentity(hostBytes)
  const files = new Map([
    [receiverDll, hostBytes],
    [path.join(bundle, 'manifest.json'), JSON.stringify({ schema: 1, platform: 'win32', arch: 'x64',
      receiver: { sha256: sha(hostBytes), moduleId: identity.moduleId },
      files: Object.fromEntries(components.map(name => [name, sha(Buffer.from(name))])) })],
    ...components.map(name => [path.join(bundle, name), Buffer.from(name)]),
    [configPath, JSON.stringify(config)],
  ])
  const writes = []
  const io = {
    writes,
    files,
    async readFile(file) {
      if (!files.has(file)) throw Object.assign(new Error('ENOENT: ' + file), { code: 'ENOENT' })
      return files.get(file)
    },
    async writeFile(file, data) {
      files.set(file, data)
      writes.push([file, data])
    },
    async mkdir() {},
    async rm(file) { files.delete(file) },
  }
  return { identity, io, writes }
}

function hotload(options) {
  return createLocalHotload({
    platform: 'win32',
    inspect: async pid => ({ pid, executablePath, startedAt: '638000000000000000',
      workingDirectory: 'C:\\srv', commandLine: 'TShock.Server.exe -config config.json' }),
    run: async (_bundle, requestFile) => {
      const request = JSON.parse(await options.io.readFile(requestFile))
      options.request = request
      return options.receipt(request)
    },
    bundle,
    dataDir,
    io: options.io,
    persistReceiver: async (pluginDir, source) => {
      options.persisted.push([pluginDir, source])
      return { status: 'exists', path: path.win32.join(pluginDir, 'TsWebHost.dll') }
    },
    ...(options.extra || {}),
  })
}

test('运行中的接收端与宿主配套时按热接入成功回报', async t => {
  const parts = await fixture(t, { Settings: { RestApiPort: 7878, RestApiEnabled: true } })
  if (!parts) return
  const persisted = []
  const result = await hotload({ io: parts.io, persisted, receipt: () => ({ success: true, phase: 'host-ready',
    message: '已复用运行中的配套 Host 并同步内存授权', restPort: 7878, connectHost: '127.0.0.1',
    receiverModuleId: parts.identity.moduleId }) })
    .configure({ processPath: executablePath, pid: 42, restPort: 7878 }, { source: receiverDll })
  assert.equal(result.success, true)
  assert.equal(result.ready, true)
  assert.equal(result.receiverMismatch, false)
  assert.equal(result.needsRestart, false)
  assert.equal(result.warning, null)
  assert.equal(result.copyNote.status, 'exists')
  assert.deepEqual(persisted, [[pluginDirectory, receiverDll]])
})

test('运行中的接收端版本不配套时如实回报需重启，但仍把配套 DLL 落盘', async t => {
  const parts = await fixture(t, { Settings: { RestApiPort: 7878, RestApiEnabled: true } })
  if (!parts) return
  const persisted = []
  const staleModuleId = '11111111-2222-3333-4444-555555555555'
  const result = await hotload({ io: parts.io, persisted, receipt: () => ({ success: true, phase: 'host-ready',
    message: '已复用运行中的配套 Host 并同步内存授权', restPort: 7878, receiverModuleId: staleModuleId,
    pluginDirectory }) })
    .configure({ processPath: executablePath, pid: 42, restPort: 7878 }, { source: receiverDll })
  assert.equal(result.success, true)
  assert.equal(result.ready, false)
  assert.equal(result.receiverMismatch, true)
  assert.equal(result.needsRestart, true)
  assert.equal(result.runsReceiverModuleId, staleModuleId)
  assert.match(result.warning, /不一致/)
  assert.match(result.warning, /重启一次/)
  // 磁盘上的旧副本必须被换成配套版本，否则重启后仍然是旧接收端
  assert.deepEqual(persisted, [[pluginDirectory, receiverDll]])
  assert.equal(result.copyNote.status, 'exists')
})

test('实例已监听同一 REST 端口时不改写端口，只补授权', async t => {
  const parts = await fixture(t, { Settings: { RestApiPort: 7878, RestApiEnabled: true },
    ApplicationRestTokens: { old: { Username: 'other', UserGroupName: 'default' } } })
  if (!parts) return
  const persisted = []
  const result = await hotload({ io: parts.io, persisted, receipt: () => ({ success: true, phase: 'host-ready',
    message: '已热接入', restPort: 7878, receiverModuleId: parts.identity.moduleId }) })
    .configure({ processPath: executablePath, pid: 42, restPort: 7878 }, { source: receiverDll })
  const settings = JSON.parse(parts.io.files.get(configPath)).Settings
  assert.equal(result.success, true)
  assert.equal(settings.RestApiPort, 7878)
  assert.equal(result.restPort, 7878)
  // 只有一次配置写入（补 token），没有把端口改成别的最小空闲端口
  const configWrites = parts.writes.filter(([file]) => file === configPath)
  assert.equal(configWrites.length, 1)
  assert.ok(Object.values(settings.ApplicationRestTokens).some(token => token.Username === 'TSWeb' && token.UserGroupName === 'superadmin'))
})

test('明确要求换端口时才写入新端口', async t => {
  const parts = await fixture(t, { Settings: { RestApiPort: 7878, RestApiEnabled: true } })
  if (!parts) return
  const persisted = []
  const result = await hotload({ io: parts.io, persisted, receipt: request => ({ success: true, phase: 'host-ready',
    message: '已热接入', restPort: request.restPort, receiverModuleId: parts.identity.moduleId }) })
    .configure({ processPath: executablePath, pid: 42, restPort: 7930 }, { source: receiverDll })
  assert.equal(result.success, true)
  assert.equal(result.restPort, 7930)
  assert.equal(JSON.parse(parts.io.files.get(configPath)).Settings.RestApiPort, 7930)
})

test('运行中的 REST 端口与配置不一致时给出复用指引，而不是让用户改配置', async t => {
  const parts = await fixture(t, { Settings: { RestApiPort: 7878, RestApiEnabled: true } })
  if (!parts) return
  const persisted = []
  const result = await hotload({ io: parts.io, persisted, receipt: () => ({ success: false, phase: 'activation-failed',
    retryable: false, message: '现有 REST 已监听端口 7931，无法在运行中切换到 7878；请先停止占用服务后重新扫描。游戏服未重启。 ' }) })
    .configure({ processPath: executablePath, pid: 42, restPort: 7878, restPortConfirmed: true }, { source: receiverDll })
  assert.equal(result.success, false)
  assert.match(result.warning, /7931/)
  assert.match(result.warning, /复用这个端口/)
})

/**
 * 已监听别的端口时**自动复用**，而不是把"请把端口填成 X 再点一次"丢给用户。
 * 适配器的报错里就带着现有端口，多一次往返毫无道理。
 */
test('运行中 REST 监听在别的端口时自动复用该端口，且不改写配置里的端口', async t => {
  const parts = await fixture(t, { Settings: { RestApiPort: 7878, RestApiEnabled: true } })
  if (!parts) return
  const persisted = []
  const requests = []
  const result = await hotload({ io: parts.io, persisted,
    receipt: request => {
      requests.push(request.restPort)
      // 第一次显式要 7878，但运行中的监听器在 7931 → 适配器拒绝；第二次按 7931 复用成功
      if (request.restPort === 7878) return { success: false, phase: 'activation-failed', retryable: false,
        message: '现有 REST 已监听端口 7931，无法在运行中切换到 7878；请先停止占用服务后重新扫描。游戏服未重启。 ' }
      return { success: true, phase: 'host-ready', message: '已复用运行中的配套 Host 并同步内存授权',
        restPort: 7931, connectHost: '127.0.0.1', receiverModuleId: parts.identity.moduleId }
    } })
    .configure({ processPath: executablePath, pid: 42, restPort: 7878, restPortConfirmed: true }, { source: receiverDll })

  assert.deepEqual(requests, [7878, 7931], '应自动用运行中的端口再注入一次')
  assert.equal(result.success, true)
  assert.equal(result.ready, true)
  assert.equal(result.restPort, 7931)
  assert.equal(result.autoReusedPort, 7931)
  assert.match(result.note, /未改动配置文件/)
  // 必须把后果说清楚：配置仍是 7878，下次不带 -rest-port 重启就会回到 7878
  assert.match(result.note, /重启游戏服后它会回到 7878/)
  assert.match(result.note, /RestApiPort/)
  // 配置里的 RestApiPort 必须保持 7878：那个 7931 来自运行参数，不该被固化
  assert.equal(JSON.parse(parts.io.files.get(configPath)).Settings.RestApiPort, 7878)
})

/** 复用运行中端口（没下发端口）时，也不能把运行端口静默写进配置 */
test('复用运行中监听端口时，运行端口与配置端口不同也只回报、不改配置', async t => {
  const parts = await fixture(t, { Settings: { RestApiPort: 7878, RestApiEnabled: true } })
  if (!parts) return
  const persisted = []
  const result = await hotload({ io: parts.io, persisted, receipt: () => ({ success: true, phase: 'host-ready',
    message: '已热接入', restPort: 7931, receiverModuleId: parts.identity.moduleId }) })
    .configure({ processPath: executablePath, pid: 42 }, { source: receiverDll })
  assert.equal(result.success, true)
  assert.equal(result.restPort, 7931, '连接要用运行端口')
  assert.equal(result.restPortDiffersFromConfig, true)
  assert.match(result.note, /未改动配置/)
  assert.equal(JSON.parse(parts.io.files.get(configPath)).Settings.RestApiPort, 7878)
})

/**
 * 非重试类失败不能被永久缓存：用户按提示腾出端口/换好接收端后，用同一端口再点一次
 * 必须真的重新执行，而不是拿到上一次的结论。
 */
test('同参数的失败结论不会被缓存挡住下一次重试', async t => {
  const parts = await fixture(t, { Settings: { RestApiPort: 7878, RestApiEnabled: true } })
  if (!parts) return
  const persisted = []
  let attempts = 0
  const service = hotload({ io: parts.io, persisted, receipt: () => {
    attempts++
    if (attempts === 1) return { success: false, phase: 'activation-failed', retryable: false,
      message: 'REST 端口 7878 已被其他进程占用，无法热接入。' }
    return { success: true, phase: 'host-ready', message: '已热接入', restPort: 7878, receiverModuleId: parts.identity.moduleId }
  } })
  const input = { processPath: executablePath, pid: 42, restPort: 7878, restPortConfirmed: true }
  const first = await service.configure(input, { source: receiverDll })
  assert.equal(first.success, false)
  const second = await service.configure(input, { source: receiverDll })
  assert.equal(attempts, 2, '第二次调用必须重新执行，不能命中缓存')
  assert.equal(second.success, true)
})

test('探测到但未确认的端口不下发：不能把试探值写进权威配置', async t => {
  const parts = await fixture(t, { Settings: { RestApiPort: 7878, RestApiEnabled: true } })
  if (!parts) return
  const persisted = []
  const result = await hotload({ io: parts.io, persisted, receipt: request => ({ success: true, phase: 'host-ready',
    message: '已热接入', restPort: request.restPort ?? 7878, receiverModuleId: parts.identity.moduleId }) })
    .configure({ processPath: executablePath, pid: 42, restPort: 7930, restPortConfirmed: false }, { source: receiverDll })
  assert.equal(result.success, true)
  assert.equal(result.restPort, 7878)
  assert.equal(JSON.parse(parts.io.files.get(configPath)).Settings.RestApiPort, 7878)
})

test('端口被占用导致热接入失败时回滚配置，不留下半成品', async t => {
  const original = { Settings: { RestApiPort: 7878, RestApiEnabled: true } }
  const parts = await fixture(t, original)
  if (!parts) return
  const persisted = []
  const result = await hotload({ io: parts.io, persisted, receipt: () => ({ success: false, phase: 'activation-failed',
    retryable: false, message: 'REST 端口 7930 已被其他进程占用，无法热接入。' }) })
    .configure({ processPath: executablePath, pid: 42, restPort: 7930 }, { source: receiverDll })
  assert.equal(result.success, false)
  assert.match(result.warning, /7930/)
  assert.equal(parts.io.files.get(configPath), JSON.stringify(original))
  assert.deepEqual(persisted, [])
})

test('运行中的旧版接收端被卸下并装载配套新版时按接入成功回报，不再要求重启', async t => {
  const parts = await fixture(t, { Settings: { RestApiPort: 7878, RestApiEnabled: true } })
  if (!parts) return
  const persisted = []
  const staleModuleId = '11111111-2222-3333-4444-555555555555'
  const result = await hotload({ io: parts.io, persisted, receipt: () => ({ success: true, phase: 'host-ready',
    message: '已在原游戏进程卸载旧版接收端并装载配套新版，无需重启；继续验证接收端与 Base',
    restPort: 7878, connectHost: '127.0.0.1', receiverModuleId: parts.identity.moduleId,
    replaced: true, retiredReceivers: [staleModuleId] }) })
    .configure({ processPath: executablePath, pid: 42, restPort: 7878 }, { source: receiverDll })
  assert.equal(result.success, true)
  assert.equal(result.ready, true)
  assert.equal(result.receiverMismatch, false)
  assert.equal(result.needsRestart, false)
  assert.equal(result.warning, null)
  assert.equal(result.replaced, true)
  assert.deepEqual(result.retiredReceivers, [staleModuleId])
  assert.match(result.replaceNote, /已卸载运行中的旧版接收端/)
  assert.match(result.replaceNote, /未重启/)
  // 磁盘上的旧接收端仍要被换成配套版本，冷启动后不能回到旧版
  assert.deepEqual(persisted, [[pluginDirectory, receiverDll]])
  assert.equal(result.copyNote.status, 'exists')
})

test('面板自带热接入组件还是旧版时，给出可执行的更新指引而不是旧版那句拒绝', async t => {
  const parts = await fixture(t, { Settings: { RestApiPort: 7878, RestApiEnabled: true } })
  if (!parts) return
  const persisted = []
  const result = await hotload({ io: parts.io, persisted, receipt: () => ({ success: false, phase: 'upgrade-required',
    retryable: false, message: '运行中的 TsWebHost 与此发行包不匹配；已保留现有实例，首次热接入不会强制卸载旧版' }) })
    .configure({ processPath: executablePath, pid: 42, restPort: 7878 }, { source: receiverDll })
  assert.equal(result.success, false)
  assert.match(result.warning, /热接入组件还是旧版/)
  assert.match(result.warning, /resources\/hotload/)
  assert.match(result.warning, /resources\/TsWebHost\.dll/)
  assert.match(result.warning, /无需重启面板/)
  assert.doesNotMatch(result.warning, /不会强制卸载旧版/)
})

test('替换回执仍是旧 MVID 时如实报告替换未完成，不把接入当成成功', async t => {
  const parts = await fixture(t, { Settings: { RestApiPort: 7878, RestApiEnabled: true } })
  if (!parts) return
  const persisted = []
  const staleModuleId = '11111111-2222-3333-4444-555555555555'
  const result = await hotload({ io: parts.io, persisted, receipt: () => ({ success: true, phase: 'host-ready',
    message: '已在原游戏进程卸载旧版接收端并装载配套新版，无需重启；继续验证接收端与 Base',
    restPort: 7878, receiverModuleId: staleModuleId, replaced: true, retiredReceivers: [staleModuleId] }) })
    .configure({ processPath: executablePath, pid: 42, restPort: 7878 }, { source: receiverDll })
  assert.equal(result.success, true)
  assert.equal(result.ready, false)
  assert.equal(result.receiverMismatch, true)
  assert.equal(result.needsRestart, true)
  assert.match(result.warning, /不一致/)
  assert.match(result.warning, /替换未完成/)
  assert.match(result.warning, /重启一次 TShock/)
})
