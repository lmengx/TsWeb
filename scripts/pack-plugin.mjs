#!/usr/bin/env node
/**
 * TSWeb 插件打包器（源码目录 -> 可分发的 .tgz 插件包）
 *
 * 为什么需要它：
 *   重构前插件直接以源码目录形态躺在运行时插件目录里，C# 产物也从开发目录被直接读走，
 *   没有"打包"这一步。本脚本把迭代结果固化成带版本号与哈希的插件包，使
 *   「改代码 -> 打包 -> 装进发行目录 -> 测试」可复现，并且自带/不自带走同一条产出链路。
 *
 * 用法：
 *   node scripts/pack-plugin.mjs <name> [<name>...]      打包指定插件
 *   node scripts/pack-plugin.mjs --all                   打包全部插件
 *   node scripts/pack-plugin.mjs --all --bundled-only     只打包 tsweb.bundled=true 的插件
 *   选项：
 *     --src <dir>      源码目录（默认 ./plugins，即"全部插件源码所在的本地文件夹"）
 *     --out <dir>      输出目录（默认 <宿主>/tsweb-dist/incoming）
 *     --dist <dir>     发行目录根（配合 --bundled 用；默认 <宿主>/tsweb-dist）
 *                      运行中的发行目录不在默认位置时必须显式指定，例如
 *                      --dist tsweb-dist-lite，否则包会被解到另一个目录去
 *     --bundled        除产出 tgz 外，同时把包解到 <发行目录>/plugins/<name>/
 *     --no-build       跳过 C# 构建（默认会为含 plugin/*.csproj 的插件跑 dotnet build）
 *     --rebuild        用 dotnet build -t:Rebuild 强制重编译（"产物不新鲜"报错后的恢复手段）
 *     --check          只做校验与清单打印，不产出任何文件
 *
 * 硬约束（打包前一律校验，不通过直接失败）：
 *   1. package.json 的 name 必须等于目录名（loader 与注册表都以目录名为键）
 *   2. version 必须是 x.y.z[-pre] 形式
 *   3. index.js 必须存在且导出 apply(ctx)
 *   4. 声明了 tsweb.client 时该文件必须存在
 *   5. 声明了 tsweb.dll 时 glob 必须至少命中一个文件（缺失即失败，避免打出没有 C# 半的包）
 *   6. tsweb.deploy（若有）必须是 all | ask | manual 之一（缺失视为 all）
 *   7. tsweb.tags（若有）必须是 ALLOWED_TAGS 的子集——分类是闭集，不接受自由文本
 *   8. C# 插件的 plugin/<Assembly>.dll 必须是**本次构建的产物**（或与本次产物逐字节相同）：
 *      见 pickBuildArtifact 的长注释——"陈旧产物覆盖新构建"实测发生过
 *
 * 包内结构（tgz 顶层为 <name>/，与 installFromTgz 的 strip:1 解压约定一致）：
 *   <name>/package.json  <name>/index.js  <name>/client/*  <name>/plugin/*.dll
 */
import { createHash } from 'node:crypto'
import { pluginCompatibility } from '../src/plugin-contract.js'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { c as tarCreate, x as tarExtract, t as tarList } from 'tar'
// 发布脚本要用它算"包内容摘要"（判断同一版本的内容是否真的变了），所以再导出一次
export { tarList }

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const HOST_ROOT = path.resolve(__dirname, '..')

/** 打包时排除的目录名 / 文件名 / 后缀 */
// 合并后的插件可能出现**嵌套**的开发目录（如 qq-serve/official/test、qq-serve/bind/ui、
// qq-serve/bind/client、qq-serve/official/engine），这些同样只属于源码树、不进发行包。
const SKIP_DIRS = new Set(['bin', 'obj', '.git', 'node_modules', '.vs', 'test', 'ui', 'engine'])
/**
 * 仅在**插件根目录**排除的目录名（按深度判断，不按名字全树匹配）。
 *
 * 为什么单独列出来：data 是插件的运行期状态目录（accounts/data、servers/data），
 * 且已被 .gitignore 的 plugins 下 data 规则忽略，不该进发行包。
 * 但它只应匹配插件**根下**的那一个；早先把它并进 SKIP_DIRS 按名字全树匹配，
 * 导致 anti-cheat 的 client/data（前端 API 层源码，必须随包发布）被静默剔除，
 * 表现为页面能加载但所有请求失败。故这里改为只认根层。
 */
