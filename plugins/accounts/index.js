import { AccessControl, policyChecked, policyAction } from './access-control.js'
import { applyGroup, storedAccounts, readGroups, groupLegacyAccounts, groupDefinition, membership, membershipKey, moveMembers } from './permission-groups.js'
import accessContract from './access.js'
/**
 * 本地账户存储与登录鉴权插件（ctx.auth）
 *
 * 方案（与之前一致，零依赖 node:crypto 实现）：
 *   - 密码哈希：scrypt（salt + timingSafeEqual）
 *   - JWT：自实现 HS256（HMAC-SHA256 + base64url），时效可配置（默认 7 天）
 *   - 登录挑战：RSA-OAEP（服务端 generateKeyPairSync + privateDecrypt，
 *     前端 Web Crypto 用公钥加密密码回传）
 *   - 首个管理员：无账户时免授权创建（不用 setup token）；有账户后该接口拒绝
 *
 * 存储（插件目录 data/ 下）：
 *   - data/accounts.json  按账户名存放登录身份，服务器管理员通过 groupId 引用权限组
 *   - data/permission-groups.json  按组 ID 存放全局授权与分服授权
 *   - data/auth.json      { jwtSecret, tokenExpire }（首次启动自动生成）
 *
 * 对外服务 ctx.auth：
 *   - hashPassword / verifyPassword
 *   - signToken / verifyToken / getJwtSecret / getTokenExpire
 *   - generateServerKeyPair / decryptPassword
 *   - hasAnyAccount / getAccount / listAccounts / createAccount / verifyAccount
 *   - changePassword / deleteAccount / resetPassword / updateRole
 *   - verifyAuth() / requireAdmin() —— Express 中间件工厂
 *
 * HTTP API（前缀 /api）：
 *   GET  /auth/get-server-key                     RSA-OAEP 公钥（登录挑战）
 *   POST /auth/login                              登录（RSA 加密密码 → JWT）
 *   POST /auth/create-admin                       首个管理员（无账户免授权，仅首次）
 *   POST /auth/change-password                    JWT + 旧密码改自己密码
 *   GET  /auth/accounts                           admin 账户列表
 *   POST /auth/accounts                           admin 添加账户
 *   DELETE /auth/accounts/:username               admin 删除账户
 *   POST /auth/accounts/:username/reset-password  admin 重置密码（返回随机密码）
 *   GET  /setup/check                             初始化状态（hasAccounts）
 *
 * 终端命令：
 *   reset-password   交互式输入新密码，重置 admin 密码
 *   accounts         列出全部账户
 */
import { Service } from '@deepseek-ai/cordis'
import crypto from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'accounts'
export const inject = ['webServer', 'terminal', 'paths']

const __dirname = path.dirname(fileURLToPath(import.meta.url))

/**
 * 遗留数据目录：重构前状态数据写在插件自己的 data/ 里（与源码同目录）。
 * 只使用宿主的 <dataDir>/accounts，不读取或搬运旧位置数据。
 */
const DEFAULT_DATA_DIR = path.resolve(__dirname, '../../data/accounts')

// ═══════════════════════════════════════════════════════════
// 密码哈希（scrypt）
// ═══════════════════════════════════════════════════════════

export function hashPassword(password) {
  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(String(password), salt, 64)
  return `scrypt:${salt.toString('hex')}:${hash.toString('hex')}`
}

export function verifyPassword(password, stored) {
  const [alg, saltHex, hashHex] = String(stored || '').split(':')
  if (alg !== 'scrypt' || !saltHex || !hashHex) return false
  try {
    const hash = crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), 64)
    const expect = Buffer.from(hashHex, 'hex')
    return expect.length === hash.length && crypto.timingSafeEqual(expect, hash)
  } catch {
    return false
  }
}

// ═══════════════════════════════════════════════════════════
// JWT（HS256 自实现）
// ═══════════════════════════════════════════════════════════

function b64url(buf) {
  return Buffer.from(buf).toString('base64url')
}

function parseDuration(s) {
  const m = /^(\d+)([smhd])$/.exec(String(s || ''))
  if (!m) return 3600
  const n = parseInt(m[1])
  const mult = { s: 1, m: 60, h: 3600, d: 86400 }[m[2]]
  return n * mult
}

export function signToken(payload, secret, expiresIn = '7d') {
  const now = Math.floor(Date.now() / 1000)
  const exp = now + parseDuration(expiresIn)
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const body = b64url(JSON.stringify({ ...payload, iat: now, exp }))
  const sig = crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url')
  return `${header}.${body}.${sig}`
}

export function verifyToken(token, secret) {
  const parts = String(token || '').split('.')
  if (parts.length !== 3) throw new Error('Invalid token')
  const [h, b, sig] = parts
  const expect = crypto.createHmac('sha256', secret).update(`${h}.${b}`).digest('base64url')
  if (sig !== expect) throw new Error('Invalid signature')
  const payload = JSON.parse(Buffer.from(b, 'base64url').toString())
  if (!Number.isFinite(payload.exp) || payload.exp <= Math.floor(Date.now() / 1000)) throw new Error('Token expired')
  return payload
}

// ═══════════════════════════════════════════════════════════
// 服务
// ═══════════════════════════════════════════════════════════

export class AuthService extends Service {
  constructor(ctx, options = {}) {
    super(ctx, 'auth')
    // 数据目录：显式 options > 宿主 ctx.paths（<dataDir>/accounts）> 遗留插件内 data/
    this.dataDir = options.dataDir
      ?? ctx.paths?.dataOf('accounts')
      ?? DEFAULT_DATA_DIR
    this.accountsPath = path.join(this.dataDir, 'accounts.json')
    this.authConfigPath = path.join(this.dataDir, 'auth.json')
    this.presetsPath = path.join(this.dataDir, 'permission-presets.json')
    this.groupsPath = path.join(this.dataDir, 'permission-groups.json')
    this.groups = null
    this.presets = null
    this.challengeExpire = options.challengeExpire ?? 120000
    this.accounts = null
    this.authConfig = null
    this.keyPairs = new Map() // keyId -> { privateKey, expiresAt }
    this.identityProvider = null
    this.access = new AccessControl(this)
    this._accountMutation = new AsyncLocalStorage()
    let pending = Promise.resolve()
    for (const method of ['createAccount', 'deleteAccount', 'updateRole', 'changePassword', 'changeLinkedPassword', 'resetPassword', 'migratePermissions', 'savePreset', 'writePreset', 'deletePreset', 'writeGroup', 'deleteGroup', 'moveGroupMembers']) {
      const original = this[method].bind(this)
      this[method] = (...args) => {
        const result = pending.then(async () => {
          await this.loadAccounts()
          const staged = Object.assign(Object.create(null), structuredClone(this.accounts))
          const state = { accounts: staged, groups: Object.assign(Object.create(null), this.groups) }
          const value = await this._accountMutation.run(state, () => original(...args))
          // Publish only after the staged mutation has been durably saved.
          this.accounts = staged
          this.groups = state.groups
          return value
        })
        pending = result.catch(() => {})
        return result
      }
    }
  }

