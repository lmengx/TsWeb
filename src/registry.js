import accessContract from './registry-access.js'
/**
 * 插件注册表服务（ctx.plugins）
 *
 * 职责：
 *   1. 插件源盘点：
 *      - 本地目录源：扫描 plugins/ 下所有含 package.json 的目录（含 scoped 包）
 *      - 上传源：面板上传 .tgz（pnpm pack 产物）→ 解压到 plugins/<name>/
 *   2. 生命周期状态机：installed → enabling → enabled ⇄ disabling → disabled → uninstalled
 *      enable  = 加载后端半，并自动按哈希同步游戏服 DLL
 *      disable = 停用后端并按清单撤下游戏服 DLL，保留逐服选择
 *      deploy(name, serverId)   = 手动下发 C# DLL 到指定服务器（push.install + 热加载）
 *      undeploy(name, serverId) = 手动通知指定服务器卸载 DLL（push.unload + 热卸载 + 删除落盘）
 *   3. 持久化：tsweb/data/plugins.json（enabled 状态 / 来源 / 版本 / 各服 DLL 状态）
 *
 * HTTP API（前缀 /api，全部 admin：verifyAuth + requireAdmin）：
 *   GET    /api/plugins           已登记插件列表（本地源 + 上传源，含 enabled/状态）
 *   GET    /api/plugins/available 本地目录可安装插件（尚未登记）
 *   GET    /api/plugins/servers/:serverId  指定服务器上的插件部署状态（插件下发分页用）
 *   POST   /api/plugins/install   安装（body: { name } 本地目录登记，或 multipart tgz 上传）
 *   POST   /api/plugins/:name/enable    启用（加载后端半并自动同步 DLL）
 *   POST   /api/plugins/:name/disable   全局禁用，异步撤下游戏服 DLL
 *   POST   /api/plugins/:name/deploy    手动下发到指定服务器（body: { serverId }）
 *   POST   /api/plugins/:name/undeploy  手动从指定服务器卸载（body: { serverId }）
 *   DELETE /api/plugins/:name           卸载（仅 source!=builtin；删除目录 + 从注册表移除）
 *
 * 依赖（由宿主注入 services）：
 *   loader —— ctx.loader（scan/enable/disable）
 *   push   —— ctx.push（install/unload/statusFor：SSE 下发 + ack）
 *   servers —— ctx.servers（getRaw/list：目标服务器集合）
 *   auth   —— ctx.auth（verifyAuth/requireAdmin 中间件）
 */
import { Service } from '@deepseek-ai/cordis'
import crypto from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import fs from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { PluginSync } from './plugin-sync.js'
import { pluginCompatibility, compareVersions } from './plugin-contract.js'
export { compareVersions } from './plugin-contract.js'
import { BUILTIN, canUpdate, canUninstall as pluginCanUninstall, uninstallRefusal } from './plugin-gates.js'
import { writeJsonAtomic, recoverPluginTransactions } from './plugin-transactions.js'

export const name = 'plugins-registry'
export const inject = ['webServer', 'loader', 'auth', 'servers', 'push', 'terminal', 'paths']

/** cordis 插件对象形态（宿主以 ctx.plugin(registryPlugin) 挂载） */
export const registryPlugin = { name, inject, apply }

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')
const PLUGINS_DIR = path.join(ROOT_DIR, 'plugins')
const DATA_DIR = path.join(ROOT_DIR, 'data')
const REGISTRY_FILE = path.join(DATA_DIR, 'plugins.json')

/** 插件名白名单（防路径遍历 / 注入） */
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

/**
 * 校验并规范化 `tsweb.requires`（插件依赖声明）。
 *
 * 语义（与 market 的安装解析一致）：
 *   - 缺省 = 无依赖；
 *   - 只允许插件名（NAME_RE），不得自引用，重复项静默去重；
 *   - 依赖按声明顺序安装（world-preview 这类"资产/服务型"依赖必须先于消费方就绪）。
 *
 * 校验在**安装/更新时**执行：坏包在落位前就被拒绝，不会留下"装上了但依赖名非法"的登记。
 */
export function normalizeRequires(name, requires) {
  if (requires === undefined || requires === null) return []
  if (!Array.isArray(requires)) throw mkErr('tsweb.requires 必须为数组', 422)
  const out = []
  for (const dep of requires) {
    if (typeof dep !== 'string' || !NAME_RE.test(dep)) throw mkErr(`tsweb.requires 含非法插件名: ${String(dep)}`, 422)
    if (dep === name) throw mkErr('tsweb.requires 不能依赖自身', 422)
    if (!out.includes(dep)) out.push(dep)
  }
  return out
}

/** 内置插件 / 不可卸载 / 可更新的内置插件三组判定，收口在 src/plugin-gates.js */
// 注：base 是"基础功能"自带插件（控制台 / 玩家管理 / 组管理），随发行目录提供，
// 与 accounts/servers/web 等同属基础能力，故列入内置（其 C# 半 Base.dll 仍需下发到游戏服）。
// 但它同时是"可更新的内置插件"：世界启动与游戏服核心能力都靠它，单个缺陷不该要求重发整包。

/** 状态机 */
export const PLUGIN_STATUS = {
  INSTALLED: 'installed',     // 已登记未加载
  ENABLING: 'enabling',       // 加载中
  ENABLED: 'enabled',         // 后端半已加载 + DLL 已下发（或下发失败待重试）
  DISABLING: 'disabling',     // 卸载中
  DISABLED: 'disabled',       // 已禁用
}

export class PluginRegistryService extends Service {
  constructor(ctx, options = {}) {
    super(ctx, 'plugins')
    // 目录来源优先级：显式 options > ctx.paths（宿主统一派生）> 环境变量 > 仓库内默认
    const paths = ctx.paths
    this.pluginsDir = options.pluginsDir
      ?? paths?.pluginsDir
      ?? (process.env.TSWEB_PLUGINS_DIR ? path.resolve(process.env.TSWEB_PLUGINS_DIR) : PLUGINS_DIR)
    this.dataDir = options.dataDir
      ?? paths?.dataDir
      ?? (process.env.TSWEB_DATA_DIR ? path.resolve(process.env.TSWEB_DATA_DIR) : DATA_DIR)
    this.file = options.file ?? path.join(this.dataDir, 'plugins.json')
    this.entries = [] // [{ name, version, source, enabled, installedAt, dlls, servers }]
    this.loader = null   // 由 apply 注入
    this.push = null     // 由 apply 注入
    this.servers = null  // 由 apply 注入
    this._persistTail = Promise.resolve()
    this._operations = new Map()
    this.updateGuards = new Map()
    this._operationScope = new AsyncLocalStorage()
    this.loadError = null
    this.sync = new PluginSync(this, options.sync)
  }