const SKIP_ROOT_DIRS = new Set(['data', 'ui', 'test', 'engine', 'hotload-src'])
// 按插件限定开发目录。保留随包提供的 previews/、demos/ 及客户端工具。
const LOCAL_PROTOTYPES = new Set(['base/preview', 'performance/demo', 'vote/demo', 'vote/preview', 'history/preview'])
const SKIP_FILES = new Set(['.DS_Store', '.gitignore', 'package-lock.json', 'pnpm-lock.yaml'])
/**
 * 发行包只放"运行所需"，不放源码：
 *   - C# 半只打包好的 .dll，.cs/.csproj/.sln/.props/.targets 一律不进包
 *   - JS 半没有构建步骤，index.js 与 client 下的 .js 本身就是运行产物，必须保留
 */
const SKIP_EXT = [
  '.user', '.suo', '.log', '.tgz',
  '.cs', '.csproj', '.sln', '.slnx', '.props', '.targets', '.pdb', '.xml',
]

/**
 * 市场分类标签白名单 —— 分类体系的**唯一权威定义**。
 *
 * 为什么必须收口成闭集：标签是市场页的筛选维度。若允许自由文本，同一个含义很快会出现
 * 「兼容补丁」「版本兼容」「跨版本」多种写法，筛选随之失效、退化成关键词匹配。
 * 因此打包时硬校验 `tsweb.tags ⊆ ALLOWED_TAGS`，越界直接打包失败。
 *
 * 新增/调整分类：改这里一处 + 同步 `docs/插件开发约定.md`，不要在各插件里私自扩展。
 */
export const ALLOWED_TAGS = [
  '管理工具', // 玩家/用户组/权限/文件/运维/审计/世界编辑等管理员操作
  '机制拓展', // 给游戏加玩法：圈地、商店、传送、观战、Boss 魔改等
  '反作弊',   // 检测与阻断作弊、抓包取证
  '漏洞修复', // 修缺陷与误判（如 1458 的 NPC buff 白名单缺口）
  '数据统计', // 只读的统计/报表/排行/日历，不含管理动作
  '版本兼容', // 跨游戏版本的协议适配、更新抑制（注意：这不是"修缺陷"）
  'QQ管理',   // 围绕 QQ 绑定的一族插件：绑定台账、自动晋升、QQ 昵称、旧版 QQ 数据导入
]

export function parseArgs(argv) {
  const names = []
  const opts = {
    all: false,
    bundledOnly: false,
    bundled: false,
    build: true,
    rebuild: false,
    check: false,
    src: path.join(HOST_ROOT, 'plugins'),
    out: path.join(HOST_ROOT, 'tsweb-dist', 'incoming'),
    dist: path.join(HOST_ROOT, 'tsweb-dist'),
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--all') opts.all = true
    else if (a === '--bundled-only') opts.bundledOnly = true
    else if (a === '--bundled') opts.bundled = true
    else if (a === '--no-build') opts.build = false
    else if (a === '--rebuild') opts.rebuild = true
    else if (a === '--check') opts.check = true
    else if (a === '--src') opts.src = path.resolve(argv[++i])
    else if (a === '--out') opts.out = path.resolve(argv[++i])
    else if (a === '--dist') opts.dist = path.resolve(argv[++i])
    else if (a.startsWith('--')) throw new Error('未知选项: ' + a)
    else names.push(a)
  }
  return { names, opts }
}

export function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

function human(bytes) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / 1024 / 1024).toFixed(2) + ' MB'
}

/** 递归收集待打包文件（相对插件目录，正斜杠），按路径排序保证可复现 */
export function collectFiles(dir, pluginName = path.basename(dir)) {
  const out = []
  const walk = (cur, depth) => {
    for (const name of fs.readdirSync(cur)) {
      const abs = path.join(cur, name)
      const st = fs.statSync(abs)
      if (st.isDirectory()) {
        if (SKIP_DIRS.has(name)) continue
        // 根层额外排除运行期状态目录（如 data/），嵌套同名目录照常打包
        if (depth === 0 && (SKIP_ROOT_DIRS.has(name) || LOCAL_PROTOTYPES.has(`${pluginName}/${name}`))) continue
        // 嵌套 dist/ 是旧插件遗留的构建产物（合并后只有包根 dist/ 是当前前端入口）
        if (depth > 0 && name === 'dist') continue
        walk(abs, depth + 1)
        continue
      }
      if (SKIP_FILES.has(name)) continue
      if (SKIP_EXT.some((e) => name.endsWith(e))) continue
      const rel = path.relative(dir, abs).split(path.sep).join('/')
      if (pluginName === 'emote-command' && rel === 'tools/export-emotes.py') continue
      out.push({ rel, size: st.size })
    }
  }
  walk(dir, 0)
  return out.sort((a, b) => a.rel.localeCompare(b.rel))
}

