import { businessAuth } from '../../../accounts/test/business-auth.mjs'
/**
 * 测试用的最小宿主（假 ctx）—— 不启动任何服务进程、不依赖 express / cordis。
 *
 * 为什么自己搓一个：本机 `node --test test/` 会因 `spawn EPERM`（沙箱不允许管道捕获子进程）
 * 而整体失败，测试必须能逐个 `node test/<名>.test.mjs` 跑；同时"不启动/重启任何服务进程"
 * 是本次任务的硬约定，所以**不引入真实 HTTP 监听**，而是直接调用插件注册在 app.get/app.post
 * 上的处理函数（与真实 express 的用法一致：插件只用到 (req,res) 两个参数）。
 *
 * 覆盖到的宿主契约（plugins/promotion/index.js 依赖的全部服务）：
 *   webServer.app.get/post、auth.verifyAuth/requireAdmin、servers.list/getRaw、
 *   tshock.fetchFor（记录全部调用，供断言"下发确实发生了"）、paths.dataOf、
 *   ctx.on/ctx.emit（连接恢复补推靠它触发）、ctx.get（软依赖取服务，见 services 参数）
 */
import path from 'node:path'

export function makeFakeHost({ dataDir, servers = [], fetchFor, services = {} }) {
  const routes = { get: new Map(), post: new Map() }
  const listeners = new Map()
  const events = []
  const calls = []
  const raw = new Map(servers.map((s) => [String(s.raw.id), { ...s.raw }]))

  const app = {
    get(routePath, ...handlers) {
      routes.get.set(routePath, handlers)
    },
    post(routePath, ...handlers) {
      routes.post.set(routePath, handlers)
    },
  }

  const ctx = {
    webServer: { app },
    /**
     * 软依赖取服务：对齐真实 cordis 的 Context.get 语义——**未注册返回 undefined，不抛错**
     * （实测见 plugins/legacy-import/modules/registry.js 的注释）。
     * 用普通属性赋值挂上去的假服务对 get 不可见，这正是生产里"服务没注册就取不到"的形态。
     */
    get: (name) => services[name],
    // 运行真实权限契约中间件，省略 JWT 解析和旧版中间件
    auth: businessAuth({
      verifyAuth: () => (req, res, next) => next(),
      requireAdmin: () => (req, res, next) => next(),
    }),
    paths: { dataOf: (n) => path.join(dataDir, n) },
    logger: { info() {}, warn() {}, error() {} },
    servers: {
      list: async () => [...raw.values()].map((s) => ({ ...s })),
      getRaw: (id) => (raw.has(String(id)) ? { ...raw.get(String(id)) } : null),
    },
    tshock: {
      async fetchFor(server, pathname, params) {
        calls.push({ serverId: server.id, pathname, params })
        return fetchFor(server, pathname, params)
      },
    },
    emit(name, payload) {
      events.push({ name, payload })
    },
    on(name, fn) {
      listeners.set(name, fn)
      return () => listeners.delete(name)
    },
  }

  return {
    ctx,
    /** 全部游戏服调用（含参数），供"下发确实发生/参数正确"类断言 */
    calls,
    /** 插件 emit 的事件 */
    events,
    /** 改假服务器记录（例如临时置 enabled=false） */
    setRaw(id, patch) {
      raw.set(String(id), { ...(raw.get(String(id)) || {}), ...patch })
    },
    /** 触发宿主事件（连接恢复补推靠它） */
    fire(name, payload) {
      const fn = listeners.get(name)
      if (!fn) return false
      fn(payload)
      return true
    },
    listenerCount: () => listeners.size,
    /** 直接调用插件注册的某个端点（不经网络） */
    async call(method, url, { query = {}, body = {}, serverId = "s1" } = {}) {
      const u = new URL(url, 'http://localhost')
      const merged = { ...Object.fromEntries(u.searchParams.entries()), ...query }
      const handlers = routes[method].get(u.pathname)
      if (!handlers) throw new Error(`插件未注册该路由: ${method.toUpperCase()} ${u.pathname}`)
      let data = null
      let status = 200
      const res = {
        headersSent: false,
        status(code) {
          status = code
          return res
        },
        json(payload) {
          data = payload
          return res
        },
      }
      const headers = { authorization: 'Bearer fixture' }
      if (serverId) headers['x-server-id'] = serverId
      const req = { query: merged, body, headers, rawHeaders: Object.entries(headers).flat(), route: u.pathname }
      for (const handler of handlers) {
        let next = false
        await handler(req, res, () => { next = true })
        if (!next) break
      }
      return { status, data }
    },
    hasRoute: (method, routePath) => routes[method].has(routePath),
  }
}

/** 轮询等待条件成立（用于等异步下发/重试完成）；超时抛错，不静默通过 */
export async function waitFor(cond, { timeoutMs = 2000, intervalMs = 10, label = '条件' } = {}) {
  const started = Date.now()
  for (;;) {
    const v = await cond()
    if (v) return v
    if (Date.now() - started > timeoutMs) throw new Error(`等待超时：${label}`)
    await new Promise((r) => setTimeout(r, intervalMs))
  }
}

/**
 * 假游戏服半（Promotion.dll 的端点行为）。
 * 逐服可设行为：ok | missing（未装 DLL，404）| forbidden（token 权限不足，403）|
 *               stale（服端已有更新版本）| badRequest（400 参数被拒）| saveFail（落盘失败）
 *
 * 端点与参数形态与 plugin/PromotionEndpoints.cs 逐字对齐：
 *   /data/promotion/snapshot  参数 version / qqBind / playtimeThresholds / ignoreGroups（都是 JSON 串）
 *   /data/promotion/status    无参
 *   /data/base/players/groups base 插件的用户组端点（本件读组名下拉用）
 */
