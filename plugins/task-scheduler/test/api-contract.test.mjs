/**
 * task-scheduler 前端半 —— **宿主 api() 契约**一致性测试（全仓闸门）
 *
 * ═══════════════ 这个文件守过什么（历史，别丢） ═══════════════
 * 直接原因是一次真实事故，本仓称"缺陷 A"：
 *   本插件前端 6 处写操作（新建/保存、启停、执行、删除、补推、采纳）曾把请求体写成
 *   `{ method: 'POST', body: {...} }`，而当时的宿主 `api()` 只认 `options.json`，
 *   完全没有 `options.body` 分支 —— 6 个请求全都发出**空 body**：界面上"点了没反应/保存了但没生效"，
 *   服务端只看到缺参数，整条前端写路径静默失效。修复前本插件的用例全绿，因为桩 `api: () => Promise.resolve()`
 *   完全忽略 options，没有任何用例断言过"请求的形状"。
 *   于是这里不再依赖"桩吞掉 options"，而是把契约本身变成断言：
 *     ① 从权威实现里抽出 api() 真正认哪些 option 键；
 *     ② 用运行时副本交叉核对（防止"源码改了、用户拿到的还是旧副本"）；
 *     ③ 扫前端每个调用点的第二实参，断言它的键都在契约里；
 *     ④ 用宿主半真实注册的路由判断端点该用什么方法。
 *
 * ═══════════════ 前端迁到 Vue 之后 ═══════════════
 * 旧权威实现 `plugins/web/public/app.js` **从未入库**（`git ls-files` 为空），
 * `node scripts/build-client.mjs web` 也不会产出它 —— 它属于已淘汰的原生 DOM 客户端。
 * 现在真正权威的 api() 在 `client/host.js`，本插件的现役前端是 `plugins/task-scheduler/ui/`（Vue）。
 * 旧断言若照搬就会变成"守着一个不存在的文件"，所以这里按**当前代码的真实语义**重新推导：
 *
 *   新 api() 的行为（逐条对应下面第一条用例的断言）：
 *     - 直接读取的键只有 headers / body / json；`anonymous` 在解构层取走；
 *     - 其余的键（method、signal、...）由 `...requestOptions` **原样透传给 fetch**，
 *       所以"传 body 会被静默丢弃"这个缺陷 A 的根因已经消失；
 *     - `json !== undefined` 时设置 `Content-Type: application/json`、`JSON.stringify` 后**覆盖** body
 *       （同时给 json 与 body 时，body 被静默丢弃 —— 这条仍是活的坑）；
 *     - **不会**因为给了 json 就把方法推成 POST。于是"写端点给了 json 却没写 method"
 *       会真的发成"GET 带 body" —— 这是新语义下同一类静默失效，本文件继续守。
 *
 * ═══════════════ 从"本插件 + client/"扩到全仓（本次改动） ═══════════════
 * 上一版把扫描范围限制在 `client/` 与 `plugins/task-scheduler/ui/`，理由写在本文件末尾的
 * "已知局限"里：别的插件把 host.api 藏在各自的本地包装层后面，套同一套静态规则只会误报。
 * 那些理由现在已经不成立了 —— 两处包装层按下面的方式显式化，全仓调用面变成静态可分析：
 *   1. `plugins/vote/ui/Voting.vue`：原来是 `async function api(url, json, method = json === undefined ? 'GET' : 'POST')`，
 *      方法由 json 是否存在**推导**。现在方法不推导，每个调用点自己写 `{ method }`。
 *      注意它并不是 host.api 的包装层：`/vote` 是独立页面（`createApp(Voting)`，不在宿主 Web 壳里，
 *      `useHost()` 会直接抛错），所以它保留自己的 fetch 传输层，只是不再推导方法。
 *   2. `plugins/anti-cheat/ui/utils/activation.js` 的 `gatedCall`：原来第一个参数是 `host.api` 这个**函数值**
 *      （`gatedCall(host.api, host.state.serverId, path, options)`），静态扫描看不到真实调用点。
 *      现在第一个参数是宿主本身，函数内部直接 `await host.api(path, options)`。
 *
 * 扫描范围（"前端侧"）：
 *   - `client/`：宿主前端壳（宿主自己的页面也调 host.api）
 *   - `plugins/**\/ui/`：所有插件的现役前端（含 `plugins/qq-serve/bind/ui/` 这种二级 ui 目录）
 *   不含 `plugins/*\/client/`：那是被淘汰的原生 DOM 客户端（另一个任务正在删除，且用的是 `tsw.api`）。
 *
 * 规则（全部对上面整个范围生效）：
 *   R1 option 键必须落在「client/host.js 现场抽出的契约键 ∪ fetch 的 RequestInit 合法键」内；
 *   R2 传了 `json` 必须显式写 `method`（api() 不推导方法）；同时给 `json` 与 `body` 也算违规（body 被覆盖）；
 *   R3 用 `body` 传请求体必须自己设 `Content-Type`（api() 只在 json 分支里设置它）；
 *   R4 不得把 `host.api` 当值传递（包装函数 / 赋值），否则扫描失真；
 *   R5 第二实参必须能静态解析（对象字面量，含条件展开）；否则必须登记在 `BLIND_CALL_SITES` 里，
 *      集合双向断言（多一处少一处都红），避免"看起来验过其实没验"的通道悄悄扩大。
 *
 * 两处显式例外（都带原因，集合本身也被断言覆盖）：
 *   - `FROZEN_KNOWN_VIOLATIONS`：`plugins/qq-serve/**`、`plugins/qq-render/**` 已发布冻结，
 *     只读扫描、不许改，违规登记在这里；
 *   - `BLIND_CALL_SITES`：转发调用点 option 的**闸门/传输包装函数**（各插件里注入 signal 或等待激活
 *     的那一层）。它们本身不新增 option 键，键形状由各自调用点的字面量决定，静态扫描没法穿透。
 *
 * 运行：node --test plugins/task-scheduler/test/api-contract.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginDir = path.resolve(here, '..')
const repoRoot = path.resolve(pluginDir, '..', '..')
/** 权威实现：宿主 api() 的真身（Vue 前端唯一的 api()） */
const hostApiFile = path.join(repoRoot, 'client', 'host.js')
/** 宿主前端壳（client 侧） */
const hostClientDir = path.join(repoRoot, 'client')
/** 全部插件根目录：只扫其中 `ui/` 下的现役前端 */
const pluginsDir = path.join(repoRoot, 'plugins')
/** 本插件现役前端（Vue 半源码，打包进 dist/index.js） */
const pluginUiDir = path.join(pluginDir, 'ui')
/** 本插件发行产物：用户机器实际加载的那份前端文件 */
const pluginDistFile = path.join(pluginDir, 'dist', 'index.js')
/** 宿主半：路由注册的真身（判断端点该用什么方法） */
const hostIndexFile = path.join(pluginDir, 'index.js')

