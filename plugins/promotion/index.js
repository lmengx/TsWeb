import accessContract from './access.js'
/**
 * 权限提升（promotion）—— 宿主半
 *
 * 这是旧版 TsWeb「权限提升」功能的独立插件化。旧版的真正形态是**一块配置管两种依据**：
 *   {
 *     "qqBind": { "enabled": false, "targetGroup": "vip", "mode": "auto" },
 *     "playtimeThresholds": [ { "minutes": 3000, "targetGroup": "trustedplayer", "mode": "auto" } ],
 *     "ignoreGroups": ["owner", "superadmin"]
 *   }
 * 两者的执行动作共用一个 TryPromote（旧版 TsWeb/plugin/PromotionConfig.cs:244-307），
 * 且共享同一个忽略组保护名单。本件照搬这个结构，不做拆分。
 *
 * 职责分工：
 *   宿主半（本文件）  配置存储 / 校验 / 审计 / 单服下发（变更即推 + 连接恢复补推 + 失败重试 + 周期对账）
 *   前端半            /s/promotion：三块卡片（QQ 绑定提升 / 游玩时长提升 / 忽略组）+ 下发状态可见
 *   游戏服半          Promotion.dll：登录识别（QQ 绑定）+ 每分钟节拍（游玩时长），共用 TryPromote
 *
 * 三条必须一致的行为（与旧版逐条对齐，见交付报告的语义对照表）：
 *   1. **晋升不需要管理员手动触发**：QQ 绑定在**玩家登录时**识别一次
 *      （旧版 QQ.cs:172-195，经 AccountSync.cs:279-293 调用）；
 *      游玩时长在**每分钟**节拍里检查（旧版 OnlineData.cs:71-84 的 3600 tick 分支）。
 *      改配置**不会**立刻晋升当前在线玩家 —— 保持旧行为，服端也没有"立即晋升"端点。
 *   2. 每个服独立持久化、排队、核对版本和重试，页面请求只解析当前服。
 *   3. 启动和服务器列表加载时分别启动各服对账，单服重连只处理事件来源。
 *
 * 软依赖：qq-bind **可能没装**（它是另一件独立发布的插件）。没装时：
 *   - 「游玩时长提升」完全不受影响（时长数据来自 online-stats 的 player_daily_stat，与 qq-bind 无关）；
 *   - 「QQ 绑定提升」显示为**不可用并给出原因**（配置项照常可编辑下发，只是服端识别不到绑定，
 *     因为服端要读 qq-bind 落盘的 qqbind-snapshot.json）。
 *   取服务一律走 ctx.get（见 availability.js 的 optionalService），**不得**直接属性访问未注入的服务
 *   （那会抛 `cannot get property "x" without inject`，可选链挡不住，docs/插件开发约定.md §2.3）。
 *
 * 依赖：webServer / auth / servers / tshock / paths（全部由宿主或基础插件提供）
 * 约定：禁止 emoji；状态数据走 ctx.paths.dataOf('promotion')（不在插件目录内）。
 */
