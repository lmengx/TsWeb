#!/usr/bin/env node
/**
 * TSWeb 插件发布器（源码目录 -> 市场仓库的发行包 + 索引）
 *
 * 与 pack-plugin.mjs 的分工：
 *   pack-plugin.mjs  只负责"打包"（产出 tgz，自带插件顺手解到发行目录）
 *   本脚本           负责"上架"（把 tgz 放进市场仓库 packages/，并用包内元数据重建 market.json）
 *
 * 市场仓库只存**发行包与元数据，不存源码**：
 *   tsweb-plugins/
 *   ├── market.json                 索引（由本脚本从 packages/*.tgz 的 package.json 自动生成）
 *   ├── packages/<name>-<ver>.tgz   发行包（顶层 <name>/，含 package.json/index.js/client//plugin/*.dll）
 *   └── README.md
 * 生成方向单一：事实源是各插件 package.json + 已放入 packages/ 的包，索引永远由脚本重算。
 *
 * 用法：
 *   node scripts/publish-plugin.mjs <name> [<name>...]     发布指定插件
 *   node scripts/publish-plugin.mjs --all-market           发布全部可上架插件
 *                                                          （tsweb.bundled !== true，或显式 tsweb.publish === true）
 *   node scripts/publish-plugin.mjs --reindex              不打包，只按现有 packages/ 重建 market.json
 * 选项：
 *   --market <dir>   市场仓库目录（默认 <父目录>/tsweb-plugins，或环境变量 TSWEB_MARKET_DIR）
 *   --src <dir>      源码目录（默认 ./plugins）
 *   --no-build       跳过 C# 构建
 *   --keep-all       索引里保留同一插件的全部历史版本（默认只收录最高版本；任何情况下都不删除 packages/ 内的包）
 *   --allow-republish 允许用不同的内容覆盖已发布的同一版本（默认拒绝：同一版本号视为不可变）
 *   --dry-run        只打印将要做的事，不写**市场仓库内**的任何文件（含不创建 packages/）
 *                    注意仍会跑 C# 构建（dotnet build 会写 plugins/<name>/plugin/bin|obj 并把 DLL 复制进 plugin/）
 *
 * 发布分三阶段，保证不会留下"包已换、索引未更新"的不一致：
 *   1) 全部目标先打包 + 校验（任何失败都发生在改动 packages/ 之前）
 *   2) 同版本不可变检查通过后，才把包复制进 packages/
 *   3) 重建索引前逐条复核"索引 sha256/size == 磁盘文件"，再用临时文件 + rename 原子替换 market.json
 *
 * 同版本判定的口径是**包内容**（tgz 内各文件的路径 + 内容摘要），不是 tgz 字节：
 * 打包器启用 noMtime 之后，同一版本即使源码未改，产出的字节也不同（PAX 头少了 mtime 字段）。
 * 因此"内容未变"的已发布包会被安静跳过、原样保留；只有内容真变了才会被拒（除非 --allow-republish）。
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { HOST_ROOT, pack, readPackageFromTgz, sha256, tarList, validate } from './pack-plugin.mjs'

const DEFAULT_MARKET_DIR = process.env.TSWEB_MARKET_DIR
  || path.resolve(HOST_ROOT, '..', 'tsweb-plugins')

function parseArgs(argv) {
  const names = []
  const opts = {
    allMarket: false,
    reindex: false,
    keepAll: false,
    allowRepublish: false,
    dryRun: false,
    build: true,
    src: path.join(HOST_ROOT, 'plugins'),
    market: DEFAULT_MARKET_DIR,
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--all-market') opts.allMarket = true
    else if (a === '--reindex') opts.reindex = true
    else if (a === '--keep-all') opts.keepAll = true
    else if (a === '--allow-republish') opts.allowRepublish = true
    else if (a === '--dry-run') opts.dryRun = true
    else if (a === '--no-build') opts.build = false
    else if (a === '--src') opts.src = path.resolve(argv[++i])
    else if (a === '--market') opts.market = path.resolve(argv[++i])
    else if (a.startsWith('--')) throw new Error('未知选项: ' + a)
    else names.push(a)
  }
  return { names, opts }
}

function human(bytes) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / 1024 / 1024).toFixed(2) + ' MB'
}

export function findMissingReleaseNotes(planned, packagesDir) {
  return planned
    .filter(({ name, version, releaseNotes }) =>
      !fs.existsSync(path.join(packagesDir, `${name}-${version}.tgz`))
      && (typeof releaseNotes !== 'string' || !releaseNotes.trim()))
    .map(({ name, version }) => `${name}@${version}`)
}

/** 从市场仓库的 git origin 推断 repo 标识（owner/name），失败则用占位 */
function repoIdentity(marketDir) {
  try {
    const cfg = fs.readFileSync(path.join(marketDir, '.git', 'config'), 'utf8')
    const m = /\[remote\s+"origin"\][\s\S]*?url\s*=\s*(\S+)/m.exec(cfg)
    if (m) {
      const r = /(?:github\.com[:/]|gitee\.com[:/]|git@[^:]+:)([^/]+\/[^/.]+?)(?:\.git)?$/.exec(m[1].trim())
      if (r) return r[1]
    }
  } catch { /* 未初始化 git */ }
  return 'owner/tsweb-plugins'
}

