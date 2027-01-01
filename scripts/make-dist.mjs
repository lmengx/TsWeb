#!/usr/bin/env node
/**
 * TSWeb 独立发行目录构建器
 *
 * 两种形态：
 *   - 完整形态（默认）：自包含 —— 整目录拷到任何机器（无需仓库源码、无需联网）即可直接运行。
 *     目录内自带宿主源码、运行时依赖（node_modules）、插件、内置 TsWebHost.dll、状态数据目录。
 *   - 干净形态（--no-incoming --deps skip）：不含 node_modules 与 incoming/，
 *     使用端只需 Node.js + npm，在发行目录内 `npm install` 后即可运行。
 *
 * 目录结构（<out> 即发行目录）：
 *   src/                 宿主源码（从仓库 src/ 复制）
 *   package.json / package-lock.json   依赖声明
 *   node_modules/        运行时依赖（完整形态：npm 扁平真实目录；干净形态：使用端 npm install 生成）
 *   plugins/             插件（自带插件由本脚本打包部署；市场/本地包也装在这里）
 *   incoming/            本地包投放目录（仅完整形态）
 *   data/                状态数据（账户/服务器/登记表/市场配置）+ resources/TsWebHost.dll
 *   logs/
 *   tsweb.bat            启动器（只引用本目录内路径，不存在跨目录引用）
 *   README.md
 *
 * 用法：
 *   node scripts/make-dist.mjs                     构建到 <仓库>/tsweb-dist
 *   node scripts/make-dist.mjs --out D:\tsweb-dist 构建到指定目录
 *   node scripts/make-dist.mjs --force-deps        强制重新复制 node_modules
 *   node scripts/make-dist.mjs --no-plugins        不打包部署自带插件（只同步宿主与依赖）
 *   node scripts/make-dist.mjs --zip               额外产出 tsweb-dist.zip（不含状态数据）
 *   node scripts/make-dist.mjs --no-incoming --deps skip   干净发行：无 node_modules、无 incoming（使用端 npm install）
 *
 * 不会删除 data/、incoming/、logs/ 里的既有内容（那是运行状态）。
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { c as tarCreate, x as tarExtract } from 'tar'
import { HOST_ROOT, pack, validate } from './pack-plugin.mjs'
import { buildClients } from './build-client.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

/** 启动器（独立形态：只引用 %~dp0 内的路径） */
function makeBat(noIncoming) {
  const incomingLine = noIncoming
    ? 'rem (clean dist: no incoming/ directory)'
    : 'set "TSWEB_INCOMING_DIR=%~dp0incoming"'
  return `@echo off
rem ============================================================
rem  TSWeb distribution launcher (standalone)
rem  Everything this host needs lives inside this directory.
rem  ASCII-only on purpose: cmd.exe mangles non-ASCII in .bat files.
rem ============================================================
setlocal
chcp 65001 >nul
cd /d "%~dp0"

set "TSWEB_PLUGINS_DIR=%~dp0plugins"
set "TSWEB_DATA_DIR=%~dp0data"
${incomingLine}
if "%TSWEB_PORT%"=="" set "TSWEB_PORT=3000"
set "TSWEB_HOST=%~dp0src\\index.js"

if not exist "%TSWEB_HOST%" (
  echo [tsweb-dist] ERROR: host entry not found: %TSWEB_HOST%
  echo [tsweb-dist] Build the distribution with:  node scripts\\make-dist.mjs
  exit /b 1
)
if not exist "%~dp0node_modules" (
  echo [tsweb-dist] ERROR: node_modules missing. Run "npm install" here, then re-run.
  exit /b 1
)

echo [tsweb-dist] root    : %~dp0
echo [tsweb-dist] plugins : %TSWEB_PLUGINS_DIR%
echo [tsweb-dist] data    : %TSWEB_DATA_DIR%
echo [tsweb-dist] port    : %TSWEB_PORT%
echo.
if exist "%~dp0incoming" echo [tsweb-dist] incoming: %~dp0incoming
echo.

node "%TSWEB_HOST%"
endlocal
`
}