import { readFile, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'

import { ACTIONS, AuditLog } from './audit.js'
import {
  PUSH_DEFAULTS,
  configWarnings,
  defaultConfig,
  loadConfig,
  normalizeConfig,
  saveConfig,
  setByPath,
  toGamePayload,
  validateConfig,
} from './config.js'
import { createGameOps, httpError } from './gameOps.js'
import { qqBindAvailability } from './availability.js'

export const name = 'promotion'
export const inject = ['webServer', 'auth', 'servers', 'tshock', 'paths']

const MAX_GAME_VERSION = 2_147_483_647

export class PromotionService {
  constructor({ ctx, dataDir, serverId, push }) {
    this.ctx = ctx
    this.serverId = serverId
    this.configFile = join(dataDir, 'config.json')
    this.audit = new AuditLog({ file: join(dataDir, 'audit.jsonl') })
    this.config = defaultConfig()
    this.configError = ''
    this.push = { ...PUSH_DEFAULTS, ...push }
    this.gameOps = createGameOps({ ctx })
    this.desiredVersion = 0
    this.configRevision = 1
    this.ackedRevision = 0
    this.lastResult = null
    this._reconcileTimer = null
    this._retryTimer = null
    this._retryDelay = 0
    this.syncTail = Promise.resolve()
    this.periodicCheck = null
    this.disposed = false
  }

  // ═══════════════════════ 生命周期 ═══════════════════════

  async init() {
    const loaded = await loadConfig(this.configFile)
    this.config = loaded.config
    this.configError = loaded.error
    this._retryDelay = this.push.retryIntervalMs

    if (loaded.error) console.error('[promotion] ' + loaded.error)
    return this
  }

  target() {
    const server = this.gameOps.rawOf(this.serverId)
    if (!server || server.enabled === false || String(server.id) !== this.serverId)
      throw httpError(404, '当前服务器不存在或未启用')
    return server
  }

  startReconcile() {
    this.stopReconcile()
    const ms = Number(this.push.reconcileIntervalMs) || 0
    if (ms <= 0) return false
    this._reconcileTimer = setInterval(() => {
      if (this.periodicCheck) return
      this.periodicCheck = this.reconcile({ reason: '周期对账' }).catch((err) => {
        console.error(`[promotion] 周期对账下发失败：${err.message}`)
      }).finally(() => {
        this.periodicCheck = null
      })
    }, ms)
    this._reconcileTimer.unref?.()
    return true
  }

  stopReconcile() {
    if (this._reconcileTimer) {
      clearInterval(this._reconcileTimer)
      this._reconcileTimer = null
    }
  }

  /** 失败重试（指数退避到 push.retryMaxIntervalMs）；全部确认后由 clearRetry 停掉 */
  _scheduleRetry() {
    const cfg = this.push
    if (this.disposed || cfg.retryIntervalMs <= 0) return false
    if (this._retryTimer) return true
    const delay = Math.max(cfg.retryIntervalMs, Math.min(this._retryDelay, cfg.retryMaxIntervalMs))
    this._retryTimer = setTimeout(() => {
      this._retryTimer = null
      this._retryDelay = Math.min(Math.max(this._retryDelay, cfg.retryIntervalMs) * 2, cfg.retryMaxIntervalMs)
      this.reconcile({ onlyPending: true, reason: '失败重试' }).catch((err) => {
        console.error(`[promotion] 失败重试下发异常：${err.message}`)
      })
    }, delay)
    this._retryTimer.unref?.()
    return true
  }

  _clearRetry() {
    if (this._retryTimer) {
      clearTimeout(this._retryTimer)
      this._retryTimer = null
    }
    this._retryDelay = this.push.retryIntervalMs
  }

  /** 插件禁用/卸载时由 apply 返回的释放钩子调用 */
  dispose() {
    this.disposed = true
    this.stopReconcile()
    this._clearRetry()
  }

  // ═══════════════════════ 下发 ═══════════════════════

  isAcked() {
    return this.ackedRevision === this.configRevision
  }

  _sync(operation) {
    // 保存、状态核对与下发共用队列，避免核对旧规则后又重复下发新规则。
    const run = this.syncTail.then(() => {
      if (this.disposed) throw httpError(503, '权限提升插件已停止')
      return operation()
    })
    this.syncTail = run.catch(() => {})
    return run
  }

  _record(entry) {
    this.lastResult = entry
    this.ackedRevision = entry.ok ? this.configRevision : 0
    if (entry.ok) this._clearRetry()
    else this._scheduleRetry()
  }

  reconcile({ onlyPending = false, reason = '' } = {}) {
    return this._sync(async () => {
      if (onlyPending && this.isAcked()) return
      const server = this.target()
      try {
        const state = await this.gameOps.status(server)
        if (this.disposed) return
        if (!Number.isSafeInteger(state.version) || state.version < 0 || state.version > MAX_GAME_VERSION)
          throw new Error('游戏服返回的权限提升配置版本无效')
        this.desiredVersion = Math.max(this.desiredVersion, state.version)
        if (state.version === 0 || state.saveError || configDifferences(this.config, state).length)
          return this._push(reason)
        this._record({ id: server.id, name: server.name, ok: true, applied: true,
          stale: false, version: state.version, at: new Date().toISOString(), bindings: state.bindings })
      } catch (err) {
        if (!this.disposed) this._record({
          id: server.id, name: server.name, ok: false, applied: false, stale: false,
          error: '核对配置失败：' + err.message, status: err.status || 502,
          serverHalfMissing: err.serverHalfMissing === true, at: new Date().toISOString(),
        })
      }
    })
  }

  async _push(reason) {
    if (this.disposed) throw httpError(503, '权限提升插件已停止')
    const server = this.target()
    const version = ++this.desiredVersion
    const payload = toGamePayload(this.config, version)
    const at = new Date().toISOString()
    let entry
    try {
      const data = await this.gameOps.pushConfig(server, payload)
      /**
       * 成功的判据必须同时满足三条：
       *   applied=true      服端确实收下并替换了内存里的配置
       *   stale=false       服端没有更新的版本（否则这次载荷被拒，等于没生效）
       *   saveError 为空    服端**写盘成功** —— 只改内存不算成功：游戏服重启后配置会退回旧值，
       *                     那种"界面显示成功、重启就没了"的静默失效正是本件要杜绝的，
       *                     所以这里把它算作失败，交给退避重试继续打，直到真正落盘。
       */
      const reasons = []
      if (data.stale === true) {
        if (Number.isSafeInteger(data.version) && data.version <= MAX_GAME_VERSION) {
          this.desiredVersion = Math.max(this.desiredVersion, data.version)
        }
        reasons.push(`服端已有更新版本（v${data.version}），本次 v${version} 未生效`)
      } else if (data.applied !== true) {
        reasons.push('服端未确认应用（applied=false）')
      }
      if (data.saveError) reasons.push(`服端落盘失败：${data.saveError}`)
      const ok = reasons.length === 0

      entry = {
        id: server.id,
        name: server.name,
        ok,
        version: Number(data.version || version),
        sentVersion: version,
        applied: data.applied === true,
        stale: data.stale === true,
        saveError: data.saveError,
        notes: data.notes,
        bindings: data.bindings,
        at,
        error: reasons.join('；'),
      }
    } catch (err) {
      entry = {
        id: server.id, name: server.name, ok: false, version, sentVersion: version,
        applied: false, stale: false, at, error: err.message,
        serverHalfMissing: err.serverHalfMissing === true, status: err.status || 502,
      }
    }
    this._record(entry)
    // 保留旧客户端的响应结构，任何一次调用最多含当前服一条回执。
    const result = { ok: entry.ok, reason, version, total: 1, okCount: Number(entry.ok),
      pendingCount: Number(!entry.ok), servers: [entry] }
    try {
      this.ctx.emit('promotion/push', { ...result, serverId: this.serverId })
    } catch (err) {
      console.warn('[promotion] 回执通知失败：' + err.message)
    }
    return result
  }

  pushConfig(onlyPending) {
    return this._sync(() => onlyPending && this.isAcked()
      ? { ok: true, total: 0, okCount: 0, pendingCount: 0, servers: [], note: '当前服已确认最新配置' }
      : this._push('手动重推'))
  }

  status() {
    const cfg = normalizeConfig(this.config)
    return {
      config: cfg,
      configFile: this.configFile,
      configError: this.configError,
      warnings: configWarnings(cfg),
      // 软依赖状态：qq-bind 没装时「QQ 绑定提升」不可用（前端据此显示原因）
      dependencies: { qqBind: qqBindAvailability(this.ctx) },
      desiredVersion: this.desiredVersion,
      configRevision: this.configRevision,
      intervals: {
        reconcileIntervalMs: this.push.reconcileIntervalMs,
        retryIntervalMs: this.push.retryIntervalMs,
        retryMaxIntervalMs: this.push.retryMaxIntervalMs,
      },
      servers: this.lastResult ? [{ ...this.lastResult }] : [],
      pendingCount: Number(!this.isAcked()),
      pendingServerIds: this.isAcked() ? [] : [this.serverId],
      retryScheduled: this._retryTimer != null,
    }
  }

  async probe() {
    const server = this.target()
    const info = { id: server.id, name: server.name }
    try {
      const state = await this.gameOps.status(server)
      const diff = configDifferences(this.config, state)
      return { servers: [{ ...info, ok: true, state, match: diff.length === 0, diff }] }
    } catch (err) {
      return { servers: [{ ...info, ok: false, error: err.message,
        serverHalfMissing: err.serverHalfMissing === true, status: err.status || 502 }] }
    }
  }

  async fetchGroups() {
    const server = this.target()
    const source = { id: server.id, name: server.name }
    try {
      const { groups } = await this.gameOps.fetchGroups(server)
      return { groups, source, servers: [{ ...source, ok: true, count: groups.length }], error: '' }
    } catch (err) {
      return { groups: [], source: null, servers: [{ ...source, ok: false, error: err.message }],
        error: '当前服取不到用户组列表：' + err.message }
    }
  }

  /**
   * 应用配置更新：白名单/整份校验 → 归一 → 落盘 → 审计 → **立即下发**。
   * 顺序刻意是"先落盘再下发"：落盘失败就不该让服端跑一份只存在于内存的配置。
   */
  applyUpdates(updates, { actor = 'admin', reason = '配置变更即时下发' } = {}) {
    return this._sync(() => {
      if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
        throw httpError(400, '缺少参数: updates（应为 { 配置路径: 值 } 对象）')
      }
      const keys = Object.keys(updates)
      if (keys.length === 0) throw httpError(400, 'updates 为空，没有可写入的配置项')

      const before = normalizeConfig(this.config)
      const draft = JSON.parse(JSON.stringify(before))
      for (const key of keys) setByPath(draft, key, updates[key])

      const next = normalizeConfig(draft)
      return this._persistAndPush(next, { actor, keys, before, reason })
    })
  }

  /**
   * 整份替换（前端"改动即自动保存"用这条：它天然提交整个配置，不必逐字段 diff）。
   * 校验是**严格的**：任何非法值 400，绝不静默兜底（见 config.js:validateConfig）。
   */
  applyConfig(config, { actor = 'admin', reason = '配置变更即时下发' } = {}) {
    return this._sync(() => {
      const validated = validateConfig(config)
      const before = normalizeConfig(this.config)
      const next = normalizeConfig(validated)
      const keys = ['qqBind', 'playtimeThresholds', 'ignoreGroups']
      return this._persistAndPush(next, { actor, keys, before, reason })
    })
  }

  async _persistAndPush(next, { actor, keys, before, reason = '配置变更即时下发' }) {
    this.target()
    await saveConfig(this.configFile, next)
    this.config = next
    this.configError = ''
    // 配置内容变了 → 修订号自增：仅本服的确认记录失效
    this.configRevision += 1

    // 新配置开始一轮新的重试退避，周期检查维持原节奏。
    this._clearRetry()

    await this.audit.append(ACTIONS.configSet, {
      actor,
      serverId: this.serverId,
      keys,
      qqBindEnabled: next.qqBind.enabled,
      qqBindTargetGroup: next.qqBind.targetGroup,
      qqBindMode: next.qqBind.mode,
      thresholdCount: next.playtimeThresholds.length,
      ignoreGroups: next.ignoreGroups,
    })

    // push.pushOnChange 默认 true；只有显式关掉时才不"变更即推"（此时仍有手动重推与周期对账）
    if (this.push.pushOnChange === false) {
      return {
        ok: true,
        config: next,
        warnings: configWarnings(next),
        changed: changedKeys(before, next),
        push: { ok: true, total: 0, okCount: 0, pendingCount: Number(!this.isAcked()), servers: [], note: 'pushOnChange=false：本次未自动下发（仍有周期对账与手动重推）' },
      }
    }

    const push = await this._push(reason)
    return {
      // 宿主 SDK 对顶层 ok=false 直接抛错，会丢失已落盘的事实和回执。
      ok: true,
      config: next,
      warnings: configWarnings(next),
      changed: changedKeys(before, next),
      push,
    }
  }
}

