// Generate into a new directory only. Never read, start or modify the user's servers.
import { storageMode, privateIp } from './panel/world.js'
import { centerAddress } from './panel/callback.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { identityDefaults, validateIdentity } from '../plugins/dimensions/identity-config.js'

const [file, out, version = '2.0.0-a'] = process.argv.slice(2)
if (!file || !out || !/^\d+\.\d+\.\d+(?:-[\w-]+)?$/.test(version))
  throw Error('用法 node init-local.mjs worlds.example.json 新目录 [初始版本]')
const {
  listenPort,
  controlPort,
  fallbackId,
  worlds,
  publicGame = false,
  maxPlayers = 0,
  callbackHost,
  centerBaseUrl: suppliedCenter,
  identity = {},
} = JSON.parse(await fs.readFile(file, 'utf8'))
const host = '127.0.0.1'
const centerBaseUrl = centerAddress(suppliedCenter)
if (callbackHost !== undefined && !privateIp(callbackHost)) throw Error('回调监听地址必须为受保护的内网 IPv4')
const endpoints = new Set()
const ports = new Set()
function reserve(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || ports.has(port)) throw Error('端口无效或重复')
  ports.add(port)
}
if (!Number.isSafeInteger(maxPlayers) || maxPlayers < 0)
  throw Error('入口连接上限须为非负整数，0 表示沿用子服准入')
reserve(listenPort)
reserve(controlPort)
const key = () => randomBytes(32).toString('hex')
const managementKey = key()
const backends = Object.create(null)
const names = new Set()
const valid = (s) => typeof s === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(s)
if (!Array.isArray(worlds) || !worlds.length || worlds.length > 32) throw Error('需配置 1 到 32 个世界')
const targets = worlds.map((world) => {
  const { id, name, game, rest, group = '' } = world
  if (world.staged !== undefined && typeof world.staged !== 'boolean') throw Error('预装标志须为布尔值')
  const serverId = world.serverId || id
  const sscMode = storageMode(world)
  if (
    typeof serverId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,80}$/.test(serverId) ||
    Object.hasOwn(backends, serverId) ||
    serverId in Object.prototype
  )
    throw Error('TSWeb 服务器 ID 无效或重复')
  if (
    !valid(id) ||
    worlds.filter((w) => w.id === id).length !== 1 ||
    /^(dimensions|who|ping|void|constructor|com[0-9]|lpt[0-9]|con|prn|aux|nul)$/.test(id)
  )
    throw Error('世界标识须唯一，使用小写字母开头的英文命令')
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 60 ||
    /[\x00-\x1f\[\]]/.test(name) ||
    names.has(name.trim())
  )
    throw Error('世界名称为空、重复或无效')
  if (group !== '' && !valid(group)) throw Error('请填写存档组，小写字母开头，非 SSC 世界填写空字符串')
  names.add(name.trim())
  const { allowDirect = false, backupUsers = allowDirect, tunnel } = world
  if (typeof allowDirect !== 'boolean' || typeof backupUsers !== 'boolean' || (allowDirect && !backupUsers))
    throw Error('允许直连必须同时启用 Users 本地备份')
  // Different machines may reuse their native ports. Reserve only the
  // forward listeners in the gateway namespace. Control remains loopback.
  if (tunnel !== undefined) {
    const remotePorts = [game, rest, tunnel?.callback]
    if (
      !tunnel ||
      new Set(remotePorts).size !== 3 ||
      remotePorts.some((p) => !Number.isInteger(p) || p < 1 || p > 65535)
    )
      throw Error('远端游戏、REST 和回调端口无效或重复')
  }
  const registered = world.managed === true
  const address = registered ? world.host : host
  if (
    registered &&
    (tunnel ||
      !world.serverId ||
      !privateIp(address) ||
      (identity?.enabled !== false &&
        !address.startsWith('127.') &&
        !centerBaseUrl &&
        (!callbackHost || callbackHost.startsWith('127.'))))
  )
    throw Error('请核对已登记子服地址及独立服务内网回调地址')
  for (const port of [tunnel ? tunnel.game : game, tunnel ? tunnel.rest : rest]) {
    if (!Number.isInteger(port) || port < 1 || port > 65535 || endpoints.has(address + ':' + port))
      throw Error('端口无效或重复')
    endpoints.add(address + ':' + port)
    if (address === host) reserve(port)
    else if (address === callbackHost && port === controlPort) throw Error('端口冲突')
  }
  const callback =
    registered && !address.startsWith('127.')
      ? callbackHost?.startsWith('127.')
        ? undefined
        : callbackHost
      : host
  const hook = callback ? 'http://' + callback + ':' + (tunnel?.callback ?? controlPort) : ''
  backends[serverId] = {
    endpoint: 'http://' + address + ':' + (tunnel ? tunnel.rest : rest),
    token: key(),
    hook,
    managed: registered,
  }
  return {
    id,
    serverId,
    sscMode,
    name: name.trim(),
    host: address,
    port: tunnel ? tunnel.game : game,
    command: id,
    bridgeKey: key(),
    entry: id === fallbackId,
    enabled: world.staged !== true,
    backendReady: true,
    archiveGroupId: group,
    allowDirect,
    backupUsers,
  }
})
if (!targets.some((t) => t.entry && t.enabled)) throw Error('找不到备用大厅')
const config = {
  enabled: true,
  revision: 1,
  listenHost: publicGame === true ? '0.0.0.0' : host,
  listenPort,
  centerBaseUrl,
  maxPlayers,
  connectionLimit: 5,
  connectionRate: 12,
  connectTimeoutMs: 16000,
  identity: validateIdentity(
    {
      ...identityDefaults(),
      archiveGroups: [...new Set(targets.map((t) => t.archiveGroupId).filter(Boolean))].map((id) => ({
        id,
        name: id,
      })),
      enabled: true,
      ...identity,
    },
    targets,
  ),
  fallbackId,
  targets,
}
await fs.mkdir(out, { mode: 0o700 })
const write = (name, data) =>
  fs.writeFile(path.join(out, name), typeof data === 'string' ? data : JSON.stringify(data, null, 2), {
    mode: 0o600,
    flag: 'wx',
  })
await write('service.json', { version, controlPort, callbackHost, config, managementKey, backends })
await write('gateway.json', { controlPort, managementKey })
for (const { id, serverId, sscMode, bridgeKey, archiveGroupId, allowDirect, backupUsers } of targets) {
  const dir = 'server-' + id
  await fs.mkdir(path.join(out, dir), { mode: 0o700 })
  await write(dir + '/active.txt', version)
  await write(dir + '/bridge.json', {
    Key: bridgeKey,
    ...(backends[serverId].managed && { ServiceToken: backends[serverId].token }),
    Dimension: id,
    Enabled: true,
    Policy: {
      Managed: config.identity.enabled,
      HookBase: centerBaseUrl || backends[serverId].hook || 'http://127.0.0.1',
      ServerId: serverId,
      SscMode: sscMode,
      GuestGroup: config.identity.guestGroup,
      AllowDirect: allowDirect,
      BackupUsers: backupUsers,
      ArchiveGroupId: archiveGroupId,
    },
  })
}
console.log('已生成本机配置。请保护整个目录，并按说明为各隔离服配置对应的 REST 令牌。')
