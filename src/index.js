/**
 * TSWeb cordis 插件宿主
 *
 * 职责：
 *   1. 创建 cordis Context
 *   2. 提供 webServer 服务（Express，供插件挂 HTTP 路由，含路由摘除能力）
 *   3. 提供 terminal 服务（stdin 命令循环，供插件注册终端命令）
 *   4. 挂载基础设施插件：
 *      - loader（src/loader.js）  扫描 plugins/ 加载 cordis 插件（enable/disable/unload）
 *      - push（src/push.js）      SSE 下发通道（后端 → TShock 端 DLL 分发）
 *      - registry（src/registry.js）插件注册表（本地目录 + 上传 tgz + 状态机）
 *   5. 业务插件（plugins/ 下）由 loader 自动加载：accounts / servers / web / 新安装
 *
 * 启动：npm start（或 node src/index.js）
 * 端口：3000（TSWEB_PORT 可覆盖）
 * 终端：运行时在控制台输入命令（help 查看命令列表）
 */
import { Context, Service } from '@deepseek-ai/cordis'
import path from 'node:path'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { loader } from './loader.js'
import { pushPlugin } from './push.js'
import { registryPlugin } from './registry.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const hostRoot = path.resolve(__dirname, '..')
const port = Number(process.env.TSWEB_PORT || 3000)

/**
 * 三类目录彻底分离（不再让"开发源码目录 == 运行时插件目录 == 状态数据目录"）：
 *   - pluginsDir：运行时插件目录（只放已安装/已发行的插件包，安装与卸载只作用于此）
 *   - dataDir   ：状态与凭据（账户、服务器、插件登记表），永远在 pluginsDir 之外
 *   - sourceDir ：开发源码目录（仅提示用，宿主从不扫描；源码不进运行时目录）
 * 解析顺序：环境变量 > tsweb-dist 发行目录（存在时）> 仓库内默认目录
 */
function resolveDir(envName, distChild, fallbackChild) {
  const fromEnv = process.env[envName]
  if (fromEnv) return path.resolve(fromEnv)
  const distPath = path.join(hostRoot, 'tsweb-dist', distChild)
  if (existsSync(distPath)) return distPath
  return path.join(hostRoot, fallbackChild)
}

const pluginsDir = resolveDir('TSWEB_PLUGINS_DIR', 'plugins', 'plugins')
const dataDir = resolveDir('TSWEB_DATA_DIR', 'data', 'data')
/**
 * 本地包投放目录：默认与运行时插件目录同级（<dist>/incoming）。
 * 不能再写死成 <hostRoot>/tsweb-dist/incoming —— 那样在"发行目录自身就是 hostRoot"的
 * 独立发行形态下会跑到 <dist>/tsweb-dist/incoming，属于跨目录引用。
 */
const incomingDir = process.env.TSWEB_INCOMING_DIR
  ? path.resolve(process.env.TSWEB_INCOMING_DIR)
  : path.join(path.dirname(pluginsDir), 'incoming')

// ── paths 服务：所有插件据此取自己的数据目录（不再用 __dirname/data）──
class HostPaths extends Service {
  constructor(ctx, options = {}) {
    super(ctx, 'paths')
    this.hostRoot = options.hostRoot
    this.pluginsDir = options.pluginsDir
    this.dataDir = options.dataDir
    this.incomingDir = options.incomingDir
  }

  /** 插件私有数据目录（如 <dataDir>/accounts），不自动创建 */
  dataOf(name) {
    return path.join(this.dataDir, name)
  }

  /** 目录摘要，供启动日志与排障使用 */
  describe() {
    return {
      hostRoot: this.hostRoot,
      pluginsDir: this.pluginsDir,
      dataDir: this.dataDir,
      incomingDir: this.incomingDir,
    }
  }
}

// ── webServer 服务：Express app 暴露为 cordis 服务 ──
class WebServer extends Service {
  constructor(ctx, options = {}) {
    super(ctx, 'webServer')
    const app = express()
    app.use(express.json({ limit: '100mb' })) // 上传 tgz base64 需要较大 body
    this.app = app
    this.port = options.port ?? 3000
    this.server = null
  }

  listen() {
    return new Promise((resolve) => {
      this.server = this.app.listen(this.port, () => resolve(this.server))
    })
  }

  close() {
    return new Promise((resolve) => {
      if (this.server) this.server.close(() => resolve())
      else resolve()
    })
  }
}

// ── terminal 服务：stdin 命令循环（插件注册终端命令用） ──
// 实现说明：完全不用 readline，直接逐字符处理 stdin。
//   - TTY 下进入 raw 模式：逐字符读取，回显/退格/隐藏输入全部手工控制，
//     杜绝 readline 与隐藏输入（密码）之间的监听冲突（旧实现因此损坏终端状态）。
//   - 非 TTY（管道/重定向）下同样工作：按行切分输入，无回显。
class Terminal extends Service {
  constructor(ctx, options = {}) {
    super(ctx, 'terminal')
    this.commands = new Map() // name -> { description, handler }
    this.prompt = options.prompt ?? 'tsweb> '
    this.stdin = null
    this.isTTY = false
    this.lineBuf = ''     // 当前行输入缓冲
    this.session = null   // 等待中的 ask/askHidden: { hidden, resolve }
    this.running = 0      // 正在执行的命令数（决定何时显示提示符）
    this.queue = Promise.resolve()
  }

  /** 注册终端命令：register('reset-password', '重置 admin 密码', async (args) => {}) */
  register(name, description, handler) {
    if (this.commands.has(name)) {
      throw new Error(`终端命令重复注册: ${name}`)
    }
    this.commands.set(name, { description, handler })
  }