function configDifferences(cfg, state) {
  const diff = []
  if (state.qqBind.enabled !== cfg.qqBind.enabled) {
    diff.push(`QQ绑定启用=${state.qqBind.enabled}（宿主 ${cfg.qqBind.enabled}）`)
  }
  if (state.qqBind.targetGroup !== cfg.qqBind.targetGroup) {
    diff.push(`QQ绑定目标组=${state.qqBind.targetGroup || '空'}（宿主 ${cfg.qqBind.targetGroup || '空'}）`)
  }
  if (state.qqBind.mode !== cfg.qqBind.mode) {
    diff.push(`QQ绑定模式=${state.qqBind.mode || '空'}（宿主 ${cfg.qqBind.mode}）`)
  }

  // 游戏服按分钟数降序匹配，同分钟规则仍以配置中的顺序为准。
  const thresholdKey = (list) => JSON.stringify([...list]
    .sort((a, b) => b.minutes - a.minutes)
    .map(({ minutes, targetGroup, mode }) => [minutes, targetGroup, mode]))
  if (thresholdKey(state.playtimeThresholds) !== thresholdKey(cfg.playtimeThresholds)) {
    diff.push(`时长规则=${state.playtimeThresholds.length} 条（宿主 ${cfg.playtimeThresholds.length} 条）`)
  }

  const groupKey = (list) => JSON.stringify(list.map((x) => x.toLowerCase()).sort())
  if (groupKey(state.ignoreGroups) !== groupKey(cfg.ignoreGroups)) {
    diff.push(`忽略组=${state.ignoreGroups.join('/') || '空'}（宿主 ${cfg.ignoreGroups.join('/') || '空'}）`)
  }
  return diff
}

