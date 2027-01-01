import { registered, provision } from './registered.js'
import { storageMode, privateIp } from './world.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import net from 'node:net'
import { once } from 'node:events'
const here = path.dirname(fileURLToPath(import.meta.url))
const read = async (f) => JSON.parse((await fs.readFile(f, 'utf8')).replace(/^\uFEFF/, ''))
const hash = (b) => createHash('sha256').update(b).digest('hex')
const check = (ok, message) => {
  if (!ok) throw Error(message)
}
export const exists = async (f) =>
  fs.lstat(f).then(
    () => true,
    (e) => {
      if (e.code !== 'ENOENT') throw e
      return false
    },
  )
export async function atomic(file, data) {
  const temp = file + '.' + randomUUID()
  await fs.writeFile(temp, data, { flag: 'wx', mode: 0o600 })
  await fs.rename(temp, file)
}
const fixed = [
  'kernel.mjs',
  'pair.mjs',
  'effects.mjs',
  'manage.mjs',
  'rollout.mjs',
  'transfer-gate.mjs',
  'watch.mjs',
]
const names = ['business.mjs', 'release.json', 'Dimensions.Core.dll', 'Dimensions.Core.dll.sha256']
export async function payload() {
  const { api, schema, version, files } = await read(path.join(here, 'bundle.json'))
  check(api === 2 && schema === 1 && /^\d+\.\d+\.\d+(?:-[\w-]+)?$/.test(version), '包版本或格式不兼容')
  const bytes = {}
  for (const key of [...fixed, ...names, 'Dimensions.Loader.dll', 'init-local.mjs']) {
    const b = Buffer.from(files[key].content, 'base64')
    check(hash(b) === files[key].sha256, '文件摘要不匹配 ' + key)
    bytes[key] = b
  }
  const release = JSON.parse(bytes['release.json'])
  check(
    release.api === api &&
      release.schema === schema &&
      release.version === version &&
      release.sha256 === hash(bytes['business.mjs']) &&
      hash(bytes['Dimensions.Core.dll']) === String(bytes['Dimensions.Core.dll.sha256']).trim().toLowerCase(),
    '代理与桥接清单不匹配',
  )
  return { version, bytes }
}
const rootOf = (dir) => path.join(dir, 'tshock', 'tsweb', 'dimensions')
const dll = (dir) => path.join(dir, 'ServerPlugins', 'Dimensions.Loader.dll')
async function put(file, bytes) {
  if (await exists(file)) {
    check((await fs.readFile(file)).equals(bytes), '目标文件已存在且内容不同 ' + path.basename(file))
    return
  }
  await fs.writeFile(file, bytes, { flag: 'wx', mode: 0o600 })
}
async function stage(dir, version, bytes, keys) {
  const target = path.join(dir, 'releases', version)
  await fs.mkdir(target, { recursive: true })
  for (const key of keys) await put(path.join(target, key), bytes[key])
}
function bindings(service, pointer) {
  return (
    pointer?.bindings ?? [
      ...service.config.targets.map((target) => ({ target, backend: service.backends[target.serverId] })),
      ...(pointer?.additions ?? []),
    ]
  )
}