function makeReadme(noIncoming) {
  if (noIncoming) {
    return `# tsweb-dist —— TSWeb 干净发行目录

本目录**不含 node_modules 与 incoming/**。使用端只需安装 Node.js（>= 20.9）与 npm，
在本目录内执行一次 \`npm install\`（联网安装 \`@deepseek-ai/cordis\`、\`express\`、\`tar\`、\`sharp\`、\`saxes\`）即可运行。

## 安装与启动

\`\`\`
cd 本目录
npm install          # 首次：安装运行时依赖（生成 node_modules/）
npm start            # 或 tsweb.bat / node src\\index.js
\`\`\`

然后访问 http://localhost:3000 。

## 目录职责

| 路径 | 内容 | 备份建议 |
|------|------|----------|
| \`src/\` | 宿主源码（发行构建产出，勿手改） | 不需要 |
| \`node_modules/\` | 运行时依赖（\`npm install\` 生成） | 不需要 |
| \`plugins/\` | 插件（自带 + 市场/本地安装） | 需要（含自装插件） |
| \`data/\` | **状态数据**：账户、服务器、插件登记表、市场配置、\`resources/TsWebHost.dll\` | **必须备份** |
| \`logs/\` | 运行日志 | 可选 |

状态数据与插件目录**物理隔离**：卸载插件只删 \`plugins/<name>/\`，\`data/\` 一律保留；更新插件同理。

## 环境变量

| 变量 | 默认 | 说明 |
|------|------|------|
| \`TSWEB_PLUGINS_DIR\` | \`<本目录>\\plugins\` | 运行时插件目录 |
| \`TSWEB_DATA_DIR\` | \`<本目录>\\data\` | 状态数据目录（必须在插件目录之外） |
| \`TSWEB_PORT\` | \`3000\` | HTTP 端口 |
| \`TSWEB_HOST_DLL\` | 自动探测 | 覆盖 \`TsWebHost.dll\` 来源（初始化向导复制到游戏服） |

## 常用命令（宿主控制台，输入 help 查看全部）

\`\`\`
plugins                     列出插件与状态
plugin-install <name|tgz>   从本地 tgz 安装（本发行版无 incoming/，请直接给 tgz 路径）
plugin-update <name>        从本地包更新（失败自动回滚）
plugin-uninstall <name>     卸载（数据保留）
plugin-enable/disable <name>
market-list / market-install / market-update / market-uninstall / market-refresh
\`\`\`

## 插件

自带插件（随本目录提供）：accounts、servers、web、data-items、data-projectiles、init、market。
其余插件从市场仓库 \`lmengx/tsweb-plugins\` 安装：\`market-list\` 查看、\`market-install <name>\` 安装。

## 更新本目录

在 \`tsweb-cordis\` 仓库里执行 \`node scripts/make-dist.mjs --no-incoming --deps skip\`
（宿主/插件变更）重新生成。构建不会清空 \`data/\`、\`logs/\`。
`
  }
  return `# tsweb-dist —— TSWeb 独立发行目录

本目录**自包含**：拷到任何装有 Node.js（>= 20.9）的机器上即可直接运行，不需要额外源码，也不需要联网。

## 启动

双击 \`tsweb.bat\`，然后访问 http://localhost:3000 。

命令行等价方式：

\`\`\`
set TSWEB_PLUGINS_DIR=<本目录>\\plugins
set TSWEB_DATA_DIR=<本目录>\\data
set TSWEB_INCOMING_DIR=<本目录>\\incoming
node src\\index.js
\`\`\`

## 目录职责

| 路径 | 内容 | 备份建议 |
|------|------|----------|
| \`src/\` | 宿主源码（发行构建产出，勿手改） | 不需要 |
| \`node_modules/\` | 运行时依赖 | 不需要 |
| \`plugins/\` | 插件（自带 + 市场/本地安装） | 需要（含自装插件） |
| \`incoming/\` | 本地插件包投放区（\`<name>-<ver>.tgz\`） | 不需要 |
| \`data/\` | **状态数据**：账户、服务器、插件登记表、市场配置、\`resources/TsWebHost.dll\` | **必须备份** |
| \`logs/\` | 运行日志 | 可选 |

状态数据与插件目录**物理隔离**：卸载插件只删 \`plugins/<name>/\`，\`data/\` 一律保留；更新插件同理。

## 环境变量

| 变量 | 默认 | 说明 |
|------|------|------|
| \`TSWEB_PLUGINS_DIR\` | \`<本目录>\\plugins\` | 运行时插件目录 |
| \`TSWEB_DATA_DIR\` | \`<本目录>\\data\` | 状态数据目录（必须在插件目录之外） |
| \`TSWEB_INCOMING_DIR\` | \`<本目录>\\incoming\` | 本地包投放目录 |
| \`TSWEB_PORT\` | \`3000\` | HTTP 端口 |
| \`TSWEB_HOST_DLL\` | 自动探测 | 覆盖 \`TsWebHost.dll\` 来源（初始化向导复制到游戏服） |

## 常用命令（宿主控制台，输入 help 查看全部）

\`\`\`
plugins                     列出插件与状态
plugin-install <name|tgz>   从 incoming/ 或指定 tgz 安装
plugin-update <name>        从本地包更新（失败自动回滚）
plugin-uninstall <name>     卸载（数据保留）
plugin-enable/disable <name>
market-list / market-install / market-update / market-uninstall / market-refresh
\`\`\`

## 插件

自带插件（随本目录提供）：accounts、servers、web、data-items、data-projectiles、init、market。
其余插件从市场仓库 \`lmengx/tsweb-plugins\` 安装：\`market-list\` 查看、\`market-install <name>\` 安装。

## 更新本目录

在 \`tsweb-cordis\` 仓库里执行 \`node scripts/make-dist.mjs\`（宿主/依赖变更）与
\`node scripts/pack-plugin.mjs <name> --bundled\`（单个自带插件变更）。
构建不会清空 \`data/\`、\`incoming/\`、\`logs/\`。
`
}