/**
 * api() 把除契约键以外的一切交给 fetch，所以这里允许的是 fetch 的 RequestInit 标准键
 * （https://developer.mozilla.org/docs/Web/API/Window/fetch#options）。
 * 契约键（headers / body / json / anonymous）由 api() 源码自己抽出，不写死在这张表里。
 */
const FETCH_REQUEST_OPTION_KEYS = [
  'cache',
  'credentials',
  'duplex',
  'integrity',
  'keepalive',
  'method',
  'mode',
  'priority',
  'redirect',
  'referrer',
  'referrerPolicy',
  'signal',
]

/** 已发布冻结、本次不许修改的目录（只读扫描） */
const FROZEN_PREFIXES = ['plugins/qq-serve/', 'plugins/qq-render/']

/**
 * 冻结目录里**已知**的违规：不改它们，只登记，否则闸门永远红。
 * 集合双向断言：登记项必须真的还在（删了要删登记），新违规必须当场暴露（不许顺手扩例外）。
 *
 * 目前为空：Console.vue 那条 `{ method:'POST', body }` 已修成 `json`（它当时不只是少了
 * Content-Type —— 对象被 fetch 变成 "[object Object]"、Content-Type 退化成 text/plain，
 * 后端 express.json() 读成空对象，Console 页所有保存都是静默 no-op）。
 */
const FROZEN_KNOWN_VIOLATIONS = []

/**
 * 已登记的「静态不可解析的第二实参」：都是转发调用点 option 的包装层。
 * 它们自己不新增 option 键，键形状由各自调用点的字面量决定 —— 扫不到，所以必须显式登记。
 */
const BLIND_CALL_SITES = [
  {
    file: 'plugins/account-attributes/ui/AccountAttributes.vue',
    sites: 1,
    reason: '本页 request(url, options) 合并 { ...options, signal }，按通道复用 AbortController',
  },
  {
    file: 'plugins/anti-cheat/ui/utils/activation.js',
    sites: 1,
    reason: 'gatedCall 是「等待插件被游戏线程激活」的闸门，把调用点的 option 原样转发给 host.api(path, options)',
  },
  {
    file: 'plugins/dimensions/ui/Dimensions.vue',
    sites: 1,
    reason: '本页 request(url, options) 合并 { ...options, signal }，统一注入 AbortController',
  },
  {
    file: 'plugins/gameplay-settings/ui/GameplaySettings.vue',
    sites: 1,
    reason: '本页 api(suffix, options) 合并 { ...options, signal }，统一注入 AbortController',
  },
  {
    file: 'plugins/history/ui/History.vue',
    sites: 1,
    reason: '本页 api(path, options) 合并 { ...options, signal }，统一注入 AbortController',
  },
  {
    file: 'plugins/house/ui/House.vue',
    sites: 1,
    reason: '本页 api(path, options, signal) 合并 { ...options, signal }，统一注入 AbortController',
  },
  {
    file: 'plugins/init/ui/ServerInitModal.vue',
    sites: 1,
    reason:
      'createInitSession（plugins/init/ui/flow.js）是宿主无关的通用流程编排，api 由调用方注入；' +
      '这里传一个只做直传的箭头函数，真实请求形状写在 flow.js 的 request() 里',
  },
]

// ════════════════════════════════════════════
//  极简 JS 片段扫描器
//  （只够抽"调用点 + 第二实参对象字面量的键"，不追求完整解析；够用且可读）
// ════════════════════════════════════════════

/** 跳过一个字符串字面量（'...' / "..." / `...`，含 ${} 插值），返回结束后的下标 */
function skipString(src, i) {
  const quote = src[i]
  i += 1
  while (i < src.length) {
    const c = src[i]
    if (c === '\\') {
      i += 2
      continue
    }
    if (quote === '`' && c === '$' && src[i + 1] === '{') {
      i = skipBalanced(src, i + 1, '{', '}') + 1
      continue
    }
    if (c === quote) return i + 1
    i += 1
  }
  return i
}