  // ── JWT 配置（auth.json：jwtSecret 自动生成，tokenExpire 默认 7d）──
  async loadAuthConfig() {
    if (this.authConfig) return this.authConfig
    try {
      const content = await fs.readFile(this.authConfigPath, 'utf8')
      this.authConfig = JSON.parse(content)
    } catch (err) {
      if (err.code !== 'ENOENT') throw new Error('无法读取鉴权配置: ' + err.message)
      this.authConfig = {}
    }
    if (!this.authConfig.jwtSecret) {
      this.authConfig.jwtSecret = crypto.randomBytes(32).toString('hex')
    }
    if (!this.authConfig.tokenExpire) {
      this.authConfig.tokenExpire = '7d'
    }
    await this.persistAuthConfig()
    return this.authConfig
  }

  async persistAuthConfig() {
    try {
      await fs.mkdir(this.dataDir, { recursive: true })
      await fs.writeFile(this.authConfigPath, JSON.stringify(this.authConfig, null, 2), 'utf8')
    } catch (err) {
      throw new Error('无法写入鉴权配置: ' + err.message)
    }
  }

  async getJwtSecret() {
    const cfg = await this.loadAuthConfig()
    return cfg.jwtSecret
  }

  async getTokenExpire() {
    const cfg = await this.loadAuthConfig()
    return cfg.tokenExpire || '7d'
  }

  // ── 账户 ──
  async loadAccounts() {
    const staged = this._accountMutation.getStore()
    if (staged) return staged.accounts
    if (this.accounts) return this.accounts
    if (this._readingAccounts) return this._readingAccounts
    this._readingAccounts = this.readAccountStore()
    try { return await this._readingAccounts } finally { this._readingAccounts = null }
  }

  async readAccountStore() {
    let records
    try {
      records = JSON.parse(await fs.readFile(this.accountsPath, 'utf8'))
    } catch (err) {
      if (err.code !== 'ENOENT') throw new Error('无法读取账户文件: ' + err.message)
      records = {}
    }
    if (!records || typeof records !== 'object' || Array.isArray(records)) throw new Error('账户文件格式错误')
    const groups = await readGroups(this.groupsPath)
    for (const account of Object.values(records)) {
      if (account.permissionVersion !== 3) continue
      if (!account.groupId || !groups[account.groupId]) throw new Error('权限组丢失，请恢复 permission-groups.json')
      applyGroup(account, groups[account.groupId])
    }
    this.groups = groups
    this.accounts = Object.assign(Object.create(null), records)
    return this.accounts
  }

  async persistGroups(groups) {
    await fs.mkdir(this.dataDir, { recursive: true })
    const temporary = this.groupsPath + '.' + crypto.randomUUID() + '.tmp'
    try {
      await fs.writeFile(temporary, JSON.stringify(groups, null, 2), 'utf8')
      await fs.rename(temporary, this.groupsPath)
    } finally { await fs.rm(temporary, { force: true }).catch(() => {}) }
  }

  async writeGroup(id, body) {
    const { accounts, groups } = this._accountMutation.getStore()
    const group = groupDefinition(this, groups, id, body)
    groups[group.id] = group
    for (const account of Object.values(accounts)) {
      if (account.groupId === group.id) applyGroup(account, group)
    }
    await this.persistGroups(groups)
    return structuredClone(group)
  }

  async moveGroupMembers(id, body) {
    const { accounts, groups } = this._accountMutation.getStore()
    const moved = moveMembers(accounts, groups, id, body)
    // One staged write for the full batch. Readers keep the old membership until it commits.
    await this.persistAccounts()
    return { moved }
  }

  async deleteGroup(id) {
    const { accounts, groups } = this._accountMutation.getStore()
    if (!groups[id]) throw new Error('权限组不存在')
    if (Object.values(accounts).some(a => a.groupId === id)) throw new Error('请先将组内成员转移到其他权限组')
    delete groups[id]
    await this.persistGroups(groups)
  }

  async persistAccounts() {
    try {
      const accounts = await this.loadAccounts()
      await fs.mkdir(this.dataDir, { recursive: true })
      // Legacy/service callers are grouped by exact grants. Persist definitions before references.
      const groups = this._accountMutation.getStore()?.groups || this.groups
      if (groupLegacyAccounts(groups, accounts)) await this.persistGroups(groups)
      const temporary = this.accountsPath + '.' + crypto.randomUUID() + '.tmp'
      try {
        await fs.writeFile(temporary, JSON.stringify(storedAccounts(accounts), null, 2), 'utf8')
        await fs.rename(temporary, this.accountsPath)
      } finally { await fs.rm(temporary, { force: true }).catch(() => {}) }
    } catch (err) {
      throw new Error('无法写入账户文件: ' + err.message)
    }
  }

  async hasAnyAccount() {
    const acc = await this.loadAccounts()
    return Object.keys(acc).length > 0
  }

  async getAccount(username) {
    const acc = await this.loadAccounts()
    const key = String(username || '').toLowerCase()
    return acc[key] || null
  }

  async listAccounts() {
    await this.ensurePermissions()
    const acc = await this.loadAccounts()
    return Object.values(acc)
      .map((a) => ({ username: a.username, role: a.role, groupId: a.groupId || null, membershipKey: membershipKey(a), serverId: a.serverId || null, linkedTo: a.linkedTo || null, qq: a.qq || null, permissionVersion: 2, globalPermissions: a.globalPermissions || [], serverPermissions: a.serverPermissions || {}, unresolvedPermissions: a.unresolvedPermissions || [], authorizationRevision: a.authorizationRevision || 0, createdAt: a.createdAt, updatedAt: a.updatedAt }))
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
  }