export function makeGameHalf({ serverIds = [] } = {}) {
  const applied = new Map()
  const behavior = new Map(serverIds.map((id) => [String(id), 'ok']))
  /** 服端"已绑定账号数"，用于断言宿主能看到服端的绑定识别状态 */
  const bindings = new Map(serverIds.map((id) => [String(id), {
    count: 2, snapshotVersion: 3, snapshotUpdatedAt: '2026-01-01T00:00:00Z',
    file: 'X:/tshock/qqbind-snapshot.json', source: 'file', note: '',
  }]))
  /** base 插件返回的用户组（供「目标权限组」下拉） */
  const groups = new Map(serverIds.map((id) => [String(id), ['default', 'guest', 'vip', 'trustedplayer', 'owner', 'superadmin']]))
  /** 用户组端点行为：ok | missing（base 没装，404）| forbidden */
  const groupsBehavior = new Map(serverIds.map((id) => [String(id), 'ok']))

  /** 服端当前生效的"整份配置"（默认未启用、无时长规则、保护忽略组） */
  const emptyConfig = () => ({
    qqBind: { enabled: false, targetGroup: '', mode: 'auto' },
    playtimeThresholds: [],
    ignoreGroups: ['owner', 'superadmin'],
  })

  return {
    applied,
    behavior,
    bindings,
    groups,
    groupsBehavior,
    setBehavior(id, mode) {
      behavior.set(String(id), mode)
    },
    setGroupsBehavior(id, mode) {
      groupsBehavior.set(String(id), mode)
    },
    setBindings(id, patch) {
      bindings.set(String(id), { ...(bindings.get(String(id)) || {}), ...patch })
    },
    setGroups(id, list) {
      groups.set(String(id), list)
    },
    fetchFor(server, pathname, params) {
      const id = String(server.id)
      const mode = behavior.get(id) || 'ok'

      if (pathname === '/data/base/players/groups') {
        const gMode = groupsBehavior.get(id) || 'ok'
        if (gMode === 'missing') return { ok: false, status: 404, data: {} }
        if (gMode === 'forbidden') return { ok: false, status: 403, data: {} }
        const list = groups.get(id) || []
        return { ok: true, status: 200, data: { groups: list, count: list.length } }
      }

      if (mode === 'missing') return { ok: false, status: 404, data: {} }
      if (mode === 'forbidden') return { ok: false, status: 403, data: {} }

      if (pathname === '/data/promotion/snapshot') {
        // 宿主必须发合法 JSON 串（这是"载荷带齐"的一部分）
        let qqBind
        let thresholds
        let ignoreGroups
        try {
          qqBind = JSON.parse(params.qqBind)
          thresholds = JSON.parse(params.playtimeThresholds)
          ignoreGroups = JSON.parse(params.ignoreGroups)
        } catch (err) {
          return { ok: false, status: 400, data: { error: `载荷不是合法 JSON: ${err.message}` } }
        }
        if (!Array.isArray(thresholds)) {
          return { ok: false, status: 400, data: { error: 'playtimeThresholds 必须是数组' } }
        }
        if (mode === 'badRequest') {
          return { ok: false, status: 400, data: { error: '启用 QQ 绑定提升时 qqBind.targetGroup 不能为空' } }
        }
        const version = Number(params.version)
        const current = applied.get(id)
        if (mode === 'stale' || version < (current?.version || 0)) {
          return {
            ok: true,
            status: 200,
            data: {
              ok: true, applied: false, stale: true, version: mode === 'stale' ? 99 : current.version,
              qqBind: { enabled: false, targetGroup: '', mode: 'auto' },
              playtimeThresholds: [], ignoreGroups: [],
              notes: ['收到的 version 早于当前 version，已忽略本次下发'],
            },
          }
        }
        const next = {
          version,
          qqBind: {
            enabled: qqBind.enabled === true,
            targetGroup: String(qqBind.targetGroup || ''),
            mode: String(qqBind.mode || ''),
          },
          playtimeThresholds: thresholds.map((t) => ({
            minutes: Number(t.minutes) || 0,
            targetGroup: String(t.targetGroup || ''),
            mode: String(t.mode || ''),
          })),
          ignoreGroups: ignoreGroups.map(String),
          saveError: mode === 'saveFail' ? '磁盘只读' : '',
        }
        applied.set(id, next)
        if (mode === 'lostAck') return { ok: false, status: 502, data: {} }
        return {
          ok: true,
          status: 200,
          data: {
            ok: true,
            applied: true,
            stale: false,
            ...next,
            notes: [],
            bindings: bindings.get(id),
          },
        }
      }

      if (pathname === '/data/promotion/status') {
        const a = applied.get(id) || { version: 0, ...emptyConfig() }
        return {
          ok: true,
          status: 200,
          data: {
            ok: true,
            ...a,
            updatedAt: '2026-01-01T00:00:00Z',
            source: 'rest',
            file: 'X:/tshock/promotion-config.json',
            legacyFile: 'X:/tshock/TSWeb/promotion_config.json',
            saveError: a.saveError || '',
            trigger: 'PlayerHooks.PlayerPostLogin + ServerApi.Hooks.GameUpdate(3600 tick)',
            bindings: bindings.get(id),
          },
        }
      }

      return { ok: false, status: 500, data: { error: `未预期的路径 ${pathname}` } }
    },
  }
}