function parseArgs(argv) {
  const opts = {
    out: path.join(HOST_ROOT, 'tsweb-dist'),
    forceDeps: false,
    plugins: true,
    zip: false,
    noIncoming: false,
    /** install（默认，在发行目录内 npm install）| copy（复制仓库 node_modules，仅扁平布局）| skip */
    deps: 'install',
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--out') opts.out = path.resolve(argv[++i])
    else if (a === '--force-deps') opts.forceDeps = true
    else if (a === '--no-plugins') opts.plugins = false
    else if (a === '--zip') opts.zip = true
    else if (a === '--no-incoming') opts.noIncoming = true
    else if (a === '--deps') opts.deps = String(argv[++i])
    else if (a.startsWith('--')) throw new Error('未知选项: ' + a)
    else throw new Error('未知参数: ' + a)
  }
  if (!['install', 'copy', 'skip'].includes(opts.deps)) throw new Error('--deps 只支持 install | copy | skip')
  return opts
}

function human(bytes) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / 1024 / 1024).toFixed(2) + ' MB'
}

/** 递归复制目录（src 不存在则跳过） */
async function copyDir(src, dest, { skip = new Set() } = {}) {
  await fsp.mkdir(dest, { recursive: true })
  let files = 0
  let bytes = 0
  for (const entry of await fsp.readdir(src, { withFileTypes: true })) {
    if (skip.has(entry.name)) continue
    const s = path.join(src, entry.name)
    const d = path.join(dest, entry.name)
    if (entry.isDirectory()) {
      const sub = await copyDir(s, d, { skip })
      files += sub.files
      bytes += sub.bytes
    } else {
      await fsp.copyFile(s, d)
      files++
      bytes += (await fsp.stat(d)).size
    }
  }
  return { files, bytes }
}