  /** One identity check is shared by live availability checks and serialized creation. */
  async checkAccountIdentity({ source = 'local', username, qq, linkedTo } = {}) {
    if (!['local', 'qq'].includes(source)) return { available: false, message: '请选择普通账户或 QQ 绑定导入' }
    const accounts = Object.values(await this.loadAccounts())
    const provider = this.identityProvider
    let linked = null
    if (source === 'qq') {
      if (!provider) return { available: false, message: 'QQ 绑定插件不可用，请启用后重试' }
      if (!qq && !linkedTo) return { available: false, message: '请选择 QQ 绑定账户' }
      // Browser imports select an exact QQ, never an arbitrary game account or panel alias.
      linked = qq ? await provider.findByQq?.(String(qq).trim()) : await provider.find?.(linkedTo)
      if (!linked?.qq || !linked.username) return { available: false, message: '该 QQ 绑定已不存在，请重新选择' }
      if (!linked.passwordHash) return { available: false, message: '该 QQ 绑定账户尚未设置密码，请先处理' }
      if (qq && String(linked.qq) !== String(qq).trim()) return { available: false, message: 'QQ 绑定身份不匹配，请重新选择' }
      if (accounts.some(account => account.qq && String(account.qq) === String(linked.qq)))
        return { available: false, message: '该 QQ 已有面板账户，请先处理已有管理员账户' }
    }
    const name = String(linked?.username ?? username ?? '').trim()
    if (!name) return { available: false, message: '请输入用户名' }
    const identifiers = [name.toLowerCase(), ...(linked ? [String(linked.qq)] : [])]
    for (const account of accounts) {
      const live = account.linkedTo ? await this.getLinkedIdentity(account) : null
      const existing = [account.username, account.qq, live?.username].filter(Boolean).map(value => String(value).toLowerCase())
      const collision = identifiers.find(identifier => existing.includes(identifier))
      if (collision) return {
        available: false,
        message: linked
          ? `登录名 ${collision} 与已有管理员 ${account.username} 冲突，请先处理该账户后再导入`
          : `用户名已存在或与管理员 ${account.username} 的 QQ 登录标识重名，请先处理或更换用户名`,
      }
    }
    if (!linked) {
      const reserved = await this.identityProvider?.findByQq?.(name)
      if (reserved?.qq && String(reserved.qq) === name)
        return { available: false, message: `用户名与已绑定的 QQ 号 ${name} 重名，请从 QQ 绑定导入或先处理该绑定` }
    }
    if (linked && this.identityProvider !== provider) return { available: false, message: 'QQ 绑定插件已变更，请重新选择' }
    return { available: true, username: name, ...(linked ? { qq: String(linked.qq), linkedTo: linked.username } : {}), message: linked ? '可导入，使用对应玩家名或 QQ 号登录' : '用户名可用' }
  }

  async listQqAccountOptions(options) {
    const unavailable = { available: false, rows: [], total: 0, page: 1, pageSize: 20 }
    const provider = this.identityProvider
    if (typeof provider?.list !== 'function') return unavailable
    const result = await provider.list(options)
    const rows = await Promise.all(result.rows.map(async record => {
      const check = await this.checkAccountIdentity({ source: 'qq', qq: record.qq })
      return { username: record.username, qq: String(record.qq), available: check.available, reason: check.available ? '' : check.message }
    }))
    return this.identityProvider === provider ? { available: true, rows, total: result.total, page: result.page, pageSize: result.pageSize } : unavailable
  }

  /** 创建账户：QQ 导入只使用台账玩家名和 QQ 登录，不创建独立别名。 */
  async createAccount(username, password, role = 'admin', options = {}) {
    this.validateRole(role, options.serverId)
    options = await this.resolvePermissionOptions(role, options)
    const acc = await this.loadAccounts()
    if (options.bootstrap && Object.keys(acc).length) throw new Error('已存在账户，无法重复初始化')
    const source = options.qq || options.linkedTo ? 'qq' : options.source || 'local'
    const identity = await this.checkAccountIdentity({ source, username, qq: options.qq, linkedTo: options.linkedTo })
    if (!identity.available) throw new Error(identity.message)
    const { username: name, linkedTo, qq } = identity
    if (!linkedTo && !password) throw new Error('密码不能为空')
    const key = name.toLowerCase()

    const now = new Date().toISOString()
    acc[key] = {
      username: name,
      ...(linkedTo ? { linkedTo, qq } : { passwordHash: hashPassword(password) }),
      role,
      serverId: options.serverId || null,
      ...(options.groupId ? {} : this.access.validateGrants(options, role)),
      authorizationRevision: 1,
      permissionVersion: 2,
      sessionVersion: crypto.randomUUID(),
      createdAt: now,
      updatedAt: now
    }
    if (options.groupId) applyGroup(acc[key], this._accountMutation.getStore().groups[options.groupId])
    await this.persistAccounts()
    return { username: name, role, groupId: acc[key].groupId || null }
  }

  async verifyAccount(username, password) {
    await this.ensurePermissions()
    const accounts = await this.loadAccounts()
    const provider = this.identityProvider
    const identifier = String(username || '').trim().toLowerCase()
    if (!identifier) return null
    const matches = []
    for (const account of Object.values(accounts)) {
      if (account.linkedTo) {
        const linked = await this.getLinkedIdentity(account)
        if (linked && [linked.username.toLowerCase(), String(linked.qq)].includes(identifier)) matches.push({ account, linked })
      } else if (account.username.toLowerCase() === identifier) matches.push({ account })
    }
    // Historical conflicting aliases must never resolve to the wrong administrator.
    if (matches.length !== 1) return null
    const { account, linked } = matches[0]
    if (linked) {
      if (!provider || provider !== this.identityProvider || !await provider.verify(password, linked.passwordHash) || provider !== this.identityProvider) return null
    } else if (!verifyPassword(password, account.passwordHash)) return null
    return account
  }

