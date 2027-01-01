// Only a successful policy gate may satisfy a legacy guard. Never trust request fields.
const checked = new WeakMap()
const principal = (user) =>
  JSON.stringify([
    user?.username,
    user?.usergroup,
    user?.sessionVersion,
    user?.authorizationRevision,
    user?.serverId,
    user?.extraServerIds,
    user?.extraPermissions,
    user?.permissionVersion,
    user?.globalPermissions,
    user?.serverPermissions,
  ])
export const policyChecked = (req) => {
  const proof = checked.get(req)
  return Boolean(
    proof?.route &&
    proof.route === req.route &&
    proof.principal === principal(req.user),
  )
}
export const policyAction = (req) => policyChecked(req) ? checked.get(req).action : null
const methods = new Set(['get', 'post', 'put', 'patch', 'delete'])
const roleOf = (user) => user?.usergroup || user?.role

export class AccessControl {
  constructor(auth) {
    this.auth = auth
    this.contracts = new Map()
    this.revision = 0
    this.indexRevision = -1
  }

  entries(kind) {
    this.refreshIndex()
    return this.index[kind] || []
  }

  refreshIndex() {
    if (this.indexRevision === this.revision) return
    const flatten = (kind) => [...this.contracts.values()].flatMap(({ contract }) =>
      (contract[kind] || []).map((policy) => {
        if (kind === 'modules') return { ...policy, owner: contract.owner }
        if (policy.public)
          return { ...policy, roles: ['public'], scope: 'global' }
        const module = contract.modules.find(
          (item) => item.id === policy.module,
        )
        return {
          roles: module.roles,
          scope: module.scope,
          superadminOnly: module.superadminOnly,
          level: module.level,
          ...policy,
        }
      }),
    )
    this.index = Object.fromEntries(['modules', 'actions', 'features'].map(kind => [kind, flatten(kind)]))
    this.moduleIndex = new Map(this.index.modules.map(item => [item.id, item]))
    this.actionIndex = new Map(this.index.actions.map(item => [item.id, item]))
    this.permissionIndex = new Map(this.index.modules.map(item => [item.permission, item]))
    this.serverPermissionIndex = new Set(this.index.modules.filter(module =>
      module.scope === 'server' || module.requires.some(id => this.actionIndex.get(id)?.scope === 'server')
    ).map(module => module.permission))
    this.activeIndex = new Set([...this.contracts.values()].flatMap(entry => [...entry.active]))
    this.dependencies = new Map()
    for (const module of this.index.modules) for (const id of module.requires) {
      if (!this.dependencies.has(id)) this.dependencies.set(id, [])
      this.dependencies.get(id).push(module)
    }
    this.indexRevision = this.revision
  }

  action(id) {
    this.refreshIndex()
    return this.actionIndex.get(id)
  }

  module(id) {
    this.refreshIndex()
    return this.moduleIndex.get(id)
  }

  isServerScoped(module) {
    this.refreshIndex()
    return Boolean(module && this.serverPermissionIndex.has(module.permission))
  }

  hasServerGrant(user, serverId) {
    this.refreshIndex()
    if (!Object.hasOwn(user?.serverPermissions || {}, serverId)) return false
    const permissions = user.serverPermissions[serverId]
    return Array.isArray(permissions) && permissions.some(permission =>
      this.serverPermissionIndex.has(permission) && this.hasModule(user, this.permissionIndex.get(permission), serverId))
  }

  hasModule(user, module, serverId) {
    if (!user || !module) return false
    const role = roleOf(user)
    if (role === 'superadmin') return true
    if (!['admin', 'subadmin'].includes(role) || module.superadminOnly) return false
    // Non-grantable infrastructure retains its explicitly declared role access.
    if (module.grantable === false) return module.roles.includes(role)
    if (role === 'admin') return module.level !== 'superadmin' || (user.globalPermissions || []).includes(module.permission)
    if (serverId) return this.isServerScoped(module) && Object.hasOwn(user.serverPermissions || {}, serverId) && (user.serverPermissions[serverId] || []).includes(module.permission)
    if (module.scope === 'global') return (user.globalPermissions || []).includes(module.permission)
    return Object.entries(user.serverPermissions || {}).some(([id, permissions]) =>
      (!this.auth.serverExists || this.auth.serverExists(id)) && permissions.includes(module.permission))
  }