async function exists(p) {
  try { await fsp.access(p); return true } catch { return false }
}

async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv)
  const out = opts.out

  if (path.resolve(out) === path.resolve(HOST_ROOT)) {
    throw new Error('发行目录不能等于仓库根目录')
  }

  console.log(`[dist] 发行目录: ${out}`)
  console.log(`[dist] 仓库源码: ${HOST_ROOT}`)
  console.log('')

  // 1) 目录骨架（不触碰既有 data/incoming/logs 内容）
  for (const d of ['src', 'plugins', 'logs', path.join('data', 'resources')]) {
    await fsp.mkdir(path.join(out, d), { recursive: true })
  }
  if (!opts.noIncoming) {
    await fsp.mkdir(path.join(out, 'incoming'), { recursive: true })
  }
  console.log(`[dist] 1/6 目录骨架就绪（data/ logs/ 既有内容不动${opts.noIncoming ? '，无 incoming/' : '，incoming/ 既有内容不动'}）`)

  // 2) 宿主源码
  const srcCopy = await copyDir(path.join(HOST_ROOT, 'src'), path.join(out, 'src'))
  console.log(`[dist] 2/6 宿主源码: ${srcCopy.files} 个文件 ${human(srcCopy.bytes)}`)

  // 3) 依赖声明
  for (const f of ['package.json', 'package-lock.json']) {
    const s = path.join(HOST_ROOT, f)
    if (await exists(s)) await fsp.copyFile(s, path.join(out, f))
  }
  console.log('[dist] 3/6 依赖声明: package.json / package-lock.json')

  // 4) 运行时依赖
  //    不能直接复制仓库的 node_modules：本仓库是 pnpm 布局（node_modules/.pnpm + 链接），
  //    复制遇到链接会 EPERM，且链接的目标路径在发行目录里不成立。
  //    因此默认在发行目录内独立安装（npm 会产出真实目录，自包含且可再次整体拷贝）。
  const nmDest = path.join(out, 'node_modules')
  const depsComplete = async () => (
    await exists(path.join(nmDest, '@deepseek-ai', 'cordis'))
    && await exists(path.join(nmDest, 'express'))
    && await exists(path.join(nmDest, 'tar'))
    && await exists(path.join(nmDest, 'sharp'))
    && await exists(path.join(nmDest, 'saxes'))
  )
  if (opts.deps === 'skip') {
    console.log('[dist] 4/6 跳过依赖（--deps skip）')
  } else if (!opts.forceDeps && await depsComplete()) {
    console.log('[dist] 4/6 运行时依赖已就绪（--force-deps 可强制重装）')
  } else {
    // 安装前清掉可能残缺的 node_modules
    if (await exists(nmDest)) await fsp.rm(nmDest, { recursive: true, force: true })
    if (opts.deps === 'copy') {
      console.log('[dist] 4/6 复制仓库 node_modules（仅适用于扁平真实目录布局）...')
      const nmCopy = await copyDir(path.join(HOST_ROOT, 'node_modules'), nmDest)
      console.log(`        完成：${nmCopy.files} 个文件 ${human(nmCopy.bytes)}`)
    } else {
      console.log('[dist] 4/6 在发行目录内安装运行时依赖（npm install --omit=dev）...')
      const { spawnSync } = await import('node:child_process')
      const r = spawnSync('npm install --omit=dev --no-audit --no-fund', {
        cwd: out,
        stdio: 'inherit', // 沙箱下不可用管道捕获子进程输出
        shell: true,
      })
      if (r.error) throw new Error(`npm 启动失败: ${r.error.message}`)
      if (r.status !== 0) {
        throw new Error(`npm install 失败（exit=${r.status}）。可改用 --deps skip 后手工安装，或检查网络/代理`)
      }
      if (!(await depsComplete())) {
        throw new Error('npm install 完成但依赖缺失（cordis/express/tar），请检查 dist/package.json')
      }
      console.log('[dist]        依赖安装完成')
    }
  }

  if (opts.plugins) await buildClients([])

  // 5) 自带插件：打包 + 部署到发行目录（复用 pack-plugin 的校验与打包）
  if (!opts.plugins) {
    console.log('[dist] 5/6 跳过自带插件（--no-plugins）')
  } else {
    const pluginsSrc = path.join(HOST_ROOT, 'plugins')
    const names = (await fsp.readdir(pluginsSrc, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort()
    const bundled = []
    for (const name of names) {
      try {
        const pkg = JSON.parse(await fsp.readFile(path.join(pluginsSrc, name, 'package.json'), 'utf8'))
        if (pkg.tsweb?.bundled === true) bundled.push(name)
      } catch { /* 跳过无 package.json 的目录 */ }
    }
    const incoming = opts.noIncoming
      ? await fsp.mkdtemp(path.join(os.tmpdir(), 'tsweb-dist-pack-'))
      : path.join(out, 'incoming')
    const destPlugins = path.join(out, 'plugins')
    console.log(`[dist] 5/6 自带插件 ${bundled.length} 个: ${bundled.join(', ')}`)
    for (const name of bundled) {
      const pluginDir = path.join(pluginsSrc, name)
      const info = await validate(pluginDir, name, { build: false })
      const tgz = await pack(pluginDir, name, info.version, incoming)
      const dest = path.join(destPlugins, name)
      await fsp.rm(dest, { recursive: true, force: true })
      await tarExtract({ file: tgz, cwd: destPlugins })
      const size = (await fsp.stat(tgz)).size
      console.log(`         ${name.padEnd(18)} v${info.version}  ${human(size)}  → plugins/${name}/`)
    }
    if (opts.noIncoming) {
      await fsp.rm(incoming, { recursive: true, force: true }) // 干净发行：临时 tgz 不保留
    }
  }

  // 6) 内置 TsWebHost.dll（初始化向导复制到游戏服用；发行目录放在 data/resources/）
  const dllSrcCandidates = [
    path.join(HOST_ROOT, 'plugins', 'tsweb-host', 'bin', 'Release', 'net9.0', 'TsWebHost.dll'),
    path.join(HOST_ROOT, 'data', 'resources', 'TsWebHost.dll'),
  ]
  const dllDest = path.join(out, 'data', 'resources', 'TsWebHost.dll')
  let dllNote = '未找到构建产物（可稍后放入 data/resources/）'
  for (const s of dllSrcCandidates) {
    if (await exists(s)) {
      await fsp.copyFile(s, dllDest)
      dllNote = `${human((await fsp.stat(dllDest)).size)}（来源 ${path.relative(HOST_ROOT, s)}）`
      break
    }
  }
  // 已存在且未找到来源时保留原文件
  if (dllNote.startsWith('未找到') && await exists(dllDest)) {
    dllNote = `${human((await fsp.stat(dllDest)).size)}（保留原文件）`
  }
  console.log(`[dist] 6/6 TsWebHost.dll → data/resources/：${dllNote}`)

  // 启动器与说明：由本脚本统一生成（单一事实源，避免与仓库副本漂移）
  const batPath = path.join(out, 'tsweb.bat')
  await fsp.writeFile(batPath, makeBat(opts.noIncoming), 'utf8')
  const readmePath = path.join(out, 'README.md')
  await fsp.writeFile(readmePath, makeReadme(opts.noIncoming), 'utf8')
  console.log('[dist] 已生成 tsweb.bat 与 README.md（由 make-dist 统一生成，勿手改）')

  // ── 自检：独立发行不得有任何跨目录引用 ──
  const problems = []
  for (const f of ['index.js', 'loader.js', 'push.js', 'registry.js']) {
    if (!(await exists(path.join(out, 'src', f)))) problems.push(`缺少 src/${f}`)
  }
  if (!(await exists(path.join(out, 'package.json')))) problems.push('缺少 package.json')
  if (opts.deps !== 'skip') {
    // 完整形态：运行时依赖必须就位；干净形态（--deps skip）由使用端 npm install 生成
    if (!(await exists(path.join(nmDest, '@deepseek-ai', 'cordis')))) problems.push('缺少 node_modules/@deepseek-ai/cordis')
    if (!(await exists(path.join(nmDest, 'express')))) problems.push('缺少 node_modules/express')
    if (!(await exists(path.join(nmDest, 'tar')))) problems.push('缺少 node_modules/tar（打包/安装需要）')
    if (!(await exists(path.join(nmDest, 'sharp')))) problems.push('缺少 node_modules/sharp（导航图标需要）')
    if (!(await exists(path.join(nmDest, 'saxes')))) problems.push('缺少 node_modules/saxes（导航图标需要）')
  }
  if (!(await exists(path.join(out, 'plugins')))) problems.push('缺少 plugins/')
  if (!(await exists(path.join(out, 'data')))) problems.push('缺少 data/')
  if (!(await exists(path.join(out, 'data', 'resources', 'TsWebHost.dll')))) {
    problems.push('缺少 data/resources/TsWebHost.dll（初始化向导需要它下发接收端）')
  }
  if (await exists(batPath)) {
    const bat = await fsp.readFile(batPath, 'utf8')
    const bad = bat.match(/[^\r\n]*\.\.[/\\][^\r\n]*/g)
    if (bad) problems.push(`tsweb.bat 含跨目录引用: ${bad.map((s) => s.trim()).join(' | ')}`)
  }
  console.log('')
  if (problems.length > 0) {
    console.error('[dist] 自检未通过：')
    for (const p of problems) console.error('  - ' + p)
    process.exitCode = 1
    return
  }
  const nm = await fsp.stat(nmDest).then(() => true).catch(() => false)
  if (opts.deps === 'skip') {
    console.log('[dist] 自检通过：宿主源码、插件目录、数据目录齐备，启动器无跨目录引用')
    console.log('[dist] 干净发行：未含 node_modules 与 incoming/——使用端执行 npm install 后即可运行')
  } else {
    console.log('[dist] 自检通过：宿主源码、依赖、插件目录、数据目录齐备，启动器无跨目录引用')
  }

  // 可选打包（供分发；排除状态数据内容，保留空目录）
  if (opts.zip) {
    const zipPath = path.join(HOST_ROOT, 'tsweb-dist.zip')
    await fsp.rm(zipPath, { force: true })
    await tarCreate(
      { gzip: true, file: zipPath, cwd: path.dirname(out), portable: true },
      [path.basename(out)],
    )
    console.log(`[dist] 已产出 ${path.relative(process.cwd(), zipPath)}  ${human((await fsp.stat(zipPath)).size)}`)
    console.log('       注意：压缩包含 data/ 状态数据；对外分发前请自行清理敏感内容')
  }

  console.log('')
  console.log('[dist] 完成。启动：')
  console.log(`       双击 ${path.join(out, 'tsweb.bat')}`)
  console.log(`       或  cd "${out}" && node src\\index.js`)
  if (opts.deps === 'skip') {
    console.log(`       干净发行：使用端需先在本目录执行 "npm install"（安装 @deepseek-ai/cordis、express、tar、sharp、saxes）`)
  } else {
    console.log('       目录自包含，可整体拷贝到其他机器（需 Node.js >= 20.9）')
  }
}

const invokedDirectly = process.argv[1]
  && import.meta.url === pathToFileURL(process.argv[1]).href
if (invokedDirectly) {
  main().catch((err) => {
    console.error('[dist] 失败: ' + err.message)
    process.exitCode = 1
  })
}