  /** 改自己密码（JWT + 旧密码） */
  async changePassword(username, oldPassword, newPassword) {
    const account = await this.getAccount(username)
    if (!account) throw new Error('用户不存在')
    if (account.linkedTo) throw new Error('QQ 绑定账户请通过 QQ / 游戏修改密码')
    if (!oldPassword) throw new Error('旧密码为必填')
    if (!verifyPassword(oldPassword, account.passwordHash)) throw new Error('旧密码错误')
    if (!newPassword || String(newPassword).length === 0) throw new Error('新密码不能为空')
    if (String(newPassword) === String(oldPassword)) throw new Error('新密码不能与旧密码相同')
    account.passwordHash = hashPassword(newPassword)
    account.sessionVersion = crypto.randomUUID()
    account.updatedAt = new Date().toISOString()
    await this.persistAccounts()
    return { username: account.username, role: account.role }
  }

  async deleteAccount(username) {
    const account = await this.getAccount(username)
    if (!account) throw new Error('用户不存在')
    await this.protectLastSuperadmin(account)
    const acc = await this.loadAccounts()
    delete acc[String(username).toLowerCase()]
    await this.persistAccounts()
    return { username: account.username, role: account.role }
  }

  // 旧 QQ 服务在启用维度中心后会把 changePassword 转到中心，不能用于面板登录。
  linkedPasswordWriter() {
    if (!this.identityProvider?.findByQq) return null
    // qqBind 是可选服务，直接读 ctx.qqBind 会触发 Cordis 的硬依赖检查。
    const service = this.ctx.get('qqBind')
    if (!service) return null
    if (service.changeBoundPassword) return service.changeBoundPassword.bind(service)
    if (!this.ctx.get?.('dimensionAccounts')?.enabled) return service.changePassword?.bind(service)
    return null
  }

  async changeLinkedPassword(username, { qq, linkedTo, newPassword } = {}, actor) {
    if (actor?.usergroup !== 'superadmin') throw new Error('仅超级管理员可修改绑定密码')
    const account = await this.getAccount(username)
    if (!account?.linkedTo || !account.qq) throw new Error('该账户未绑定 QQ')
    if (typeof newPassword !== 'string' || newPassword.length < 6) throw new Error('新密码至少 6 位')
    if (Buffer.byteLength(newPassword, 'utf8') > 72) throw new Error('新密码不能超过 72 字节')
    const linked = await this.getLinkedIdentity(account)
    if (!linked || String(linked.qq) !== qq || !linked.username || linked.username !== linkedTo)
      throw new Error('QQ 绑定已变更，请刷新后重试')
    const write = this.linkedPasswordWriter()
    if (!write) throw new Error('QQ 绑定服务不可用，请检查插件版本')
    const result = await write({
      username: linked.username, qq: String(account.qq), password: newPassword, source: 'panel:' + actor.username,
    })
    return { success: true, pendingServers: result.failed?.length || 0 }
  }

  /** admin 重置密码：返回随机生成的新密码 */
  async resetPassword(username) {
    const account = await this.getAccount(username)
    if (!account) throw new Error('用户不存在')
    if (account.linkedTo) throw new Error('QQ 绑定账户请通过 QQ / 游戏重置密码')
    const plain = generateStrongPassword(16)
    account.passwordHash = hashPassword(plain)
    account.sessionVersion = crypto.randomUUID()
    account.updatedAt = new Date().toISOString()
    await this.persistAccounts()
    return { username: account.username, plainPassword: plain }
  }

  // ── RSA-OAEP 登录挑战 ──
  validateRole(role, serverId) {
    if (!['superadmin', 'admin', 'subadmin'].includes(role)) throw new Error('无效的管理员角色')
  }

  async protectLastSuperadmin(account) {
    const accounts = await this.loadAccounts()
    if (account.role === 'superadmin' && Object.values(accounts).filter(a => a.role === 'superadmin').length <= 1) {
      throw new Error('必须保留至少一个 superadmin')
    }
  }

  async updateRole(username, role, serverId, options = {}) {
    this.validateRole(role, serverId)
    await this.migratePermissionsInStore()
    options = await this.resolvePermissionOptions(role, options)
    const account = await this.getAccount(username)
    if (!account) throw new Error('用户不存在')
    if (role !== 'superadmin') await this.protectLastSuperadmin(account)
    const previousRole = account.role
    delete account.groupId
    delete account.groupRevision
    if (options.groupId) {
      applyGroup(account, this._accountMutation.getStore().groups[options.groupId])
    } else {
      const grants = this.access.validateGrants({
        globalPermissions: options.globalPermissions ?? (previousRole === role ? account.globalPermissions : []),
        serverPermissions: options.serverPermissions ?? (previousRole === role ? account.serverPermissions : {}),
      }, role, account)
      Object.assign(account, grants)
    }
    account.authorizationRevision = (account.authorizationRevision || 0) + 1
    const roleChanged = previousRole !== role
    account.role = role
    account.serverId = serverId || null
    account.permissionVersion = 2
    if (roleChanged) account.sessionVersion = crypto.randomUUID()
    account.updatedAt = new Date().toISOString()
    await this.persistAccounts()
    return { username: account.username, role, groupId: account.groupId || null, serverId: account.serverId }
  }

  async ensurePermissions() {
    const accounts = await this.loadAccounts()
    if (this._checkedPermissionAccounts === accounts) return
    if (Object.values(accounts).some(account => account.permissionVersion !== 2 || (account.role === 'subadmin' && !account.groupId))) await this.migratePermissions()
    this._checkedPermissionAccounts = this.accounts
  }

  async migratePermissions() {
    const changed = await this.migratePermissionsInStore()
    if (changed || Object.values(await this.loadAccounts()).some(a => a.role === 'subadmin' && !a.groupId))
      await this.persistAccounts()
  }