  granted(user, policy, serverId) {
    if (!user || !policy || policy.public) return false
    const module = policy.module ? this.module(policy.module) : policy
    if (this.hasModule(user, module, serverId)) return true
    if (module?.superadminOnly) return false
    // A module also authorizes the supporting APIs needed by its complete UI flow.
    return (
      Boolean(this.action(policy.id)) &&
      (this.dependencies.get(policy.id) || []).some(item => this.hasModule(user, item, serverId))
    )
  }

  mounted(action) {
    this.refreshIndex()
    return this.activeIndex.has(action.id)
  }

  authorize(user, action, serverId) {
    if (action?.scope === 'server' && !serverId) return false
    if (!action || !this.mounted(action) || !this.granted(user, action, action.scope === 'server' ? serverId : undefined))
      return false
    return (
      action.scope !== 'server' ||
      (Boolean(serverId) &&
        this.auth.canAccessServer(user, serverId) &&
        (!this.auth.serverExists || this.auth.serverExists(String(serverId))))
    )
  }

  authorizeServer(user, action, serverId) {
    return Boolean(action && serverId && this.mounted(action) && this.granted(user, action, String(serverId)) &&
      this.auth.canAccessServer(user, serverId) && (!this.auth.serverExists || this.auth.serverExists(String(serverId))))
  }

  serverIds(user, policy) {
    return Object.keys(user?.serverPermissions || {}).filter(id =>
      (!this.auth.serverExists || this.auth.serverExists(id)) &&
      (!policy || this.granted(user, policy, id)))
  }

  context(user, serverId) {
    const actions = Object.fromEntries(
      this.entries('actions')
        .filter((action) => !action.roles.includes('public'))
        .map((action) => [action.id, this.authorize(user, action, serverId)]),
    )
    const features = Object.fromEntries(
      this.entries('features').map((feature) => [
        feature.id,
        this.granted(user, feature, feature.scope === 'server' ? serverId : undefined) &&
          (feature.scope !== 'server' ||
            this.auth.canAccessServer(user, serverId)) &&
          feature.requires.every((id) => {
            const action = this.action(id)
            return (
              actions[id] === true ||
              (feature.scope === 'global' &&
                action?.scope === 'server' &&
                !serverId &&
                this.mounted(action) &&
                (['superadmin', 'admin'].includes(roleOf(user))
                  ? this.granted(user, action)
                  : this.serverIds(user, action).some(id => this.authorize(user, action, id))))
            )
          }),
      ]),
    )
    return {
      schema: 1,
      serverId: serverId || '',
      revision: `${this.revision}:${user.authorizationRevision || 0}`,
      actions,
      features,
      endpoints: Object.fromEntries(
        this.entries('actions')
          .filter((action) => !action.roles.includes('public'))
          .map((action) => [
            action.id,
            { method: action.method, path: action.path },
          ]),
      ),
    }
  }

  catalog() {
    return {
      revision: this.revision,
      schema: 2,
      modules: this.entries('modules').filter(
        (module) => module.grantable !== false,
      ).map(module => ({ ...module, serverScoped: this.isServerScoped(module) })),
    }
  }

  validateGrants({ globalPermissions = [], serverPermissions = {} } = {}, role = 'subadmin', retained = {}) {
    this.refreshIndex()
    if (Array.isArray(arguments[0])) throw new Error('旧权限数组已停用，请使用服务器—权限绑定')
    if (!Array.isArray(globalPermissions) || !serverPermissions || typeof serverPermissions !== 'object' || Array.isArray(serverPermissions))
      throw new Error('权限必须使用全局权限数组和服务器权限映射')
    const pairs = Object.entries(serverPermissions)
    if (pairs.length > 1000 || globalPermissions.length + pairs.reduce((n, [, values]) => n + (Array.isArray(values) ? values.length : 20001), 0) > 20000)
      throw new Error('授权数量超过限制')
    const validate = (values, serverId) => {
      if (!Array.isArray(values)) throw new Error('权限必须是数组')
      const previous = serverId ? retained.serverPermissions?.[serverId] || [] : retained.globalPermissions || []
      for (const permission of values) {
        const module = this.permissionIndex.get(permission)
        if (typeof permission !== 'string' || !permission || permission === '*' || this.actionIndex.has(permission) ||
          (module ? module.superadminOnly || module.grantable === false : !previous.includes(permission)))
          throw new Error('包含未知或不可单独授权的权限')
        if (role === 'subadmin' && !serverId && module?.scope === 'server') throw new Error('服务器权限必须绑定具体服务器')
        if (serverId && module && !this.isServerScoped(module)) throw new Error('全局权限只能在全局模块中授权，不能绑定服务器')
      }
      return [...new Set(values)]
    }
    const servers = Object.create(null)
    for (const [id, values] of pairs) {
      if (!id || ['__proto__', 'constructor', 'prototype', '*'].includes(id) ||
        (this.auth.serverExists && !this.auth.serverExists(id) && !Object.hasOwn(retained.serverPermissions || {}, id)))
        throw new Error('指定的服务器不存在')
      if (this.auth.serverExists && !this.auth.serverExists(id) && (!Array.isArray(values) || values.some(value => !retained.serverPermissions[id].includes(value))))
        throw new Error('不可向已删除的服务器追加权限')
      const permissions = validate(values, id)
      if (permissions.length) servers[id] = permissions
    }
    if (role === 'superadmin') return { globalPermissions: [], serverPermissions: {} }
    return { globalPermissions: validate(globalPermissions), serverPermissions: role === 'admin' ? {} : servers }
  }