  runExclusive(name, operation) {
    if (this.loadError) return Promise.reject(this.loadError)
    if (!NAME_RE.test(name)) return Promise.reject(mkErr(`非法插件名: ${name}`, 400))
    const current = this._operationScope.getStore()
    if (current?.name === name && current.active) return operation()
    const previous = this._operations.get(name) || Promise.resolve()
    const token = { name, active: true }
    const pending = previous.catch(() => {}).then(() => this._operationScope.run(token, operation))
      .finally(() => { token.active = false })
    this._operations.set(name, pending)
    return pending.finally(() => { if (this._operations.get(name) === pending) this._operations.delete(name) })
  }

  // ── 持久化 ──

  async load() {
    this.loadError = null
    try {
      await recoverPluginTransactions(this.pluginsDir, this.file).catch(error => { throw new Error(`插件事务恢复失败: ${error.message}`, { cause: error }) })
      const raw = await fs.readFile(this.file, 'utf8')
      const parsed = JSON.parse(raw)
      if (!Array.isArray(parsed?.plugins)) throw new Error('plugins.json 缺少 plugins 数组')
      this.entries = parsed.plugins
    } catch (error) {
      if (error.code !== 'ENOENT') {
        this.loadError = mkErr(`插件注册表读取失败，已停止写入，请恢复 ${this.file}: ${error.message}`, 503)
        throw this.loadError
      }
      this.entries = []
    }
    // 内置插件自动登记（accounts/servers/web 等）：磁盘存在且未登记 → 补登记为 builtin
    await this._syncBuiltins()
    await this._reconcileServerStates()
    const before = JSON.stringify(this.entries)
    await this._reconcilePluginFiles()
    if (before !== JSON.stringify(this.entries)) await this.persist()
    return this.entries
  }

  /** Refresh disk metadata without discarding installation intent or deployment history. */
  async _reconcilePluginFiles() {
    for (const entry of this.entries) {
      if (entry.removing || this.sync?.paused.has(entry.name)) continue
      let pkg
      try {
        pkg = JSON.parse(await fs.readFile(path.join(this.pluginsDir, entry.name, 'package.json'), 'utf8'))
        if (pkg.name !== entry.name || typeof pkg.version !== 'string' ||
            (pkg.tsweb?.dll !== undefined && (!Array.isArray(pkg.tsweb.dll) ||
              pkg.tsweb.dll.some(glob => typeof glob !== 'string' || !glob)))) throw new Error('invalid manifest')
        // 从有效清单恢复旧版目录安装遗漏的依赖。坏清单保留上一次登记。
        entry.requires = normalizeRequires(entry.name, pkg.tsweb?.requires)
      } catch (error) {
        const missing = error.code === 'ENOENT' && !(await this.dirExists(entry.name))
        entry.fileIssue = missing
          ? { code: 'missing-directory', message: '本地插件目录缺失，请重新安装插件' }
          : { code: 'invalid-package', message: '本地插件声明无法读取，请检查文件或重新安装插件' }
        continue
      }
      delete entry.fileIssue
      entry.version = pkg.version
      const previous = entry.dlls || []
      entry.dlls = (pkg.tsweb?.dll || []).map(glob =>
        previous.find(dll => dll.glob === glob) || { glob, fileName: null, sha256: null })
    }
  }

  /**
   * 对账：清除指向"已不存在的服务器"的陈旧下发状态。
   * 起因：下发状态记在 <dataDir>/plugins.json，服务器清单记在 <dataDir>/servers/servers.json，
   * 两处曾是 3 台部署记录 vs 1 台实际服务器的漂移状态，面板会显示幽灵下发。
   */
  async _reconcileServerStates() {
    /**
     * 只在"服务器清单可信地读出来了"时才对账。
     *
     * 起因：servers 服务是**先** ctx.servers = servers、**后** await servers.load()，
     * 而本模块依赖 servers 注入，于是启动期存在"服务已提供、数据还没读完"的窗口；
     * 加上 servers.load() 读文件失败时曾静默退化成 []，会让 known 变成空集，
     * 把**所有**插件的下发记录当成陈旧记录删光（面板再也看不到下发过什么）。
     * 清单不可信时宁可不清理。
     */
    const svc = this.servers
    const list = svc && Array.isArray(svc.servers) ? svc.servers : null
    /**
     * 只在"清单可信"时对账：
     *  - 新版 servers 插件用 loaded 标记区分"可信的空"与"读取失败"；
     *  - 兼容旧版 servers 插件（没有 loaded 字段，例如运行目录里还是上一次铺的 dist 副本）：
     *    非空清单本身就是真实数据，可以对账；空清单无法与读取失败区分，宁可不清理。
     */
    const trusted = !!list && (svc.loaded === true || list.length > 0)
    if (!trusted) {
      console.warn('[registry] 服务器清单尚未就绪或读取失败，跳过下发状态对账（本次不做任何清理）')
      return false
    }
    const known = new Set(list.map((s) => s.id))
    let changed = false
    for (const e of this.entries) {
      for (const field of ['servers', 'sync']) {
        for (const sid of Object.keys(e[field] || {})) {
          if (known.has(sid)) continue
          console.log(`[registry] 对账：清除陈旧下发记录 ${e.name} -> ${sid}（该服务器已不在注册表）`)
          delete e[field][sid]
          changed = true
        }
      }
    }
    if (changed) await this.persist()
    return changed
  }

  /** 启动同步：登记 loader 已加载的插件
   *  - builtin（accounts/servers/web）保持默认启用
   *  - 本地 autoload 插件同步登记为 local + enabled，
   *    使 GET /api/plugins 能列出其 client bundle（前端据此动态 import）
   */
  async _syncBuiltins() {
    const found = await this.loader.scan()
    let changed = false
    for (const f of found) {
      const loaded = this.loader.loaded.has(f.name)
      if (!loaded) continue
      if (this.get(f.name)) continue
      this.entries.push({
        name: f.name,
        version: f.pkg.version || '0.0.0',
        // market 虽随发行包自带，但**刻意不登记为 builtin**：updateFromTgz 会拒绝
        // source === 'builtin' 的插件，登记成 builtin 就等于禁掉市场自举更新。
        // 它的"自带"身份由 package.json 的 tsweb.bundled 表达（仅供构建期 make-dist 使用），
        // 登记表这一层不存在这个字段。
        source: BUILTIN.has(f.name) ? 'builtin' : 'local',
        enabled: true,
        status: PLUGIN_STATUS.ENABLED,
        installedAt: new Date().toISOString(),
        dlls: (f.pkg.tsweb?.dll || []).map((g) => ({ glob: g, fileName: null, sha256: null })),
        requires: normalizeRequires(f.name, f.pkg.tsweb?.requires),
        servers: {},
      })
      changed = true
    }
    if (changed) await this.persist()
  }