  async migratePermissionsInStore() {
    let changed = false
    const modules = this.access.entries('modules')
    for (const account of Object.values(await this.loadAccounts())) {
      if (account.permissionVersion === 2) continue
      if (account.permissionVersion && account.permissionVersion !== 1) throw new Error('不兼容的账户权限版本，原数据已保留')
      if (!['superadmin', 'admin', 'subadmin', 'custom'].includes(account.role)) throw new Error('旧账户角色无效，无法迁移')
      const oldRole = account.role
      const permissions = account.extraPermissions || []
      if (!Array.isArray(permissions) || !Array.isArray(account.extraServerIds || [])) throw new Error('旧授权数据格式错误，原数据已保留')
      const ids = [...new Set([...(account.extraServerIds || []), ...(oldRole === 'subadmin' && account.serverId ? [String(account.serverId)] : [])])]
      const globalPermissions = [], serverPermissions = Object.create(null)
      for (const module of modules) {
        if (module.grantable === false || module.superadminOnly || oldRole === 'superadmin') continue
        const explicit = permissions.includes(module.permission)
        const baseline = module.roles.includes(oldRole)
        if (!explicit && !baseline) continue
        if (oldRole === 'admin') {
          if (explicit) globalPermissions.push(module.permission)
        } else {
          if (module.scope === 'global') globalPermissions.push(module.permission)
          // Supporting server APIs keep the scope of the original module grant.
          for (const id of this.access.isServerScoped(module) ? ids : []) {
            if (!serverPermissions[id]) serverPermissions[id] = []
            serverPermissions[id].push(module.permission)
          }
        }
      }
      account.legacyPermissionState = { role: oldRole, serverId: account.serverId || null, extraPermissions: permissions, extraServerIds: account.extraServerIds || [] }
      account.unresolvedPermissions = permissions.filter(permission => !modules.some(module => module.permission === permission && module.grantable !== false && !module.superadminOnly))
      Object.assign(account, { role: oldRole === 'custom' ? 'subadmin' : oldRole, globalPermissions, serverPermissions, permissionVersion: 2, authorizationRevision: (account.authorizationRevision || 0) + 1 })
      if (!account.sessionVersion) account.sessionVersion = crypto.randomUUID()
      delete account.extraPermissions
      delete account.extraServerIds
      changed = true
    }
    return changed
  }

  async resolvePermissionOptions(role, options) {
    if ('extraPermissions' in options || 'extraServerIds' in options) throw new Error('授权数据已升级，请刷新界面并使用服务器—权限绑定')
    if (options.groupId !== undefined) {
      if (role !== 'subadmin' || typeof options.groupId !== 'string' || !this._accountMutation.getStore().groups[options.groupId])
        throw new Error('请选择有效的权限组')
      if (options.groupRevision !== undefined && options.groupRevision !== this._accountMutation.getStore().groups[options.groupId].revision)
        throw new Error('权限组已变更，请刷新后重新选择')
      if (options.presetId || options.globalPermissions !== undefined || options.serverPermissions !== undefined)
        throw new Error('只能分配权限组')
    }
    if (!options.presetId) return options
    const preset = (await this.loadPresets())[options.presetId]
    if (!preset) throw new Error('权限预设不存在')
    if (preset.permissionVersion !== 2) throw new Error('不兼容的权限预设版本')
    if (role !== preset.role) throw new Error('请明确选择与预设一致的账户角色')
    if (options.globalPermissions !== undefined || options.serverPermissions !== undefined) throw new Error('预设和手工权限不能同时提交')
    return { ...options, globalPermissions: structuredClone(preset.globalPermissions), serverPermissions: structuredClone(preset.serverPermissions) }
  }

  async loadPresets() {
    if (this.presets) return this.presets
    try {
      const parsed = JSON.parse(await fs.readFile(this.presetsPath, 'utf8'))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('预设格式错误')
      this.presets = Object.assign(Object.create(null), parsed)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      this.presets = Object.create(null)
    }
    return this.presets
  }

  async permissionSnapshot(username) {
    const account = await this.getAccount(username)
    if (!account) throw new Error('用户不存在')
    return structuredClone({ role: account.role, globalPermissions: account.globalPermissions || [], serverPermissions: account.serverPermissions || {} })
  }

  async persistPresets(presets) {
    await fs.mkdir(this.dataDir, { recursive: true })
    const temporary = this.presetsPath + '.' + crypto.randomUUID() + '.tmp'
    try {
      await fs.writeFile(temporary, JSON.stringify(presets, null, 2), 'utf8')
      await fs.rename(temporary, this.presetsPath)
    } finally { await fs.rm(temporary, { force: true }).catch(() => {}) }
    this.presets = presets
  }

  async savePreset(username, name) {
    if ((await this.getAccount(username))?.permissionVersion !== 2) throw new Error('请先完成旧账户权限迁移')
    return this._storePreset(null, name, await this.permissionSnapshot(username))
  }

  async writePreset(id, { name, role, globalPermissions, serverPermissions } = {}) {
    const previous = id === null ? null : (await this.loadPresets())[id]
    if (id !== null && !previous) throw new Error('权限预设不存在')
    if (previous && previous.permissionVersion !== 2) throw new Error('不兼容的权限预设版本')
    this.validateRole(role)
    if (globalPermissions === undefined || serverPermissions === undefined) throw new Error('请提交完整的权限配置')
    const grants = this.access.validateGrants({ globalPermissions, serverPermissions }, role, previous || {})
    return this._storePreset(previous, name, { role, ...grants })
  }

  async _storePreset(previous, name, snapshot) {
    name = typeof name === 'string' ? name.trim() : ''
    if (!name || name.length > 80) throw new Error('预设名称须为 1–80 个字符')
    const presets = Object.assign(Object.create(null), await this.loadPresets())
    if (!previous && Object.keys(presets).length >= 200) throw new Error('权限预设最多 200 项')
    const preset = {
      id: previous?.id ?? crypto.randomUUID(), name, permissionVersion: 2, ...snapshot,
      createdAt: previous?.createdAt ?? new Date().toISOString(),
    }
    presets[preset.id] = preset
    await this.persistPresets(presets)
    return preset
  }

  async deletePreset(id) {
    const presets = Object.assign(Object.create(null), await this.loadPresets())
    if (!Object.hasOwn(presets, id)) throw new Error('权限预设不存在')
    delete presets[id]
    await this.persistPresets(presets)
  }

  registerIdentityProvider(provider) {
    this.identityProvider = provider
    return () => { if (this.identityProvider === provider) this.identityProvider = null }
  }

  /** 认证只按授权 QQ 精确查找，不能回退到同名游戏账户。 */
  async getLinkedIdentity(account) {
    if (!account.qq) return null
    const provider = this.identityProvider
    const linked = await provider?.findByQq?.(account.qq)
    return provider === this.identityProvider && linked?.passwordHash && String(linked.qq) === String(account.qq) ? linked : null
  }

  async issueToken(account) {
    let identityVersion
    if (account.linkedTo) {
      const linked = await this.getLinkedIdentity(account)
      if (!linked?.passwordHash) throw new Error('QQ 绑定已失效')
      identityVersion = crypto.createHash('sha256').update(linked.passwordHash).digest('hex')
    }
    return signToken({ username: account.username, usergroup: account.role, sessionVersion: account.sessionVersion, identityVersion }, await this.getJwtSecret(), await this.getTokenExpire())
  }

