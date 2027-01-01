/**
 * 发行包同步测试（task-scheduler）—— 现场打包，逐文件校验
 *
 * 这个文件守过什么（旧版，已失效）：
 *   旧版守的是 tsweb-dist-lite/plugins/task-scheduler/ 这份"手工同步出来的发行副本"：
 *   ① 源码目录里的每个文件在发行目录里都有一份逐字节相同的副本
 *   ② 发行目录里不得有源码目录没有的多余文件
 *   ③ 发行目录里不得出现 bin/ obj/ 这类构建中间产物
 *   ④ 关键文件（package.json / index.js / client/task-scheduler.js / plugin/TaskScheduler.dll）确实在发行目录里
 *   它防的事故是"改完源码忘了同步、只同步了一半"——本地能跑，装到用户机器上是旧文件。
 *
 * 为什么对象消失了：
 *   tsweb-dist-lite/ 这一层发行目录已废弃（git ls-files 里只剩下 tsweb-dist/README.md 与 tsweb-dist/tsweb.bat，
 *   发行目录里的插件改由"tgz 包 + 解压到 <发行目录>/plugins/<name>/"产生，见 scripts/pack-plugin.mjs 的
 *   unpackToDist）；前端也不再是手写的 client/task-scheduler.js —— 现在的界面由 scripts/build-client.mjs
 *   把 ui/ 源码（Vue）编译进 plugins/task-scheduler/dist/，package.json 的 tsweb.client 指向 ./dist/index.js。
 *   于是旧版 5 个用例全部常驻 skip（发行目录不存在），等于"永远不验证也不报错"。
 *
 * 现在怎么做：
 *   不再读某份磁盘上的发行副本，而是在测试内直接调用 scripts/pack-plugin.mjs 导出的 pack() 现场打一个包
 *   （输出到系统临时目录），再解压、逐文件比对。校验对象从"某个历史副本"变成"当前源码此刻打出来会是什么样"，
 *   因此不会再因为目录搬家而失效。pack() 只做文件收集 + tar（dotnet 构建与 Vue 打包都在 validate() 里，
 *   本文件不调用），实测打一个包不到 1 秒；下面有一条耗时上限断言，将来若有人把构建塞进 pack()，这里会立刻变红。
 *
 * 逐条断言守什么：
 *   1. 包顶层目录是 <name>/（宿主的 installFromTgz 按 strip:1 解压，顶层多一层或少一层都会装错）
 *   2. package.json 声明的运行文件（main / tsweb.client 指向的编译产物 / tsweb.styles / tsweb.dll 的 glob）
 *      真的进了包 —— 声明了却没打进包，装机后就是"页面空白"或"C# 半缺失"
 *   3. 包内每个文件与源码目录里的同名文件逐字节相同（陈旧副本、拷错文件都在这里被抓住）
 *   4. 包内文件清单与打包器的收集规则（collectFiles）严格一致：该收的都收了，没有静默剔除、也没有多出来的
 *   5. 包里不含开发源码与调试符号（.cs/.csproj/.pdb/.xml、bin/、obj/、ui/ 源码、test/、老原生客户端 client/）
 *   6. 包里的 DLL 与 plugin/bin/Release/net9.0/ 的构建产物逐字节一致（不是陈旧副本；本地无构建产物时显式 skip）
 *   7. 包内 package.json 与源码同源，版本号与 tgz 文件名一致（发布链路以文件名为准）
 *   另有一条自检用例：拿合成目录喂给逐文件比对函数，证明"内容不同"与"包里多出文件"两个分支真的会报差异
 *   （防住第 3 条断言因"两边本来就是同一份文件"而看似通过、实则空转）。
 *
 * 产物缺失时怎么处理：
 *   dist/ 与 plugin/bin/ 是 .gitignore 的构建产物。缺它们时**不做**"断言为真"的伪装：
 *   dist/ 缺失会让"声明文件进包"直接失败并给出重新构建的命令，plugin/bin/ 缺失则显式 skip 并说明原因。
 *
 * 运行：node --test test/dist-sync.test.mjs
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile, mkdir, mkdtemp, rm, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as tar from 'tar'
// 打包器被 import 时不执行 main（其文件末尾有 invokedDirectly 判断），只提供导出
import { pack, collectFiles } from '../../../scripts/pack-plugin.mjs'

const sourceDir = fileURLToPath(new URL('../', import.meta.url)) // plugins/task-scheduler/
const root = path.resolve(sourceDir, '..', '..') // 仓库根

const pkg = JSON.parse(await readFile(path.join(sourceDir, 'package.json'), 'utf8'))

const outDir = await mkdtemp(path.join(tmpdir(), 'task-scheduler-pack-out-'))
const extractDir = await mkdtemp(path.join(tmpdir(), 'task-scheduler-pack-x-'))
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
const packedRoot = path.join(extractDir, pkg.name)
const packedPath = (rel) => path.join(packedRoot, rel)
/** package.json 里的 "./x/y" 形式统一成包内相对路径 "x/y" */
const stripDot = (rel) => String(rel).replace(/^\.\//, '')

test('打包只做文件收集与 tar（不在这条链路上跑 dotnet / Vue 构建），且打出的是非空包', () => {
  assert.ok(
    Number.isFinite(packMs) && packMs < 120_000,
    `打一个 ${pkg.name} 包用了 ${packMs}ms。pack() 应当只做文件收集与 tar（构建在 validate() 里）；`
      + '若有人把 dotnet build 或 vite 塞进 pack()，请改成独立的用例并显式标注耗时，不要让人误以为这是慢机器',
  )
  assert.ok(entries.length > 0, '包内没有任何文件：打包器行为异常')
  // 宿主按 strip:1 解压，顶层目录必须恰为 <name>/
  for (const entry of entries)
    assert.ok(entry.startsWith(pkg.name + '/'), `包内条目的顶层目录必须是 ${pkg.name}/：${entry}`)
})

test('package.json 声明的运行文件都真的进了包（入口 / 编译后的界面 / 样式 / DLL）', () => {
  const required = new Set(['package.json', pkg.main || 'index.js', 'README.md'])
  if (pkg.tsweb?.client) required.add(stripDot(pkg.tsweb.client))
  for (const style of pkg.tsweb?.styles || []) required.add(stripDot(style))
  const missing = [...required].filter((rel) => !packed.includes(rel))
  assert.deepEqual(
    missing,
    [],
    `package.json 声明的运行文件没有进包：${missing.join('、')}（包内只有：${packed.join('、')}）。`
      + '装机后表现为页面空白或样式缺失；若缺的是 dist/ 下的编译产物，先跑 node scripts/build-client.mjs',
  )

  // tsweb.dll 的 glob 至少要命中一个包内文件（与打包器的第 5 条硬约束同口径）
  const dllGlobs = pkg.tsweb?.dll || []
  assert.ok(dllGlobs.length > 0, 'tsweb.dll 必须声明 C# 半产物（否则游戏服不会收到 DLL）')
  for (const glob of dllGlobs) {
    const hit = packed.filter((rel) => globMatch(stripDot(glob), rel))
    assert.ok(hit.length > 0, `tsweb.dll 声明的 glob 未命中包内任何文件：${glob}（C# 半没打进去）`)
  }

  // 本插件的前端契约是 clientApi 2：入口只能是编译产物，不能回退到老的原生客户端
  assert.equal(pkg.tsweb?.clientApi, 2, '本插件是 clientApi 2 插件（前端以编译产物发布）')
  assert.equal(
    stripDot(pkg.tsweb?.client),
    'dist/index.js',
    '客户端入口必须是 scripts/build-client.mjs 产出的 dist/index.js；改回 client/*.js 意味着回到淘汰的手写前端',
  )
  // 编译后的界面存在时，必须真的被打进了包（否则装出来的插件只有一个空壳入口）
  if (existsSync(path.join(sourceDir, 'dist/index.js')))
    assert.ok(packed.includes('dist/index.js'), 'dist/index.js 存在却没有进包：打包器静默剔除了前端产物')
})

/**
 * 逐文件比对：packedDir 下的每个文件与 sourceDirAbs 下的同名文件比 sha256。
 * 返回 { differing, missingSource }：
 *   differing    —— 两边都有但内容不同（陈旧副本 / 打包时被改写过）
 *   missingSource —— 只在包里、源码目录里没有（来历不明）
 * 单独抽成函数，是为了下面那条"比对函数不空转"的用例能用合成目录证明两个分支真的会报差异。
 */
async function findMismatches(packedDir, sourceDirAbs, rels) {
  const differing = []
  const missingSource = []
  for (const rel of rels) {
    let sourceBytes
    try {
      sourceBytes = await readFile(path.join(sourceDirAbs, rel))
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      missingSource.push(rel)
      continue
    }
    const packedBytes = await readFile(path.join(packedDir, rel))
    if (digest(sourceBytes) !== digest(packedBytes))
      differing.push(`${rel}（源码 ${digest(sourceBytes).slice(0, 12)}… / 包内 ${digest(packedBytes).slice(0, 12)}…）`)
  }
  return { differing, missingSource }
}

test('包内每个文件与源码目录里的同名文件逐字节相同（防陈旧副本）', async () => {
  const { differing, missingSource } = await findMismatches(packedRoot, sourceDir, packed)
  assert.deepEqual(
    missingSource,
    [],
    `包里有源码目录根本不存在的文件（来历不明，可能是打包器拷了 bin/ 或临时目录里的旧副本）：${missingSource.join('、')}`,
  )
  assert.deepEqual(
    differing,
    [],
    '这些文件在包里的内容与源码不一致：用户装到的不是当前源码，必须重新打包'
      + `（本仓实测过陈旧产物覆盖新构建的事故，见 scripts/pack-plugin.mjs 的 pickBuildArtifact）：${differing.join('、')}`,
  )
})

test('逐文件比对函数本身会分辨"内容不同"与"包里多出文件"（上一条断言不空转）', async () => {
  const probeRoot = await mkdtemp(path.join(tmpdir(), 'task-scheduler-dist-probe-'))
  try {
    const probePacked = path.join(probeRoot, 'packed')
    const probeSource = path.join(probeRoot, 'source')
    await mkdir(probePacked, { recursive: true })
    await mkdir(probeSource, { recursive: true })
    await writeFile(path.join(probePacked, 'same.txt'), '两边一致的内容')
    await writeFile(path.join(probeSource, 'same.txt'), '两边一致的内容')
    await writeFile(path.join(probePacked, 'changed.txt'), '包内是新内容')
    await writeFile(path.join(probeSource, 'changed.txt'), '源码是旧内容')
    await writeFile(path.join(probePacked, 'stray.txt'), '包里多出来的文件')

    const { differing, missingSource } = await findMismatches(
      probePacked,
      probeSource,
      ['same.txt', 'changed.txt', 'stray.txt'],
    )
    assert.deepEqual(missingSource, ['stray.txt'], '只在包里的文件必须被报出来')
    assert.equal(differing.length, 1, '内容不同的文件必须被报出来（一致的那份不该被误报）')
    assert.match(differing[0], /^changed\.txt/)
  } finally {
    await rm(probeRoot, { recursive: true, force: true })
  }
})

test('包内文件清单与打包器的收集规则严格一致：该收的都收了，没有静默剔除也没有多余文件', async () => {
  // collectFiles 是打包器的收集规则（跳过 bin/ obj/ test/ ui/ 与源码/调试符号后缀，
  // 并把插件根下的运行期状态目录排除）。它收的文件必须原样进包：
  // 少一个就是"静默剔除"（本仓实测过 anti-cheat 的 client/data 被剔除导致页面能开但请求全失败的缺陷），
  // 多一个就是来历不明。
  const expected = collectFiles(sourceDir)
    .map((file) => file.rel)
    .filter((rel) => !/(^|\/)client\//.test(rel)) // clientApi 2 只发编译后的 dist/，老原生客户端不进包（与打包器同口径）
    .sort()
  assert.ok(expected.length >= 6, `收集规则只收到 ${expected.length} 个文件，收集范围可能失效了：${expected.join('、')}`)
  assert.deepEqual(
    packed,
    expected,
    '包内文件清单与打包器收集规则不一致：'
      + `\n  只在包里：${packed.filter((rel) => !expected.includes(rel)).join('、') || '(无)'}`
      + `\n  只在收集规则里（被打包静默漏掉）：${expected.filter((rel) => !packed.includes(rel)).join('、') || '(无)'}`,
  )
})

test('包里不含开发源码、调试符号与淘汰的原生客户端（只放运行所需）', () => {
  const forbiddenExt = ['.cs', '.csproj', '.sln', '.slnx', '.props', '.targets', '.pdb', '.xml', '.map', '.ts', '.vue']
  const bad = []
  for (const rel of packed) {
    if (forbiddenExt.some((ext) => rel.endsWith(ext))) bad.push(`${rel}（源码/调试符号不该进包）`)
    if (/(^|\/)(bin|obj|node_modules|test|ui|engine)\//.test(rel)) bad.push(`${rel}（开发目录不该进包）`)
    // clientApi 2 的插件只发编译后的 dist/：老的原生客户端 client/ 已淘汰，不该再随包下发
    if (/(^|\/)client\//.test(rel)) bad.push(`${rel}（clientApi=2 时前端只发 dist/，client/ 是老原生客户端）`)
    // plugin/ 下只该有打包好的 DLL
    if (/^plugin\//.test(rel) && !/^plugin\/[^/]+\.dll$/.test(rel)) bad.push(`${rel}（plugin/ 下只该有 DLL）`)
  }
  assert.deepEqual(bad, [], `发行包里出现了不该有的文件：\n${bad.join('\n')}`)
})

test('包内 package.json 与源码同源，版本号与 tgz 文件名一致', async () => {
  const packedPkg = JSON.parse(await readFile(packedPath('package.json'), 'utf8'))
  assert.deepEqual(packedPkg, pkg, '包内 package.json 必须与源码逐字段相同（打包器不该改写它）')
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
const assembly = 'TaskScheduler'
const tfm = 'net9.0'
const builtDll = path.join(sourceDir, 'plugin', 'bin', 'Release', tfm, `${assembly}.dll`)
let builtDllExists = false
try {
  builtDllExists = (await stat(builtDll)).isFile()
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}

test(
  '包里的 DLL 与 plugin/bin/Release/net9.0/ 的构建产物逐字节一致（不是陈旧副本）',
  {
    skip: builtDllExists
      ? false
      : `本地没有 dotnet 构建产物 ${path.relative(root, builtDll)}，本用例未做"新构建 vs 包内 DLL"的比对`
        + '（先跑 node scripts/pack-plugin.mjs task-scheduler 构建一次，这条守卫才会真正生效）',
  },
  async () => {
    const packedDll = packedPath(`plugin/${assembly}.dll`)
    assert.ok(packed.includes(`plugin/${assembly}.dll`), `包里没有 plugin/${assembly}.dll：C# 半缺失`)
    assert.deepEqual(
      digest(await readFile(packedDll)),
      digest(await readFile(builtDll)),
      '包里的 DLL 与本次构建的产物不一致：用户装到的是另一份游戏服半'
        + '（恢复：node scripts/pack-plugin.mjs task-scheduler --rebuild，或删掉 plugin/bin、plugin/obj 后重打）',
    )
  },
)