/** 从 src[openIdx]（等于 open 字符）跳到配对闭合处，返回闭合字符的下标 */
function skipBalanced(src, openIdx, open, close) {
  let depth = 0
  let i = openIdx
  while (i < src.length) {
    const c = src[i]
    if (c === "'" || c === '"' || c === '`') {
      i = skipString(src, i)
      continue
    }
    if (c === '/' && src[i + 1] === '/') {
      const e = src.indexOf('\n', i)
      i = e < 0 ? src.length : e
      continue
    }
    if (c === '/' && src[i + 1] === '*') {
      const e = src.indexOf('*/', i + 2)
      i = e < 0 ? src.length : e + 2
      continue
    }
    if (c === open) depth += 1
    else if (c === close) {
      depth -= 1
      if (depth === 0) return i
    }
    i += 1
  }
  return src.length
}

/** 把"括号内部"的文本按顶层逗号切成片段 */
function splitTopLevel(inner) {
  const parts = []
  let depth = 0
  let start = 0
  let i = 0
  while (i < inner.length) {
    const c = inner[i]
    if (c === "'" || c === '"' || c === '`') {
      i = skipString(inner, i)
      continue
    }
    if (c === '/' && inner[i + 1] === '/') {
      const e = inner.indexOf('\n', i)
      i = e < 0 ? inner.length : e
      continue
    }
    if (c === '/' && inner[i + 1] === '*') {
      const e = inner.indexOf('*/', i + 2)
      i = e < 0 ? inner.length : e + 2
      continue
    }
    if (c === '(' || c === '[' || c === '{') depth += 1
    else if (c === ')' || c === ']' || c === '}') depth -= 1
    else if (c === ',' && depth === 0) {
      parts.push(inner.slice(start, i))
      start = i + 1
    }
    i += 1
  }
  parts.push(inner.slice(start))
  return parts.map((p) => p.trim()).filter((p) => p !== '')
}

/** 取实参列表（openParenIdx 指向实参列表的左括号），返回 [实参源码...] */
function callArgs(src, openParenIdx) {
  const closeIdx = skipBalanced(src, openParenIdx, '(', ')')
  return splitTopLevel(src.slice(openParenIdx + 1, closeIdx))
}

/**
 * 把注释内容替换成空格（保持长度与换行数不变）。
 * 这样"注释里举例的 host.api(...)"不会被当成调用点，而源码下标仍然可用。
 */
function maskComments(src) {
  const out = src.split('')
  let i = 0
  while (i < src.length) {
    const c = src[i]
    if (c === "'" || c === '"' || c === '`') {
      i = skipString(src, i)
      continue
    }
    if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') {
        out[i] = ' '
        i += 1
      }
      continue
    }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2)
      const stop = end < 0 ? src.length : end + 2
      for (; i < stop; i += 1) if (out[i] !== '\n') out[i] = ' '
      continue
    }
    i += 1
  }
  return out.join('')
}

/** 取出文本里所有顶层对象字面量的"内部文本"（跳过字符串，不会把 ${...} 当字面量） */
function objectLiteralsIn(text) {
  const found = []
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (c === "'" || c === '"' || c === '`') {
      i = skipString(text, i)
      continue
    }
    if (c === '{') {
      const close = skipBalanced(text, i, '{', '}')
      found.push(text.slice(i + 1, close))
      i = close + 1
      continue
    }
    i += 1
  }
  return found
}

/**
 * 收集对象字面量的 option 键。
 * 条件展开（`...(json === undefined ? {} : { method: "POST", json })`）会被展开解析；
 * 展开发变量（`...options`）或计算属性名这类写法无法静态枚举，标记 dynamic —— 不假装验过。
 */
function collectObjectKeys(inner, keys, flags) {
  for (const part of splitTopLevel(inner)) {
    if (part.startsWith('...')) {
      const literals = objectLiteralsIn(part.slice(3))
      if (literals.length === 0) flags.dynamic = true
      for (const literal of literals) collectObjectKeys(literal, keys, flags)
      continue
    }
    const m = part.match(/^([A-Za-z_$][\w$]*)\s*(?::|$)/)
    if (m) keys.push(m[1])
    else flags.dynamic = true
  }
}

/** 第二实参的解析结果；不是对象字面量时返回 null（无法静态判断） */
function optionKeysOf(expr) {
  const text = expr.trim()
  if (!text.startsWith('{')) return null
  const close = skipBalanced(text, 0, '{', '}')
  const keys = []
  const flags = { dynamic: false }
  collectObjectKeys(text.slice(1, close), keys, flags)
  return { keys: [...new Set(keys)].sort(), dynamic: flags.dynamic, text }
}