  async authenticateToken(token) {
    const payload = verifyToken(token, await this.getJwtSecret())
    await this.ensurePermissions()
    const account = await this.getAccount(payload.username)
    if (!account || payload.sessionVersion !== account.sessionVersion) throw new Error('会话已失效，请重新登录')
    let identityVersion = null
    if (account.linkedTo) {
      const linked = await this.getLinkedIdentity(account)
      if (!linked?.passwordHash) throw new Error('QQ 绑定已失效')
      identityVersion = crypto.createHash('sha256').update(linked.passwordHash).digest('hex')
      if (payload.identityVersion !== identityVersion) throw new Error('QQ 密码已变更，请重新登录')
    }
    return { username: account.username, usergroup: account.role, serverId: account.serverId || null, permissionVersion: 2, globalPermissions: account.globalPermissions || [], serverPermissions: account.serverPermissions || {}, authorizationRevision: account.authorizationRevision || 0, linkedTo: account.linkedTo || null, identityVersion, sessionVersion: account.sessionVersion, exp: payload.exp }
  }

  async authenticateActor(actor) {
    await this.ensurePermissions()
    const account = await this.getAccount(actor?.username)
    if (!actor?.sessionVersion || !account || account.sessionVersion !== actor.sessionVersion) throw new Error('任务发起人的会话已失效')
    if (account.linkedTo) {
      const identity = await this.getLinkedIdentity(account)
      if (!identity?.passwordHash || crypto.createHash('sha256').update(identity.passwordHash).digest('hex') !== actor.identityVersion) throw new Error('任务发起人的 QQ 身份已失效')
    }
    return { username: account.username, usergroup: account.role, globalPermissions: account.globalPermissions || [], serverPermissions: account.serverPermissions || {}, authorizationRevision: account.authorizationRevision || 0, sessionVersion: account.sessionVersion }
  }

  canAccessServer(user, id, request) {
    if (request) return this.access.authorizeServer(user, this.access.action(policyAction(request)), String(id))
    return ['superadmin', 'admin'].includes(user?.usergroup) || (user?.usergroup === 'subadmin' && Boolean(id) && this.access.hasServerGrant(user, String(id)))
  }

  filterServers(user, servers, request) {
    const action = request && this.access.action(policyAction(request))
    if (request && !action) return []
    return servers.filter(s => action ? this.access.authorizeServer(user, action, s.id ?? s.serverId) : this.canAccessServer(user, s.id ?? s.serverId))
  }

  filterAudit(user, entries, request) {
    const action = request && this.access.action(policyAction(request))
    if (request && !action) return []
    if (['superadmin', 'admin'].includes(user?.usergroup)) return entries
    return entries.filter(entry => {
      const ids = entry.serverId ? [entry.serverId] : entry.serverIds
      return Array.isArray(ids) && ids.length > 0 && ids.every(id => action ? this.access.authorizeServer(user, action, id) : this.canAccessServer(user, id))
    })
  }

  requireServerManager() {
    return (req, res, next) => {
      if (policyChecked(req)) return next()
      if (!['superadmin', 'admin'].includes(req.user?.usergroup)) return res.status(403).json({ error: '接口未声明可委派权限' })
      next()
    }
  }

  generateServerKeyPair() {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    })
    const keyId = crypto.randomBytes(16).toString('hex')
    const expiresAt = Date.now() + this.challengeExpire
    this.keyPairs.set(keyId, { privateKey, expiresAt })
    setTimeout(() => this.keyPairs.delete(keyId), this.challengeExpire).unref()
    return { keyId, publicKey, expiresAt }
  }

  /** 解密登录密码（RSA-OAEP）；keyId 无效/过期抛错 */
  decryptPassword(keyId, encryptedB64) {
    const pair = this.keyPairs.get(keyId)
    if (!pair || Date.now() > pair.expiresAt) throw new Error('Invalid or expired server key')
    this.keyPairs.delete(keyId)
    try {
      const decrypted = crypto.privateDecrypt(
        { key: pair.privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
        Buffer.from(String(encryptedB64), 'base64')
      )
      return decrypted.toString('utf8')
    } catch {
      throw new Error('密码解密失败')
    }
  }

  // ── 中间件工厂 ──

  /** 校验 JWT（Authorization: Bearer <token>），成功挂 req.user */
  verifyAuth() {
    return async (req, res, next) => {
      const authHeader = req.headers.authorization
      const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null
      if (!token) return res.status(401).json({ error: 'Unauthorized' })
      try {
        req.user = await this.authenticateToken(token)
        next()
      } catch {
        return res.status(401).json({ error: 'Invalid token' })
      }
    }
  }

  /** 仅 admin */
  requireAdmin() {
    return async (req, res, next) => {
      if (policyChecked(req)) return next()
      if (req.user?.usergroup !== 'superadmin') {
        return res.status(403).json({ error: '需要 superadmin 权限' })
      }
      next()
    }
  }
}

/** 生成高强度随机密码（大小写+数字+符号，至少 16 位） */
function generateStrongPassword(length) {
  const upper = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
  const lower = 'abcdefghijklmnopqrstuvwxyz'
  const digits = '0123456789'
  const symbols = '!@#$%^&*-_=+?'
  const all = upper + lower + digits + symbols
  const chars = [
    upper[cryptoRandom(upper.length)],
    lower[cryptoRandom(lower.length)],
    digits[cryptoRandom(digits.length)],
    symbols[cryptoRandom(symbols.length)]
  ]
  while (chars.length < length) {
    chars.push(all[cryptoRandom(all.length)])
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = cryptoRandom(i + 1)
    ;[chars[i], chars[j]] = [chars[j], chars[i]]
  }
  return chars.join('')
}

function cryptoRandom(max) {
  const buf = new Uint32Array(1)
  crypto.getRandomValues(buf)
  return buf[0] % max
}

// ═══════════════════════════════════════════════════════════
// 插件挂载
// ═══════════════════════════════════════════════════════════