/** 顶层字段里哪些真的变了（保存响应里给前端看，避免"看起来保存了其实没变"的困惑） */
function changedKeys(before, after) {
  const out = []
  for (const key of ['qqBind', 'playtimeThresholds', 'ignoreGroups']) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) out.push(key)
  }
  return out
}

// ═══════════════════════ 插件挂载 ═══════════════════════

export async function apply(ctx, options = {}) {
  try {
    return await applyInner(ctx, options)
  } catch (err) {
    // 约定（docs/插件开发约定.md §2.2）：声明 inject 的插件 apply 是延迟执行的，
    // 期间抛出的异常不会被加载器的 try/catch 捕获，表现为"插件加载成功但什么都没注册"，
    // 所以这里自己兜一层并打印。
    console.error('[promotion] 初始化失败: ' + err.message)
    if (process.env.TSWEB_DEBUG) console.error(err.stack)
    throw err
  }
}

// UTF-8 十六进制目录名避免路径分隔符、Windows 保留名和大小写碰撞。
function directory(root, id) {
  return join(root, 'servers', Buffer.from(id).toString('hex'))
}

// 升级只拆分本插件原有配置。先固定已有服名单，避免中断重试或后来新增的服继承旧规则。
async function migrate(root, rows) {
  const marker = join(root, 'server-scope.json')
  let plan
  try {
    plan = JSON.parse(await readFile(marker, 'utf8'))
    if (plan.done) return
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
    const old = await loadConfig(join(root, 'config.json'))
    if (!old.existed) return
    if (old.error) throw new Error('旧权限提升配置读取失败，保留原文件并停止迁移：' + old.error)
    plan = { ids: rows.map(row => String(row.id)), config: old.config }
    await writeFile(marker + '.tmp', JSON.stringify(plan))
    await rename(marker + '.tmp', marker)
  }
  for (const id of plan.ids) {
    const file = join(directory(root, id), 'config.json')
    if (!(await loadConfig(file)).existed) await saveConfig(file, plan.config)
  }
  await writeFile(marker + '.tmp', JSON.stringify({ done: true }))
  await rename(marker + '.tmp', marker)
}