/** 版本号解析成可比较数组 + pre 标记（与 registry 的 compareVersions 同语义） */
function versionParts(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/.exec(String(v || '').trim())
  if (!m) return null
  return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] || '' }
}

function cmpVersion(a, b) {
  const pa = versionParts(a)
  const pb = versionParts(b)
  if (!pa || !pb) return String(a).localeCompare(String(b))
  for (let i = 0; i < 3; i++) if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] - pb.nums[i]
  if (pa.pre === pb.pre) return 0
  if (!pa.pre) return 1
  if (!pb.pre) return -1
  return pa.pre.localeCompare(pb.pre)
}

/** 扫描 packages/ 下的全部 tgz，读取包内 package.json，生成索引条目
 *  allowMissing 只给 --dry-run 用（它不写任何文件，允许目录尚不存在） */
async function indexPackages(marketDir, { allowMissing = false } = {}) {
  const pkgDir = path.join(marketDir, 'packages')
  /**
   * 读不到 packages/ 时必须**报错**，不能当成"一个包都没有"：
   * 稀疏检出 / 误删 / --market 指到结构不对的目录时，静默返回空数组会把整个
   * market.json 清成 `packages: []` 并把 repo 写成占位值，还以退出码 0 收场。
   */
  let dirents
  try {
    dirents = await fsp.readdir(pkgDir)
  } catch (err) {
    if (allowMissing) return { all: [], latest: new Map() }
    throw new Error(
      `无法读取 ${pkgDir}：${err.message}\n` +
      `  拒绝重建索引（否则会把 market.json 清空）。请检查 --market 指向的目录，或先 git pull --recurse`)
  }
  const files = dirents
    .filter((f) => f.toLowerCase().endsWith('.tgz'))
    .sort()

  const all = []
  const unparsable = []
  for (const file of files) {
    const abs = path.join(pkgDir, file)
    const buf = await fsp.readFile(abs)
    let pkg
    try {
      pkg = await readPackageFromTgz(abs)
    } catch (err) {
      /**
       * 解析不了的包不能只 warn 后跳过：索引会**静默少一个插件**（陈旧索引里那条
       * 指向本文件的记录随之消失），而 assertIndexMatchesDisk 只校验"索引 ⊆ 磁盘"
       * 这一个方向，抓不到"磁盘有包、索引里没有"。非 --dry-run 时一律拒绝重建。
       */
      unparsable.push(`${file}: ${err.message}`)
      continue
    }
    const dll = Array.isArray(pkg.tsweb?.dll) ? pkg.tsweb.dll : (pkg.tsweb?.dll ? [pkg.tsweb.dll] : [])
    all.push({
      name: pkg.name,
      version: pkg.version || '0.0.0',
      displayName: typeof pkg.displayName === 'string' ? pkg.displayName.trim() : undefined,
      description: pkg.description || '',
      // 版本级更新说明：从发行包 package.json 原样透传；旧包缺字段时继续留空。
      releaseNotes: typeof pkg.releaseNotes === 'string' && pkg.releaseNotes.trim() ? pkg.releaseNotes.trim() : undefined,
      author: pkg.author || null,
      // 分类标签：插件在 package.json 里用 tsweb.tags 声明，取值受 pack-plugin.mjs 的
      // ALLOWED_TAGS 闭集约束（六类，打包时已硬校验），索引原样透传供市场页筛选
      tags: Array.isArray(pkg.tsweb?.tags) ? pkg.tsweb.tags.filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim()) : [],
      bundled: pkg.tsweb?.bundled === true,
      hasClient: Boolean(pkg.tsweb?.client),
      accessApi: pkg.tsweb?.accessApi,
      clientApi: pkg.tsweb?.clientApi,
      receiverProtocol: pkg.tsweb?.receiverProtocol,
      dll,
      // 插件依赖（市场安装时缺依赖先弹窗确认再下载）。
      // 打包器已校验过，但索引也可能从 packages/*.tgz 之外的来源重建（--reindex），
      // 这里按插件名白名单再过滤一次，坏条目进不了索引。
      requires: Array.isArray(pkg.tsweb?.requires)
        ? [...new Set(pkg.tsweb.requires.filter((d) => typeof d === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(d.trim())).map((d) => d.trim()))]
        : [],
      // DLL 下发模式（三态，缺省 all）：all=自动下发所有 enabled 服务器 / ask=安装时弹窗让用户选 / manual=全程静默不下发
      deploy: ['all', 'ask', 'manual'].includes(pkg.tsweb?.deploy) ? pkg.tsweb.deploy : 'all',
      url: 'packages/' + file,
      sha256: sha256(buf),
      size: buf.length,
      publishedAt: fs.statSync(abs).mtime.toISOString(),
      _file: file,
    })
  }

  /**
   * 解析不了的包一律拒绝重建索引（--dry-run 只提示不阻断：它本来就不写文件）。
   * 放在这里而不是上面循环里，是为了把**全部**问题文件一次报出来。
   */
  if (unparsable.length > 0) {
    const detail = unparsable.map((u) => `  ${u}`).join('\n')
    if (!allowMissing) {
      throw new Error(
        `packages/ 内有 ${unparsable.length} 个无法解析的包，拒绝重建索引（否则索引会静默少掉对应插件）：\n${detail}\n` +
        `  请把这几个文件移出 packages/ 或重新打包后再试`)
    }
    console.warn(`  [warn] --dry-run：忽略 ${unparsable.length} 个无法解析的包\n${detail}`)
  }

  // 每个插件只保留最高版本（--keep-all 时全留；旧包文件仍在磁盘上，可手工恢复）
  const latest = new Map()
  for (const e of all) {
    const cur = latest.get(e.name)
    if (!cur || cmpVersion(e.version, cur.version) > 0) latest.set(e.name, e)
  }
  return { all, latest }
}

