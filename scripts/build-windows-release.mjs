#!/usr/bin/env node
/** Build clean, offline-ready Windows and Windows-lite releases. */
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildHost, buildPluginClient } from './build-client.mjs'
import { pack, validate } from './pack-plugin.mjs'
import { x as extract } from 'tar'
import { buildLocalHotload } from './build-local-hotload.mjs'

export const RELEASE_PLUGINS = Object.freeze(['accounts', 'base', 'data-items', 'data-projectiles', 'init', 'market', 'servers', 'web'])
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const hash = data => crypto.createHash('sha256').update(data).digest('hex')
const exists = file => fs.access(file).then(() => true, () => false)
const excluded = new Set(['node_modules', 'bin', 'obj', '.git', 'test', 'tests', 'dist', 'public', 'data'])

async function run(command, args, options = {}) {
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: ROOT, stdio: 'inherit', windowsHide: true, ...options })
    child.once('error', reject)
    child.once('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(`${command} failed: ${signal || code}`)))
  })
}

async function filesIn(dir, relative = '') {
  const result = []
  for (const item of (await fs.readdir(path.join(dir, relative), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = path.posix.join(relative, item.name)
    if (item.isSymbolicLink()) throw new Error(`Release contains a symbolic link: ${rel}`)
    if (item.isDirectory()) result.push(...await filesIn(dir, rel))
    else result.push(rel)
  }
  return result
}

async function sourceDigest() {
  const inputs = ['package.json', 'package-lock.json', ...await filesIn(path.join(ROOT, 'src')).then(xs => xs.map(x => `src/${x}`)), ...await filesIn(path.join(ROOT, 'client')).then(xs => xs.filter(x => !x.startsWith('test/')).map(x => `client/${x}`)), ...await filesIn(path.join(ROOT, 'shared')).then(xs => xs.map(x => `shared/${x}`))]
  for (const name of [...RELEASE_PLUGINS, 'tsweb-host']) {
    const base = `plugins/${name}`
    const scan = async (rel = '') => {
      for (const e of await fs.readdir(path.join(ROOT, base, rel), { withFileTypes: true })) {
        if (excluded.has(e.name) || /\.(dll|pdb|tgz|log)$/.test(e.name)) continue
        const p = path.posix.join(rel, e.name)
        if (e.isDirectory()) await scan(p)
        else inputs.push(`${base}/${p}`)
      }
    }
    await scan()
  }
  const entries = []
  inputs.sort()
  for (let i = 0; i < inputs.length; i += 32) {
    entries.push(...await Promise.all(inputs.slice(i, i + 32).map(async rel => `${rel}:${hash(await fs.readFile(path.join(ROOT, rel)))}`)))
  }
  return hash(entries.join('\n'))
}

export function launcher(full) {
  return `@echo off\r\nsetlocal\r\nchcp 65001 >nul\r\ncd /d "%~dp0"\r\nset "TSWEB_PLUGINS_DIR=%~dp0plugins"\r\nif not defined TSWEB_DATA_DIR set "TSWEB_DATA_DIR=%~dp0data"\r\nif not defined TSWEB_INCOMING_DIR set "TSWEB_INCOMING_DIR=%~dp0incoming"\r\nif not defined TSWEB_PORT set "TSWEB_PORT=3000"\r\nset "TSWEB_HOST_DLL=%~dp0resources\\TsWebHost.dll"\r\nset "TSWEB_NODE=${full ? '%~dp0runtime\\node.exe' : 'node'}"\r\n"%TSWEB_NODE%" -e "const [a,b]=process.versions.node.split('.').map(Number);if(process.platform!=='win32'||process.arch!=='x64'||a<20||(a===20&&b<9)){console.error('Windows x64 and Node.js 20.9 or newer are required.');process.exit(1)}"\r\nif errorlevel 1 (\r\n  echo [TSWeb] ${full ? 'Bundled Node.js is missing or incompatible. Extract the complete archive again.' : 'Install Node.js x64 20.9 or newer, or use the full Windows package.'}\r\n  if not defined TSWEB_NONINTERACTIVE pause\r\n  exit /b 1\r\n)\r\necho [TSWeb] Open http://localhost:%TSWEB_PORT%\r\necho [TSWeb] Press Ctrl+C to stop.\r\n"%TSWEB_NODE%" "%~dp0src\\index.js"\r\nset "TSWEB_EXIT=%ERRORLEVEL%"\r\nif not "%TSWEB_EXIT%"=="0" if not defined TSWEB_NONINTERACTIVE pause\r\nexit /b %TSWEB_EXIT%\r\n`
}

function readme(full, versions, nodeVersion, hostVersion) {
  return `# TSWeb Windows${full ? '' : '-lite'}\n\n适用：Windows x64。${full ? `自带 Node.js ${nodeVersion}，无需另行安装 Node。` : '使用系统 Node.js x64，要求 20.9 或更新版本。'}\n两种版本功能相同，均已带齐运行依赖和编译后的界面，无需执行 npm install 或构建命令。\n\n## 启动\n\n1. 将压缩包完整解压到有写入权限的独立目录，不要在压缩包内直接运行。\n2. 双击 tsweb.bat，保持控制台窗口打开。\n3. 浏览器打开 http://localhost:3000，首次使用创建管理员。按 Ctrl+C 停止。\n\n端口默认为 3000，可在启动前设置 TSWEB_PORT。程序不会自动创建防火墙规则；远程访问时请自行配置。\n\n## 游戏服接入\n\n面板不包含 Terraria 或 TShock 服务器。通过添加服务器向导接入已有游戏服。\nresources/TsWebHost.dll 是游戏服接收端，需安装到匹配的 TShock 游戏服 ServerPlugins 目录。\n本机向导按程序集身份识别并归档旧版与重命名副本到游戏目录 .tsweb-backups/receiver/，再安装配套接收端。\n若文件被占用，请保存世界、停服后重试；不会自动终止游戏进程。\nWindows x64 / 配套 TShock 6、.NET 9 的本机扫描使用首次热注入：核验所选进程后在游戏线程激活 Host，同步运行中的 REST 与授权，再下发并校验 Base，无需重启游戏服。选世界阶段也可首次热接入并部署 Base，无需先进入世界；TShock 尚未完成初始化时会明确报告，超时任务不会延迟执行。热注入失败只报告状态，不自动停止、重启或重复附加。运行中的旧版接收端会在接入时被卸载并装载本包配套新版，无需重启；只有替换失败时才需要重启一次。\n远程接入需手动上传本包 resources/TsWebHost.dll，移出 ServerPlugins 中旧接收端及其重命名副本后重启。\n本包接收端为 TsWebHost ${hostVersion}，resources/hotload/ 是与本包 DLL 哈希配套的 Windows x64 热接入组件；请完整解压，不能混用旧组件。\n插件部署只使用现有 TShock REST 端口：认证 POST 上传，SSE 返回执行结果；不需要额外端口或游戏服回连。\n部署 token 需要 tshock.rest.manage 权限，普通查询仍使用各自原有权限。\n游戏服的 .NET 和 TShock 环境需自行准备；运行本面板不需要 .NET SDK。\n\n## 自带插件\n\n${versions.map(p => `- ${p.name} ${p.version}`).join('\n')}\n\n只包含基础管理及市场。其他功能从市场按需安装；浏览和安装在线市场插件需要网络。\n未附带任何预设账户、已登记服务器或个人配置。\n\n## 数据与升级\n\n首次运行会在 data/ 创建账户、服务器和各插件的数据；incoming/ 用于本地插件包。\n请备份 data/ 和后来安装的 plugins/。不要把运行后的整个目录作为公共发行包转发。\n升级前停止程序并备份，在新的目录解压新版本，迁移 data/；按需迁移额外插件，\n不要用旧基础插件或旧 node_modules 覆盖新包，也不要把带运行数据的目录直接清空。\n如设置了外部 TSWEB_DATA_DIR，请继续使用同一目录。发行标识与文件校验记录见 release.json。\n`
}

export async function verifyRelease(dir, full) {
  const names = (await fs.readdir(path.join(dir, 'plugins'))).sort()
  if (JSON.stringify(names) !== JSON.stringify([...RELEASE_PLUGINS].sort())) throw new Error(`Unexpected plugins: ${names}`)
  const all = await filesIn(dir)
  for (const rel of all) {
    if (rel.startsWith('data/') || rel.startsWith('logs/') || rel.startsWith('incoming/')) throw new Error(`Runtime state in release: ${rel}`)
    if (/^plugins\/[^/]+\/(ui|test|tests|data|bin|obj)\//.test(rel)) throw new Error(`Plugin sources or state in release: ${rel}`)
    if (/^plugins\/.*\.(cs|csproj|pdb|sln|vue|tgz)$/.test(rel)) throw new Error(`Source/build artifact in release: ${rel}`)
    if (/^plugins\/.*\/(TShockAPI|OTAPI|TerrariaServer|ModFramework)\.dll$/i.test(rel)) throw new Error(`Game framework binary in release: ${rel}`)
  }
  for (const rel of ['src/index.js', 'src/plugin-sync.js', 'resources/TsWebHost.dll', 'resources/hotload/manifest.json', 'resources/hotload/TsWeb.LocalHotload.Injector.exe', 'resources/hotload/TsWeb.LocalHotload.Native.dll', 'resources/hotload/TsWeb.LocalHotload.Bootstrap.dll', 'resources/hotload/TsWeb.LocalHotload.Adapter.dll', 'plugins/base/plugin/Base.dll', 'plugins/web/public/index.html', 'plugins/web/public/vendor/vue.js', 'plugins/web/public/vendor/vue-router.js', 'plugins/base/dist/index.js', 'plugins/market/dist/index.js', 'node_modules/sharp/package.json', 'node_modules/yauzl/package.json']) {
    if (!await exists(path.join(dir, rel))) throw new Error(`Missing ${rel}`)
  }
  if (await exists(path.join(dir, 'runtime/node.exe')) !== full) throw new Error('Node runtime does not match release variant')
  return all
}

async function manifest(dir, metadata) {
  const files = {}
  const names = (await filesIn(dir)).filter(rel => rel !== 'release.json')
  for (let i = 0; i < names.length; i += 32) {
    const batch = await Promise.all(names.slice(i, i + 32).map(async rel => {
      const data = await fs.readFile(path.join(dir, rel))
      return [rel, { size: data.length, sha256: hash(data) }]
    }))
    for (const [rel, entry] of batch) files[rel] = entry
  }
  await fs.writeFile(path.join(dir, 'release.json'), JSON.stringify({ ...metadata, files }, null, 2) + '\n')
}

async function zip(dir, dest) {
  await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory($env:TSWEB_RELEASE_DIR, $env:TSWEB_RELEASE_ZIP, [IO.Compression.CompressionLevel]::Optimal, $true)'], { env: { ...process.env, TSWEB_RELEASE_DIR: dir, TSWEB_RELEASE_ZIP: dest } })
  const fd = await fs.open(dest, 'r')
  try { const b = Buffer.alloc(4); await fd.read(b, 0, 4, 0); if (b.toString('hex') !== '504b0304') throw new Error('Not a ZIP archive') }
  finally { await fd.close() }
}

export async function buildWindowsRelease({ out, nodeExe = process.execPath, apiDir = path.resolve(ROOT, '../../TsWeb/plugin/api') } = {}) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Build Windows x64 dependencies on Windows x64')
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  out = path.resolve(out || path.join(ROOT, 'dist', 'releases', stamp))
  if (await exists(out)) throw new Error(`Refusing to reuse an existing release directory: ${out}`)
  await fs.mkdir(out, { recursive: true })
  const work = await fs.mkdtemp(path.join(ROOT, 'tmp', 'windows-release-'))
  console.log(`[release] output ${out}`)
  console.log('[release] plugins ' + RELEASE_PLUGINS.join(', '))
  const digest = await sourceDigest()
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim()
  const dirty = !!execFileSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' }).trim()
  const pkg = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8'))
  const raw = path.join(work, 'source'), common = path.join(work, 'common')
  await fs.mkdir(raw, { recursive: true })
  await fs.mkdir(common, { recursive: true })
  await fs.cp(path.join(ROOT, 'client'), path.join(raw, 'client'), { recursive: true, filter: file => !path.relative(path.join(ROOT, 'client'), file).split(path.sep).includes('test') })
  await fs.cp(path.join(ROOT, 'shared'), path.join(raw, 'shared'), { recursive: true })
  for (const name of [...RELEASE_PLUGINS, 'tsweb-host']) {
    const source = path.join(ROOT, 'plugins', name)
    await fs.cp(source, path.join(raw, 'plugins', name), { recursive: true, filter: file => {
      const rel = path.relative(source, file).split(path.sep)
      return !rel.some(part => excluded.has(part)) && !/\.(dll|pdb|tgz|log)$/.test(file)
    } })
  }
  console.log('[release] compile current Base and TsWebHost sources')
  apiDir = path.resolve(apiDir)
  if (!await exists(path.join(apiDir, 'TShockAPI.dll'))) throw new Error('Missing local matching TShock APIs')
  for (const [name, project, assembly] of [['base', 'plugin/Base.csproj', 'Base'], ['tsweb-host', 'TsWebHost.csproj', 'TsWebHost']]) {
    const buildDir = path.join(work, 'build', name)
    await run('dotnet', ['build', path.join(raw, 'plugins', name, project), '-c', 'Release', '-o', buildDir, '--nologo', '-v', 'minimal', `-p:TsWebApiDir=${apiDir}`, `-p:SourceRevisionId=${revision}`])
    const dest = name === 'base' ? path.join(raw, 'plugins/base/plugin/Base.dll') : path.join(common, 'resources/TsWebHost.dll')
    await fs.mkdir(path.dirname(dest), { recursive: true })
    await fs.copyFile(path.join(buildDir, assembly + '.dll'), dest)
  }
  console.log('[release] compile matched Windows x64 / .NET 9 first-install hotload components')
  const hotloadManifest = await buildLocalHotload({ source: path.join(raw, 'plugins/init/hotload-src'), hostDll: path.join(common, 'resources/TsWebHost.dll'), apiDir, out: path.join(common, 'resources/hotload') })
  console.log('[release] build only shared host, Base and Market clients')
  await buildHost(path.join(raw, 'plugins/web/public'))
  for (const name of RELEASE_PLUGINS.filter(n => n !== 'web')) await buildPluginClient(name, path.join(raw, 'plugins', name))
  await fs.cp(path.join(ROOT, 'src'), path.join(common, 'src'), { recursive: true })
  const runtimePackage = { ...pkg, description: 'TSWeb Windows base and market distribution', scripts: { start: 'node src/index.js' } }
  delete runtimePackage.devDependencies
  await fs.writeFile(path.join(common, 'package.json'), JSON.stringify(runtimePackage, null, 2) + '\n')
  const lock = JSON.parse(await fs.readFile(path.join(ROOT, 'package-lock.json'), 'utf8'))
  if (lock.packages?.['']) delete lock.packages[''].devDependencies
  await fs.writeFile(path.join(common, 'package-lock.json'), JSON.stringify(lock, null, 2) + '\n')
  console.log('[release] install locked production dependencies (including Windows native assets)')
  const npmCli = path.join(path.dirname(nodeExe), 'node_modules/npm/bin/npm-cli.js')
  if (!await exists(npmCli)) throw new Error('Node distribution with npm is required on the build machine')
  await run(nodeExe, [npmCli, 'ci', '--omit=dev', '--include=optional', '--no-audit', '--no-fund'], { cwd: common })
  await run(nodeExe, ['--input-type=module', '-e', "import {createRequire} from 'node:module';const sharp=createRequire(import.meta.url)('sharp');console.log('[release] sharp native module loaded',sharp.versions.sharp)"], { cwd: common })
  const versions = []
  await fs.mkdir(path.join(common, 'plugins'))
  for (const name of RELEASE_PLUGINS) {
    const source = path.join(raw, 'plugins', name)
    const p = JSON.parse(await fs.readFile(path.join(source, 'package.json'), 'utf8'))
    const tgz = await pack(source, name, p.version, path.join(work, 'packages'))
    await extract({ file: tgz, cwd: path.join(common, 'plugins') })
    await validate(path.join(common, 'plugins', name), name, { build: false })
    versions.push({ name, version: p.version })
  }
  console.log('[release] verify bundled Node executable against official SHA-256')
  const nodeInfo = JSON.parse(execFileSync(nodeExe, ['-p', 'JSON.stringify({version:process.version,arch:process.arch,platform:process.platform})'], { encoding: 'utf8' }))
  if (nodeInfo.platform !== 'win32' || nodeInfo.arch !== 'x64') throw new Error('Bundled Node must be Windows x64')
  const nodeBytes = await fs.readFile(nodeExe), nodeHash = hash(nodeBytes)
  const sumUrl = `https://nodejs.org/dist/${nodeInfo.version}/SHASUMS256.txt`
  const response = await fetch(sumUrl, { signal: AbortSignal.timeout(30000) })
  if (!response.ok) throw new Error(`Official Node checksum HTTP ${response.status}`)
  const sums = await response.text()
  const line = sums.split('\n').find(x => /\swin-x64\/node\.exe\r?$/.test(x))
  if (!line || line.split(/\s+/)[0] !== nodeHash) throw new Error('Node executable differs from official release checksum')
  const licenseFile = path.join(path.dirname(nodeExe), 'LICENSE')
  if (!await exists(licenseFile)) throw new Error('Missing Node redistribution license')
  if (digest !== await sourceDigest()) throw new Error('Release source changed during the build; refusing a mixed snapshot')
  const metadata = { schema: 1, product: 'TSWeb', version: pkg.version, releaseId: stamp, builtAt: new Date().toISOString(), platform: 'win32', arch: 'x64', source: { revision, dirty, sha256: digest }, plugins: versions, receiver: { framework: 'net9.0', sha256: hash(await fs.readFile(path.join(common, 'resources/TsWebHost.dll'))) }, requirements: { node: pkg.engines.node }, node: { version: nodeInfo.version, sha256: nodeHash, checksumsUrl: sumUrl } }
  const archives = []
  for (const full of [false, true]) {
    const variant = full ? 'win' : 'win-lite'
    const name = `tsweb-${pkg.version}-${variant}-x64`
    const dir = path.join(out, name)
    await fs.cp(common, dir, { recursive: true })
    if (full) {
      await fs.mkdir(path.join(dir, 'runtime'))
      await fs.writeFile(path.join(dir, 'runtime/node.exe'), nodeBytes)
      await fs.copyFile(licenseFile, path.join(dir, 'runtime/LICENSE'))
    }
    await fs.writeFile(path.join(dir, 'tsweb.bat'), launcher(full), 'ascii')
    await fs.writeFile(path.join(dir, 'README.md'), readme(full, versions, nodeInfo.version, hotloadManifest.receiver.version), 'utf8')
    await verifyRelease(dir, full)
    await manifest(dir, { ...metadata, variant, node: { ...metadata.node, bundled: full } })
    const archive = path.join(out, name + '.zip')
    await zip(dir, archive)
    const bytes = await fs.readFile(archive)
    archives.push({ file: path.basename(archive), size: bytes.length, sha256: hash(bytes) })
    console.log(`[release] ${path.basename(archive)} ${(bytes.length / 1048576).toFixed(1)} MiB`)
  }
  await fs.writeFile(path.join(out, 'SHA256SUMS.txt'), archives.map(a => `${a.sha256}  ${a.file}`).join('\r\n') + '\r\n')
  await fs.writeFile(path.join(out, 'release-summary.json'), JSON.stringify({ ...metadata, archives }, null, 2) + '\n')
  console.log('[release] complete: ' + out)
  return { out, work, archives }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  let out, nodeExe, apiDir
  for (let i = 2; i < process.argv.length; i++) {
    if (process.argv[i] === '--out') out = process.argv[++i]
    else if (process.argv[i] === '--node-exe') nodeExe = process.argv[++i]
    else if (process.argv[i] === '--api-dir') apiDir = process.argv[++i]
    else throw new Error('Unknown argument: ' + process.argv[i])
  }
  await fs.mkdir(path.join(ROOT, 'tmp'), { recursive: true })
  await buildWindowsRelease({ out, nodeExe, apiDir })
}