  // Infrastructure hook; the Base plugin owns audit policy, storage and UI.
  observeRequests(observer) {
    this.requestObservers ??= new Set()
    this.requestObservers.add(observer)
    return () => this.requestObservers.delete(observer)
  }

  policyApp(app, contract, ctx, prepareAudit) {
    if (
      contract.version !== 2 ||
      !contract.owner ||
      this.contracts.has(contract.owner)
    )
      throw new Error(`重复或不兼容权限契约: ${contract.owner}`)
    const modules = contract.modules || []
    const all = [
      ...modules,
      ...(contract.actions || []),
      ...(contract.features || []),
    ]
    const existing = ['modules', 'actions', 'features'].flatMap((kind) =>
      this.entries(kind),
    )
    const roles = ['superadmin', 'admin', 'subadmin', 'custom']
    for (const policy of all) {
      if (
        !policy.id ||
        existing.some((other) => other.id === policy.id) ||
        all.filter((other) => other.id === policy.id).length !== 1
      )
        throw new Error(`无效或重复权限声明: ${policy.id}`)
    }
    for (const module of modules) {
      if (
        !module.permission ||
        !Array.isArray(module.roles) ||
        !module.roles.length ||
        module.roles.some((role) => !roles.includes(role)) ||
        !['global', 'server'].includes(module.scope) ||
        !Array.isArray(module.requires) ||
        module.requires.some((id) => typeof id !== 'string') ||
        this.entries('modules').some(
          (other) => other.permission === module.permission,
        ) ||
        modules.filter((other) => other.permission === module.permission)
          .length !== 1
      )
        throw new Error(`无效或重复模块权限: ${module.id}`)
    }
    for (const policy of [
      ...(contract.actions || []),
      ...(contract.features || []),
    ]) {
      if (
        'permission' in policy ||
        'roles' in policy ||
        'level' in policy ||
        'superadminOnly' in policy ||
        (!policy.public &&
          !modules.some((module) => module.id === policy.module))
      )
        throw new Error(
          `API 和界面必须引用模块，不能单独定义权限: ${policy.id}`,
        )
    }
    for (const feature of contract.features || []) {
      if (
        feature.public ||
        !Array.isArray(feature.requires) ||
        feature.requires.some((id) => typeof id !== 'string') ||
        feature.requires.some(
          (id) =>
            !modules
              .find((module) => module.id === feature.module)
              .requires.includes(id),
        )
      )
        throw new Error(`功能必须声明模块内的 API 依赖: ${feature.id}`)
    }
    const routes = new Set()
    for (const action of contract.actions || []) {
      const route = `${action.method} ${action.path}`
      if (
        !methods.has(action.method?.toLowerCase()) ||
        !action.path?.startsWith('/api/') ||
        routes.has(route) ||
        this.entries('actions').some(
          (other) =>
            other.method === action.method && other.path === action.path,
        )
      )
        throw new Error(`重复或无效 API 路由: ${route}`)
      routes.add(route)
    }
    const normalized = structuredClone(contract)
    for (const module of normalized.modules) {
      // roles is a legacy set of defaults, not a role hierarchy. Normalize once.
      const inferred = module.superadminOnly ? 'superadmin' : module.roles.includes('subadmin') ? 'subadmin' : module.roles.includes('admin') ? 'admin' : 'superadmin'
      if (module.level !== undefined && (!['superadmin', 'admin', 'subadmin'].includes(module.level) || module.level !== inferred))
        throw new Error(`权限等级与旧声明冲突: ${module.id}`)
      module.level = inferred
    }
    const entry = { contract: normalized, active: new Set() }
    this.contracts.set(contract.owner, entry)
    this.revision++
    ctx?.effect?.(() => () => {
      if (this.contracts.get(contract.owner) === entry) {
        this.contracts.delete(contract.owner)
        this.revision++
      }
    })
    const access = this
    const proxy = new Proxy(app, {
      get(target, property) {
        if (!methods.has(property)) {
          const value = Reflect.get(target, property)
          return typeof value === 'function' ? value.bind(target) : value
        }
        return (route, ...handlers) => {
          // Express app.get(name) is also a settings accessor.
          if (!handlers.length) return target[property](route)
          const declaration = entry.contract.actions.find(
            (a) => a.method === property.toUpperCase() && a.path === route,
          )
          const action = declaration && access.action(declaration.id)
          if (access.contracts.get(contract.owner) !== entry)
            throw new Error('权限注册上下文已失效')
          if (action && entry.active.has(action.id))
            throw new Error(`重复挂载 API: ${action.id}`)
          if (!action)
            throw new Error(
              `API 未声明权限: ${contract.owner} ${property.toUpperCase()} ${route}`,
            )
          const gate = async (req, res, next) => {
            for (const observer of access.requestObservers || []) {
              try { observer(req, res, action) }
              catch { console.error('[access] 请求观察器执行失败') }
            }
            if (access.contracts.get(contract.owner) !== entry)
              return res.status(503).json({ error: '功能已停用，请刷新页面' })
            if (action.roles.includes('public')) return next()
            const header = req.headers.authorization
            const token = header?.startsWith('Bearer ')
              ? header.slice(7)
              : action.transport === 'sse'
                ? req.query?.token
                : null
            try {
              req.user = await access.auth.authenticateToken(token)
            } catch {
              return res.status(401).json({ error: '会话无效，请重新登录' })
            }
            let id = action.serverParam
              ? req.params[action.serverParam]
              : req.headers['x-server-id'] ||
                req.query?.serverId ||
                req.body?.serverId
            if (action.scope === 'server') {
              if (!id && !['admin', 'superadmin'].includes(roleOf(req.user)))
                id = access.serverIds(req.user, action)[0]
              // Selected server is irrelevant for endpoints whose target is in the URL.
              const ids = action.serverParam
                ? [id]
                : [
                    id,
                    req.query?.serverId,
                    req.body?.serverId,
                    ...(Array.isArray(req.body?.serverIds)
                      ? req.body.serverIds
                      : []),
                  ].filter((v) => v !== undefined && v !== null && v !== '')
              if (
                ids.some(
                  (value) =>
                    typeof value !== 'string' ||
                    !access.authorize(req.user, action, value),
                )
              )
                return res.status(403).json({ error: '无权访问该服务器' })
              // Global managers retain the existing no-selection aggregate/default behavior.
              if (!id && ['admin', 'superadmin'].includes(roleOf(req.user))) {
                if (!access.granted(req.user, action))
                  return res
                    .status(403)
                    .json({ error: '权限不足', action: action.id })
              } else if (!access.authorize(req.user, action, id))
                return res
                  .status(403)
                  .json({ error: '权限不足或服务器不可用', action: action.id })
              if (id && !action.serverParam)
                req.headers['x-server-id'] = String(id)
            } else if (!access.authorize(req.user, action))
              return res
                .status(403)
                .json({ error: '权限不足', action: action.id })
            checked.set(req, {
              route: req.route,
              principal: principal(req.user),
              action: action.id,
            })
            // Only an authorized handler can read before-values. Audit failures must not retry the write.
            if (req.operationAudit && typeof prepareAudit === 'function') {
              try { await prepareAudit(req, action, req.operationAudit) }
              catch { console.warn('[access] 无法读取变更前值') }
              if (access.contracts.get(contract.owner) !== entry)
                return res.status(503).json({ error: '功能已停用，请刷新页面' })
            }
            next()
          }
          Object.defineProperty(gate, Symbol.for('tsweb.access.action'), {
            value: action.id,
          })
          const result = target[property](route, gate, ...handlers)
          entry.active.add(action.id)
          access.revision++
          return result === app ? proxy : result
        }
      },
    })
    return proxy
  }
}