function buildMarketJson({ repo, entries, keepAll, delisted }) {
  return {
    schema: 2,
    repo,
    branch: 'main',
    updated: new Date().toISOString(),
    ...(delisted.size ? { delisted: [...delisted] } : {}),
    /**
     * 下载基址候选（按顺序尝试，失败自动切换；{repo}/{branch} 由客户端替换）。
     *
     * 注：市场插件**不读这个字段**（它用自己代码里的 MIRRORS 常量 + 本地 config.mirrorOrder），
     * 这里只为索引可读性保留。
     *
     * GitHub 与 gh-proxy 已于 2026-10-30 弃用：raw.githubusercontent.com 在国内解析到黑洞地址，
     * gh-proxy 只是它的公共前缀代理（同一上游、同一失败）。Gitee 镜像更早就因为 CI 从未实现而移除。
     * 现在唯一来源是自建 R2 直链。
     */
    mirrors: [
      { id: 'cloudflare', base: 'https://cdn.plugin.tlry.me' },
    ],
    /** 发行包索引：一条 = 一个插件的当前版本（keepAll 时含历史版本） */
    packages: entries.map((e) => ({
      name: e.name,
      version: e.version,
      ...(e.displayName ? { displayName: e.displayName } : {}),
      description: e.description,
      ...(e.releaseNotes ? { releaseNotes: e.releaseNotes } : {}),
      author: e.author,
      tags: e.tags || [],
      bundled: e.bundled,
      hasClient: e.hasClient,
      accessApi: e.accessApi,
      clientApi: e.clientApi,
      receiverProtocol: e.receiverProtocol,
      dll: e.dll,
      requires: e.requires || [],
      deploy: e.deploy || 'all',
      url: e.url,
      sha256: e.sha256,
      size: e.size,
      publishedAt: e.publishedAt,
    })),
  }
}