function selectedId(req) {
  const id = req.headers['x-server-id']
  // 宿主鉴权可能补齐缺省请求头，真实 HTTP 请求还需确认原始请求明确选服。
  if (typeof id !== 'string' || !id.trim() || (req.rawHeaders && !req.rawHeaders.some(
    (key, i) => i % 2 === 0 && key.toLowerCase() === 'x-server-id' && req.rawHeaders[i + 1] === id)))
    throw httpError(400, '请先选择服务器')
  for (const value of [req.query, req.body]) {
    if (value && (Object.hasOwn(value, 'serverIds') || Object.hasOwn(value, 'serverId')))
      throw httpError(400, '权限提升只接受当前服请求头，不支持额外选服参数')
  }
  return id
}

async function applyInner(ctx, options = {}) {
  const dataDir = options.dataDir || ctx.paths.dataOf('promotion')
  const services = new Map()
  let disposed = false
  let migration
  async function prepare() {
    if (ctx.servers.loaded === false) throw httpError(503, '服务器清单尚未就绪')
    if (!migration) migration = ctx.servers.list().then(rows => migrate(dataDir, rows))
      .catch(err => { migration = null; throw err })
    await migration
  }
  async function serviceFor(id) {
    await prepare()
    if (disposed) throw httpError(503, '权限提升插件已停止')
    const raw = ctx.servers.getRaw(id)
    if (!raw || raw.enabled === false || String(raw.id) !== id)
      throw httpError(404, '当前服务器不存在或未启用')
    let service = services.get(id)
    if (!service) {
      service = new PromotionService({ ctx, dataDir: directory(dataDir, id), serverId: id, push: options.push })
      services.set(id, service)
      service.ready = service.init().then(() => {
        if (!service.disposed) service.startReconcile()
      }).catch(err => {
        if (services.get(id) === service) services.delete(id)
        throw err
      })
    }
    await service.ready
    if (service.disposed) throw httpError(503, '权限提升插件已停止')
    return service
  }

  const app = ctx.auth.access.policyApp(ctx.webServer.app, accessContract, ctx)
  const admin = [ctx.auth.verifyAuth(), ctx.auth.requireAdmin()]
  const fail = (res, err) => {
    const status = err.status || 500
    const body = { error: err.message }
    for (const key of ['serverId', 'serverHalfMissing', 'serverIds', 'missingDll']) {
      if (err[key] !== undefined) body[key] = err[key]
    }
    if (!res.headersSent) res.status(status).json(body)
  }
  const wrap = (handler) => async (req, res) => {
    try {
      const serverId = selectedId(req)
      const service = await serviceFor(serverId)
      res.json({ serverId, ...await handler(req, service) })
    } catch (err) {
      fail(res, err)
    }
  }

  // 读配置（含损坏提示、生效性警告、软依赖状态）
  app.get('/api/promotion/config', ...admin, wrap(async (req, service) => {
    const cfg = normalizeConfig(service.config)
    return {
      ok: true,
      config: cfg,
      configFile: service.configFile,
      configError: service.configError,
      warnings: configWarnings(cfg),
      dependencies: { qqBind: qqBindAvailability(ctx) },
      defaults: {
        ignoreGroups: defaultConfig().ignoreGroups,
        // 注意是 qqBind.mode：defaultConfig() 的顶层没有 mode 字段（那是旧版 qqBindBlock 下的字段），
        // 曾经这里写成 defaultConfig().mode，回给前端的是 undefined
        mode: defaultConfig().qqBind.mode,
        qqBind: defaultConfig().qqBind,
      },
    }
  }))

  /**
   * 保存配置 [+ 立即下发]。三种请求形态都支持：
   *   { config: {...} }       整份替换（前端"改动即自动保存"用这条；严格校验，非法即 400）
   *   { updates: { 路径: 值 } }  按点号路径局部写入（终端/脚本用）
   *   { path, value }          单字段（updates 的语法糖）
   * 返回：{ ok, config, warnings, changed, push: { okCount, total, servers:[...] } }
   *   —— push 的结果**原样**回给前端，让"是否真生效"可见，不假装成功。
   */
  app.post('/api/promotion/config', ...admin, wrap(async (req, service) => {
    await req.operationAudit?.watch?.({
      read: () => service.config, saved: data => data.config, serverId: service.serverId,
      describe: data => ({ state: data.push?.pendingCount || data.push?.ok === false ? 'pending' : 'observed' }),
      select: (c, add) => {
        add.fields(c.qqBind, { enabled: '绑定晋升', targetGroup: '目标组', mode: '晋升方式' })
        add('ignore', '忽略组', c.ignoreGroups.join('、'))
        add.list(c.playtimeThresholds, 'threshold', '在线分钟', 'minutes', { targetGroup: '目标组', mode: '方式' }, true)
      }
    })
    const b = req.body || {}
    if (b.config !== undefined) {
      if (b.updates !== undefined) {
        throw httpError(400, 'config 与 updates 不能同时给出（前者整份替换、后者局部写入）')
      }
      return service.applyConfig(b.config, { actor: req.user?.username || 'admin' })
    }
    let updates = b.updates && typeof b.updates === 'object' && !Array.isArray(b.updates) ? b.updates : null
    if (!updates) {
      if (b.path === undefined) throw httpError(400, '缺少参数: config 或 updates 或 path/value')
      updates = { [String(b.path)]: b.value }
    }
    return service.applyUpdates(updates, { actor: req.user?.username || 'admin' })
  }))

  // 下发状态（probe=1 时只探测当前服端实际生效的配置）
  app.get('/api/promotion/status', ...admin, wrap(async (req, service) => {
    const q = req.query || {}
    const out = service.status()
    if (q.probe === '1' || q.probe === 'true') {
      out.probe = await service.probe()
    }
    return { ok: true, ...out }
  }))

  /**
   * 用户组列表（管理页「目标权限组」下拉的选项）。
   * 取自**实际存在的用户组**（经 base 插件的 /data/base/players/groups）；
   * 取不到时返回 error，前端据此退化为文本输入并说明原因。
   */
  app.get('/api/promotion/groups', ...admin, wrap(async (req, service) => {
    const r = await service.fetchGroups()
    return { ok: r.error === '', ...r }
  }))

  app.post('/api/promotion/push', ...admin, wrap(async (req, service) => {
    const push = await service.pushConfig(req.body?.onlyPending === true)
    return { ok: push.ok, push }
  }))

  // 审计流水（只记配置变更：晋升动作发生在游戏服侧，宿主拿不到逐次事件）
  app.get('/api/promotion/audit', ...admin, wrap(async (req, service) => ({
    ok: true,
    rows: await service.audit.tail(Number((req.query || {}).limit) || 50),
  })))

  const report = err => {
    if (!disposed) console.error('[promotion] 对账失败：' + err.message)
  }
  async function reconcileOne(id, reason) {
    const service = await serviceFor(id)
    await service.reconcile({ reason })
  }
  async function startServers(reason) {
    await prepare()
    const rows = await ctx.servers.list()
    if (disposed) return
    for (const [id, service] of services) {
      const raw = ctx.servers.getRaw(id)
      if (!raw || raw.enabled === false) {
        service.dispose()
        services.delete(id)
      }
    }
    for (const row of rows) {
      if (row.enabled !== false) reconcileOne(String(row.id), reason).catch(report)
    }
  }
  ctx.on('push/connected', event => {
    if (!disposed && event?.serverId && options.push?.pushOnServerConnect !== false)
      reconcileOne(String(event.serverId), '服务器连接建立').catch(report)
  })
  ctx.on('servers/loaded', event => {
    if (!disposed && event?.trusted !== false) startServers('服务器列表加载').catch(report)
  })
  if (ctx.servers.loaded !== false) await startServers('宿主启动对账')
  return async () => {
    disposed = true
    const pending = []
    for (const service of services.values()) {
      service.dispose()
      pending.push(service.ready, service.syncTail)
    }
    services.clear()
    await Promise.allSettled(pending)
  }
}