/** 抽出源码里所有 `host.api(...)` 调用点（注释里的不算） */
function findHostApiCallSites(src) {
  const masked = maskComments(src)
  const sites = []
  const re = /(?:^|[^\w$.])host\s*\.\s*api\s*\(/g
  let m
  while ((m = re.exec(masked)) !== null) {
    const args = callArgs(masked, m.index + m[0].length - 1)
    const line = masked.slice(0, m.index).split('\n').length
    const firstArg = (args[0] || '').trim()
    const lit = firstArg.match(/'([^']*)'|"([^"]*)"|`([^`]*)`/)
    const rawPath = lit ? (lit[1] ?? lit[2] ?? lit[3]) : ''
    // 第一实参不是"单个字符串字面量"（拼接 / 变量）时，端点无法静态确定
    const dynamicPath = /\$\{/.test(rawPath) || !/^(['"`])(?:[^\\]|\\[\s\S])*\1$/.test(firstArg)
    sites.push({
      line,
      rawPath,
      dynamicPath,
      argCount: args.length,
      options: args.length >= 2 ? optionKeysOf(args[1]) : null,
      optionsText: args.length >= 2 ? args[1].trim() : '',
    })
  }
  return sites
}

/** `host.api` 被当作值传递（`gatedCall(host.api, ...)` / `const api = host.api` 之类）：静态扫描看不到它的 option 键 */
function hostApiPassedAsValue(masked) {
  const hits = []
  const re = /(?:^|[^\w$.])host\s*\.\s*api(?!\s*\()/g
  let m
  while ((m = re.exec(masked)) !== null) hits.push(masked.slice(0, m.index).split('\n').length)
  return hits
}

/** 去掉查询串，得到可路由匹配的路径 */
function routePathOf(rawPath) {
  return String(rawPath).split('?')[0]
}

// ════════════════════════════════════════════
//  文件收集
// ════════════════════════════════════════════

/** 不属于源码的目录：dist 是构建产物、tmp 是运行期临时目录、client 是被淘汰的原生客户端 */
const SKIP_DIRECTORY_NAMES = new Set(['node_modules', 'dist', 'tmp', 'client'])

async function walkFrontend(dir, out, wantFile = () => true) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (err) {
    if (err.code === 'ENOENT') return
    throw err
  }
  for (const entry of entries) {
    const abs = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (SKIP_DIRECTORY_NAMES.has(entry.name)) continue
      await walkFrontend(abs, out, wantFile)
    } else if (/\.(js|vue)$/.test(entry.name) && wantFile(abs)) {
      out.push({ file: abs, rel: path.relative(repoRoot, abs).replace(/\\/g, '/') })
    }
  }
}

/** 插件前端只收 `ui/` 目录下的文件（含 `plugins/qq-serve/bind/ui/` 这种二级 ui 目录） */
function isUnderPluginUiDir(abs) {
  return path.relative(pluginsDir, path.dirname(abs)).split(path.sep).includes('ui')
}

/** 扫描范围：宿主前端壳 + 所有插件的 ui/；传目录则只扫那一个 */
async function frontendFiles(only = null) {
  const out = []
  if (only) await walkFrontend(only, out)
  else {
    await walkFrontend(hostClientDir, out)
    await walkFrontend(pluginsDir, out, isUnderPluginUiDir)
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel))
}

const isFrozen = (rel) => FROZEN_PREFIXES.some((prefix) => rel.startsWith(prefix))

/** 一次读盘，给出扫描范围内的全部调用点与"当值传递"位置 */
async function collectSites() {
  const files = await frontendFiles()
  const sites = []
  const passedAsValue = []
  for (const entry of files) {
    const src = await readFile(entry.file, 'utf8')
    for (const line of hostApiPassedAsValue(maskComments(src)))
      passedAsValue.push({ rel: entry.rel, file: entry.file, line })
    for (const site of findHostApiCallSites(src)) sites.push({ rel: entry.rel, file: entry.file, ...site })
  }
  return { files, sites, passedAsValue }
}

async function fileExists(file) {
  try {
    return (await stat(file)).isFile()
  } catch (err) {
    if (err.code === 'ENOENT') return false
    throw err
  }
}

/** 取函数体源码（含花括号），用配对扫描，不靠缩进猜 */
function functionBodyOf(src, header) {
  const idx = src.indexOf(header)
  assert.ok(idx >= 0, `没找到 ${header}（api() 实现被改名/移动了，本文件需要跟着改）`)
  // header 以 '(' 结尾：先跳过参数列表，再找函数体的 '{'
  // （不能直接找第一个 '{'：`options = {}` 这类默认参数里也有花括号）
  const paramOpen = idx + header.length - 1
  assert.equal(src[paramOpen], '(', `functionBodyOf 的 header 必须以 ( 结尾：${header}`)
  const paramClose = skipBalanced(src, paramOpen, '(', ')')
  const braceIdx = src.indexOf('{', paramClose)
  assert.ok(braceIdx > paramClose, `${header} 后面应有函数体`)
  const closeIdx = skipBalanced(src, braceIdx, '{', '}')
  assert.ok(closeIdx > braceIdx, `${header} 的函数体括号不配对（扫描器或源码有问题）`)
  return src.slice(braceIdx, closeIdx + 1)
}

/** 从 api() 源码抽出它直接读取的 option 键（`options.<key>`） */
function apiContractOf(hostSrc) {
  const body = functionBodyOf(hostSrc, 'async function api(')
  const readKeys = [...new Set([...body.matchAll(/\boptions\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1]))].sort()
  return { body, readKeys }
}

/**
 * 把"冻结目录里的已知违规"与登记表对齐：两边集合必须完全相同。
 * 这样既不会因为冻结代码让闸门永远红，也不会让例外悄悄扩大。
 */
function assertFrozenViolationsMatch(found, rule) {
  const actual = [...new Set(found.map((item) => `${item.rel}|${rule}`))].sort()
  const declared = FROZEN_KNOWN_VIOLATIONS.filter((item) => item.rule === rule)
    .map((item) => `${item.file}|${rule}`)
    .sort()
  assert.deepEqual(
    actual,
    declared,
    `冻结目录（${FROZEN_PREFIXES.join('、')}）里 ${rule} 的违规登记表对不上：\n` +
      `扫描到：${actual.join('、') || '(无)'}\n登记表：${declared.join('、') || '(无)'}\n` +
      FROZEN_KNOWN_VIOLATIONS.filter((item) => item.rule === rule)
        .map((item) => `  ${item.file}：${item.reason}`)
        .join('\n'),
  )
}

// ════════════════════════════════════════════
//  ① 从现役实现里抽 api() 契约
// ════════════════════════════════════════════

test('契约：从现役实现 client/host.js 抽出 api() 认哪些 option 键', async () => {
  const hostSrc = await readFile(hostApiFile, 'utf8')
  const { body, readKeys } = apiContractOf(hostSrc)

  // api() 直接读取的键就这三个。多一个或少一个都必须让人看到，因为 client 侧全部请求形状靠它。
  assert.deepEqual(
    readKeys,
    ['body', 'headers', 'json'],
    `api() 直接读取的 option 键变了：${readKeys.join('、')}。` +
      '若确实新增了键，请同步更新本断言与前端用法；若删了键，全仓 client 侧都要跟着改。',
  )

  // 匿名开关在解构层取走，其余键整体 `...requestOptions` 原样透传给 fetch。
  // 这一点是"传 body 会静默丢掉"（缺陷 A 的根因）消失的原因：body 如今是真正的 fetch 选项。
  assert.match(
    body,
    /const\s*\{\s*anonymous\s*=\s*false\s*,\s*\.\.\.requestOptions\s*\}\s*=\s*options/,
    'api() 必须只把 anonymous 取走、其余 option 收进 requestOptions（否则又会有键被静默丢弃）',
  )
  assert.match(
    body,
    /fetch\(\s*url\s*,\s*\{[\s\S]{0,80}\.\.\.requestOptions/,
    'api() 必须把 requestOptions 展开进 fetch —— method/signal 等键靠它生效',
  )

  // json 分支：设置 Content-Type 并把序列化结果写进 body
  assert.match(
    body,
    /headers\.set\(\s*"Content-Type"\s*,\s*"application\/json"\s*\)/,
    'api() 给了 json 就必须自己设置 Content-Type: application/json（调用方不必也不该自己设）',
  )
  assert.match(body, /body\s*=\s*JSON\.stringify\(options\.json\)/, 'api() 应把 options.json 序列化进请求体')

  // json 覆盖 body：先读 options.body，json 分支在其后覆盖它 —— 顺序反了就等于"给了 json 却发 body"
  const bodyReadAt = body.indexOf('options.body')
  const jsonAssignAt = body.indexOf('body = JSON.stringify(options.json)')
  assert.ok(bodyReadAt >= 0, 'api() 应仍然读取 options.body（body 是合法的 fetch 请求体选项）')
  assert.ok(
    jsonAssignAt > bodyReadAt,
    'json 的赋值必须在读取 options.body 之后：同时给 json 与 body 时，body 被静默丢弃',
  )

  // 方法推导已经不存在：api() 不读 options.method，也没有 'POST'/'GET' 字面量。
  // 于是"写端点给了 json 却没写 method"会发出 GET + body —— 后半部分的 method 断言就依据这条语义。
  assert.doesNotMatch(body, /options\.method/, 'api() 不应消费 options.method：方法只靠透传给 fetch')
  assert.doesNotMatch(
    body,
    /['"]POST['"]|['"]GET['"]/,
    'api() 不应再按 json 推导 HTTP 方法（旧实现会在给了 json 时推成 POST）：这正是本文件的语义依据',
  )
})

// ════════════════════════════════════════════
//  ② 发行产物与源码同源（旧"运行时副本"的现役替代物）
// ════════════════════════════════════════════

/** 抽出文本里所有 task-scheduler 端点字面量（去掉末尾斜杠，便于把拼接前缀与完整路径对齐） */
function endpointsIn(text) {
  return new Set([...text.matchAll(/\/api\/task-scheduler\/[A-Za-z0-9/_-]*/g)].map((m) => m[0].replace(/\/+$/, '')))
}

test('发行产物 dist/index.js 与 ui 源码同源（旧"运行时副本"的现役替代物）', async (t) => {
  // 旧版守的是 tsweb-dist-lite/plugins/web/public/app.js 与 plugins/web/public/app.js 逐字节一致 ——
  // 即"用户机器实际加载的那个前端文件必须与仓库源码同源"，防止"源码改了、发行目录里还是旧文件
  // （本地能用、装机版报错）"。迁移到 Vue 之后不再有独立的 app.js：client/ 与各插件 ui/
  // 由 scripts/build-client.mjs 统一打包进 plugins/<name>/dist/，本插件的"运行时副本"
  // 就是 plugins/task-scheduler/dist/index.js（package.json 的 tsweb.client 指向它）。
  // 打包器会改写标识符与空白，逐字节比较不再成立，故改为核对"请求形状与端点集合"是否完整搬到了产物里。
  if (!(await fileExists(pluginDistFile))) {
    // 构建产物不入库（.gitignore 的 plugins/*/dist/），缺失时显式 skip，不伪装成通过
    t.skip(`发行产物不存在：${path.relative(repoRoot, pluginDistFile)}（未构建；本用例未做同源核对）`)
    return
  }

  const sources = []
  for (const entry of await frontendFiles(pluginUiDir)) sources.push(await readFile(entry.file, 'utf8'))
  const sourceText = sources.join('\n')
  const bundleText = await readFile(pluginDistFile, 'utf8')

  // 端点集合必须两边一致：源码里新增/删除了端点而产物没重打，这里就会红
  assert.deepEqual(
    [...endpointsIn(bundleText)].sort(),
    [...endpointsIn(sourceText)].sort(),
    '发行产物里的端点与 ui 源码不一致：产物是旧的（改完 ui/ 必须重新跑 scripts/build-client.mjs）',
  )

  // 写操作的方法字面量也要跟着过去（打包器不改写字符串字面量）
  const postCount = (text) => (text.match(/method:\s*["']POST["']/g) || []).length
  assert.equal(
    postCount(bundleText),
    postCount(sourceText),
    '发行产物里的写操作（method: "POST"）数量与源码不一致：产物是旧的或被打包器改写成了别的方法形',
  )
  assert.ok(postCount(sourceText) >= 3, `ui 源码里应至少有 3 处显式 POST（新建/启停、删除/执行、保存），实际 ${postCount(sourceText)}`)
})

// ════════════════════════════════════════════
//  闸门自检：扫描范围与数量下限
//  （扫描器失效时红，而不是"代码突然变干净了"）
// ════════════════════════════════════════════

test('闸门自检：扫描范围覆盖宿主壳与所有插件 ui/，调用点数量不低于下限', async () => {
  const { files, sites } = await collectSites()
  const uiDirs = new Set(
    files.filter((entry) => entry.rel.startsWith('plugins/')).map((entry) => entry.rel.split('/')[1]),
  )
  assert.ok(
    uiDirs.size >= 20,
    `应扫到至少 20 个插件的 ui/ 前端，实际 ${uiDirs.size}：${[...uiDirs].sort().join('、')}`,
  )
  for (const owner of ['vote', 'anti-cheat', 'task-scheduler', 'base', 'history', 'qq-serve'])
    assert.ok(uiDirs.has(owner), `扫描范围里应包含 plugins/${owner}/ui/（目录被改名或移走了？）`)
  assert.ok(
    files.some((entry) => entry.rel.startsWith('client/')),
    '扫描范围里应包含宿主前端壳 client/',
  )
  // 冻结目录也在扫描范围内：只读扫描 + 违规登记，所以这里必须真的扫到它们
  assert.ok(
    files.some((entry) => isFrozen(entry.rel)),
    `冻结目录（${FROZEN_PREFIXES.join('、')}）也应被只读扫描到：一条都没扫到说明扫描范围漏了`,
  )
  // 数量下限按当前实际值（271 个文件 / 176 个调用点 / 145 个可静态解析 / 67 个带 json）留约 15% 余量：
  // 正常增删调用点不会红，扫描器整体失效（范围空了、正则坏了）会立刻红。
  assert.ok(files.length >= 230, `前端侧应至少扫到 230 个文件（client/ + plugins/*/ui/），实际 ${files.length}`)

  assert.ok(sites.length >= 150, `应扫到至少 150 个 host.api 调用点，实际 ${sites.length}（扫描器可能失效了）`)
  const withOptions = sites.filter((site) => site.options && !site.options.dynamic)
  assert.ok(
    withOptions.length >= 120,
    `其中至少 120 个调用点的第二实参应可静态解析，实际 ${withOptions.length}（扫描器可能失效了）`,
  )
  const reusable = sites.filter((site) => site.options && !site.options.dynamic && site.options.keys.includes('json'))
  assert.ok(reusable.length >= 55, `应扫到至少 55 个传 json 的调用点，实际 ${reusable.length}（扫描器可能失效了）`)
})

// ════════════════════════════════════════════
//  R1 主闸门：option 键必须落在契约内（client/ + 全部 plugins/*/ui/）
// ════════════════════════════════════════════

test('全仓：所有 host.api 调用点的 option 键都在 api() 契约内（缺陷 A 的现役闸门）', async () => {
  const hostSrc = await readFile(hostApiFile, 'utf8')
  const { readKeys } = apiContractOf(hostSrc)
  // anonymous 由解构取走，其余契约键由 api() 自己消费；此外一律必须是 fetch 认得的键
  const allowed = new Set([...readKeys, 'anonymous', ...FETCH_REQUEST_OPTION_KEYS])

  const { sites } = await collectSites()
  const violations = []
  const frozen = []
  for (const site of sites) {
    if (!site.options || site.options.dynamic) continue
    const bad = site.options.keys.filter((key) => !allowed.has(key))
    if (!bad.length) continue
    const item = {
      rel: site.rel,
      message: `${site.rel}:${site.line} 传了 api() 与 fetch 都不认的键 ${bad.join('、')}：${site.options.text}`,
    }
    if (isFrozen(site.rel)) frozen.push(item)
    else violations.push(item.message)
  }
  assert.deepEqual(
    violations,
    [],
    '这些调用点的 option 形状有问题（api() 不认的键会被 fetch 静默忽略，请求会变形）：\n' + violations.join('\n'),
  )
  assertFrozenViolationsMatch(frozen, 'R1-unknown-key')
})

// ════════════════════════════════════════════
//  R2 传 json 必须显式写 method（api() 不按 json 推导 POST）
// ════════════════════════════════════════════

test('全仓：传 json 的调用点必须显式写 method（api() 不再按 json 推导 POST）', async () => {
  const { sites } = await collectSites()
  const problems = []
  const frozen = []
  for (const site of sites) {
    if (!site.options || site.options.dynamic) continue
    const hasJson = site.options.keys.includes('json') || /\bjson\s*[:,}]/.test(site.options.text)
    if (!hasJson) continue
    // `method` 可能写在字面量里（`method: 'POST'`），也可能用简写（`{ method, json }` 里 method 是变量）
    const hasMethod = site.options.keys.includes('method') || /\bmethod\s*:/.test(site.options.text)
    const found = []
    // 新 api() 有 json 分支但没有方法分支：不写 method 就是 GET + body，服务端只看到 GET
    if (!hasMethod)
      found.push(`${site.rel}:${site.line} 传了 json 却没写 method：api() 不会把它推成 POST，实际会发成 GET 带 body（写操作静默失效）：${site.options.text}`)
    if (site.options.keys.includes('body'))
      found.push(`${site.rel}:${site.line} 同时传了 json 与 body：api() 的 json 分支会覆盖 body，body 被静默丢弃：${site.options.text}`)
    if (!found.length) continue
    if (isFrozen(site.rel)) for (const message of found) frozen.push({ rel: site.rel, message })
    else problems.push(...found)
  }
  assert.deepEqual(problems, [], '这些写操作的请求形状在新 api() 下会静默失效：\n' + problems.join('\n'))
  assertFrozenViolationsMatch(frozen, 'R2-json-without-method')
})

// ════════════════════════════════════════════
//  R3 用 body 传请求体必须自己设 Content-Type
// ════════════════════════════════════════════

test('全仓：用 body 传请求体时必须自己设 Content-Type（api() 只在 json 分支设置它）', async () => {
  // 旧实现"完全不认 body"，如今 body 是合法的 fetch 选项；但 Content-Type 只在 json 分支里设置，
  // 所以直接传 body（例如 JSON 字符串）必须自己带 Content-Type，
  // 否则服务端按 URL 编码解析，表现为"参数全空"。
  const { sites } = await collectSites()
  const problems = []
  const frozen = []
  for (const site of sites) {
    if (!site.options || site.options.dynamic || !site.options.keys.includes('body')) continue
    if (/content-type/i.test(site.options.text)) continue
    const message = `${site.rel}:${site.line} 用 body 传请求体却没设 Content-Type：${site.options.text}`
    if (isFrozen(site.rel)) frozen.push({ rel: site.rel, message })
    else problems.push(message)
  }
  assert.deepEqual(problems, [], '这些调用点的请求体会被服务端按错误的编码解析：\n' + problems.join('\n'))
  assertFrozenViolationsMatch(frozen, 'R3-body-content-type')
})

// ════════════════════════════════════════════
//  R4 / R5 不得当值传递，第二实参必须可静态解析
// ════════════════════════════════════════════

test('全仓：host.api 不得当值传递，第二实参必须可静态解析（否则须登记 blind 例外）', async () => {
  const { passedAsValue, sites } = await collectSites()

  // R4：`host.api` 作为函数值出现（包装函数 / 赋值 / 依赖注入）时，扫描看不到它真正的 option 键
  const asValue = passedAsValue.filter((hit) => !isFrozen(hit.rel))
  assert.deepEqual(
    asValue.map((hit) => `${hit.rel}:${hit.line}`),
    [],
    '这些位置把 host.api 当作值传递（包装函数）：静态扫描看不到它的 option 键，' +
      '请改成「把宿主对象传进去、内部直接 host.api(...)」或直接调用：\n' +
      asValue.map((hit) => `${hit.rel}:${hit.line}`).join('\n'),
  )
  assertFrozenViolationsMatch(
    passedAsValue.filter((hit) => isFrozen(hit.rel)).map((hit) => ({ rel: hit.rel })),
    'R4-api-as-value',
  )

  // R5：第二实参不是可静态枚举的对象字面量（变量 / 函数调用 / 展开变量）时，静态扫描失真。
  // 允许的只有登记表里的转发包装层，集合双向断言。
  const blind = new Map()
  const frozenBlind = []
  for (const site of sites) {
    if (site.argCount < 2) continue
    if (site.options && !site.options.dynamic) continue
    if (isFrozen(site.rel)) {
      frozenBlind.push({ rel: site.rel })
      continue
    }
    blind.set(site.rel, (blind.get(site.rel) || 0) + 1)
  }
  const actual = [...blind.entries()]
    .map(([file, sites]) => ({ file, sites }))
    .sort((a, b) => a.file.localeCompare(b.file))
  const declared = BLIND_CALL_SITES.map(({ file, sites }) => ({ file, sites })).sort((a, b) =>
    a.file.localeCompare(b.file),
  )
  assert.deepEqual(
    actual,
    declared,
    '「静态不可解析的第二实参」集合与登记表不一致：新出现的包装层必须消除或显式登记原因\n' +
      `扫描到：${actual.map((item) => `${item.file}×${item.sites}`).join('、') || '(无)'}\n` +
      `登记表：${declared.map((item) => `${item.file}×${item.sites}`).join('、') || '(无)'}\n` +
      BLIND_CALL_SITES.map((item) => `  ${item.file}：${item.reason}`).join('\n'),
  )
  // 登记项必须真的还在（包装层被改造/删除后登记要跟着删，否则例外会烂在那里）
  const scannedFiles = new Set(sites.map((site) => site.rel))
  for (const item of BLIND_CALL_SITES)
    assert.ok(
      scannedFiles.has(item.file),
      `登记表里的 ${item.file} 已经没有任何 host.api 调用点：请删掉这条登记`,
    )
  assertFrozenViolationsMatch(frozenBlind, 'R5-blind-argument')
})

// ════════════════════════════════════════════
//  ④ 宿主路由表（判断端点该用什么方法）
// ════════════════════════════════════════════

async function hostRoutes() {
  const src = await readFile(hostIndexFile, 'utf8')
  const get = new Set()
  const post = new Set()
  const re = /app\.(get|post)\(\s*'([^']+)'/g
  let m
  while ((m = re.exec(src)) !== null) (m[1] === 'get' ? get : post).add(m[2])
  return { get, post }
}

test('前置：能从宿主半抽出真实注册的路由（否则后面的方法断言是空转）', async () => {
  const { get, post } = await hostRoutes()
  assert.ok(get.size >= 5, `应抽出至少 5 条 GET 路由，实际 ${get.size}`)
  assert.ok(post.size >= 4, `应抽出至少 4 条 POST 路由，实际 ${post.size}`)
  for (const p of ['/api/task-scheduler/tasks/list', '/api/task-scheduler/status'])
    assert.ok(get.has(p), `GET 路由表应含 ${p}`)
  for (const p of [
    '/api/task-scheduler/tasks/save',
    '/api/task-scheduler/tasks/delete',
    '/api/task-scheduler/tasks/run',
    '/api/task-scheduler/push',
    '/api/task-scheduler/adopt',
  ])
    assert.ok(post.has(p), `POST 路由表应含 ${p}`)
})

test('本插件前端：写端点显式带 method:POST 与 json，只读端点不带请求体', async () => {
  const { get, post } = await hostRoutes()
  const problems = []
  const writes = []
  const reads = []
  const dynamic = []

  for (const entry of await frontendFiles(pluginUiDir)) {
    for (const site of findHostApiCallSites(await readFile(entry.file, 'utf8'))) {
      const route = routePathOf(site.rawPath)
      const where = `${entry.rel}:${site.line} ${route || '(动态路径)'}`
      const keys = site.options ? site.options.keys : []
      const hasJson = keys.includes('json')
      const method = site.optionsText.match(/method\s*:\s*['"]([A-Z]+)['"]/)
      const writable = post.has(route)
      const readable = get.has(route)

      if (writable) {
        writes.push(where)
        if (!method) problems.push(`${where} 是 POST 端点却没有显式 method：api() 会发成 GET，参数全丢`)
        else if (method[1] !== 'POST') problems.push(`${where} 是 POST 端点却写了 method:'${method[1]}'`)
        if (!hasJson) problems.push(`${where} 是 POST 端点却没有 json：请求体会是空的`)
        continue
      }
      if (readable) {
        reads.push(where)
        if (hasJson) problems.push(`${where} 是只读 GET 端点却传了 json（多带一个请求体）`)
        if (keys.includes('body')) problems.push(`${where} 是只读 GET 端点却带了请求体 body`)
        if (method && method[1] !== 'GET') problems.push(`${where} 是只读端点却写了 method:'${method[1]}'`)
        continue
      }
      if (site.dynamicPath) {
        // 拼接出来的端点（如 "/api/task-scheduler/tasks/" + pending.type）静态无法确定方法。
        // 新 api() 不做任何推导，所以这类调用点必须自己写明 method 与 json。
        dynamic.push(where)
        if (!method) problems.push(`${where} 端点由拼接得来且没有显式 method：api() 不推导方法，可能发成 GET`)
        if (!hasJson) problems.push(`${where} 端点由拼接得来却没有 json：写操作的请求体会是空的`)
        continue
      }
      if (site.options) problems.push(`${where} 不在宿主注册的路由里（端点写错了？）`)
    }
  }

  // 写操作：新建/保存（save）、启停（save）、删除/执行（tasks/<type>，拼接端点）
  assert.ok(
    writes.length + dynamic.length >= 3,
    `应识别出至少 3 个写操作调用点（含拼接端点），实际 ${writes.length + dynamic.length}：\n${[...writes, ...dynamic].join('\n')}`,
  )
  // 只读操作：列表、详情、执行记录、记录详情
  assert.ok(reads.length >= 4, `应识别出至少 4 个只读调用点，实际 ${reads.length}：\n${reads.join('\n')}`)
  assert.ok(dynamic.length >= 1, `应识别出至少 1 个拼接端点调用点，实际 ${dynamic.length}：\n${dynamic.join('\n')}`)
  assert.deepEqual(problems, [], '这些调用点的方法与请求体对不上宿主注册的路由：\n' + problems.join('\n'))
})

// ════════════════════════════════════════════
//  已知局限（写在这里而不是留着让人猜）
// ════════════════════════════════════════════
// 1. 只扫 `host.api` 这个符号。插件入口通过宿主上下文拿到的 `ctx.api`（plugins/apm/ui/index.js、
//    plugins/config-anything/ui/index.js）与反作弊的依赖注入层（plugins/anti-cheat/ui/utils/api.js 的
//    configure(ctx.api) + get/post 封装）都是同一个 api() 函数的另一条传入路径，本文件看不到；
//    那条链路上的 option 形状由 utils/api.js 与 ui/api/*.js 里的字面量决定，需要单独守。
// 2. 第二实参静态不可解析的转发包装层登记在 BLIND_CALL_SITES 里（闸门/传输层注入 signal）。
//    它们自己的调用点仍需人看：R2（json 必须带 method）在这些包装层的调用点上是扫不到的。
// 3. 本文件只能校验"请求的形状"，不能校验服务端真的接受它 —— 参数的语义仍由各路由用例负责。
// 4. 第二实参不是对象字面量（变量、函数调用）时无法静态判断，报为违规而不是放过：
//    宁可让人显式写清楚，也不留一条"看起来验过其实没验"的通道；确需保留请登记到 BLIND_CALL_SITES。
// 5. R2 只要求"字面量里看得见 method 这个键"：简写 `{ method, json }`（method 是变量）也算通过，
//    因为键名可见；变量里到底装的是不是 'POST' 仍由各插件自己的代码负责。
// 6. 独立页面（plugins/vote/ui/Voting.vue 的 /vote）不经过宿主 Web 壳，用的是自己的 fetch 传输层：
//    它不在 host.api 的扫描范围内，本文件只保证它的方法推导已经删掉、每个调用点显式写 method。