  async persist() {
    if (this.loadError) throw this.loadError
    const content = JSON.stringify({ plugins: this.entries }, null, 2)
    const write = this._persistTail.then(async () => {
      await writeJsonAtomic(this.file, JSON.parse(content))
    })
    this._persistTail = write.catch(() => {})
    await write
  }

  // ── 查询 ──

  get(name) {
    return this.entries.find((e) => e.name === name) || null
  }

  // 等待撤下回执时目录已经删除，登记只供同步器收尾，不能重装或扩展目标服。
  _editable(name) {
    const entry = this.get(name)
    if (entry?.removing) throw mkErr(`插件正在等待游戏服确认撤下: ${name}`, 409)
    return entry
  }

  /** 磁盘目录是否存在 */
  async dirExists(name) {
    try {
      const st = await fs.stat(path.join(this.pluginsDir, name))
      return st.isDirectory()
    } catch {
      return false
    }
  }

  /** 已登记列表（含磁盘同步状态） */
  async list() {
    if (this.loadError) throw this.loadError
    const out = []
    for (const e of this.entries) {
      const missing = !(await this.dirExists(e.name))
      const loadedEntry = this.loader.loaded.get(e.name)
      const ready = !!loadedEntry && (!loadedEntry.state || loadedEntry.state === 'ready')
      out.push({
        name: e.name,
        version: e.version,
        source: e.source,
        enabled: !!e.enabled && ready,
        requestedEnabled: !!e.enabled,
        backendState: loadedEntry?.state || (e.enabled ? 'missing' : 'disabled'),
        error: loadedEntry?.error || e.error || null,
        status: e.enabled && !ready ? (loadedEntry?.state || 'missing') : e.status ?? (e.enabled ? PLUGIN_STATUS.ENABLED : PLUGIN_STATUS.DISABLED),
        missing,
        fileIssue: e.fileIssue || null,
        backendLoaded: ready,
        dlls: e.dlls || [],
        // 依赖声明：市场据此提示"缺依赖"并在安装时先装依赖（见 plugins/market/index.js）
        requires: Array.isArray(e.requires) ? e.requires : [],
        servers: e.servers || {},
        sync: e.sync || {},
        removing: !!e.removing,
        retiredBy: e.retiredBy || null,
        installedAt: e.installedAt,
        // 前端插件 bundle（loader 已加载时才有；前端据此动态 import）
        client: ready ? loadedEntry.clientUrl : null,
        clientApi: loadedEntry?.clientApi || null,
        styles: loadedEntry?.styles || [],
      })
    }
    return out
  }

  /** 本地目录可安装插件（尚未登记；排除内置插件） */
  async available() {
    const found = await this.loader.scan()
    const registered = new Set(this.entries.map((e) => e.name))
    return found
      .filter((f) => !registered.has(f.name) && !BUILTIN.has(f.name))
      .map((f) => ({
        name: f.name,
        version: f.pkg.version || '0.0.0',
        hasDll: !!(f.pkg.tsweb?.dll && f.pkg.tsweb.dll.length > 0),
        autoload: f.pkg.tsweb?.autoload !== false,
      }))
  }

  // ── 安装 ──

  /**
   * 安装：登记一个本地目录插件（已在 plugins/ 下）。
   * @param {string} name 插件目录名
   * @param {object} [opts] { enable: true } 安装后立即启用
   */
  async installFromDir(name, opts = {}) {
    return this.runExclusive(name, () => this._installFromDir(name, opts))
  }

  async _installFromDir(name, opts = {}) {
    if (!NAME_RE.test(name)) throw mkErr(`非法插件名: ${name}`, 400)
    if (this.get(name)) throw mkErr(`插件已安装: ${name}`, 409)

    const dir = path.join(this.pluginsDir, name)
    const pkg = await this._readPkg(dir)
    if (!pkg) throw mkErr(`插件 ${name} 缺少 package.json`, 400)

    await this.validatePackage(pkg, dir)
    const entry = {
      name,
      version: pkg.version || '0.0.0',
      source: BUILTIN.has(name) ? 'builtin' : 'local',
      enabled: false,
      status: PLUGIN_STATUS.INSTALLED,
      installedAt: new Date().toISOString(),
      dlls: (pkg.tsweb?.dll || []).map((g) => ({ glob: g, fileName: null, sha256: null })),
      requires: normalizeRequires(name, pkg.tsweb?.requires),
      servers: {},
    }
    this.entries.push(entry)
    await this.persist()

    if (opts.enable !== false) {
      await this.enable(name)
    }
    return entry
  }

  /**
   * 安装：上传 .tgz（pnpm pack 产物）→ 解压到 plugins/<name>/
   * @param {Buffer} tgzBuffer .tgz 文件内容
   * @param {object} [opts] { enable: true }
   */
  async installFromTgz(tgzBuffer, opts = {}) {
    if (!Buffer.isBuffer(tgzBuffer) || tgzBuffer.length === 0) {
      throw mkErr('tgz 内容为空', 400)
    }
    if (tgzBuffer.length > 50 * 1024 * 1024) {
      throw mkErr('tgz 超过 50MB 上限', 413)
    }

    if (this.loadError) throw this.loadError
    // 解压到临时目录（校验包名 → 再落位）
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tsweb-pkg-'))
    const tgzFile = path.join(tmpDir, 'pkg.tgz')
    try {
      await fs.writeFile(tgzFile, tgzBuffer)
      const { x } = await import('tar')
      await x({
        file: tgzFile, // 必须指定文件：tar.x 默认从 stdin 读
        cwd: tmpDir,
        // strip: 解出 package/ 顶层目录名（tgz 根通常为 <name>-<version>/）
        strip: 1,
        // 防路径穿越：只允许安全相对路径
        filter: (p) => !p.split(/[\\/]/).includes('..'),
      })
    } catch (err) {
      throw mkErr(`tgz 解压失败: ${err.message}`, 400)
    }

    // 找解压出的包根目录（应含 package.json）
    const entries = await fs.readdir(tmpDir, { withFileTypes: true }).catch(() => [])
    let pkgDir = null
    for (const e of entries) {
      if (!e.isDirectory()) continue
      if (await this._hasPkgJson(path.join(tmpDir, e.name))) { pkgDir = path.join(tmpDir, e.name); break }
    }
    if (!pkgDir) {
      // 无子目录 → tgz 根即包
      if (await this._hasPkgJson(tmpDir)) pkgDir = tmpDir
    }
    if (!pkgDir) {
      await fs.rm(tmpDir, { recursive: true, force: true })
      throw mkErr('tgz 内未找到 package.json', 400)
    }

    const pkg = JSON.parse(await fs.readFile(path.join(pkgDir, 'package.json'), 'utf8'))
    const name = pkg.name || null
    if (!name || !NAME_RE.test(name)) {
      await fs.rm(tmpDir, { recursive: true, force: true })
      throw mkErr('package.json 缺少合法 name 字段', 400)
    }
    if (BUILTIN.has(name)) {
      await fs.rm(tmpDir, { recursive: true, force: true })
      throw mkErr(`插件名 ${name} 与内置插件冲突`, 409)
    }
    return this.runExclusive(name, async () => {
      await this.validatePackage(pkg, pkgDir)
      const existing = this._editable(name)
      if (existing) {
        // 迭代场景：登记还在、但磁盘目录已删（删目录重装 / 换版本）→ 允许覆盖登记，不阻断
        if (await this.dirExists(name)) {
          await fs.rm(tmpDir, { recursive: true, force: true })
          await this.updateFromTgz(name, tgzBuffer, { ...opts, enable: opts.enable !== false })
          return this.get(name)
        }
        console.log(`[registry] 登记存在但目录缺失，按重新安装处理: ${name}`)
        this.entries = this.entries.filter((e) => e.name !== name)
        await this.persist()
      }

      // 落位到 plugins/<name>/
      const destDir = path.join(this.pluginsDir, name)
      await fs.mkdir(destDir, { recursive: true })
      await copyDir(pkgDir, destDir)
      await fs.rm(tmpDir, { recursive: true, force: true })

      const entry = {
        name,
        version: pkg.version || '0.0.0',
        // 来源标记：upload（面板上传）/ market（市场安装）/ local-tgz（本地包通道）
        packageHash: crypto.createHash('sha256').update(tgzBuffer).digest('hex'),
        source: opts.source || 'upload',
        enabled: false,
        status: PLUGIN_STATUS.INSTALLED,
        installedAt: new Date().toISOString(),
        dlls: (pkg.tsweb?.dll || []).map((g) => ({ glob: g, fileName: null, sha256: null })),
        requires: normalizeRequires(name, pkg.tsweb?.requires),
        servers: {},
      }
      this.entries.push(entry)
      await this.persist()

      if (opts.enable !== false) {
        await this.enable(name)
      }
      return entry
    }).finally(() => fs.rm(tmpDir, { recursive: true, force: true }))
  }