// File locations were recorded in initial installation order. Never look up
// a local directory by the current routing order or touch a removed node.
export function deploymentNodes(service, pointer, servers) {
  const local = [],
    remote = []
  for (const row of bindings(service, pointer)) {
    if (row.backend?.managed) remote.push(row)
    else {
      const i = service.config.targets.findIndex(
        (t) => t.id === row.target.id && t.serverId === row.target.serverId,
      )
      check(i >= 0 && servers[i], '未找到已绑定的本机子服目录')
      local.push(servers[i])
    }
  }
  return { local, remote }
}
// Staging never touches the live pointers. Only the kernel can activate a release.
export async function stageUpdate(home, ctx, initial = false) {
  const { version, bytes } = await payload()
  const { servers } = await read(path.join(home, 'installation.json'))
  for (const key of fixed)
    check((await fs.readFile(path.join(home, key))).equals(bytes[key]), '常驻入口已变化，需要停服维护')
  const service = await read(path.join(home, 'service.json'))
  const active = path.join(home, 'active.json')
  const pointer = (await exists(active)) ? await read(active) : null
  const { local, remote } = deploymentNodes(service, pointer, servers)
  const config = pointer?.policy?.advanced?.settings ?? service.config
  for (const dir of local)
    check(
      (await fs.readFile(dll(dir))).equals(bytes['Dimensions.Loader.dll']),
      '子服 Loader 已变化，需要停服维护',
    )
  for (const { target, backend } of remote)
    await provision(
      ctx,
      target,
      backend,
      { version, bytes },
      config.identity.guestGroup,
      initial,
      undefined,
      config.centerBaseUrl,
      config.identity.enabled,
    )
  for (const dir of local) await stage(rootOf(dir), version, bytes, names.slice(2))
  await stage(home, version, bytes, names.slice(0, 2))
  return version
}
async function free(port, host) {
  const s = net.createServer()
  try {
    s.listen(port, host)
    await once(s, 'listening')
  } finally {
    s.close()
  }
}
// The administrator supplies paths through a local file only, never an HTTP request.
export async function addWorld(planFile, home, gatewayDir) {
  const gateway = path.join(gatewayDir, 'gateway.json')
  const owner = await read(gateway)
  check(path.resolve(owner.home) === path.resolve(home), '网关与服务目录不一致')
  const plan = await read(path.join(home, 'plan.json'))
  const item = await read(planFile)
  check(item.stopped === true, '请先停止监控、独立服务和待添加子服')
  const world = { ...item, staged: true, directory: path.resolve(path.dirname(planFile), item.directory) }
  const active = path.join(home, 'active.json')
  const pointer = (await exists(active)) ? await read(active) : null
  const old = await read(path.join(home, 'service.json'))
  const current = bindings(old, pointer)
  const config = pointer?.policy?.advanced?.settings ?? old.config
  const known = [...current, ...(pointer?.retired ?? [])]
  check(
    !known.some(({ target }) => target.id === world.id || target.serverId === (world.serverId || world.id)),
    '当前或已退役的子服请通过面板向导核对后重新接入',
  )
  check(current.length < 32, '子服数量超限')
  const incoming = [world.tunnel?.game ?? world.game, world.tunnel?.rest ?? world.rest].map(
    (port) => 'http://127.0.0.1:' + port,
  )
  check(
    !known.some(
      ({ target, backend }) =>
        incoming.includes('http://' + target.host + ':' + target.port) || incoming.includes(backend.endpoint),
    ),
    '端口与已绑定或退役子服冲突',
  )
  // Generate credentials for the one new local node only. The original
  // installer plan can still contain retired worlds and a former fallback.
  const draftPlan = {
    ...plan,
    listenPort: config.listenPort,
    centerBaseUrl: config.centerBaseUrl,
    identity: { enabled: config.identity.enabled, guestGroup: config.identity.guestGroup },
    fallbackId: world.id,
    worlds: [{ ...world, staged: false }],
  }
  plan.worlds.push(world)
  const disk = await read(path.join(home, 'installation.json'))
  check(disk.servers.length === plan.worlds.length - 1, '节点清单不一致')
  return install(planFile, home, gatewayDir, {
    plan,
    disk,
    world,
    owner,
    draftPlan,
    listenHost: config.listenHost,
    epoch: pointer?.epoch,
  })
}
export async function install(planFile, home, gatewayDir, extension = null, ctx) {
  check(Number(process.versions.node.split('.')[0]) >= 24, '需要 Node 24 或更高版本')
  const { version, bytes } = await payload()
  const plan = extension?.plan ?? (await read(planFile))
  const gateway = path.join(gatewayDir, 'gateway.json')
  if (!extension)
    check(
      !(await exists(home)) &&
        !(await exists(gateway)) &&
        !(await exists(path.join(gatewayDir, 'accounts.json'))),
      '目标已有维度配置，请使用空目录或先完成迁移',
    )
  const servers = [...(extension?.disk.servers ?? [])],
    changes = []
  for (const w of extension ? [extension.world] : plan.worlds) {
    if (w.managed === true) {
      check(!extension && !!ctx && !w.tunnel, '登记子服请使用 TSWeb 面板下发')
      const s = registered(ctx, w.serverId)
      check(s.port === w.rest && (!w.host || w.host === s.host), '登记地址或 REST 端口不匹配')
      w.host = s.host
      servers.push(null)
      continue
    }
    const dir = await fs.realpath(path.resolve(path.dirname(planFile), w.directory))
    check(!servers.includes(dir), '同一子服不能重复安装')
    servers.push(dir)
    const cfg = path.join(dir, 'tshock', 'config.json')
    const original = await fs.readFile(cfg)
    const settings = JSON.parse(original.toString().replace(/^\uFEFF/, ''))
    const { Settings: s } = settings
    const ssc = await read(path.join(dir, 'tshock', 'sscconfig.json'))
    check(
      ssc.Settings.Enabled === (storageMode(w) !== 'client') && s.ServerPort === w.game,
      '请核对子服端口和 SSC 开关 ' + w.id,
    )
    check(
      !s.RestApiEnabled || (s.RestApiPort === w.rest && s.RestApiBindAddress === '127.0.0.1'),
      '已有 REST 绑定不匹配，请先确认 ' + w.id,
    )
    check(await exists(path.join(dir, 'ServerPlugins', 'TShockAPI.dll')), '没有找到 TShock')
    check(
      !(await exists(rootOf(dir))) &&
        !(await exists(dll(dir))) &&
        !(await exists(path.join(dir, 'ServerPlugins', 'DimensionsBridge.dll'))),
      '已装有桥接，请先迁移',
    )
    if (!w.tunnel) {
      await free(w.game, '0.0.0.0')
      await free(w.rest, '127.0.0.1')
    } else {
      // Never probe the remote game/REST ports on the gateway host.
      // A mounted node must be stopped explicitly before deployment.
      check(w.stopped === true, '请先确认远端子服已完全停止')
    }
    changes.push({ w, dir, cfg, original, settings })
  }
  await free(
    extension?.draftPlan.listenPort ?? plan.listenPort,
    extension?.listenHost ?? (plan.publicGame === true ? '0.0.0.0' : '127.0.0.1'),
  )
  await free(plan.controlPort, '127.0.0.1')
  if (plan.callbackHost && plan.callbackHost !== '127.0.0.1') {
    check(privateIp(plan.callbackHost), '回调地址须为本机内网 IPv4')
    await free(plan.controlPort, plan.callbackHost)
  }
  if (extension) {
    const active = path.join(home, 'active.json')
    check(
      ((await exists(active)) ? (await read(active)).version : extension.disk.version) === version,
      '请用当前运行版本的发行包扩容',
    )
    for (const key of fixed)
      check((await fs.readFile(path.join(home, key))).equals(bytes[key]), '常驻程序与当前发行包不一致')
  }
  const rootDir = extension ? path.join(home, 'addition-' + randomUUID()) : home
  await fs.mkdir(rootDir, { mode: 0o700 })
  const undo = []
  try {
    const init = path.join(rootDir, 'init-local.mjs')
    await put(init, bytes['init-local.mjs'])
    const draft = path.join(rootDir, 'private')
    const verified = path.join(rootDir, 'plan.json')
    await put(verified, Buffer.from(JSON.stringify(extension?.draftPlan ?? plan)))
    execFileSync(process.execPath, [init, verified, draft, version], { windowsHide: true, stdio: 'pipe' })
    const service = await read(path.join(draft, 'service.json'))
    if (!extension) {
      const managed = service.config.targets.filter((t) => service.backends[t.serverId].managed)
      if (managed.length) {
        const pending = path.join(gatewayDir, 'pending-install.json')
        const fingerprint = createHash('sha256').update(JSON.stringify({ plan, version })).digest('hex')
        if (await exists(pending)) {
          const saved = await read(pending)
          check(saved.fingerprint === fingerprint, '存在未完成的登记子服部署，请使用原安装计划继续')
          for (const t of managed) {
            const b = service.backends[t.serverId]
            const prior = saved.credentials.find((c) => c.id === t.id)
            t.bridgeKey = prior.key
            b.token = prior.token
            const file = path.join(draft, 'server-' + t.id, 'bridge.json')
            const config = await read(file)
            await atomic(file, JSON.stringify({ ...config, Key: t.bridgeKey, ServiceToken: b.token }))
          }
        } else
          await atomic(
            pending,
            JSON.stringify({
              fingerprint,
              credentials: managed.map((t) => ({
                id: t.id,
                key: t.bridgeKey,
                token: service.backends[t.serverId].token,
              })),
            }),
          )
      }
      for (const key of fixed) await put(path.join(home, key), bytes[key])
      await put(path.join(home, 'service.json'), Buffer.from(JSON.stringify(service)))
      await put(path.join(home, 'installation.json'), Buffer.from(JSON.stringify({ servers, version })))
    }
    for (const { w, dir, cfg, original, settings } of changes) {
      const root = rootOf(dir)
      await fs.mkdir(path.dirname(root), { recursive: true })
      await fs.mkdir(root)
      undo.push(() => fs.rm(root, { recursive: true, force: true }))
      await fs.copyFile(path.join(draft, 'server-' + w.id, 'bridge.json'), path.join(root, 'bridge.json'), 1)
      await fs.copyFile(path.join(draft, 'server-' + w.id, 'active.txt'), path.join(root, 'active.txt'), 1)
      await fs.writeFile(dll(dir), bytes['Dimensions.Loader.dll'], { flag: 'wx' })
      undo.push(() => fs.unlink(dll(dir)))
      const s = settings.Settings
      Object.assign(s, { RestApiEnabled: true, RestApiBindAddress: '127.0.0.1', RestApiPort: w.rest })
      s.ApplicationRestTokens ??= {}
      s.ApplicationRestTokens[service.backends[w.serverId || w.id].token] = {
        Username: 'dimensions_rest_v2',
        UserGroupName: 'dimensions_rest_v2',
      }
      await put(path.join(draft, w.id + '.original.json'), original)
      check((await fs.readFile(cfg)).equals(original), '子服配置已改变')
      const next = JSON.stringify(settings, null, 2)
      await atomic(cfg, next)
      undo.push(async () => {
        if ((await fs.readFile(cfg, 'utf8')) === next) await atomic(cfg, original)
      })
    }
    if (extension) {
      const t = service.config.targets.at(-1)
      Object.assign(t, { entry: false, enabled: false })
      const old = await read(path.join(home, 'service.json'))
      const active = path.join(home, 'active.json')
      const pointer = (await exists(active)) ? await read(active) : null
      check(pointer?.epoch === extension.epoch, '运行配置已变化，请停服后重试')
      const settings = pointer?.policy?.advanced?.settings
      const existing = settings?.targets ?? bindings(old, pointer).map((r) => r.target)
      check(
        existing.length < 32 &&
          !existing.some(
            (r) =>
              r.command === t.command ||
              r.name === t.name ||
              r.serverId === t.serverId ||
              r.id === t.id ||
              (r.host === t.host && r.port === t.port),
          ),
        '已有同名世界或命令',
      )
      check(
        !t.archiveGroupId ||
          (settings ?? old.config).identity.archiveGroups.some((r) => r.id === t.archiveGroupId),
        '请先配置共享存档组',
      )
      old.config.targets.push(t)
      old.backends[t.serverId] = service.backends[t.serverId]
      if (pointer?.bindings) pointer.bindings.push({ target: t, backend: service.backends[t.serverId] })
      const { bridgeKey, backendReady, ...visible } = t
      const row = { ...visible, hidden: false, distributionValue: 10 }
      extension.owner.targets = bindings(old, pointer).map(
        ({ target: { id, serverId, sscMode, archiveGroupId, enabled } }) => ({
          id,
          serverId,
          sscMode,
          archiveGroupId,
          enabled,
        }),
      )
      extension.owner.identity = (settings ?? old.config).identity
      if (pointer?.policy) {
        pointer.policy.targets.push({
          id: t.id,
          entry: false,
          hidden: false,
          distributionValue: 10,
          name: t.name,
        })
        if (settings) settings.targets.push(row)
      }
      if (pointer) {
        pointer.epoch++
        delete pointer.decision
      }
      await stage(rootOf(servers.at(-1)), version, bytes, names.slice(2))
      const files = [
        ['plan.json', plan],
        ['installation.json', { ...extension.disk, servers }],
        ['service.json', old],
        [gateway, extension.owner],
      ]
      if (pointer) files.push(['active.json', pointer])
      for (const [name, value] of files) {
        const file = path.resolve(home, name)
        const before = await fs.readFile(file)
        await put(path.join(rootDir, path.basename(file) + '.original'), before)
        const next = JSON.stringify(value)
        await atomic(file, next)
        undo.push(async () => {
          if ((await fs.readFile(file, 'utf8')) === next) await atomic(file, before)
        })
      }
      return { version, worlds: servers.length, staged: t.id }
    }
    await stageUpdate(home, ctx, true)
    await fs.mkdir(gatewayDir, { recursive: true })
    const { controlPort, managementKey, config } = service
    await fs.writeFile(
      gateway,
      JSON.stringify({
        controlPort,
        managementKey,
        home,
        version,
        automaticUpdate: plan.automaticUpdate === true,
        identity: config.identity,
        targets: config.targets.map(({ id, serverId, sscMode, archiveGroupId, enabled }) => ({
          id,
          serverId,
          sscMode,
          archiveGroupId,
          enabled,
        })),
      }),
      { flag: 'wx', mode: 0o600 },
    )
    if (servers.includes(null)) await fs.unlink(path.join(gatewayDir, 'pending-install.json')).catch(() => {})
    return { version, worlds: servers.length }
  } catch (error) {
    for (const revert of undo.reverse())
      await revert().catch(() => console.error('安装回退失败，请核对原始配置'))
    // Keep diagnosis and original backups without blocking a corrected plan.
    await fs.rename(rootDir, rootDir + '.failed-' + randomUUID()).catch(() => {})
    throw error
  }
}
export function start(home) {
  const p = spawn(process.execPath, [path.join(home, 'watch.mjs')], {
    cwd: home,
    stdio: 'ignore',
    detached: true,
    windowsHide: true,
  })
  p.unref()
  return p.pid
}
