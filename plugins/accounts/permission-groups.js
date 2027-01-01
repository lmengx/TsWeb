import crypto from 'node:crypto'
import fs from 'node:fs/promises'

// Match the effective scope, never just the role, name or number of permissions.
function signature({ role, globalPermissions = [], serverPermissions = {} }) {
  return JSON.stringify([
    role,
    [...globalPermissions].sort(),
    Object.keys(serverPermissions)
      .sort()
      .map((id) => [id, [...serverPermissions[id]].sort()]),
  ])
}

export function applyGroup(account, group) {
  if (!group || group.role !== 'subadmin') throw new Error('账户关联的权限组无效')
  account.groupId = group.id
  account.role = group.role
  account.globalPermissions = [...group.globalPermissions]
  account.serverPermissions = structuredClone(group.serverPermissions)
  account.permissionVersion = 2
  account.authorizationRevision =
    (account.authorizationRevision || 0) +
    Math.max(0, group.revision - (account.groupRevision ?? group.revision))
  account.groupRevision = group.revision
}

// Changing identity, group or effective permissions invalidates a pending selection.
export function membershipKey(account) {
  if (account.role !== 'subadmin' || !account.groupId) return null
  const state = [account.username, account.createdAt, account.groupId, account.authorizationRevision]
  return crypto.createHash('sha256').update(JSON.stringify(state)).digest('base64url')
}

export function moveMembers(accounts, groups, targetId, { revision, members } = {}) {
  const target = groups[targetId]
  if (!target || target.revision !== revision) throw new Error('目标权限组已变更，请刷新后重试')
  if (!Array.isArray(members) || !members.length) throw new Error('请选择要转移的成员')
  const selected = new Set()
  for (const row of members) {
    const account = typeof row?.username === 'string' && accounts[row.username.toLowerCase()]
    if (
      !account ||
      account.role !== 'subadmin' ||
      !groups[account.groupId] ||
      account.username !== row.username ||
      membershipKey(account) !== row.membershipKey
    )
      throw new Error('成员身份或权限已变更，请刷新后重新选择')
    if (selected.has(account) || account.groupId === targetId) throw new Error('成员重复或已在目标组')
    selected.add(account)
  }
  const now = new Date().toISOString()
  for (const account of selected) {
    delete account.groupRevision
    applyGroup(account, target)
    account.serverId = null
    account.authorizationRevision++
    account.updatedAt = now
  }
  return selected.size
}

// Do not save a fallback permission snapshot alongside a live membership.
export function storedAccounts(accounts) {
  return Object.fromEntries(
    Object.entries(accounts).map(([key, account]) => {
      if (!account.groupId) return [key, account]
      const { role, globalPermissions, serverPermissions, ...identity } = account
      return [key, { ...identity, permissionVersion: 3 }]
    }),
  )
}

export async function readGroups(file) {
  try {
    const groups = JSON.parse(await fs.readFile(file, 'utf8'))
    if (!groups || typeof groups !== 'object' || Array.isArray(groups)) throw new Error('权限组文件格式错误')
    for (const [id, g] of Object.entries(groups)) {
      if (
        !id ||
        g?.id !== id ||
        g.role !== 'subadmin' ||
        typeof g.name !== 'string' ||
        !Number.isSafeInteger(g.revision) ||
        g.revision < 1 ||
        !Array.isArray(g.globalPermissions) ||
        !g.serverPermissions ||
        typeof g.serverPermissions !== 'object' ||
        Array.isArray(g.serverPermissions) ||
        Object.values(g.serverPermissions).some((list) => !Array.isArray(list))
      )
        throw new Error('权限组数据异常，原文件已保留')
    }
    return Object.assign(Object.create(null), groups)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return Object.create(null)
  }
}

export function groupLegacyAccounts(groups, accounts) {
  const pending = Object.values(accounts).filter(
    (a) => a.role === 'subadmin' && a.permissionVersion === 2 && !a.groupId,
  )
  if (!pending.length) return false
  const byScope = new Map(Object.values(groups).map((g) => [signature(g), g]))
  const names = new Set(Object.values(groups).map((g) => g.name.toLowerCase()))
  let added = false
  for (const account of pending) {
    const key = signature(account)
    let group = byScope.get(key)
    if (!group) {
      const base = account.username.slice(0, 55) + ' · 原权限'
      let name = base,
        i = 1
      while (names.has(name.toLowerCase())) name = base + ' ' + ++i
      group = {
        id: crypto.randomUUID(),
        name,
        role: account.role,
        revision: 1,
        globalPermissions: [...(account.globalPermissions || [])],
        serverPermissions: structuredClone(account.serverPermissions || {}),
      }
      groups[group.id] = group
      names.add(name.toLowerCase())
      byScope.set(key, group)
      added = true
    }
    applyGroup(account, group)
  }
  return added
}

export function groupDefinition(auth, groups, id, body) {
  const prev = id === null ? null : groups[id]
  if (id !== null && !prev) throw new Error('权限组不存在')
  const { role, globalPermissions, serverPermissions } = body
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if (!name || name.length > 80) throw new Error('权限组名称须为 1–80 个字符')
  if (role !== 'subadmin') throw new Error('权限组仅用于服务器管理员')
  if (globalPermissions === undefined || serverPermissions === undefined)
    throw new Error('请提交完整的权限配置')
  if (Object.values(groups).some((g) => g.id !== id && g.name.toLowerCase() === name.toLowerCase()))
    throw new Error('权限组名称已存在')
  if (prev && body.revision !== prev.revision) throw new Error('权限组已变更，请刷新后重试')
  const grants = auth.access.validateGrants({ globalPermissions, serverPermissions }, role, prev || {})
  return { id: id ?? crypto.randomUUID(), name, role, revision: (prev?.revision || 0) + 1, ...grants }
}

export function membership(body) {
  for (const field of [
    'groupIds',
    'globalPermissions',
    'serverPermissions',
    'serverId',
    'presetId',
    'extraPermissions',
    'extraServerIds',
  ])
    if (Object.hasOwn(body, field)) throw new Error('账户只能分配权限组，请刷新页面后重试')
  if (['superadmin', 'admin'].includes(body.role) && body.groupId == null) return { role: body.role }
  if (
    (body.role !== undefined && body.role !== 'subadmin') ||
    typeof body.groupId !== 'string' ||
    !body.groupId
  )
    throw new Error('请选择权限组')
  return { role: 'subadmin', groupId: body.groupId, groupRevision: body.groupRevision }
}