  /**
   * 从本地包更新已安装插件（市场更新通道复用此能力）。
   *
   * 流程（失败自动回滚，插件数据不受影响）：
   *   1. 解包到 <pluginsDir>/<name>.tmp 并校验（package.json 的 name/version；版本号不限制覆盖）
   *   2. 备份旧目录为 <name>.bak-<旧版本>（同目录内，便于原子 rename）
   *   3. disable 旧版 → rename 旧目录为 bak → rename tmp 为新目录 → enable 新版
   *   4. 任一步失败：删新目录 → 恢复 bak → 重新 enable，并抛错（错误对象带 rolledBack 标记）
   * 成功后删除 bak（除非 opts.keepBackup）
   */
  // Run before staging or rollback. A refused update must never dispose
  // the live plugin. The guard may reserve resources until the swap ends.
  registerUpdateGuard(name, guard) {
    if (this.updateGuards.has(name)) throw mkErr('更新检查已注册', 409)
    this.updateGuards.set(name, guard)
    return () => { if (this.updateGuards.get(name) === guard) this.updateGuards.delete(name) }
  }

  async updateFromTgz(name, tgzBuffer, opts = {}) {
    return this.runExclusive(name, async () => {
      const release = await this.updateGuards.get(name)?.()
      try { return await this._updateFromTgz(name, tgzBuffer, opts) }
      finally { release?.() }
    })
  }

  async _updateFromTgz(name, tgzBuffer, opts = {}) {
    if (await pathExists(path.join(this.pluginsDir, '.transactions', `${name}.json`))) throw mkErr(`插件 ${name} 有未完成恢复日志，请重启宿主完成恢复后重试`, 409)
    const entry = this._editable(name)
    if (!entry) throw mkErr(`插件未安装: ${name}（首次安装请用 install）`, 404)
    if (!canUpdate(name, entry)) {
      throw mkErr(`自带插件不通过此通道更新: ${name}`, 403)
    }
    if (!Buffer.isBuffer(tgzBuffer) || tgzBuffer.length === 0) throw mkErr('tgz 内容为空', 400)

    const dir = path.join(this.pluginsDir, name)
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tsweb-upd-'))
    const tgzFile = path.join(tmpDir, 'pkg.tgz')
    await fs.writeFile(tgzFile, tgzBuffer)

    const stageDir = path.join(this.pluginsDir, `${name}.tmp`)
    const bakDir = path.join(this.pluginsDir, `${name}.bak-${crypto.randomUUID()}`)
    /**
     * 回滚快照：失败时必须把 entry 的**全部派生字段**恢复原状，
     * 只回版本号会留下"版本是旧版、dlls 却已被新版覆盖"的错位状态（实测出现过）。
     */
    const snapshot = structuredClone(entry)
    const oldVersion = snapshot.version
    const wasEnabled = snapshot.enabled

    const cleanupTmp = async () => {
      await fs.rm(stageDir, { recursive: true, force: true }).catch(() => {})
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
    }

    // 1) 解到暂存目录并校验
    await fs.rm(stageDir, { recursive: true, force: true })
    await fs.mkdir(stageDir, { recursive: true })
    try {
      const { x } = await import('tar')
      await x({ file: tgzFile, cwd: stageDir, strip: 1, filter: (p) => !p.split(/[\\/]/).includes('..') })
    } catch (err) {
      await cleanupTmp()
      throw mkErr(`tgz 解压失败: ${err.message}`, 400)
    }

    const pkg = await this._readPkg(stageDir)
    if (!pkg) { await cleanupTmp(); throw mkErr('包内缺少 package.json', 400) }
    if (pkg.name !== name) {
      await cleanupTmp()
      throw mkErr(`包名与目标插件不一致: 包内 ${pkg.name} != ${name}`, 400)
    }
    try { await this.validatePackage(pkg, stageDir) }
    catch (error) { await cleanupTmp(); throw error }
    const newVersion = pkg.version || '0.0.0'

    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {}) // 只留 stageDir

