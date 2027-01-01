/**
 * 插件加载器服务（ctx.loader）—— 扫描 plugins/ 目录，动态 import 并挂载/卸载
 *
 * 与旧版（参考源码/tsweb、cordis-loader-demo）的区别：
 *   - 以 cordis Service 正式注册 ctx.loader（其他插件可 inject: ['loader'] 依赖）
 *   - 保存每个插件的 cordis fiber handle，支持运行时 enable/disable/unload
 *   - 路由摘除：插件经 ctx.webServer.registerRoute 挂的路由按 layer 快照记录，
 *     每次 Cordis 上下文销毁时摘除路由和命令（包括依赖停用、重建与初始化失败）
 *   - scan() 盘点本地目录源（含 scoped 包），供注册表服务使用
 *
 * 插件包约定：
 *   plugins/<name>/
 *   ├── package.json   # { name, version, type: "module", tsweb: { autoload, dll: [...] } }
 *   └── index.js       # export { name, inject, apply } —— cordis 插件对象
 */
import { Service } from '@deepseek-ai/cordis'
import { readdir, readFile, access, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import * as module from 'node:module'
import { resolve as resolvePluginModule } from './plugin-import-hooks.js'
import { AsyncLocalStorage } from 'node:async_hooks'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import express from 'express'
import { recoverPluginTransactions } from './plugin-transactions.js'

// Register once per host process, before any business-plugin import.
if (typeof module.registerHooks === 'function') module.registerHooks({ resolve: resolvePluginModule })
else module.register(new URL('./plugin-import-hooks.js', import.meta.url).href, import.meta.url)

export const name = 'tsweb-loader'
export const inject = ['webServer', 'terminal', 'paths']

/** cordis 插件对象（供宿主 `import { loader }` 挂载） */
export const loader = { name, inject, apply }

/** 会往 Express 路由栈上新增 layer 的方法 */
const ROUTE_METHODS = new Set(['route', 'use', 'get', 'post', 'put', 'patch', 'delete', 'all', 'options', 'head'])

export class LoaderService extends Service {
  constructor(ctx, options = {}) {
    super(ctx, 'loader')
    this.ctx = ctx
    /**
     * 真实上下文副本，动态挂载必须用它。
     * cordis 的 Service.ctx 是"追踪代理"：通过 ctx.loader 这类被追踪的服务引用调用方法时，
     * this.ctx 会被替换成带 symbols.shadow 的派生上下文，于是新挂载的插件会从调用方的 fiber
     * 解析 inject（例如在终端命令里安装插件 → 从 terminal 的 fiber 解析），
     * 取不到 auth 等服务而抛 `cannot get property "auth" without inject`。
     * baseCtx 不是追踪目标属性，因此恒为构造时那个干净的上下文。
     */
    this.baseCtx = ctx
    this.pluginsDir = path.resolve(options.pluginsDir ?? './plugins')
    /** name -> { name, handle, meta, layers, clientUrl, enabled } */
    this.loaded = new Map()
    this.operations = new Map()
    /** 宿主自己用的原始 Express app（注册静态层等内部操作，不参与插件归属） */
    this.app = ctx.webServer.app
    /** 当前正在挂载的插件 entry（同步场景下的兜底归属依据） */
    this.currentEntry = null
    /**
     * 路由归属的权威依据：apply 期间执行的插件 entry。
     * 用 AsyncLocalStorage 而不是"apply 前后取栈差集"，因为多个插件的 apply 在时间上会重叠
     * （声明 inject 的插件会被 cordis 延迟执行），差集会把别人的路由记到自己名下，
     * 于是禁用 A 会连带摘掉 B 的路由。
     */
    this._applyScope = new AsyncLocalStorage()

    /**
     * 暴露给插件的 app 是"记账代理"：插件调用 app.get/post/use... 时，
     * 把新增的 layer 记到"当前 apply 中的插件"名下（按 AsyncLocalStorage 判定）。
     * 插件源码无需任何改动。
     */
    const rawApp = this.app
    const self = this
    const recordingApp = new Proxy(rawApp, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver)
        if (typeof value !== 'function' || !ROUTE_METHODS.has(prop)) return value
        return (...args) => {
          const entry = self._applyScope.getStore() || self.currentEntry
          if (entry?.active === false) throw new Error(`插件 ${entry.name} 的注册上下文已失效`)
          if (entry && typeof args[0] === 'string' && /^\/api(?:\/|$)/.test(args[0])
            && !args.slice(1).flat(Infinity).some(handler => (handler?.[Symbol.for('tsweb.access.action')] || handler?.[Symbol.for('tsweb.access.machine')]))) {
            throw new Error(`插件 ${entry.name}${entry.version ? '@' + entry.version : ''} 的 API 必须通过 auth.access.policyApp 声明权限: ${args[0]}；该插件包不兼容当前宿主权限契约，请安装适配版本`)
          }
          const before = self._stack().length
          const out = value.apply(target, args)
          if (entry) {
            for (const layer of self._stack().slice(before)) {
              if (!entry.layers.includes(layer)) entry.layers.push(layer)
            }
          }
          // 返回代理自身以支持链式调用 app.get(...).post(...)
          return out === target ? receiver : out
        }
      },
    })
    ctx.webServer.app = recordingApp

    // 路由挂载辅助：插件用它挂路由，卸载时按 layer 摘除
    // 挂到 webServer 服务上（旧版宿主直接在 loader.apply 里赋值，这里统一提供）
    ctx.webServer.registerRoute = (method, routePath, handler) => {
      const entry = this._applyScope.getStore() || this.currentEntry
      if (entry?.active === false) throw new Error(`插件 ${entry.name} 的注册上下文已失效`)
      if (entry && /^\/api(?:\/|$)/.test(String(routePath))) throw new Error('管理 API 必须通过 auth.access.policyApp 注册')
      const stackBefore = this._stack().length
      this.app[method](routePath, handler)
      const layers = this._stack().slice(stackBefore)
      if (entry) entry.layers.push(...layers)
      return layers
    }

    /**
     * 终端命令同样需要按插件归属：cordis 的 dispose 不会清理 Terminal 里的命令表，
     * 插件禁用后命令仍在，重新启用就会撞上"终端命令重复注册"。
     */
    this.terminal = ctx.terminal
    if (this.terminal && typeof this.terminal.register === 'function') {
      const origRegister = this.terminal.register.bind(this.terminal)
      this.terminal.register = (cmdName, description, handler) => {
        const entry = this._applyScope.getStore() || this.currentEntry
        if (entry?.active === false) throw new Error(`插件 ${entry.name} 的注册上下文已失效`)
        const out = origRegister(cmdName, description, handler)
        if (entry) {
          if (!entry.terminalCommands) entry.terminalCommands = []
          entry.terminalCommands.push(cmdName)
        }
        return out
      }
    }
  }

  // ── 查询 ──

  /** Express 路由栈（快照法基准；Express 5 为 app.router.stack） */
  _stack() {
    return this.app.router?.stack || []
  }

  /** 每次 apply 单独记账，清理跟随 Cordis fiber，而不只跟随手动 disable。 */
  async runPlugin(ctx, entry, apply) {
    const status = (state, error = null) => {
      entry.state = state
      entry.error = error?.message || null
      Promise.resolve(this.baseCtx.emit('loader/status', { name: entry.name, state, error: entry.error })).catch(() => {})
    }
    status('initializing')
    const scope = { name: entry.name, version: entry.version, layers: [], terminalCommands: [], active: true }
    entry.layers = scope.layers
    entry.terminalCommands = scope.terminalCommands
    const dispose = ctx.effect(() => () => {
      scope.active = false
      status('waiting')
      this._removeEntryRoutes(scope)
      this._removeTerminalCommands(scope)
    }, `tsweb registrations: ${entry.name}`)
    try {
      const result = await this._applyScope.run(scope, apply)
      status('ready')
      return result
    } catch (err) {
      dispose()
      status('failed', err)
      throw err
    }
  }

  /** 插件清单（前端动态渲染用） */
  list() {
    return [...this.loaded.values()].map((p) => ({
      name: p.name,
      client: p.clientUrl,
      clientApi: p.clientApi,
      styles: p.styles,
      enabled: p.enabled !== false && p.state === 'ready',
      state: p.state,
      error: p.error,
    }))
  }

  isLoaded(name) {
    return this.loaded.has(name)
  }

  /**
   * 扫描 plugins/ 下所有目录，返回 [{ name, dir, pkg }]（不加载）
   * 供注册表服务做本地源盘点。
   */
  async scan() {
    const entries = await readdir(this.pluginsDir, { withFileTypes: true }).catch(() => [])
    const found = []
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (entry.name.startsWith('.') || /\.(tmp|bak-.*)$/.test(entry.name)) continue
      // 支持 scoped 包 @scope/name
      if (entry.name.startsWith('@')) {
        const sub = await readdir(path.join(this.pluginsDir, entry.name), { withFileTypes: true }).catch(() => [])
        for (const s of sub) {
          if (!s.isDirectory() || s.name.startsWith('.') || /\.(tmp|bak-.*)$/.test(s.name)) continue
          const full = path.join(this.pluginsDir, entry.name, s.name)
          const pkg = await readPkg(full)
          if (pkg) found.push({ name: `${entry.name}/${s.name}`, dir: full, pkg })
        }
        continue
      }
      const full = path.join(this.pluginsDir, entry.name)
      const pkg = await readPkg(full)
      if (pkg) found.push({ name: entry.name, dir: full, pkg })
    }
    return found
  }

  // ── 启用 / 禁用 ──

  /** 加载单个插件目录（已加载则直接返回 entry） */
  async enable(name) {
    return this.runExclusive(name, () => this._enable(name))
  }

  runExclusive(name, operation) {
    const previous = this.operations.get(name) || Promise.resolve()
    const pending = previous.catch(() => {}).then(operation)
    this.operations.set(name, pending)
    return pending.finally(() => { if (this.operations.get(name) === pending) this.operations.delete(name) })
  }

  async _enable(name) {
    if (this.loaded.has(name)) return this.loaded.get(name)
    const dir = path.join(this.pluginsDir, name)
    const pkg = await readPkg(dir)
    if (!pkg) throw new Error(`插件 ${name} 缺少 package.json`)

    const entryUrl = pathToFileURL(path.join(dir, 'index.js'))
    entryUrl.searchParams.set('tsweb-load', randomUUID())
    const mod = await import(entryUrl.href)
    if (typeof mod.apply !== 'function') throw new Error(`插件 ${name} 缺少 apply(ctx) 导出`)

    const clientRel = pkg.tsweb?.client ?? './client/client.js'
    /**
     * clientUrl 必须**指向真实存在的文件**才回填给前端。
     * 否则前端 loadPluginClients() 会对每个没有前端半的插件都 import 一次不存在的 URL，
     * 每次登录都刷一堆 404 报错（实测：6 个插件全中）。
     * 约定：声明 tsweb.client 或确实存在 client/client.js 才算"含前端半"。
     */
    const clientFile = path.join(dir, clientRel)
    let clientUrl = null
    if (await existsFile(clientFile)) {
      /**
       * 客户端缓存参数必须随文件变化。
       *
       * 浏览器按 URL 缓存动态 import 的模块：clientUrl 若固定，插件更新后
       * 页面即使刷新也可能继续跑**旧 bundle**（表现同样是"版本号变了、界面没变"）。
       * 所以 URL 必须随内容变化，这里带 **版本号 + 该文件 mtime**：
       * 只带版本号的话，"改了文件但没改版本号"（开发期手工同步很常见）仍会命中旧缓存。
       */
      let stamp = String(pkg.version || '0')
      try {
        stamp += '.' + Math.floor((await stat(clientFile)).mtimeMs)
      } catch { /* stat 失败就只用版本号 */ }
      clientUrl = `/plugins/${name}/${clientRel.replace(/^\.\//, '')}?v=${encodeURIComponent(stamp)}`
    }
    const styles = []
    for (const rel of pkg.tsweb?.styles || []) {
      if (typeof rel !== 'string' || !rel.endsWith('.css') || path.isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) throw new Error('非法插件样式路径')
      const cssFile = path.join(dir, rel)
      if (!(await existsFile(cssFile))) throw new Error(`插件样式不存在: ${rel}`)
      styles.push(`/plugins/${name}/${rel.replace(/^\.\//, '')}?v=${encodeURIComponent(String((await stat(cssFile)).mtimeMs))}`)
    }
    const entry = {
      name,
      version: pkg.version,
      handle: null,
      meta: mod,
      layers: [],
      staticLayers: [],
      clientUrl,
      clientApi: pkg.tsweb?.clientApi || 1,
      styles,
      enabled: true,
      state: 'waiting',
      error: null,
    }
    // 静态服务：/plugins/<name>/ → 插件目录（client bundle 及配套静态资源）
    // 用路由栈快照记录 layer：app.use() 的返回值不保证是 layer 对象，按索引差集才可靠
    const stackBeforeStatic = this._stack().length
    this.app.use(
      `/plugins/${name}`,
      express.static(dir, { index: false, dotfiles: 'ignore' })
    )
    entry.staticLayers.push(...this._stack().slice(stackBeforeStatic))
    /**
     * 包裹 apply：在其 AsyncLocalStorage 作用域内执行，插件通过 ctx.webServer.app / registerRoute
     * 注册的路由会被记账代理精确归属到本插件——不受其他插件并发 apply 影响。
     */
    const wrapped = {
      name: mod.name,
      inject: mod.inject,
      apply: (c) => this.runPlugin(c, entry, () => mod.apply(c)),
    }
    if (mod.Config) wrapped.Config = mod.Config
    try {
      entry.handle = this.baseCtx.plugin(wrapped)
      entry.handle = await entry.handle
    } catch (err) {
      await entry.handle?.dispose()
      this._removeEntryRoutes(entry)
      this._removeTerminalCommands(entry)
      this._removeStaticLayers(entry)
      throw err
    }

    this.loaded.set(name, entry)
    console.log(`[loader] 已加载插件: ${name}  routes: ${entry.layers.length}  static: ${entry.staticLayers.length}`)
    return entry
  }

  /** 卸载单个插件（cordis 清理订阅 + 摘除路由 layer + 静态层 + 终端命令） */
  async disable(name) {
    return this.runExclusive(name, () => this._disable(name))
  }

  async _disable(name) {
    const entry = this.loaded.get(name)
    if (!entry) return false
    this._removeEntryRoutes(entry)
    this._removeStaticLayers(entry)
    this._removeTerminalCommands(entry)
    try {
      await entry.handle.dispose()
    } catch (err) {
      console.error(`[loader] 插件 ${name} dispose 异常:`, err.message)
    }
    this.loaded.delete(name)
    console.log(`[loader] 已卸载插件: ${name}`)
    return true
  }

  /** 注销插件注册过的终端命令（否则重新启用会撞"终端命令重复注册"） */
  _removeTerminalCommands(entry) {
    const cmds = entry.terminalCommands
    if (!cmds?.length || typeof this.terminal?.unregister !== 'function') return
    for (const cmdName of cmds) this.terminal.unregister(cmdName)
    cmds.length = 0
  }

  /** 摘除插件静态服务 layer（/plugins/<name>） */
  _removeStaticLayers(entry) {
    const stack = this.app.router?.stack
    if (!stack || !entry.staticLayers?.length) return
    for (const layer of entry.staticLayers) {
      const i = stack.indexOf(layer)
      if (i !== -1) stack.splice(i, 1)
    }
    entry.staticLayers = []
  }

  /** 按 entry 摘除其挂载的全部路由 layer（快照法） */
  _removeEntryRoutes(entry) {
    const stack = this.app.router?.stack
    if (!stack || !entry.layers?.length) return
    for (const layer of entry.layers) {
      const i = stack.indexOf(layer)
      if (i !== -1) stack.splice(i, 1)
    }
    entry.layers.length = 0
  }

  /** 启动时扫描加载全部 autoload 插件 */
  async loadAll() {
    let intents = new Map()
    const file = this.baseCtx.paths?.dataDir && path.join(this.baseCtx.paths.dataDir, 'plugins.json')
    if (file) {
      await recoverPluginTransactions(this.pluginsDir, file)
      try {
        const parsed = JSON.parse(await readFile(file, 'utf8'))
        if (!Array.isArray(parsed?.plugins)) throw new Error('plugins.json 缺少 plugins 数组')
        intents = new Map(parsed.plugins.map(entry => [entry.name, entry]))
      } catch (error) {
        if (error.code !== 'ENOENT') throw new Error(`插件注册表损坏，启动已停止，请恢复 ${file}: ${error.message}`)
      }
    }
    const found = await this.scan()
    let ok = 0
    for (const f of found) {
      try {
        const intent = intents.get(f.name)
        if (intent?.enabled === false || intent?.removing || (!intent && f.pkg.tsweb?.autoload === false)) {
          console.log(`[loader] 跳过自动加载（可手动启用）: ${f.name}`)
          continue
        }
        await this.enable(f.name)
        ok++
      } catch (err) {
        console.error(`[loader] 加载失败 ${f.name}:`, err.message)
      }
    }
    console.log(`[loader] 扫描完成: ${ok}/${found.length} 个插件已加载`)
  }
}

/** 读插件 package.json（缺失/损坏返回 null） */
async function readPkg(dir) {
  try {
    const raw = await readFile(path.join(dir, 'package.json'), 'utf8')
    return JSON.parse(raw)
  } catch {
    return null
  }
}

/** 文件是否存在且为普通文件 */
async function existsFile(p) {
  try {
    await access(p)
    return true
  } catch {
    return false
  }
}

export async function apply(ctx, options = {}) {
  const service = new LoaderService(ctx, options)
  ctx.loader = service
  await service.loadAll()
}
