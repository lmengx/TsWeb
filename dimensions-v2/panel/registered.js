import { createHash, randomBytes } from 'node:crypto'
import { privateIp, storageMode } from './world.js'
import { centerAddress } from './callback.js'
const root = 'tshock/tsweb/dimensions'
const hash = (b) => createHash('sha256').update(b).digest('hex')
const key = () => randomBytes(32).toString('hex')
const fail = (message, status = 409) => Object.assign(Error(message), { status })
export async function syncRegistry(ctx, rpc, onlyChanges = false) {
  const nodes = await rpc('registeredNodes')
  if (!nodes.length && onlyChanges) return
  const issues = []
  for (const { id, serverId, endpoint } of nodes) {
    const server = ctx.servers.getRaw(serverId)
    if (!server) issues.push({ id, reason: 'missing', message: '登记子服已删除，请核对原绑定' })
    else if (server.enabled === false) issues.push({ id, reason: 'disabled', message: '登记子服已停用' })
    else if (endpoint !== 'http://' + server.host + ':' + server.port)
      issues.push({ id, reason: 'changed', message: '子服登记地址已变化，请核对原绑定' })
  }
  if (onlyChanges && JSON.stringify((await rpc('status')).targetIssues) === JSON.stringify(issues)) return
  return rpc('reconcile', { issues })
}
export function registered(ctx, id) {
  const server = ctx.servers?.getRaw(id)
  if (
    !server ||
    server.enabled === false ||
    !privateIp(server.host) ||
    !Number.isInteger(server.port) ||
    server.port < 1 ||
    server.port > 65535
  )
    throw fail('请在 TSWeb 登记有效的内网 IPv4 及 REST 端口')
  return server
}
export function binding(server, input, settings) {
  const { serverId, name, command, port, allowDirect = false, backupUsers = allowDirect, group = '' } = input
  const host = server.host,
    local = host.startsWith('127.')
  const callback = local ? '127.0.0.1' : settings.callbackHost
  const canDirect = privateIp(callback) && (local || !callback.startsWith('127.'))
  if (
    !centerAddress(settings.config?.centerBaseUrl) &&
    !canDirect &&
    settings.config?.identity?.enabled !== false
  )
    throw fail('请先设置中心回连地址或可达的内网回调地址')
  if (
    !/^[a-zA-Z0-9_-]{1,80}$/.test(serverId) ||
    serverId in Object.prototype ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    port === server.port ||
    typeof allowDirect !== 'boolean' ||
    typeof backupUsers !== 'boolean' ||
    (allowDirect && !backupUsers)
  )
    throw fail('子服端口、身份或直连配置无效')
  const id = 'world_' + hash(serverId).slice(0, 16)
  let sscMode
  try {
    sscMode = storageMode(input)
  } catch (e) {
    throw fail(e.message, 400)
  }
  const target = {
    id,
    serverId,
    name,
    host,
    port,
    command,
    sscMode,
    enabled: true,
    entry: false,
    hidden: false,
    backendReady: true,
    distributionValue: 10,
    archiveGroupId: group,
    allowDirect,
    backupUsers,
    bridgeKey: key(),
  }
  return {
    target,
    backend: {
      managed: true,
      token: key(),
      endpoint: 'http://' + host + ':' + server.port,
      hook: canDirect ? 'http://' + callback + ':' + settings.controlPort : '',
    },
  }
}
export function bridgeSettings(t, b, guest = 'guest', centerBaseUrl = '', managed = true) {
  const hook = centerAddress(centerBaseUrl) || b.hook || (!managed && 'http://127.0.0.1')
  if (!hook) throw fail('缺少有效的子服回调地址')
  return {
    Key: t.bridgeKey,
    ServiceToken: b.token,
    Dimension: t.id,
    Enabled: true,
    Policy: {
      Managed: managed,
      HookBase: hook,
      ServerId: t.serverId,
      SscMode: t.sscMode,
      GuestGroup: guest,
      AllowDirect: !!t.allowDirect,
      BackupUsers: !!t.backupUsers,
      ArchiveGroupId: t.archiveGroupId || '',
    },
  }
}
// Only the bundled, checksum-verified files and generated settings are sent.
// No browser-controlled file path or payload is accepted.
export async function provision(
  ctx,
  t,
  b,
  { version, bytes },
  guest,
  initial = false,
  beforeWrite,
  centerBaseUrl = '',
  managed = true,
  detectStorage = false,
) {
  const s = registered(ctx, t.serverId)
  // Game traffic may use a separate host or domain. The deployment endpoint
  // is pinned to the enrolled TSWeb REST server for this binding.
  if (b.endpoint !== 'http://' + s.host + ':' + s.port || !b.managed)
    throw fail('子服登记地址已变化，请重新核对绑定')
  const call = async (op, body) => {
    const res = await ctx.tshock.postFor(s, '/data/file-manager/' + op, body, { timeoutMs: 15000 })
    if (!res.ok || Number(res.data?.status) !== 200 || !res.data?.result)
      throw fail(
        '文件管理未就绪或文件有冲突，请检查 FileManager 和子服权限',
        Number(res.data?.status) === 404 ? 404 : 409,
      )
    return res.data.result
  }
  const list = async (path) => (await call('list', { path })).entries
  const find = async (path) => {
    const slash = path.lastIndexOf('/')
    return (await list(path.slice(0, slash))).find(
      (f) => f.name.toLowerCase() === path.slice(slash + 1).toLowerCase(),
    )
  }
  const mkdir = async (path) => {
    const f = await find(path)
    if (f && !f.directory) throw fail('子服部署目录有冲突')
    if (!f) await call('create', { path, directory: 'true' })
  }
  const read = async (path, entry) => {
    if (!entry || entry.directory || entry.size > 4194304) throw fail('远端文件不存在或大小异常')
    const chunks = []
    for (let offset = 0; offset < entry.size;) {
      const part = await call('download', {
        path,
        offset: String(offset),
        length: '65536',
        version: entry.version,
      })
      const buf = Buffer.from(part.data, 'base64')
      if (
        part.offset !== offset ||
        part.version !== entry.version ||
        part.total !== entry.size ||
        !buf.length ||
        hash(buf) !== part.sha256.toLowerCase()
      )
        throw fail('远端文件校验失败')
      chunks.push(buf)
      offset += buf.length
    }
    return Buffer.concat(chunks)
  }
  const put = async (path, data) => {
    const f = await find(path)
    if (!f) {
      const { id } = await call('upload/start', { path, total: String(data.length), overwrite: 'false' })
      try {
        for (let offset = 0; offset < data.length; offset += 32768)
          await call('upload/chunk', {
            id,
            offset: String(offset),
            data: data.subarray(offset, offset + 32768).toString('base64'),
          })
        await call('upload/finish', { id })
      } catch (e) {
        await call('upload/cancel', { id }).catch(() => {})
        throw e
      }
    }
    if (!(await read(path, f || (await find(path)))).equals(data))
      throw fail('子服已有不同版本文件，禁止覆盖 ' + path)
  }
  const loader = 'ServerPlugins/Dimensions.Loader.dll'
  if (await find('ServerPlugins/DimensionsBridge.dll')) throw fail('子服仍有旧版维度桥接，已取消下发')
  const json = async (path) =>
    JSON.parse((await read(path, await find(path))).toString().replace(/^\uFEFF/, ''))
  if (initial) {
    const status = await ctx.tshock.fetchFor(s, '/v2/server/status', { players: true }, { timeoutMs: 5000 })
    if (
      !status.ok ||
      status.data?.playercount == null ||
      Number(status.data.playercount) !== 0 ||
      Number(status.data?.port) !== t.port
    )
      throw fail('请确认目标子服无人且游戏端口与登记一致')
    const ssc = (await json('tshock/sscconfig.json')).Settings.Enabled
    if (detectStorage && !t.archiveGroupId) t.sscMode = ssc ? 'local' : 'client'
    if (ssc !== (t.sscMode !== 'client')) throw fail('目标子服 SSC 模式与安装计划不一致')
    await beforeWrite?.()
    await mkdir('tshock/tsweb')
    await mkdir(root)
  }
  const configFile = root + '/bridge.json'
  const prior = await find(configFile)
  if (prior) {
    const raw = await json(configFile)
    if (
      raw.Dimension !== t.id ||
      raw.Key !== t.bridgeKey ||
      raw.ServiceToken !== b.token ||
      raw.Policy?.ServerId !== t.serverId
    )
      throw fail('已存在其他桥接绑定，禁止覆盖')
  } else if (!initial || (await list(root)).length || (await find(loader)))
    throw fail('桥接目录非空或缺少原绑定')
  if (initial && !prior)
    await put(configFile, Buffer.from(JSON.stringify(bridgeSettings(t, b, guest, centerBaseUrl, managed))))
  if (!initial && !(await find(loader))) throw fail('子服缺少 Loader，请安排维护')
  if (await find(loader)) await put(loader, bytes['Dimensions.Loader.dll'])
  const dir = root + '/releases/' + version
  await mkdir(root + '/releases')
  await mkdir(dir)
  for (const file of ['Dimensions.Core.dll', 'Dimensions.Core.dll.sha256'])
    await put(dir + '/' + file, bytes[file])
  if (initial) {
    await put(root + '/active.txt', Buffer.from(version))
    await put(loader, bytes['Dimensions.Loader.dll'])
  }
  return { version, verified: true }
}