function packageFiles(dir, pkg) {
  return collectFiles(dir, pkg.name).filter(file => pkg.tsweb?.clientApi !== 2 || !/(^|\/)client\//.test(file.rel))
}

/** 只匹配发行清单中的 DLL，避免误用本地开发目录下的文件。 */
function globMatch(files, pattern) {
  const re = new RegExp(
    '^' + pattern
      .replace(/\\/g, '/')
      .replace(/\./g, '\\.')
      .replace(/\*\*/g, '\u0000')
      .replace(/\*/g, '[^/]*')
      .replace(/\u0000/g, '.*') + '$'
  )
  return files.some(file => re.test(file.rel))
}

/**
 * 判断"本次构建"是否算写出了新产物时的容差（毫秒）。
 * 取 2s：文件系统时间戳精度足够，但进程启动、MSBuild 内部时钟与写盘顺序可能让
 * 产物的 mtime 比"我们发起构建的时刻"略早一点，不能因此误判成"陈旧"。
 */
const BUILD_FRESH_SLACK_MS = 2000

/** 读一份候选产物（文件不存在返回 null） */
function readArtifact(file) {
  try {
    const st = fs.statSync(file)
    return {
      file,
      mtimeMs: st.mtimeMs,
      size: st.size,
      sha256: sha256(fs.readFileSync(file)),
    }
  } catch {
    return null
  }
}

function describeArtifact(a) {
  return `${path.relative(HOST_ROOT, a.file)}（${human(a.size)}，mtime ${new Date(a.mtimeMs).toISOString()}，sha256 ${a.sha256.slice(0, 12)}…）`
}

/**
 * 从"可能装着本次构建产物的位置"里挑出**唯一可信**的那一份。
 *
 * 为什么需要这个判定（本仓实测缺陷）：
 *   两种 csproj 布局并存会让同一个程序集有两个可能的位置：
 *     a) `OutputPath=.`（plugins/qq-bind/plugin/QqBind.csproj:15）→ 构建**直接写** plugin/<A>.dll；
 *     b) 默认/bin 布局（plugins/online-stats/plugin/OnlineStats.csproj:9）→ 构建写 bin/Release/<tfm>/<A>.dll，
 *        再由本脚本复制到 plugin/<A>.dll。
 *   旧实现无条件从 bin/Release/<tfm>/ 回拷。于是布局 (a) 的插件只要 bin/ 里留着**上一次**（甚至更早）
 *   的产物，就会把刚构建好的 plugin/<A>.dll 覆盖回去。实测后果：plugins/qq-bind/plugin/QqBind.dll
 *   （27136 B）里**根本没有** QqPromotion/TryPromoteOnLogin 这段代码，而同目录 obj/Release 里
 *   构建产物（32768 B）是有的——"会被打包下发的 DLL 里没有晋升代码"，而打包全程没有任何报错。
 *
 * 判定规则（保守优先：拿不准就报错，绝不静默用旧的）：
 *   1. 收集候选：plugin/<A>.dll + bin/Release/<tfm>/<A>.dll（各 tfm 一份）；
 *   2. mtime >= 构建开始时刻 - BUILD_FRESH_SLACK_MS 的算"本次产物"；
 *   3. 恰好一份新鲜 → 用它（**不再**无条件用 bin 的那份，这就是本缺陷的修法）；
 *   4. 多份新鲜但内容不同 → 打包失败（两个不同的产物都是本次写的，无法判断哪个可信）；
 *      多份新鲜且内容相同 → 任选一份（内容一致，选谁都一样）；
 *   5. 一份都不新鲜时：
 *        - 候选内容**全部一致** → 增量构建判定"已是最新"而没重写产物（dotnet build 的常态），
 *          沿用现有产物是安全的（没有任何陈旧副本能污染它），打印一条说明继续；
 *        - 候选内容**不一致** → **打包失败并明确报错**：这正是"陈旧产物会把新构建覆盖回去"的现场，
 *          无法判断该下发哪一份。恢复手段：`--rebuild`，或删掉 plugin/bin、plugin/obj 后重试。
 *
 * @returns {{ chosen: object, candidates: object[], fresh: object[] }}
 */
export function pickBuildArtifact({ pluginSub, binDir, assembly, buildStartedAt }) {
  const dst = path.join(pluginSub, assembly + '.dll')

  const candidates = []
  const inPlugin = readArtifact(dst)
  if (inPlugin) candidates.push({ ...inPlugin, origin: 'plugin' })
  if (fs.existsSync(binDir)) {
    for (const tfm of fs.readdirSync(binDir).sort()) {
      const a = readArtifact(path.join(binDir, tfm, assembly + '.dll'))
      if (a) candidates.push({ ...a, origin: `bin/Release/${tfm}` })
    }
  }

  if (candidates.length === 0) {
    throw new Error(`构建成功但未找到 ${assembly}.dll（已找遍 ${dst} 与 ${binDir}）`)
  }

  const threshold = buildStartedAt - BUILD_FRESH_SLACK_MS
  const fresh = candidates.filter((c) => c.mtimeMs >= threshold)
  const distinct = (list) => new Set(list.map((c) => c.sha256)).size

  if (fresh.length === 0) {
    if (distinct(candidates) > 1) {
      throw new Error(
        `构建产物不新鲜，且两份候选内容不一致，无法判断该打包哪一份：\n`
        + candidates.map((c) => `    - ${describeArtifact(c)}`).join('\n')
        + `\n  两者都不是本次构建（${new Date(buildStartedAt).toISOString()}）写出的产物。`
        + `\n  这通常意味着有一个陈旧产物存在（历史上实测会把刚构建好的 DLL 覆盖回去，让下发的 DLL 里缺少新代码）。`
        + `\n  恢复：重跑时加 --rebuild（强制重编译），或删除 plugin/bin、plugin/obj 后重试。`,
      )
    }
    // 内容一致但都不"新鲜"：等价于"增量构建判定为最新、没有重写文件"，沿用安全。
    // 优先取 plugin/ 那份（它就是要下发的目标位置，取它连复制都不需要）。
    const chosen = candidates.find((c) => c.origin === 'plugin') || candidates[0]
    console.log(`  [build] 本次构建未重写产物（增量构建判定为最新），沿用现有 ${assembly}.dll：`
      + `候选逐字节一致（${candidates.map((c) => c.origin).join(' / ')}），不存在陈旧副本冲突`)
    return { chosen, candidates, fresh, reused: true }
  }

  if (fresh.length > 1 && distinct(fresh) > 1) {
    throw new Error(
      `本次构建写出了多份内容不同的 ${assembly}.dll，无法判断该打包哪一份：\n`
      + fresh.map((c) => `    - ${describeArtifact(c)}`).join('\n')
      + `\n  若该 csproj 是多目标框架（多 tfm）工程，请让 pack 只保留要下发的那个 tfm 的产物。`,
    )
  }

  const chosen = fresh[0]
  if (fresh.length > 1) {
    console.log(`  [build] 本次构建写出 ${fresh.length} 份内容一致的产物，采用 ${chosen.origin}`)
  }
  return { chosen, candidates, fresh, reused: false }
}

/** 为含 C# 的插件执行构建，并把**本次构建的产物**复制到 plugin/<Assembly>.dll */
function buildCSharp(pluginDir, name, opts = {}) {
  const pluginSub = path.join(pluginDir, 'plugin')
  if (!fs.existsSync(pluginSub)) return null
  const projs = fs.readdirSync(pluginSub).filter((f) => f.endsWith('.csproj'))
  if (projs.length === 0) return null

  const results = []
  for (const proj of projs) {
    const assembly = proj.replace(/\.csproj$/i, '')
    const args = ['build', path.join(pluginSub, proj), '-c', 'Release', '-v', 'm', '--nologo']
    if (opts.rebuild) args.push('-t:Rebuild')
    console.log(`  [build] dotnet build ${proj} -c Release${opts.rebuild ? ' -t:Rebuild' : ''}`)

    // 记录发起时刻：下面用它判断哪份产物是"本次构建写出来的"
    const buildStartedAt = Date.now()
    const r = spawnSync('dotnet', args, {
      cwd: pluginDir,
      stdio: 'inherit', // 沙箱下不可用管道捕获子进程输出，必须 inherit
    })
    if (r.error) throw new Error(`dotnet 启动失败: ${r.error.message}`)
    if (r.status !== 0) throw new Error(`dotnet build 失败（exit=${r.status}）: ${proj}`)

    // 从 bin/Release/<tfm>/ 找产物复制到 plugin/ 根
    const binDir = path.join(pluginSub, 'bin', 'Release')
    const { chosen, candidates, fresh, reused } = pickBuildArtifact({
      pluginSub, binDir, assembly, buildStartedAt,
    })

    const dst = path.join(pluginSub, assembly + '.dll')
    if (path.resolve(chosen.file) !== path.resolve(dst)) {
      // 常规布局：构建写 bin/Release/<tfm>/，这里把它搬到 plugin/ 根（package 只收这一层）
      fs.copyFileSync(chosen.file, dst)
      console.log(`  [build] 已从 ${chosen.origin} 复制到 plugin/${assembly}.dll`)
    } else if (reused) {
      // 增量空转：产物没被重写，且前面已确认候选内容一致，无需复制
    } else if (candidates.length > 1) {
      // 布局 (a)：csproj 设了 OutputPath=.，构建**直接写** plugin/，而 bin/ 里可能留着陈旧副本
      // ——旧实现正是在这种情况下把 bin 的陈旧产物拷回来，覆盖掉刚构建好的文件。
      console.log(`  [build] 采用构建直接写出的 plugin/${assembly}.dll（未使用 bin/Release 下的任何副本）`)
    }

    /**
     * 落地后校验：plugin/<Assembly>.dll 必须与选中的那份**逐字节相同**。
     * 这一步是"打包器自己把好东西弄坏"这类缺陷的最后一道闸：本项目实测出现过
     * "构建产物在 obj/ 里是对的，而 plugin/ 里那份没有新代码"，所以不信任复制动作。
     */
    const landed = readArtifact(dst)
    if (!landed || landed.sha256 !== chosen.sha256) {
      throw new Error(
        `产物落地校验失败：plugin/${assembly}.dll 与选中的构建产物不一致`
        + `（期望 ${chosen.sha256.slice(0, 12)}…，实际 ${landed ? landed.sha256.slice(0, 12) + '…' : '文件不存在'}）`,
      )
    }

    results.push({ proj, assembly, dll: dst, sha256: landed.sha256, source: chosen.origin })
    console.log(`  [build] 产物就位: plugin/${assembly}.dll (${human(landed.size)}) sha256=${landed.sha256} 来源=${chosen.origin}`)
  }
  return results
}

/** 校验单个插件目录，返回 { pkg, name, version, files, built } */
export async function validate(pluginDir, name, opts) {
  const pkgPath = path.join(pluginDir, 'package.json')
  if (!fs.existsSync(pkgPath)) throw new Error(`缺少 package.json: ${pkgPath}`)
  const pkg = JSON.parse(await fsp.readFile(pkgPath, 'utf8'))

  if (pkg.name !== name) {
    throw new Error(`package.json 的 name（${pkg.name}）必须等于目录名（${name}）——loader/注册表以目录名为键`)
  }
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(String(pkg.version || ''))) {
    throw new Error(`version 不是合法 semver: ${pkg.version}`)
  }
  if (pkg.releaseNotes !== undefined && (typeof pkg.releaseNotes !== 'string' || !pkg.releaseNotes.trim())) {
    throw new Error('releaseNotes 必须是非空字符串；按版本填写本次更新内容')
  }
  const compatibility = pluginCompatibility(pkg)
  if (compatibility) throw new Error(`插件不兼容当前宿主: ${compatibility}`)
  const entry = path.join(pluginDir, 'index.js')
  if (!fs.existsSync(entry)) throw new Error('缺少 index.js')
  const mod = await import(pathToFileURL(entry).href + `?t=${Date.now()}`)
  if (typeof mod.apply !== 'function') throw new Error('index.js 未导出 apply(ctx)')

  if (pkg.tsweb?.buildBackend) {
    const relative = pkg.tsweb.buildBackend
    if (typeof relative !== 'string' || path.isAbsolute(relative) || relative.split(/[\\/]/).includes('..') || !relative.endsWith('.mjs')) throw new Error('非法后端构建入口')
    const buildFile = path.resolve(pluginDir, relative)
    if (opts.build) {
      const builder = await import(pathToFileURL(buildFile).href)
      if (typeof builder.buildBackend !== 'function') throw new Error('后端构建入口须导出 buildBackend()')
      await builder.buildBackend()
    }
    const outputs = pkg.tsweb.runtimeFiles
    if (!Array.isArray(outputs) || outputs.length === 0) throw new Error('后端构建须通过 tsweb.runtimeFiles 声明运行产物')
    for (const relative of outputs) {
      if (typeof relative !== 'string' || path.isAbsolute(relative) || relative.split(/[\\/]/).includes('..')) throw new Error('非法后端运行产物路径')
      if (!fs.statSync(path.resolve(pluginDir, relative), { throwIfNoEntry: false })?.isFile()) throw new Error('缺少后端运行产物: ' + relative)
    }
  }

  if (opts.build && (pkg.tsweb?.clientApi === 2 || name === 'web')) {
    const { buildPluginClient, buildHost } = await import('./build-client.mjs')
    if (name === 'web') await buildHost(path.join(pluginDir, 'public'))
    else await buildPluginClient(name, pluginDir)
  }
  const clientRel = pkg.tsweb?.client
  if (clientRel) {
    const clientAbs = path.join(pluginDir, clientRel)
    if (!fs.existsSync(clientAbs)) throw new Error(`tsweb.client 指向的文件不存在: ${clientRel}`)
  }

  if (pkg.tsweb?.clientApi === 2) {
    for (const rel of pkg.tsweb.styles || []) {
      if (typeof rel !== 'string' || !rel.endsWith('.css') || path.isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) throw new Error('非法插件样式路径')
      if (!fs.existsSync(path.join(pluginDir, rel))) throw new Error('缺少插件样式产物: ' + rel)
    }
  }

  const dllGlobs = Array.isArray(pkg.tsweb?.dll) ? pkg.tsweb.dll : (pkg.tsweb?.dll ? [pkg.tsweb.dll] : [])

  // 仅校验旧包字段格式，当前宿主按全局和逐服启用状态自动同步。
  const DEPLOY_MODES = new Set(['all', 'ask', 'manual'])
  if (pkg.tsweb?.deploy !== undefined && !DEPLOY_MODES.has(pkg.tsweb.deploy)) {
    throw new Error(`tsweb.deploy 必须是 all | ask | manual 之一，实际为: ${pkg.tsweb.deploy}`)
  }

  // tsweb.tags 分类标签：闭集校验，拒绝自由文本（详见 ALLOWED_TAGS 处的说明）
  // 标签可以完全不写（自带插件通常不写），但写了就必须是白名单内的分类。
  const rawTags = pkg.tsweb?.tags
  if (rawTags !== undefined) {
    if (!Array.isArray(rawTags)) throw new Error(`tsweb.tags 必须是数组，实际为 ${typeof rawTags}`)
    const notString = rawTags.filter((t) => typeof t !== 'string')
    if (notString.length > 0) throw new Error(`tsweb.tags 只能包含字符串，但出现: ${JSON.stringify(notString)}`)
    const unknown = rawTags.filter((t) => !ALLOWED_TAGS.includes(t))
    if (unknown.length > 0) {
      throw new Error(
        `tsweb.tags 含非白名单分类: ${unknown.join('、')}\n`
        + `  只允许以下 ${ALLOWED_TAGS.length} 类: ${ALLOWED_TAGS.join(' / ')}\n`
        + '  分类是市场筛选维度，必须收口成闭集；确需新增分类请改 scripts/pack-plugin.mjs 的\n'
        + '  ALLOWED_TAGS 并同步 docs/插件开发约定.md，不要在各插件里私自扩展。'
      )
    }
    const dupes = rawTags.filter((t, i) => rawTags.indexOf(t) !== i)
    if (dupes.length > 0) throw new Error(`tsweb.tags 存在重复分类: ${[...new Set(dupes)].join('、')}`)
  }

  /**
   * tsweb.requires：插件依赖（市场安装时缺依赖会弹窗确认、先下载安装）。
   * 与宿主的 registry.validatePackage 同口径校验，坏声明不要打出发不出去的包。
   * 例：history / house 声明 ["world-preview"]。
   */
  const rawRequires = pkg.tsweb?.requires
  if (rawRequires !== undefined) {
    if (!Array.isArray(rawRequires)) throw new Error(`tsweb.requires 必须是数组，实际为 ${typeof rawRequires}`)
    const bad = rawRequires.filter((d) => typeof d !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(d))
    if (bad.length > 0) throw new Error(`tsweb.requires 含非法插件名: ${JSON.stringify(bad)}`)
    if (rawRequires.includes(name)) throw new Error(`tsweb.requires 不能依赖自身: ${name}`)
    const dupRequires = rawRequires.filter((d, i) => rawRequires.indexOf(d) !== i)
    if (dupRequires.length > 0) throw new Error(`tsweb.requires 存在重复项: ${[...new Set(dupRequires)].join('、')}`)
  }

  let built = null
  if (opts.build && dllGlobs.length > 0) {
    built = buildCSharp(pluginDir, name, opts)
  }

  // dll glob 的命中校验必须放在构建之后：首次打包（全新克隆、plugin/ 下尚无 .dll）时
  // 若先校验会直接失败，而上面刚为该插件跑完 dotnet build 并把产物复制到了 plugin/。
  const files = packageFiles(pluginDir, pkg)
  for (const g of dllGlobs) {
    if (!globMatch(files, g.replace(/^\.\//, ''))) throw new Error(`tsweb.dll 声明的 glob 未命中任何文件: ${g}（先构建 C#，或去掉该声明）`)
  }

  const required = [...(pkg.tsweb?.runtimeFiles || [])]
  if (clientRel) required.push(clientRel)
  if (pkg.tsweb?.clientApi === 2) required.push(...(pkg.tsweb.styles || []))
  for (const relative of required) {
    const rel = path.relative(pluginDir, path.resolve(pluginDir, relative)).split(path.sep).join('/')
    if (!files.some(file => file.rel === rel)) throw new Error('运行产物被打包规则排除: ' + relative)
  }
  if (files.length === 0) throw new Error('插件目录为空')
  return { pkg, name, version: pkg.version, files, built, dllGlobs }
}

/** 产出 tgz：顶层目录为 <name>/ */
export async function pack(pluginDir, name, version, outDir) {
  const pkg = JSON.parse(await fsp.readFile(path.join(pluginDir, 'package.json'), 'utf8'))
  const staging = await fsp.mkdtemp(path.join(os.tmpdir(), 'tsweb-pack-'))
  const stagePlugin = path.join(staging, name)
  try {
    for (const { rel } of packageFiles(pluginDir, pkg)) {
      const dst = path.join(stagePlugin, rel)
      await fsp.mkdir(path.dirname(dst), { recursive: true })
      await fsp.copyFile(path.join(pluginDir, rel), dst)
    }
    await fsp.mkdir(outDir, { recursive: true })
    const tgz = path.join(outDir, `${name}-${version}.tgz`)
    /**
     * noMtime：tar 条目不写 mtime，包内容因此可复现。
     * 不加它时 tar 会带上源文件的 last-write-time，于是"同样的内容在不同机器/新克隆上
     * 打包 → 不同 sha256"，重发同一版本就会让客户端 sha256 校验失败（版本号没前进也修不好）。
     * 注意 C# 产物仍会内嵌宿主仓库的 commit：项目位于 git 仓库内时，SDK 默认把
     * SourceRevisionId 追加到 InformationalVersion（Microsoft.NET.Sdk 的
     * IncludeSourceRevisionInInformationalVersion 缺省即为 true，实测本机三个 SDK 皆然），
     * 实测产物里的版本串就是 "1.0.0+<宿主仓库 commit>"。换提交重构建仍会改哈希——
     * 那是"版本号必须前进"的理由，见 publish-plugin.mjs 的同版本不可变检查。
     */
    await tarCreate({ gzip: true, file: tgz, cwd: staging, portable: true, noMtime: true }, [name])
    return tgz
  } finally {
    await fsp.rm(staging, { recursive: true, force: true })
  }
}

/** 把包解到发行目录的运行时插件目录（自带插件用的部署动作）
 *  distRoot 缺省为 <宿主>/tsweb-dist；运行中的发行目录在别处时由 --dist 传入。 */
export async function unpackToDist(tgz, name, distRoot) {
  const pluginsDir = path.join(distRoot || path.join(HOST_ROOT, 'tsweb-dist'), 'plugins')
  const dest = path.join(pluginsDir, name)
  await fsp.rm(dest, { recursive: true, force: true })
  await fsp.mkdir(pluginsDir, { recursive: true })
  await tarExtract({ file: tgz, cwd: pluginsDir })
  return dest
}

export async function main(argv = process.argv.slice(2)) {
  const { names, opts } = parseArgs(argv)

  if (!fs.existsSync(opts.src)) throw new Error(`源码目录不存在: ${opts.src}`)
  const allDirs = fs.readdirSync(opts.src, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('@'))
    .map((e) => e.name)
    .sort()

  let targets = names.length > 0 ? names : (opts.all || opts.bundledOnly ? allDirs : null)
  if (!targets) {
    console.error('用法: node scripts/pack-plugin.mjs <name>... | --all [--bundled-only] [--bundled] [--check]')
    process.exitCode = 2
    return
  }

  // --bundled-only：按 package.json 的 tsweb.bundled 过滤
  if (opts.bundledOnly) {
    const kept = []
    for (const n of targets) {
      const p = path.join(opts.src, n, 'package.json')
      if (!fs.existsSync(p)) continue
      const pkg = JSON.parse(fs.readFileSync(p, 'utf8'))
      if (pkg.tsweb?.bundled === true) kept.push(n)
    }
    targets = kept
  }

  console.log(`[pack] 源码目录: ${opts.src}`)
  console.log(`[pack] 输出目录: ${opts.out}`)
  console.log(`[pack] 目标插件: ${targets.join(', ') || '(无)'}`)
  console.log('')

  const summary = []
  for (const name of targets) {
    const pluginDir = path.join(opts.src, name)
    console.log(`== ${name} ==`)
    if (!fs.existsSync(pluginDir)) {
      console.error(`  跳过：目录不存在 ${pluginDir}`)
      process.exitCode = 1
      continue
    }
    const info = await validate(pluginDir, name, opts)
    const totalBytes = info.files.reduce((s, f) => s + f.size, 0)
    console.log(`  版本 ${info.version}  bundled=${info.pkg.tsweb?.bundled === true}  文件 ${info.files.length} 个 / ${human(totalBytes)}`)
    for (const f of info.files) console.log(`    ${f.rel}  (${human(f.size)})`)

    if (opts.check) {
      console.log('  --check：仅校验，未产出文件')
      summary.push({ name, version: info.version, status: 'checked' })
      continue
    }

    const tgz = await pack(pluginDir, name, info.version, opts.out)
    const buf = await fsp.readFile(tgz)
    const digest = sha256(buf)
    console.log(`  产出 ${path.relative(HOST_ROOT, tgz)}  ${human(buf.length)}  sha256=${digest}`)

    let unpacked = null
    if (opts.bundled) {
      unpacked = await unpackToDist(tgz, name, opts.dist)
      console.log(`  已解到发行目录: ${path.relative(HOST_ROOT, unpacked)}`)
    }
    summary.push({ name, version: info.version, tgz, sha256: digest, size: buf.length, unpacked, status: 'packed' })
    console.log('')
  }

  console.log('[pack] 完成：' + summary.map((s) => `${s.name}@${s.version}(${s.status})`).join(', '))
  return summary
}

/** 从 .tgz 内读出 package.json（发布脚本据此生成市场索引，无需源码目录） */
export async function readPackageFromTgz(tgzPath) {
  let raw = null
  await tarList({
    file: tgzPath,
    onReadEntry: (entry) => {
      if (/(^|\/)package\.json$/.test(entry.path) && raw === null) {
        const chunks = []
        entry.on('data', (c) => chunks.push(c))
        entry.on('end', () => { raw = Buffer.concat(chunks).toString('utf8') })
      }
    },
  })
  if (!raw) throw new Error(`包内未找到 package.json: ${tgzPath}`)
  return JSON.parse(raw)
}

// 直接执行（node scripts/pack-plugin.mjs ...）时才跑 main；被 import 时不执行
const invokedDirectly = process.argv[1]
  && import.meta.url === pathToFileURL(process.argv[1]).href
if (invokedDirectly) {
  main().catch((err) => {
    console.error('[pack] 失败: ' + err.message)
    process.exitCode = 1
  })
}