/**
 * 包**内容**摘要：对 tgz 内每个文件的"路径 + 内容 sha256"排序后再取摘要，不含任何打包元数据。
 *
 * 为什么不能直接拿 tgz 的 sha256 当"内容是否变化"的判据：打包器加上 noMtime 之后，
 * 同一个版本即使源码一个字节没改，产出的字节也不同（PAX 头里少一个 mtime 字段）。
 * 实测 online-stats@0.2.0 重打后 tgz 由 8704d32e… 变成 1938ad97…，但解包后 4 个内层
 * 文件逐字节 sha256 完全一致。若比字节，--all-market 会把每个已发布插件都误判成
 * "要用不同内容覆盖同一版本"而在第一个冲突上整批中止（连带挡住本批真正要发布的插件）。
 */
async function packageContentDigest(tgzPath) {
  const items = []
  await tarList({
    file: tgzPath,
    onReadEntry: (entry) => {
      if (entry.type !== 'File') return
      const h = createHash('sha256')
      entry.on('data', (c) => h.update(c))
      entry.on('end', () => items.push(`${String(entry.path).replace(/\\/g, '/')}:${h.digest('hex')}`))
    },
  })
  items.sort()
  return sha256(Buffer.from(items.join('\n'), 'utf8'))
}

/** 写索引前的自检：索引里每条的 sha256/size 必须与磁盘上的包逐字节一致。
 *  这是"发布非原子"（包已换、索引未更新）的最后一道闸：不一致就宁可不写索引。 */
async function assertIndexMatchesDisk(marketDir, market) {
  for (const e of market.packages || []) {
    const abs = path.join(marketDir, e.url.split('/').join(path.sep))
    let buf
    try {
      buf = await fsp.readFile(abs)
    } catch (err) {
      throw new Error(`索引引用了不存在的包 ${e.url}：${err.message}\n  拒绝写入 market.json`)
    }
    const got = sha256(buf)
    if (got !== e.sha256 || buf.length !== e.size) {
      throw new Error(
        `索引与磁盘不一致 ${e.url}：索引 sha256=${String(e.sha256).slice(0, 16)}… size=${e.size}，` +
        `磁盘 sha256=${got.slice(0, 16)}… size=${buf.length}\n  拒绝写入 market.json`)
    }
  }
}

