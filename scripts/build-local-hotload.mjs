import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { assemblyIdentity } from '../plugins/init/receiver-files.js'

const exec = promisify(execFile)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
async function run(command, args, options = {}) {
  const result = await exec(command, args, { windowsHide: true, maxBuffer: 8 * 1024 * 1024, ...options })
  if (result.stdout.trim()) console.log(result.stdout.trim())
}

export async function buildLocalHotload({ source = path.join(ROOT, 'plugins/init/hotload-src'), hostDll, apiDir = path.resolve(ROOT, '../../TsWeb/plugin/api'), out } = {}) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Hotload build requires Windows x64')
  if (!hostDll || !out) throw new Error('Supply the matching compiled Host DLL and output directory')
  const bytes = await fs.readFile(hostDll), identity = assemblyIdentity(bytes)
  if (identity?.name !== 'TsWebHost') throw new Error('Invalid matching Host DLL')
  await fs.mkdir(path.join(ROOT, 'tmp'), { recursive: true })
  const work = await fs.mkdtemp(path.join(ROOT, 'tmp/hotload-build-'))
  const managed = path.join(work, 'managed')
  for (const project of ['Bootstrap', 'Adapter', 'Injector']) {
    await run('dotnet', ['build', path.join(source, project, project + '.csproj'), '-c', 'Release', '-o', managed, '--nologo', '-v', 'minimal', '-p:NuGetAudit=false', '--ignore-failed-sources', `-p:TsWebApiDir=${apiDir}`, `-p:TsWebHostDll=${path.resolve(hostDll)}`])
  }
  const vswhere = path.join(process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)', 'Microsoft Visual Studio/Installer/vswhere.exe')
  const { stdout } = await exec(vswhere, ['-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'], { windowsHide: true })
  const installation = stdout.trim()
  if (!installation) throw new Error('Visual C++ x64 build tools are required to build the native bridge')
  const script = path.join(work, 'build-native.cmd')
  await fs.writeFile(script, '@echo off\r\ncall "%TSWEB_VCVARS%" >nul\r\nif errorlevel 1 exit /b %errorlevel%\r\ncl /nologo /LD /MT /EHsc /W4 /std:c++17 /Fo"%TSWEB_HOTLOAD_OBJ%" "%TSWEB_HOTLOAD_CPP%" /link /OUT:"%TSWEB_HOTLOAD_NATIVE%"\r\nexit /b %errorlevel%\r\n', 'ascii')
  await run('cmd.exe', ['/d', '/c', script], { cwd: work, env: { ...process.env,
    TSWEB_VCVARS: path.join(installation, 'VC/Auxiliary/Build/vcvars64.bat'),
    TSWEB_HOTLOAD_CPP: path.join(source, 'native/bootstrap.cpp'),
    TSWEB_HOTLOAD_OBJ: path.join(work, 'bootstrap.obj'),
    TSWEB_HOTLOAD_NATIVE: path.join(managed, 'TsWeb.LocalHotload.Native.dll'),
  } })
  const apis = []
  for (const name of ['TShockAPI', 'OTAPI', 'TerrariaServer', 'HttpServer', 'ModFramework']) {
    const content = await fs.readFile(path.join(apiDir, name + '.dll')), found = assemblyIdentity(content)
    if (!found) throw new Error('Invalid API ' + name)
    apis.push({ ...found, sha256: sha(content) })
  }
  await fs.mkdir(out, { recursive: true })
  if ((await fs.readdir(out)).length) throw new Error('Refusing to mix an existing hotload bundle: ' + out)
  const files = {}
  for (const name of (await fs.readdir(managed)).sort()) {
    if (!name.startsWith('TsWeb.LocalHotload.') || !/\.(dll|exe|json)$/.test(name)) continue
    const content = await fs.readFile(path.join(managed, name))
    await fs.writeFile(path.join(out, name), content)
    files[name] = sha(content)
  }
  const license = await fs.readFile(path.join(source, 'LICENSE.runtime.txt'))
  await fs.writeFile(path.join(out, 'LICENSE.runtime.txt'), license)
  files['LICENSE.runtime.txt'] = sha(license)
  const manifest = { schema: 1, platform: 'win32', arch: 'x64', runtimeMajor: 9, receiver: { ...identity, sha256: sha(bytes) }, apis, files }
  await fs.writeFile(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  console.log('[hotload] matching native + managed bundle: ' + out)
  return manifest
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const options = {}
  for (let i = 2; i < process.argv.length; i += 2) {
    const key = { '--source': 'source', '--host-dll': 'hostDll', '--api-dir': 'apiDir', '--out': 'out' }[process.argv[i]]
    if (!key || !process.argv[i + 1]) throw new Error('Invalid build option: ' + process.argv[i])
    options[key] = path.resolve(process.argv[i + 1])
  }
  await buildLocalHotload(options)
}
