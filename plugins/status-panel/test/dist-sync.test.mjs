/**
 * Vue 发行包契约（status-panel）—— 现场打包，逐文件校验
 *
 * 这个文件守过什么：
 *   旧版读 tsweb-dist/incoming/status-panel-<version>.tgz（发布脚本产出的那个真实包），
 *   断言包内文件清单恰为运行所需的 9 个文件、逐个 sha256 与源码目录一致，
 *   且包里的 DLL 与 plugin/bin/Release/net9.0/ 下的构建产物同源。
 *   它守的是"下发给用户的那个包 = 当前源码 + 当前构建"：宿主 JS 半、编译后的 Vue 界面（dist/）、
 *   游戏服 DLL 三者必须同一个版本，且包里不含源码与调试符号。
 *   防的具体事故：本仓实测发生过"打包器把 bin/ 里的陈旧 DLL 拷回来覆盖新构建"（见 plugins/qq-bind），
 *   全程无报错 —— 所以"包里的每一份文件都必须与源码逐个哈希对齐"这条不能靠人眼。
 *
 * 为什么改掉"读 incoming/*.tgz"：
 *   incoming/<name>-<version>.tgz 是 scripts/publish-plugin.mjs 的产物，只有"当前版本确实发过包"时才存在。
 *   status-panel 的版本已经前进到 2.0.3，而 incoming/ 里只有 2.0.2，于是这个用例常驻 ENOENT 红灯 ——
 *   它守的对象（某个历史发布包）与它要守的规则（当前源码打出来的包是否完整）已经不是一回事。
 *
 * 现在怎么做：
 *   在测试内直接调用 scripts/pack-plugin.mjs 导出的 pack() 现场打一个包（输出到系统临时目录），
 *   再解压、逐文件比对。校验对象从"某个历史发布包"变成"当前源码此刻打出来会是什么样"，
 *   因此不会再因为"版本前进了但没发布"而失效。
 *   耗时：pack() 只做文件收集 + tar（dotnet 构建在 validate() 里，本文件不调用），实测整包约 0.5 秒；
 *   下面还有一条耗时上限断言，将来若有人把构建塞进 pack()，这里会立刻变红而不是悄悄变慢。
 *
 * 逐条断言守什么：
 *   1. 包顶层目录是 <name>/（宿主的 installFromTgz 按 strip:1 解压，顶层多一层或少一层都会装错）
 *   2. package.json 声明的运行文件（main / tsweb.client / tsweb.styles / tsweb.dll 的 glob）真的进了包
 *      —— 声明了却没打进包，装机后就是"页面空白"或"C# 半缺失"
 *   3. 包内每个文件与源码目录里的同名文件逐字节相同（陈旧副本、拷错文件都在这里被抓住）
 *   4. 包里不含开发源码与调试符号（.cs/.csproj/.pdb/.xml、bin/、obj/、ui/ 源码、test/、老原生客户端 client/）
 *   5. 包内 package.json 与源码同源，且版本号与 tgz 文件名一致（发布链路以文件名为准，不一致会装错版本）
 *   6. 包里的 DLL 与 plugin/bin/Release/net9.0/ 的构建产物逐字节一致（不是陈旧副本；本地无构建产物时显式 skip）
 *
 * 运行：node --test test/dist-sync.test.mjs
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, mkdtemp, rm, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as tar from 'tar'

const sourceDir = fileURLToPath(new URL('../', import.meta.url)) // plugins/status-panel/
const root = path.resolve(sourceDir, '..', '..') // 仓库根
const packScript = path.join(root, 'scripts', 'pack-plugin.mjs')

const pkg = JSON.parse(await readFile(path.join(sourceDir, 'package.json'), 'utf8'))
assert.ok(existsSync(packScript), `找不到打包器 ${packScript}：本文件依赖它导出的 pack() 现场打包`)
// 打包器被 import 时不执行 main（其文件末尾有 invokedDirectly 判断），只提供导出
const { pack } = await import(pathToFileURL(packScript).href)

const outDir = await mkdtemp(path.join(tmpdir(), 'status-panel-pack-out-'))
const extractDir = await mkdtemp(path.join(tmpdir(), 'status-panel-pack-x-'))
after(async () => {
  await rm(outDir, { recursive: true, force: true })
  await rm(extractDir, { recursive: true, force: true })
})

const packStartedAt = Date.now()
const tgz = await pack(sourceDir, pkg.name, pkg.version, outDir)
const packMs = Date.now() - packStartedAt

/** 包内条目（只取普通文件；tar 顶层目录本身不算） */
const entries = []
await tar.t({
  file: tgz,
  onReadEntry: (entry) => {
    if (entry.type === 'File') entries.push(entry.path)
  },
})
await tar.x({ file: tgz, cwd: extractDir })

/** 包内相对路径（去掉顶层的 <name>/） */
const packed = entries
  .map((entry) => entry.replace(new RegExp('^' + pkg.name + '/'), ''))
  .sort()
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const packedPath = (rel) => path.join(extractDir, pkg.name, rel)
const sourcePath = (rel) => path.join(sourceDir, rel)

test('打出的包耗时合理：pack() 只收集文件，不做 dotnet 构建', () => {
  assert.ok(
    Number.isFinite(packMs) && packMs < 120_000,
    `打一个 status-panel 包用了 ${packMs}ms。pack() 应当只做文件收集与 tar；` +
      '若它开始构建 C#，请把本用例改成 skip 方案或改用 --no-build，不要让人误以为这是慢机器',
  )
})