    // 2) 切换
    let oldMoved = false, swapped = false
    const journalFile = path.join(this.pluginsDir, '.transactions', `${name}.json`)
    const journal = { name, backup: path.basename(bakDir), stage: path.basename(stageDir), snapshot, keepBackup: !!opts.keepBackup }
    await writeJsonAtomic(journalFile, journal)
    if (this.sync) await this.sync.run(() => this.sync.paused.add(name))
    try {
      if (wasEnabled) await this.disable(name)
      await fs.rm(bakDir, { recursive: true, force: true }).catch(() => {})
      await fs.rename(dir, bakDir)
      oldMoved = true
      await fs.rename(stageDir, dir)
      swapped = true

      entry.version = newVersion
      entry.packageHash = crypto.createHash('sha256').update(tgzBuffer).digest('hex')
      entry.dlls = (pkg.tsweb?.dll || []).map((g) => ({ glob: g, fileName: null, sha256: null }))
      entry.requires = normalizeRequires(name, pkg.tsweb?.requires)
      entry.enabled = false
      entry.status = PLUGIN_STATUS.INSTALLED
      await this.persist()

      if (wasEnabled || opts.enable === true) {
        await this.enable(name)
        const backend = this.loader.loaded?.get(name)
        if (backend?.state && backend.state !== 'ready') throw new Error(`新版后端未就绪：${backend.error || backend.state}`)
      }
      await writeJsonAtomic(journalFile, { ...journal, committed: true })
      if (!opts.keepBackup) await fs.rm(bakDir, { recursive: true, force: true }).catch(() => {})
      await fs.rm(journalFile, { force: true }).catch(error => console.warn(`[registry] 更新已提交，恢复日志将在下次启动清理: ${error.message}`))
      console.log(`[registry] 插件已更新: ${name} ${oldVersion} -> ${newVersion}`)
      return { name, from: oldVersion, to: newVersion, backup: opts.keepBackup ? bakDir : null }
    } catch (err) {
      // 3) 回滚：文件与 entry 派生字段一并还原
      console.error(`[registry] 更新失败，开始回滚 ${name}: ${err.message}`)
      let rolledBack = false
      try {
        if (this.loader.loaded?.has(name)) await this.loader.disable(name)
        if (oldMoved) {
          if (swapped) await fs.rm(dir, { recursive: true, force: true })
          await fs.rename(bakDir, dir)
        }
        for (const key of Object.keys(entry)) delete entry[key]
        Object.assign(entry, structuredClone(snapshot))
        entry.enabled = false
        entry.status = snapshot.status
        await this.persist()
        if (wasEnabled) await this.enable(name)
        rolledBack = true
        await fs.rm(journalFile, { force: true })
      } catch (rbErr) {
        console.error(`[registry] 回滚失败 ${name}: ${rbErr.message}`)
      }
      await fs.rm(stageDir, { recursive: true, force: true }).catch(() => {})
      const e = mkErr(`更新失败${rolledBack ? '（已回滚到 ' + oldVersion + '）' : '（回滚未完成）'}: ${err.message}`, 500)
      e.rolledBack = rolledBack
      throw e
    } finally {
      this.sync?.paused.delete(name)
      this.sync?.poke()
    }
  }

  // ── 启用 / 禁用 ──

  /**
   * 启用后端半（cordis 挂载 + 路由记录），由同步器自动核对游戏服哈希。
   */
  async enable(name) {
    return this.runExclusive(name, () => this._enable(name))
  }

  async _enable(name) {
    const entry = this._editable(name)
    if (!entry) throw mkErr(`插件未安装: ${name}`, 404)
    if (entry.enabled && this.loader.loaded?.has(name) && this.loader.loaded.get(name)?.state !== 'failed') return entry
    if (this.loader.loaded?.get(name)?.state === 'failed') await this.loader.disable(name)

    /**
     * 依赖就绪检查：依赖没装（或目录被删）时直接给可执行错误。
     *
     * 不检查的后果是 cordis inject 永远等不到服务：插件停在 waiting，页面功能缺失，
     * 而报错现场离"少装了一个插件"很远。市场安装会自动先装依赖，这里兜的是
     * 本地 tgz 安装、手工"启用"以及升级顺序不对这几种路径。
     */
    const missingDeps = []
    for (const dep of Array.isArray(entry.requires) ? entry.requires : []) {
      const dependency = this.get(dep)
      if (!dependency || dependency.removing || !(await this.dirExists(dep))) missingDeps.push(dep)
    }
    if (missingDeps.length > 0) {
      throw mkErr(`插件 ${name} 缺少依赖：${missingDeps.join('、')}（请先在插件市场安装依赖）`, 409)
    }

    entry.status = PLUGIN_STATUS.ENABLING
    await this.persist()

    try {
      // 后端半加载（cordis 挂载 + 路由记录）
      const loaded = await this.loader.enable(name)

      entry.enabled = true
      entry.status = loaded?.state && loaded.state !== 'ready' ? loaded.state : PLUGIN_STATUS.ENABLED
      entry.error = loaded?.error || null
      await this.persist()
      console.log(`[registry] 插件后端半已启用: ${name}（DLL 自动按哈希同步）`)
      this.sync?.poke()
      return entry
    } catch (err) {
      entry.status = PLUGIN_STATUS.INSTALLED
      entry.enabled = false
      await this.persist()
      throw err
    }
  }

  /**
   * 全局禁用：卸载后端，按各服清单撤下 DLL。逐服偏好在下一次启用时恢复。
   */
  async disable(name) {
    return this.runExclusive(name, () => this._disable(name))
  }

  async _disable(name) {
    const entry = this.get(name)
    if (!entry) throw mkErr(`插件未安装: ${name}`, 404)
    if (!entry.enabled) return entry

    entry.status = PLUGIN_STATUS.DISABLING
    await this.persist()

    try {
      await this.loader.disable(name)
    } catch (err) {
      console.error(`[registry] 后端半卸载失败 ${name}:`, err.message)
    }

    entry.enabled = false
    entry.status = PLUGIN_STATUS.DISABLED
    await this.persist()
    console.log(`[registry] 插件已禁用: ${name}（按清单核对撤下）`)
    this.sync?.poke()
    return entry
  }

  // ── 手动下发 / 卸载（逐服） ──

  /** 保存单服启用偏好，实际下发还需全局启用和后端就绪。 */
  async deploy(name, serverId) {
    return this._setDeployment(name, serverId, true)
  }

  /**
   * 手动从指定服务器卸载插件 DLL（push.unload → TShock 端热卸载 + 删除落盘）
   */
  async undeploy(name, serverId) {
    return this._setDeployment(name, serverId, false)
  }

  _setDeployment(name, serverId, enabled) {
    return this.runExclusive(name, () => {
      if (!this._editable(name)) throw mkErr(`插件未安装: ${name}`, 404)
      if (!this.servers.getRaw(serverId)) throw mkErr(`服务器不存在: ${serverId}`, 404)
      return enabled ? this.sync.request(name, serverId) : this.sync.exclude(name, serverId)
    })
  }

  /**
   * 指定服务器上的插件部署状态（「插件下发」分页用）：
   * [{ name, version, hasDll, state }]  state: deployed | undeployed | no-dll | error | offline
   */
  async listForServer(serverId) {
    const raw = this.servers.getRaw(serverId)
    const online = !!raw && this.push.hasChannel(serverId)
    const out = []
    for (const e of this.entries) {
      const state = (e.servers && e.servers[serverId]) || null
      out.push({
        name: e.name,
        version: e.version,
        source: e.source,
        enabled: e.enabled, // 后端半是否启用
        hasDll: !!(e.dlls && e.dlls.length > 0),
        state,              // loaded | pending | unloaded | no-dll | error:... | null（从未操作）
        sync: e.sync?.[serverId] || null,
        online,
      })
    }
    return out
  }

  // ── 卸载 ──

  async uninstall(name) {
    return this.runExclusive(name, () => this._uninstall(name))
  }

  async _uninstall(name) {
    const entry = this._editable(name)
    if (!entry) throw mkErr(`插件未安装: ${name}`, 404)
    if (!pluginCanUninstall(name, entry)) {
      throw mkErr(`${uninstallRefusal(name, entry)}: ${name}`, 403)
    }
    /**
     * 反向依赖保护：已经被安装的插件依赖时拒绝卸载。
     *
     * 与安装时的"缺依赖先下载"是同一套约束的两面：允许卸掉依赖会让依赖方的
     * cordis inject 永远等不到服务（表现为后端停在 waiting、页面功能缺失），
     * 而错误现场离"刚刚卸载了 world-preview"很远。这里直接拒绝并点名依赖方。
     *
     * 只算"真正还在"的依赖方：`removing` 是带 DLL 的插件卸载后的过渡态（目录已删、
     * 等各服务器确认撤下），此时它已不再加载；目录被手工删掉的登记同理不算。
     * 否则"先卸依赖方、再卸依赖"会被自己刚卸掉的过渡登记挡住（实测踩到）。
     */
    const dependents = []
    for (const e of this.entries) {
      if (e.name === name || e.removing) continue
      if (!Array.isArray(e.requires) || !e.requires.includes(name)) continue
      if (!(await this.dirExists(e.name))) continue
      dependents.push(e)
    }
    if (dependents.length > 0) {
      throw mkErr(
        `插件 ${name} 被以下已安装插件依赖，请先卸载或更新它们：`
        + dependents.map(e => `${e.name}@${e.version}`).join('、'),
        409,
      )
    }
    const dir = path.resolve(this.pluginsDir, name)
    // 保护 1：只允许操作运行时插件目录内部
    const rel = path.relative(this.pluginsDir, dir)
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw mkErr(`拒绝卸载：目录越出运行时插件目录 ${this.pluginsDir}`, 403)
    }
    // 保护 2：目录本身是 git 工作副本时不删（避免毁掉开发源码）
    if (await pathExists(path.join(dir, '.git'))) {
      throw mkErr(`拒绝卸载：${name} 内含 .git（开发源码工作副本），请手工处理`, 403)
    }
    if (entry.enabled) await this.disable(name)
    // 保护 3：数据目录在 pluginsDir 之外，此处只删插件目录，状态数据一律保留
    await fs.rm(dir, { recursive: true, force: true })
    if (this.sync && (entry.dlls?.length || Object.keys(entry.sync || {}).length || Object.keys(entry.servers || {}).length)) {
      await this.sync.run(async () => {
        entry.removing = true
        for (const server of this.servers.servers || []) {
          if (server.enabled === false && !this.sync.mayHavePlugin(entry, server.id)) {
            delete entry.sync?.[server.id]
            delete entry.servers?.[server.id]
            continue
          }
          const state = this.sync.state(entry, server.id)
          Object.assign(state, { excluded: true, manual: true, nextRetry: 0 })
        }
        await this.persist()
      })
      this.sync.poke()
    } else this.entries = this.entries.filter((e) => e.name !== name)
    await this.persist()
    console.log(`[registry] 插件已卸载: ${name}（状态数据保留在 ${this.dataDir}）`)
    return { name, removedDir: dir, dataDir: this.dataDir }
  }

  // ── 内部 ──

  async validatePackage(pkg, dir) {
    if (compareVersions(pkg.version, pkg.version) !== 0) throw mkErr('插件 version 必须是合法语义版本', 422)
    if (pkg.tsweb?.styles !== undefined && !Array.isArray(pkg.tsweb.styles)) throw mkErr('插件 styles 必须为数组', 422)
    // 依赖声明先校验：坏包在落位前拒绝，避免登记里出现无法安装的依赖名
    normalizeRequires(String(pkg.name || ''), pkg.tsweb?.requires)
    const reason = pluginCompatibility(pkg)
    if (reason) throw mkErr(`插件 ${pkg.name}@${pkg.version} 不兼容：${reason}`, 422)
    if (!Array.isArray(pkg.tsweb?.dll || []) || (pkg.tsweb?.dll || []).some(value => typeof value !== 'string' || value.split(/[\\/]/).includes('..') || path.isAbsolute(value))) throw mkErr('非法插件 DLL 声明', 422)
    for (const file of ['index.js', ...(pkg.tsweb?.client ? [pkg.tsweb.client] : []), ...(pkg.tsweb?.styles || [])]) {
      if (typeof file !== 'string' || path.isAbsolute(file) || file.split(/[\\/]/).includes('..')) throw mkErr('非法插件资源路径', 422)
      if (!(await fs.stat(path.join(dir, file)).catch(() => null))?.isFile()) throw mkErr(`插件资源缺失: ${file}`, 422)
    }
  }

  /** 读取插件 package.json */
  async _readPkg(dir) {
    try {
      return JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'))
    } catch {
      return null
    }
  }

  async _hasPkgJson(dir) {
    try {
      await fs.access(path.join(dir, 'package.json'))
      return true
    } catch {
      return false
    }
  }

  /**
   * 按 glob 收集文件，返回相对 dir 的路径。
   *
   * Node 22 起才有 fs.glob，而发行说明只要求 Node >= 20：直接调用会在 Node 20 上以
   * "fsGlob is not a function" 让**所有含 C# 半的插件下发失败**（错误还被 _deployTo 吞成日志）。
   * 因此这里带降级路径，只支持本项目实际使用的单层模式（如 ./plugin/*.dll），
   * 遇到递归等复杂模式则明确报错，不静默漏文件。
   */
  async _globFiles(dir, pattern) {
    if (typeof fs.glob === 'function') {
      const out = []
      // fs.glob 不带 withFileTypes 时返回相对 cwd 的路径字符串
      for await (const rel of fs.glob(pattern, { cwd: dir, nodir: true })) out.push(rel)
      return out
    }
    const norm = String(pattern).replace(/\\/g, '/').replace(/^\.\//, '')
    const bad = () => new Error(
      `当前 Node ${process.version} 无 fs.glob，且无法降级处理模式 ${pattern}（请升级到 Node 22+）`)
    if (norm.includes('**')) throw bad()
    const idx = norm.lastIndexOf('/')
    const baseDir = idx === -1 ? '' : norm.slice(0, idx)
    const filePart = idx === -1 ? norm : norm.slice(idx + 1)
    /**
     * 目录段一律不允许含通配：原实现只校验了文件名段，于是"目录段也带星号"的模式
     * 会通过校验、却让下面的 readdir 打不开含 '*' 的目录，被 catch 吞成空数组——
     * 与"遇到复杂模式就明确报错、不静默漏文件"的承诺相反。
     */
    if (/[*?\[]/.test(baseDir)) throw bad()
    const star = filePart.indexOf('*')
    if (star === -1) {
      /**
       * 无通配：按字面路径判定存在性（而不是当成"无法降级的模式"报错——否则
       * tsweb.dll 里直接写 "plugin/Foo.dll" 这类声明在 Node 20 上会让下发失败）。
       * 但含元字符却没通配的（如 Base?.dll）无法按字面量判定，明确报错而非静默空。
       */
      if (/[?[]/.test(filePart)) throw bad()
      const rel = baseDir ? `${baseDir}/${filePart}` : filePart
      try {
        const st = await fs.stat(path.join(dir, rel))
        return st.isFile() ? [rel] : []
      } catch {
        return []
      }
    }
    if (filePart.indexOf('*', star + 1) !== -1 || /[?[]/.test(filePart)) throw bad()
    const prefix = filePart.slice(0, star)
    const suffix = filePart.slice(star + 1)
    let dirents
    try {
      dirents = await fs.readdir(path.join(dir, baseDir), { withFileTypes: true })
    } catch {
      return []
    }
    // Windows 下 fs.glob 大小写不敏感（实测 './PLUGIN/*.DLL' 能命中），降级路径跟随，
    // 否则同一份声明在 Node 20/22 上行为不一致。
    const ci = process.platform === 'win32'
    const pre = ci ? prefix.toLowerCase() : prefix
    const suf = ci ? suffix.toLowerCase() : suffix
    return dirents
      .filter((e) => {
        if (!e.isFile()) return false
        const n = ci ? e.name.toLowerCase() : e.name
        return n.startsWith(pre) && n.endsWith(suf)
      })
      .map((e) => (baseDir ? `${baseDir}/${e.name}` : e.name))
      .sort()
  }

  /**
   * 按 tsweb.dll glob 收集包内 C# DLL：
   * 返回 [{ fileName, base64, sha256, size }]
   */
  async _collectDlls(entry) {
    const dir = path.join(this.pluginsDir, entry.name)
    const globs = entry.dlls?.map((d) => d.glob).filter(Boolean) || []
    if (globs.length === 0) return []
    const out = []
    for (const g of globs) {
      const matches = await this._globFiles(dir, g)
      for (const rel of matches) {
        const abs = path.join(dir, rel)
        const bytes = await fs.readFile(abs)
        out.push({
          fileName: rel.replace(/\\/g, '/'),
          size: bytes.length,
          sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
          base64: bytes.toString('base64'),
        })
        // 回填注册表（fileName/sha256 供状态展示）
        const d = entry.dlls.find((x) => x.glob === g)
        if (d) { d.fileName = rel.replace(/\\/g, '/'); d.sha256 = out[out.length - 1].sha256 }
      }
    }
    return out
  }
}

// ═══════════════════════════════════════════════════════════
// 插件挂载
// ═══════════════════════════════════════════════════════════

export async function apply(ctx, options = {}) {
  const entry = { name, layers: [], terminalCommands: [] }
  return ctx.loader.runPlugin(ctx, entry, () => applyInner(ctx, options))
}

async function applyInner(ctx, options) {
  const registry = new PluginRegistryService(ctx, options)
  registry.loader = ctx.loader
  registry.push = ctx.push
  registry.servers = ctx.servers
  ctx.plugins = registry

  /**
   * servers 清单**读完**后再补一次对账。
   *
   * registry.load() 可能跑在 servers.load() 之前（servers 是先 ctx.servers = 服务、
   * 后 await load()，而本模块在服务一提供时就被启动），那时清单还是 null，只能保守跳过；
   * 没有这第二次机会，本进程内陈旧的下发记录就再也不会被清理（只剩一条 warn）。
   * 注册必须放在下面 await registry.load() **之前**：apply 一进入就同步注册，才不会错过 emit。
   */
  ctx.on('servers/loaded', () => {
    registry._reconcileServerStates().catch((err) => {
      console.warn(`[registry] 服务器清单就绪后补对账失败: ${err.message}`)
    })
  })

  await registry.load()
  ctx.on('loader/status', ({ name, state, error }) => {
    const entry = registry.get(name)
    if (!entry || !entry.enabled || entry.status === PLUGIN_STATUS.DISABLING) return
    entry.status = state === 'ready' ? PLUGIN_STATUS.ENABLED : state
    entry.error = error || null
    registry.persist().catch(error => console.error(`[registry] 保存运行状态失败: ${error.message}`))
    registry.sync.poke()
  })

  const sync = registry.sync
  ctx.on('push/ack', ack => sync.ack(ack))
  ctx.on('push/report', report => sync.report(report))
  ctx.on('push/connected', () => sync.poke())
  ctx.on('push/disconnected', () => sync.poke())
  ctx.on('servers/loaded', () => sync.poke())
  ctx.effect(() => async () => { await sync.stop(); await registry._persistTail })
  sync.start()

  const app = ctx.auth.access.policyApp(ctx.webServer.app, accessContract, ctx)
  const admin = [ctx.auth.verifyAuth(), ctx.auth.requireAdmin()]

  // 已登记插件列表
  app.get('/api/plugins', ctx.auth.verifyAuth(), ctx.auth.requireServerManager({ scope: false }), async (req, res) => {
    const plugins = await registry.list()
    res.json({ plugins: ctx.auth.access.context(req.user, req.headers?.['x-server-id']).features['web:plugins'] ? plugins : plugins.map(({ name, version, enabled, client, clientApi, styles }) => ({ name, version, enabled, client, clientApi, styles })) })
  })

  // 本地可安装插件
  app.get('/api/plugins/available', ...admin, async (_req, res) => {
    res.json({ plugins: await registry.available() })
  })

  // 安装：本地目录登记（body: { name }）或上传 .tgz（body: { tgzBase64 }）
  app.post('/api/plugins/install', ...admin, async (req, res) => {
    try {
      let entry
      const body = req.body || {}
      if (body.tgzBase64) {
        entry = await registry.installFromTgz(Buffer.from(String(body.tgzBase64), 'base64'), {
          enable: body.enable !== false,
        })
      } else if (body.name) {
        entry = await registry.installFromDir(String(body.name), { enable: body.enable !== false })
      } else {
        return res.status(400).json({ error: '缺少 name（本地目录）或 tgzBase64（上传包）' })
      }
      res.json({ success: true, plugin: entry })
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message })
    }
  })

  // 启用
  app.post('/api/plugins/:name/enable', ...admin, async (req, res) => {
    try {
      const entry = await registry.enable(req.params.name)
      const pending = entry.status !== PLUGIN_STATUS.ENABLED
      res.status(pending ? 202 : 200).json({ success: true, pending, ready: !pending, plugin: entry })
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message })
    }
  })

  // 禁用
  app.post('/api/plugins/:name/disable', ...admin, async (req, res) => {
    try {
      const entry = await registry.disable(req.params.name)
      res.json({ success: true, plugin: entry })
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message })
    }
  })

  // 手动下发到指定服务器
  app.post('/api/plugins/:name/deploy', ...admin, async (req, res) => {
    try {
      const { serverId } = req.body || {}
      if (!serverId) return res.status(400).json({ error: '缺少 serverId' })
      await registry.deploy(req.params.name, String(serverId))
      res.json({ success: true })
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message })
    }
  })

  // 手动从指定服务器卸载
  app.post('/api/plugins/:name/undeploy', ...admin, async (req, res) => {
    try {
      const { serverId } = req.body || {}
      if (!serverId) return res.status(400).json({ error: '缺少 serverId' })
      await registry.undeploy(req.params.name, String(serverId))
      res.json({ success: true })
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message })
    }
  })

  // 指定服务器上的插件部署状态（「插件下发」分页用）
  app.get('/api/plugins/servers/:serverId', ...admin, async (req, res) => {
    try {
      const list = await registry.listForServer(req.params.serverId)
      const raw = ctx.servers.getRaw(req.params.serverId)
      res.json({ server: raw ? { id: raw.id, name: raw.name } : null, plugins: list })
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message })
    }
  })

  // 卸载
  app.delete('/api/plugins/:name', ...admin, async (req, res) => {
    try {
      const result = await registry.uninstall(req.params.name)
      res.json({ success: true, ...result })
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message })
    }
  })

  // ══ 终端命令 ══
  const terminal = ctx.terminal

  terminal.register('plugins', '列出插件（含启用状态、C# DLL 与前端半）', async () => {
    const list = await registry.list()
    if (list.length === 0) { console.log('（无插件）'); return }
    for (const p of list) {
      const state = p.missing ? '缺失目录' : p.enabled ? '已启用' : '已禁用'
      const dll = p.dlls?.length ? ` dll=${p.dlls.length}` : ''
      // client 就是 /api/plugins 返回给前端的字段（前端据此动态 import 插件页面）
      const client = p.client ? ` client=${p.client}` : ''
      console.log(`  ${p.name}  v${p.version}  ${p.source}  ${state}${dll}${client}`)
    }
  })

  terminal.register('plugin-enable', '启用插件（用法: plugin-enable <name>）', async (args) => {
    const name = args?.[0]
    if (!name) { console.log('用法: plugin-enable <name>'); return }
    try {
      await registry.enable(name)
      console.log(`插件已启用: ${name}`)
    } catch (err) {
      console.log(`启用失败: ${err.message}`)
    }
  })

  terminal.register('plugin-disable', '禁用插件（用法: plugin-disable <name>）', async (args) => {
    const name = args?.[0]
    if (!name) { console.log('用法: plugin-disable <name>'); return }
    try {
      await registry.disable(name)
      console.log(`插件已禁用: ${name}`)
    } catch (err) {
      console.log(`禁用失败: ${err.message}`)
    }
  })

  /**
   * 从本地插件包安装（离线通道，供"打包 -> 装进发行目录 -> 测试"闭环使用）。
   * 用法: plugin-install <name>            在本地包投放目录内找 <name>-<版本>.tgz（取版本最高者）
   *       plugin-install <路径.tgz>       直接指定包文件
   */
  terminal.register('plugin-install', '从本地 tgz 安装并启用（用法: plugin-install <name|tgz路径>）', async (args) => {
    const arg = args?.[0]
    if (!arg) { console.log('用法: plugin-install <name|tgz路径>'); return }
    try {
      let file = path.resolve(arg)
      if (!arg.toLowerCase().endsWith('.tgz')) {
        // 按插件名在投放目录里挑版本最高的包
        const dir = ctx.paths?.incomingDir ?? path.join(registry.pluginsDir, '..', 'incoming')
        const candidates = (await fs.readdir(dir).catch(() => []))
          .filter((f) => f.startsWith(arg + '-') && f.toLowerCase().endsWith('.tgz'))
          .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
        if (candidates.length === 0) {
          console.log(`未在 ${dir} 找到 ${arg}-*.tgz，请先执行: node scripts/pack-plugin.mjs ${arg}`)
          return
        }
        file = path.join(dir, candidates[candidates.length - 1])
      }
      const buf = await fs.readFile(file)
      const entry = await registry.installFromTgz(buf, { enable: true })
      console.log(`已安装并启用: ${entry.name}@${entry.version}  来源=${entry.source}  包=${path.basename(file)}`)
    } catch (err) {
      console.error(`安装失败: ${err.message}`)
      if (process.env.TSWEB_DEBUG) console.error(err.stack)
    }
  })

  /**
   * 卸载插件（非自带）：停用 + 删除运行时目录 + 移除登记。
   * 状态数据在 <dataDir>/ 内，不受影响。
   */
  terminal.register('plugin-uninstall', '卸载插件并删除运行时目录（用法: plugin-uninstall <name>）', async (args) => {
    const name = args?.[0]
    if (!name) { console.log('用法: plugin-uninstall <name>'); return }
    try {
      const r = await registry.uninstall(name)
      console.log(`已卸载: ${r.name}  已删目录=${path.relative(registry.pluginsDir, r.removedDir)}  数据保留在 ${r.dataDir}`)
    } catch (err) {
      console.error(`卸载失败: ${err.message}`)
    }
  })

  console.log(`[registry] 插件注册表已挂载（${registry.entries.length} 条登记）`)
}

/** 构造带 status 的 Error */
function mkErr(msg, status = 400) {
  const e = new Error(msg)
  e.status = status
  return e
}

/** 路径是否存在 */
async function pathExists(p) {
  try {
    await fs.access(p)
    return true
  } catch {
    return false
  }
}

/** 递归复制目录（保留符号链接为普通复制，规避穿越风险） */
async function copyDir(src, dest) {
  const entries = await fs.readdir(src, { withFileTypes: true })
  for (const e of entries) {
    const s = path.join(src, e.name)
    const d = path.join(dest, e.name)
    if (e.isDirectory()) {
      await fs.mkdir(d, { recursive: true })
      await copyDir(s, d)
    } else if (e.isFile() || e.isSymbolicLink()) {
      await fs.copyFile(s, d)
    }
  }
}