export async function apply(ctx, options = {}) {
  const auth = new AuthService(ctx, options)
  ctx.auth = auth

  // 初始化 auth.json（生成 jwtSecret + tokenExpire）
  await auth.loadAuthConfig()
  await auth.loadAccounts()

  // ══ HTTP API ══
  // Never expose the account record itself (password hash, identities and session data).
  const app = ctx.auth.access.policyApp(ctx.webServer.app, accessContract, ctx, async (req, action, audit) => {
    if (!audit.watch || req.method === 'GET') return
    const body = req.body || {}, key = String(req.params.username || body.username || '').toLowerCase()
    const id = req.params.id
    if (action.id.endsWith('password')) {
      audit.onResult((_, failed) => { if (!failed) audit.record({ state: 'event', note: '凭据已更新，内容不记录' }) })
      return
    }
    const groups = action.id.startsWith('accounts.groups.')
    const presets = action.id.startsWith('accounts.presets.')
    if (!groups && !presets && !['/api/auth/accounts', '/api/auth/accounts/:username'].includes(action.path)) return
    if (presets) await auth.loadPresets()
    else await auth.loadAccounts()
    const members = action.id === 'accounts.groups.members'
    const snapshot = () => members ? auth.accounts : groups ? auth.groups?.[id] : presets ? auth.presets?.[id] : auth.accounts?.[key]
    const select = (row, add) => {
      if (members) {
        if (Array.isArray(body.members)) for (const m of body.members) {
          const a = row[String(m?.username).toLowerCase()]
          if (a) add('member.' + a.username, a.username + ' · 权限组', auth.groups[a.groupId]?.name || a.groupId)
        }
        return
      }
      add.fields(row, { username: '面板账号', name: '名称', role: '角色' })
      if (row.groupId) add('groupId', '权限组', auth.groups?.[row.groupId]?.name || row.groupId)
      for (const permission of row.globalPermissions || []) add('global.' + permission, '全局权限 · ' + permission, true)
      for (const [server, permissions] of Object.entries(row.serverPermissions || {}))
        for (const permission of permissions) add('grant.' + server + '.' + permission, server + ' · ' + permission, true)
    }
    const prev = snapshot()
    await audit.watch({ read: () => prev || null, select,
      saved: data => req.method === 'DELETE' ? null : data.group || data.preset || snapshot(),
      describe: data => ({ target: data.group?.name || data.preset?.name || prev?.name || data.username || req.params.username,
        note: members ? '转移 ' + data.moved + ' 位成员' : undefined }) })
  })

  app.get('/api/auth/permissions', auth.verifyAuth(), auth.requireAdmin(), (_req, res) => res.json(auth.access.catalog()))
  app.post('/api/auth/permission-groups', auth.verifyAuth(), auth.requireAdmin(), async (req, res) => {
    try { res.json({ group: await auth.writeGroup(null, req.body || {}) }) }
    catch (err) { res.status(400).json({ error: err.message }) }
  })
  app.post('/api/auth/permission-groups/:id/members', auth.verifyAuth(), auth.requireAdmin(), async (req, res) => {
    try { res.json(await auth.moveGroupMembers(req.params.id, req.body || {})) }
    catch (err) { res.status(400).json({ error: err.message }) }
  })
  app.put('/api/auth/permission-groups/:id', auth.verifyAuth(), auth.requireAdmin(), async (req, res) => {
    try { res.json({ group: await auth.writeGroup(req.params.id, req.body || {}) }) }
    catch (err) { res.status(400).json({ error: err.message }) }
  })
  app.delete('/api/auth/permission-groups/:id', auth.verifyAuth(), auth.requireAdmin(), async (req, res) => {
    try { await auth.deleteGroup(req.params.id); res.json({ success: true }) }
    catch (err) { res.status(400).json({ error: err.message }) }
  })
  app.get('/api/auth/permission-presets', auth.verifyAuth(), auth.requireAdmin(), async (_req, res) => {
    res.json({ presets: Object.values(await auth.loadPresets()) })
  })
  app.post('/api/auth/permission-presets', auth.verifyAuth(), auth.requireAdmin(), async (req, res) => {
    try {
      const preset = req.body?.username === undefined
        ? await auth.writePreset(null, req.body)
        : await auth.savePreset(req.body.username, req.body.name)
      res.json({ preset })
    } catch (error) { res.status(400).json({ error: error.message }) }
  })
  app.put('/api/auth/permission-presets/:id', auth.verifyAuth(), auth.requireAdmin(), async (req, res) => {
    try { res.json({ preset: await auth.writePreset(req.params.id, req.body) }) }
    catch (error) { res.status(400).json({ error: error.message }) }
  })
  app.delete('/api/auth/permission-presets/:id', auth.verifyAuth(), auth.requireAdmin(), async (req, res) => {
    try { await auth.deletePreset(req.params.id); res.json({ success: true }) }
    catch (error) { res.status(400).json({ error: error.message }) }
  })
  app.post('/api/ui/context', auth.verifyAuth(), (req, res) => {
    res.json(auth.access.context(req.user, String(req.body?.serverId || '')))
  })

  // RSA-OAEP 公钥（登录挑战）
  app.get('/api/auth/get-server-key', (_req, res) => {
    res.json(auth.generateServerKeyPair())
  })

  // 登录：RSA-OAEP 加密密码 → 解密 → 校验 → 签发 JWT
  app.post('/api/auth/login', async (req, res) => {
    const { keyId, encryptedPassword, username } = req.body || {}
    if (!keyId || !encryptedPassword || !username) {
      return res.status(400).json({ error: 'Missing required fields' })
    }
    try {
      const decryptedPassword = auth.decryptPassword(keyId, encryptedPassword)
      const account = await auth.verifyAccount(username, decryptedPassword)
      if (!account) {
        await new Promise((r) => setTimeout(r, 500))
        return res.status(401).json({ error: '用户名或密码错误' })
      }
      const token = await auth.issueToken(account)
      res.json({ success: true, token, userGroup: account.role })
    } catch (error) {
      res.status(400).json({ error: error.message })
    }
  })

  // 首个管理员：无账户时免授权创建（仅首次；有账户后拒绝）
  app.post('/api/auth/create-admin', async (req, res) => {
    try {
      const { username, password } = req.body || {}
      if (await auth.hasAnyAccount()) {
        return res.status(409).json({ error: '已存在账户，无法重复初始化' })
      }
      if (!username || !password) {
        return res.status(400).json({ error: 'username、password 均为必填' })
      }
      const account = await auth.createAccount(username, password, 'superadmin', { bootstrap: true })
      const jwtToken = await auth.issueToken(await auth.getAccount(account.username))
      res.json({ success: true, username: account.username, token: jwtToken })
    } catch (err) {
      res.status(400).json({ error: err.message })
    }
  })

  // 自助改密（JWT + 旧密码）
  app.post('/api/auth/change-password', auth.verifyAuth(), async (req, res) => {
    try {
      const { oldPassword, newPassword } = req.body || {}
      const username = req.user?.username
      if (!username || !oldPassword || !newPassword) {
        return res.status(400).json({ error: '旧密码和新密码均为必填' })
      }
      const result = await auth.changePassword(username, oldPassword, newPassword)
      res.json({ success: true, ...result })
    } catch (err) {
      res.status(400).json({ error: err.message })
    }
  })

  // admin 账户管理
  app.get('/api/auth/accounts', auth.verifyAuth(), auth.requireAdmin(), async (_req, res) => {
    const accounts = await auth.listAccounts()
    const permissionGroups = Object.values(auth.groups)
    const writable = !!auth.linkedPasswordWriter()
    for (const account of accounts) {
      if (!account.linkedTo) continue
      const linked = await auth.getLinkedIdentity(account)
      if (linked?.username) account.linkedTo = linked.username
      account.qqPasswordAvailable = writable && !!linked?.username
    }
    res.json({ accounts, permissionGroups, qqBindAvailable: typeof auth.identityProvider?.list === 'function' })
  })

  app.post('/api/auth/accounts/check', auth.verifyAuth(), auth.requireAdmin(), async (req, res) => {
    try {
      const { source = 'local', username, qq } = req.body || {}
      res.json(await auth.checkAccountIdentity({ source, username, qq }))
    } catch (error) { res.status(400).json({ error: error.message }) }
  })

  app.get('/api/auth/accounts/qq-options', auth.verifyAuth(), auth.requireAdmin(), async (req, res) => {
    try {
      res.json(await auth.listQqAccountOptions({ keyword: String(req.query.keyword || ''), page: Math.max(1, Number(req.query.page) || 1), pageSize: 20 }))
    } catch (error) { res.status(400).json({ error: error.message }) }
  })

  app.post('/api/auth/accounts', auth.verifyAuth(), auth.requireAdmin(), async (req, res) => {
    try {
      const { username, password, source, qq, linkedTo } = req.body || {}
      const { role, groupId, groupRevision } = membership(req.body || {})
      const account = await auth.createAccount(username, password, role, { source, qq, linkedTo, groupId, groupRevision })
      res.json({ success: true, ...account })
    } catch (err) {
      res.status(400).json({ error: err.message })
    }
  })

  app.delete('/api/auth/accounts/:username', auth.verifyAuth(), auth.requireAdmin(), async (req, res) => {
    try {
      if (req.params.username.toLowerCase() === req.user.username.toLowerCase()) throw new Error('不能删除当前登录账户')
      const result = await auth.deleteAccount(req.params.username)
      res.json({ success: true, ...result })
    } catch (err) {
      res.status(400).json({ error: err.message })
    }
  })

  app.put('/api/auth/accounts/:username', auth.verifyAuth(), auth.requireAdmin(), async (req, res) => {
    try {
      const { role, groupId, groupRevision } = membership(req.body || {})
      res.json({ success: true, ...await auth.updateRole(req.params.username, role, null, { groupId, groupRevision }) })
    } catch (err) { res.status(400).json({ error: err.message }) }
  })

  app.post('/api/auth/accounts/:username/qq-password', auth.verifyAuth(), auth.requireAdmin(), async (req, res) => {
    try {
      res.json(await auth.changeLinkedPassword(req.params.username, req.body || {}, req.user))
    } catch (err) {
      res.status(400).json({ error: err.message })
    }
  })

  app.post('/api/auth/accounts/:username/reset-password', auth.verifyAuth(), auth.requireAdmin(), async (req, res) => {
    try {
      const result = await auth.resetPassword(req.params.username)
      res.json({ success: true, username: result.username, plainPassword: result.plainPassword })
    } catch (err) {
      res.status(400).json({ error: err.message })
    }
  })

  // 初始化状态
  app.get('/api/setup/check', async (_req, res) => {
    const hasAccounts = await auth.hasAnyAccount()
    res.json({ configured: hasAccounts, hasAccounts })
  })

  // ══ 终端命令 ══
  const terminal = ctx.terminal

  // 重置密码（交互式输入新密码，隐藏回显）。用法: reset-password [用户名]
  // 默认重置 admin；admin 不存在且只有一个账户时自动用该账户；否则报错并列出账户。
  terminal.register('reset-password', '重置指定账户密码（默认 admin；用法: reset-password [用户名]）', async (args) => {
    const list = await auth.listAccounts()
    if (list.length === 0) {
      console.log('当前无账户，请先用 HTTP 创建管理员（POST /api/auth/create-admin）')
      return
    }
    const requested = args && args[0] ? String(args[0]).trim() : 'admin'
    let target = requested
    let account = await auth.getAccount(target)
    if (!account) {
      if (list.length === 1) {
        target = list[0].username
        account = await auth.getAccount(target)
      } else {
        console.log(`账户 ${target} 不存在。当前账户: ${list.map((a) => a.username).join(', ')}`)
        return
      }
    }
    if (account.linkedTo) { console.log('QQ 绑定账户请通过 QQ / 游戏重置密码'); return }
    console.log(`正在重置账户 ${target} 的密码（输入为空取消）:`)
    const newPassword = await terminal.askHidden('新密码: ')
    if (!newPassword) {
      console.log('已取消')
      return
    }
    const confirm = await terminal.askHidden('确认新密码: ')
    if (confirm !== newPassword) {
      console.log('两次输入不一致，已取消')
      return
    }
    account.passwordHash = hashPassword(newPassword)
    account.sessionVersion = crypto.randomUUID()
    account.updatedAt = new Date().toISOString()
    await auth.persistAccounts()
    console.log(`账户 ${target} 密码已重置`)
  })

  // 列出账户
  terminal.register('accounts', '列出全部账户', async () => {
    const list = await auth.listAccounts()
    if (list.length === 0) {
      console.log('（无账户）')
      return
    }
    for (const a of list) {
      console.log(`  ${a.username}  role=${a.role}  createdAt=${a.createdAt}`)
    }
  })

  console.log('[accounts] 鉴权插件已挂载（get-server-key/login/create-admin/change-password/accounts + 终端命令 reset-password/accounts）')
}