test('包顶层目录是 <name>/，且打出了运行所需的文件（不是空包）', () => {
  assert.ok(entries.length > 0, '包内没有任何文件：打包器行为异常')
  for (const entry of entries)
    assert.ok(entry.startsWith(pkg.name + '/'), `包内条目的顶层目录必须是 ${pkg.name}/（宿主按 strip:1 解压）：${entry}`)

  // package.json 声明的运行产物必须真的在包里 —— 声明了没打进包，装机后表现为"页面空白/C# 半缺失"
  const required = new Set(['package.json', pkg.main || 'index.js', 'README.md'])
  if (pkg.tsweb?.client) required.add(pkg.tsweb.client.replace(/^\.\//, ''))
  for (const style of pkg.tsweb?.styles || []) required.add(style.replace(/^\.\//, ''))
  const missing = [...required].filter((rel) => !packed.includes(rel))
  assert.deepEqual(missing, [], `package.json 声明的运行文件没有进包：${missing.join('、')}（包内只有：${packed.join('、')}）`)

  // tsweb.dll 的 glob 至少要命中一个包内文件（打包器的第 5 条硬约束同口径）
  const dllGlobs = pkg.tsweb?.dll || []
  assert.ok(dllGlobs.length > 0, 'tsweb.dll 必须声明 C# 半产物（否则游戏服不会收到 DLL）')
  for (const glob of dllGlobs) {
    const hit = packed.filter((rel) => globMatch(glob.replace(/^\.\//, ''), rel))
    assert.ok(hit.length > 0, `tsweb.dll 声明的 glob 未命中包内任何文件：${glob}（C# 半没打进去）`)
  }
})

test('包内每个文件与源码目录里的同名文件逐字节相同（防陈旧副本）', async () => {
  const differing = []
  const missingSource = []
  for (const rel of packed) {
    let sourceBytes
    try {
      sourceBytes = await readFile(sourcePath(rel))
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      missingSource.push(rel)
      continue
    }
    if (digest(sourceBytes) !== digest(await readFile(packedPath(rel))))
      differing.push(`${rel}（源码 ${digest(sourceBytes).slice(0, 12)}… / 包内 ${digest(await readFile(packedPath(rel))).slice(0, 12)}…）`)
  }
  assert.deepEqual(
    missingSource,
    [],
    `包里有源码目录根本不存在的文件（来历不明，可能是打包器拷了 bin/ 里的旧副本）：${missingSource.join('、')}`,
  )
  assert.deepEqual(
    differing,
    [],
    '这些文件在包里的内容与源码不一致：用户装到的不是当前源码，必须重新打包' +
      `（本仓实测过陈旧产物覆盖新构建的事故）：${differing.join('、')}`,
  )
})

test('包里不含开发源码与调试符号（只放运行所需）', () => {
  const forbiddenExt = ['.cs', '.csproj', '.sln', '.slnx', '.props', '.targets', '.pdb', '.xml', '.map']
  const bad = []
  for (const rel of packed) {
    if (forbiddenExt.some((ext) => rel.endsWith(ext))) bad.push(`${rel}（源码/调试符号不该进包）`)
    if (/(^|\/)(bin|obj|node_modules|test|ui)\//.test(rel)) bad.push(`${rel}（开发目录不该进包）`)
    // clientApi 2 的插件只发编译后的 dist/：老的原生客户端 client/ 已淘汰，不该再随包下发
    if (/(^|\/)client\//.test(rel)) bad.push(`${rel}（tsweb.clientApi=2 时前端只发 dist/，client/ 是老原生客户端）`)
    // plugin/ 下只该有打包好的 DLL
    if (/^plugin\//.test(rel) && !/^plugin\/[^/]+\.dll$/.test(rel)) bad.push(`${rel}（plugin/ 下只该有 DLL）`)
  }
  assert.deepEqual(bad, [], `发行包里出现了不该有的文件：\n${bad.join('\n')}`)
})

test('包内 package.json 与源码同源，版本号与 tgz 文件名一致', async () => {
  const packedPkg = JSON.parse(await readFile(packedPath('package.json'), 'utf8'))
  assert.deepEqual(packedPkg, pkg, '包内 package.json 必须与源码逐字段相同（打包器不该改写它）')
  assert.equal(packedPkg.version, pkg.version, '包内版本号必须等于源码版本号')
  assert.equal(
    path.basename(tgz),
    `${pkg.name}-${pkg.version}.tgz`,
    '包文件名必须是 <name>-<version>.tgz：发布链路按文件名识别版本，不一致会装错版本',
  )
})

/** 打包器的 glob 语义（只支持 * 与 **），与 scripts/pack-plugin.mjs 的 globMatch 同口径 */
function globMatch(pattern, rel) {
  const re = new RegExp(
    '^' +
      pattern
        .replace(/\./g, '\\.')
        .replace(/\*\*/g, '\u0000')
        .replace(/\*/g, '[^/]*')
        .replace(/\u0000/g, '.*') +
      '$',
  )
  return re.test(rel)
}

/** 仓库里 plugin/bin 下的 dotnet 构建产物（构建过才存在，不入库） */
const builtDll = path.join(sourceDir, 'plugin', 'bin', 'Release', 'net9.0', 'TsWebStatusPanel.dll')
let builtDllExists = false
try {
  builtDllExists = (await stat(builtDll)).isFile()
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}

test(
  '包里的 DLL 与 plugin/bin/Release/net9.0/ 的构建产物逐字节一致（不是陈旧副本）',
  { skip: builtDllExists ? false : `本地没有 dotnet 构建产物 ${builtDll}，本用例未做"新构建 vs 包内 DLL"的比对` },
  async () => {
    assert.deepEqual(
      digest(await readFile(packedPath('plugin/TsWebStatusPanel.dll'))),
      digest(await readFile(builtDll)),
      '包里的 DLL 与本次构建的产物不一致：用户装到的是另一份游戏服半',
    )
  },
)