async function main(argv = process.argv.slice(2)) {
  const { names, opts } = parseArgs(argv)

  if (!fs.existsSync(opts.market)) {
    throw new Error(`市场仓库目录不存在: ${opts.market}\n  先克隆: git clone https://github.com/lmengx/tsweb-plugins.git`)
  }
  const packagesDir = path.join(opts.market, 'packages')
  const marketPath = path.join(opts.market, 'market.json')
  const previous = await fsp.readFile(marketPath, 'utf8').then(JSON.parse).catch(error => {
    if (error.code === 'ENOENT') return {}
    throw error
  })
  if (previous.delisted != null && (!Array.isArray(previous.delisted) || previous.delisted.some(name => typeof name !== 'string'))) {
    throw new Error('market.json 的 delisted 必须是插件 ID 列表')
  }
  const delisted = new Set(previous.delisted || [])

  /**
   * --reindex 的语义是"只重建索引"。它与插件名或 --all-market 同用时会悄悄回到完整
   * 打包链路（含 dotnet 构建与对 packages/ 的覆盖写入），与文档承诺相反，所以直接拒绝。
   * 注意 --all-market 必须一起挡：它会把 targets 从空展开成全部插件，绕过"只挡插件名"的检查。
   */
  if (opts.reindex && (names.length > 0 || opts.allMarket)) {
    throw new Error('--reindex 不接受插件名或 --all-market：它只按现有 packages/ 重建索引。要重新打包请去掉 --reindex')
  }
  // --dry-run 承诺"不写任何文件"，因此连 packages/ 目录也不创建
  if (!opts.reindex && !opts.dryRun) await fsp.mkdir(packagesDir, { recursive: true })

  // 目标插件列表
  let targets = names
  if (targets.length === 0 && opts.allMarket) {
    targets = fs.readdirSync(opts.src, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .filter((n) => {
        try {
          const pkg = JSON.parse(fs.readFileSync(path.join(opts.src, n, 'package.json'), 'utf8'))
          /**
           * 自带插件（bundled=true，如 market 自身）默认不进市场索引——
           * 但 `tsweb.publish: true` 可显式要求上架，用于插件市场自举更新。
           * 注意：入选后**不会再被下游排除**。早先打包循环里另有一道
           * `bundled === true && !names.includes(name)` 判定，会把这里特意放行的
           * publish:true 插件又踢掉，于是 --all-market 永远漏掉 market 自身
           * （"从来没人发布过 market"的成因）。那道判定已删除，显式点名与
           * --all-market 现在都放行 publish:true。
           */
          return pkg.tsweb?.publish === true || pkg.tsweb?.bundled !== true
        } catch { return false }
      })
      .sort()
  }
  if (names.some(name => delisted.has(name))) throw new Error('插件已下架；重新上架前请先更新 market.json 的 delisted 列表')
  targets = targets.filter(name => !delisted.has(name))

  console.log(`[publish] 市场仓库: ${opts.market}`)
  console.log(`[publish] 源码目录: ${opts.src}`)
  if (!opts.reindex) console.log(`[publish] 目标插件: ${targets.join(', ') || '(无)'}`)
  console.log('')

  const staging = await fsp.mkdtemp(path.join(os.tmpdir(), 'tsweb-publish-'))
  try {
    // ── 阶段 1：全部打包 + 校验（任何失败都发生在改动 packages/ 之前）──
    const planned = []
    for (const name of targets) {
      const pluginDir = path.join(opts.src, name)
      if (!fs.existsSync(pluginDir)) {
        console.error(`  跳过 ${name}: 目录不存在`)
        continue
      }
      console.log(`== ${name} ==`)
      const info = await validate(pluginDir, name, opts)
      const tgz = await pack(pluginDir, name, info.version, staging)
      const buf = await fsp.readFile(tgz)
      const digest = sha256(buf)
      console.log(`  打包 ${path.basename(tgz)}  ${human(buf.length)}  sha256=${digest.slice(0, 16)}…`)
      planned.push({ name, version: info.version, releaseNotes: info.pkg.releaseNotes, tgz, digest, size: buf.length })
    }

    // ── 阶段 2：同版本不可变检查（先一次性判定完，再动 packages/）──
    // 同一版本号一旦发布过就不能改内容：已装用户既拿不到 update（非向前版本被拒），
    // 拿到旧缓存字节的一方还会 sha256 校验失败，等于把该插件打死。
    // 判定用**内容摘要**而不是 tgz 字节：noMtime 迁移会让同一内容产出不同字节
    // （见 packageContentDigest 的注释），比字节会把每个已发布插件都误判成冲突。
    const writes = []
    const conflicts = []
    for (const p of planned) {
      const target = path.join(packagesDir, `${p.name}-${p.version}.tgz`)
      if (fs.existsSync(target)) {
        const cur = sha256(await fsp.readFile(target))
        let sameContent = cur === p.digest
        if (!sameContent) {
          const [curDigest, newDigest] = await Promise.all([
            packageContentDigest(target),
            packageContentDigest(p.tgz),
          ])
          sameContent = curDigest === newDigest
        }
        if (sameContent) {
          console.log(cur === p.digest
            ? `  ${p.name}@${p.version} 已发布且内容一致，跳过（幂等）`
            : `  ${p.name}@${p.version} 已发布、包内容未变，跳过（仅打包字节不同：保留已发布版本，不重写）`)
          continue
        }
        if (!opts.allowRepublish) {
          conflicts.push({ ...p, cur, target })
          continue
        }
        console.warn(`  [警告] --allow-republish：覆盖已发布的 ${p.name}@${p.version}（已装用户将无法自动更新到它）`)
      }
      writes.push({ ...p, target })
    }
    const missingReleaseNotes = findMissingReleaseNotes(planned, packagesDir)
    if (missingReleaseNotes.length > 0) {
      throw new Error(
        `新版本必须在 package.json 顶层填写非空 releaseNotes：\n` +
        missingReleaseNotes.map((name) => `  ${name}`).join('\n') +
        `\n  已发布的旧版本无需补写；--reindex 不要求历史包提供该字段`)
    }
    /**
     * 冲突一次性全部报出来，而不是在第一个上就抛：整批中止是刻意的（不允许
     * "一半包已换、一半没换"的中间态），但只报第一个会让人反复重跑才知道要升哪几个版本。
     */
    if (conflicts.length > 0) {
      throw new Error(
        `拒绝覆盖已发布的同版本包（内容确实变了，共 ${conflicts.length} 个）：\n` +
        conflicts.map((c) => `  ${c.name}@${c.version}  已发布 sha256=${c.cur.slice(0, 16)}…  本次 sha256=${c.digest.slice(0, 16)}…`).join('\n') +
        `\n  请把 package.json 的 version 升一位后重发；确需原地替换请加 --allow-republish\n` +
        `  （并为已装用户准备好手工卸载重装的说明）`)
    }

    if (opts.dryRun) {
      for (const w of writes) console.log(`  --dry-run：将写入 ${path.relative(opts.market, w.target)}`)
    } else {
      for (const w of writes) {
        await fsp.copyFile(w.tgz, w.target)
        console.log(`  已放入 ${path.relative(opts.market, w.target)}`)
      }
    }
    console.log('')

    // ── 阶段 3：基于 packages/ 内的包重建索引，保留已下架名单 ──
    const { all, latest } = await indexPackages(opts.market, { allowMissing: opts.dryRun })
    const entries = (opts.keepAll ? all : [...latest.values()]).filter(entry => !delisted.has(entry.name))
    // 同名多版本并存时（--keep-all）高版本必须排在前面：客户端 findEntry 取首个匹配，
    // 按文件名升序会让 0.1.0 排在 0.2.0 前面，新装机器反而装到最旧版本。
    entries.sort((a, b) => a.name.localeCompare(b.name) || cmpVersion(b.version, a.version))

    const market = buildMarketJson({ repo: repoIdentity(opts.market), entries, keepAll: opts.keepAll, delisted })
    if (opts.dryRun) {
      console.log(`[publish] --dry-run：将写入 market.json（${entries.length} 条）`)
    } else {
      // 写索引前自检：索引里的 sha256/size 必须逐条等于磁盘文件，否则宁可不写
      await assertIndexMatchesDisk(opts.market, market)
      const tmpPath = marketPath + '.tmp'
      try {
        await fsp.writeFile(tmpPath, JSON.stringify(market, null, 2) + '\n', 'utf8')
        await fsp.rename(tmpPath, marketPath) // 同目录 rename：原子替换，不会留下半截索引
      } catch (err) {
        // 别把临时文件留给下一步的 `git add -A` 误提交
        await fsp.rm(tmpPath, { force: true }).catch(() => {})
        throw err
      }
      console.log(`[publish] 已重建 ${path.relative(process.cwd(), marketPath)}（${entries.length} 条，仓库 ${market.repo}）`)
    }
    for (const e of entries) {
      console.log(`  ${e.name.padEnd(18)} ${e.version.padEnd(8)} ${human(e.size).padStart(9)}  dll=${e.dll.length}  bundled=${e.bundled}`)
    }
    if (all.length !== entries.length) {
      console.log(`  （packages/ 内共 ${all.length} 个包，索引仅收录每个插件的最高版本）`)
    }
    console.log('')
    // --dry-run 没有真的写入任何东西，别给出"下一步 git add/commit/push"的误导
    if (opts.dryRun) {
      console.log('[publish] （--dry-run：以上均为预演，市场仓库未被修改）')
    } else {
      console.log('[publish] 下一步：cd ' + path.relative(process.cwd(), opts.market) + ' && git add -A && git commit -m "release: ..." && git push')
    }
  } finally {
    await fsp.rm(staging, { recursive: true, force: true })
  }
}

const invokedDirectly = process.argv[1]
  && import.meta.url === pathToFileURL(process.argv[1]).href
if (invokedDirectly) {
  main().catch((err) => {
    console.error('[publish] 失败: ' + err.message)
    process.exitCode = 1
  })
}