  /**
   * 注销终端命令（插件被禁用/卸载时由 loader 调用）。
   * 只删插件自己注册的命令，内置 help/exit 不受影响。
   */
  unregister(name) {
    return this.commands.delete(name)
  }

  /** 启动 stdin 命令循环（宿主启动后调用） */
  start() {
    const stdin = process.stdin
    this.stdin = stdin
    this.isTTY = Boolean(stdin.isTTY)
    stdin.setEncoding('utf8')
    // TTY 下进入 raw 模式：逐字符读取，不经终端行缓冲，回显由本类手工控制
    if (typeof stdin.setRawMode === 'function') {
      stdin.setRawMode(true)
    }
    stdin.on('data', (chunk) => this.onData(String(chunk)))
    // 输入流结束（管道 EOF）：结束等待中的输入
    stdin.on('end', () => {
      if (this.session) {
        const s = this.session
        this.session = null
        s.resolve(this.lineBuf)
        this.lineBuf = ''
      }
    })
    this.showPrompt()
  }

  /** 空闲时显示提示符（避免打断命令输出） */
  showPrompt() {
    if (this.running === 0 && !this.session && this.isTTY) {
      process.stdout.write(this.prompt)
    }
  }

  /** 逐字符处理输入 */
  onData(chunk) {
    for (const char of chunk) {
      // 回车/换行：结束当前输入
      if (char === '\r' || char === '\n') {
        const line = this.lineBuf
        this.lineBuf = ''
        if (this.isTTY) process.stdout.write('\r\n')
        if (this.session) {
          const s = this.session
          this.session = null
          s.resolve(line)
        } else {
          this.dispatchLine(line)
        }
        continue
      }
      // Ctrl+C：等待输入时取消；空闲时退出
      if (char === '\u0003') {
        this.lineBuf = ''
        if (this.session) {
          const s = this.session
          this.session = null
          if (this.isTTY) process.stdout.write('\r\n')
          s.resolve(null)
        } else if (this.running === 0) {
          if (this.isTTY) process.stdout.write('\r\n')
          console.log('[tsweb] 退出')
          process.exit(0)
        }
        continue
      }
      // 退格：删除一个已输入字符
      if (char === '\u007f' || char === '\b') {
        if (this.lineBuf.length > 0) {
          this.lineBuf = this.lineBuf.slice(0, -1)
          if (this.isTTY) process.stdout.write('\b \b')
        }
        continue
      }
      // 普通字符
      this.lineBuf += char
      if (this.isTTY) {
        if (this.session && this.session.hidden) process.stdout.write('*')
        else process.stdout.write(char)
      }
    }
  }

  /** 分发一行：命令排队串行执行 */
  dispatchLine(line) {
    const input = String(line || '').trim()
    if (!input) {
      this.showPrompt()
      return
    }
    this.running++
    this.queue = this.queue
      .then(() => this.handleCommand(input))
      .catch((err) => {
        console.error('[命令] 执行失败:', err.message)
      })
      .finally(() => {
        this.running--
        this.showPrompt()
      })
  }

  /** 处理一条命令 */
  async handleCommand(input) {
    const [name, ...args] = input.split(/\s+/)
    if (name === 'help') {
      this.printHelp()
    } else if (name === 'exit' || name === 'quit') {
      console.log('[tsweb] 退出')
      process.exit(0)
    } else {
      const cmd = this.commands.get(name)
      if (!cmd) {
        console.log(`未知命令: ${name}（输入 help 查看可用命令）`)
      } else {
        try {
          await cmd.handler(args)
        } catch (err) {
          console.error(`[命令] ${name} 执行失败:`, err.message)
        }
      }
    }
  }

  /** 询问一行输入（明文回显） */
  ask(question) {
    return new Promise((resolve) => {
      if (this.session) return resolve(null)
      process.stdout.write(question)
      this.session = { hidden: false, resolve }
    })
  }

  /** 隐藏回显询问（输入密码用） */
  askHidden(question) {
    return new Promise((resolve) => {
      if (this.session) return resolve(null)
      process.stdout.write(question)
      this.session = { hidden: true, resolve }
    })
  }

  printHelp() {
    console.log('')
    console.log('可用命令:')
    console.log('  help                 显示本帮助')
    console.log('  exit / quit          退出程序')
    for (const [name, cmd] of this.commands) {
      console.log(`  ${name.padEnd(22)} ${cmd.description}`)
    }
    console.log('')
  }
}

// ── 启动 ──
const ctx = new Context()

// paths 必须最先挂载：loader/registry 与各业务插件都依赖它取目录
await ctx.plugin(HostPaths, { hostRoot, pluginsDir, dataDir, incomingDir })
await ctx.plugin(WebServer, { port })
await ctx.plugin(Terminal)
await ctx.plugin(loader, { pluginsDir })
// push / registry 依赖 plugins/ 下的 accounts/servers 服务，cordis inject 自动等待
await ctx.plugin(pushPlugin)
await ctx.plugin(registryPlugin)

// Freeze legacy role defaults against the complete mounted permission catalog.
await ctx.auth.migratePermissions()
const server = await ctx.webServer.listen()
const dirs = ctx.paths.describe()
console.log(`[tsweb] cordis 插件宿主已启动: http://localhost:${port}`)
console.log(`[tsweb] 运行时插件目录: ${dirs.pluginsDir}`)
console.log(`[tsweb] 状态数据目录  : ${dirs.dataDir}`)
console.log(`[tsweb] 本地包投放目录: ${dirs.incomingDir}`)
console.log('')

// 启动终端命令循环
ctx.terminal.start()

// Ctrl+C 优雅退出
process.on('SIGINT', async () => {
  await ctx.webServer.close()
  process.exit(0)
})
