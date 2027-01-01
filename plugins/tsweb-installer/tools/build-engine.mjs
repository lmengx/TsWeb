// Build after build-runtime.mjs. Only the release builder needs Node and npm.
// The complete platform archives and the smaller official-source fallback use
// the same bytes. No dependency installation scripts are run on a game server.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createReadStream, existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as tar from 'tar'

const out = fileURLToPath(new URL('../../../output/tsweb-installer/', import.meta.url))
const payload = path.join(out, 'payload/tsweb-runtime.tgz')
const cache = path.join(out, 'engine-cache')
const dest = path.join(out, 'engines')
const version = '24.20.0'
// Pinned to https://nodejs.org/dist/v24.20.0/SHASUMS256.txt
const targets = {
  'win-x64': '5c976096e04e5c2c1f091938926234cc9fbebfe9787ddd149351b3b0ecc707b5',
  'linux-x64': '855d581f8a4eb1a8117e3426de25fe02770592febcfb31369aee1ffbfee9e8ec',
  'linux-arm64': '3515603e2487879a39bc75716f1a2affd027500c64ba50e845cf72cb33219013',
}
const nodeDir = path.dirname(process.execPath)
const npmCli = [
  process.env.npm_execpath,
  path.join(nodeDir, 'node_modules/npm/bin/npm-cli.js'),
  path.join(nodeDir, '../lib/node_modules/npm/bin/npm-cli.js'),
  '/usr/share/nodejs/npm/bin/npm-cli.js',
].find((p) => p && path.basename(p) === 'npm-cli.js' && existsSync(p))
if (!npmCli || Number(process.versions.node.split('.')[0]) !== 24)
  throw new Error('Build with Node.js 24 and its bundled npm')

async function hash(file, algorithm = 'sha256', format = 'hex') {
  const sum = createHash(algorithm)
  for await (const chunk of createReadStream(file)) sum.update(chunk)
  return sum.digest(format)
}

async function asset(url, check) {
  const resource = new URL(url)
  if (!['https://nodejs.org', 'https://registry.npmjs.org'].includes(resource.origin))
    throw new Error('Only official release sources are supported')
  const file = path.join(
    cache,
    check.slice(-10).replace(/[^a-z0-9]/gi, '') + '-' + path.basename(resource.pathname),
  )
  const valid = async (f) =>
    check.startsWith('sha512-')
      ? 'sha512-' + (await hash(f, 'sha512', 'base64')) === check
      : (await hash(f)) === check
  if (existsSync(file) && (await valid(file))) return file
  const response = await fetch(url, { signal: AbortSignal.timeout(180000), redirect: 'error' })
  if (!response.ok) throw new Error('HTTP ' + response.status + ': ' + url)
  const temp = path.join(work, 'download-' + path.basename(file))
  await fs.writeFile(temp, response.body)
  if (!(await valid(temp))) throw new Error('Checksum failed: ' + url)
  await fs.rename(temp, file)
  return file
}

async function pack(root, files, filename) {
  const file = path.join(work, filename)
  await tar.create(
    { file, cwd: root, gzip: true, portable: true, strict: true, mtime: new Date('2026-01-01T00:00:00Z') },
    files.sort(),
  )
  return { file: filename, size: (await fs.stat(file)).size, sha256: await hash(file) }
}

async function listFiles(base, relative = 'node_modules') {
  const files = []
  for (const e of await fs.readdir(path.join(base, relative), { withFileTypes: true })) {
    const name = relative + '/' + e.name
    if (e.isDirectory()) files.push(...(await listFiles(base, name)))
    else if (!e.isFile() || /^\.(npmrc|env)$/.test(e.name)) throw new Error('Unexpected file ' + name)
    else if (name !== 'node_modules/.package-lock.json') files.push(name)
  }
  return files
}

// Check the executable and native libraries even when cross-building.
async function checkMachine(file, rid) {
  const fd = await fs.open(file, 'r')
  try {
    const head = Buffer.alloc(4096)
    await fd.read(head)
    if (rid === 'win-x64') {
      const pos = head.readUInt32LE(60)
      if (
        head.readUInt16LE() === 0x5a4d &&
        head.readUInt32LE(pos) === 0x4550 &&
        head.readUInt16LE(pos + 4) === 0x8664
      )
        return
    } else if (
      head.readUInt32BE() === 0x7f454c46 &&
      head[4] === 2 &&
      head[5] === 1 &&
      head.readUInt16LE(18) === (rid === 'linux-arm64' ? 183 : 62)
    )
      return
    throw new Error('Wrong native target ' + rid + ': ' + file)
  } finally {
    await fd.close()
  }
}

async function build(rid, lock, manifest) {
  const [os, cpu] = rid.split('-')
  const win = os === 'win'
  const platform = win ? 'win32' : 'linux'
  const root = path.join(work, rid)
  const node = win ? 'runtime/node.exe' : 'runtime/node'
  const nodeFile = path.join(root, node)
  const name = 'node-v' + version + '-' + rid
  const nodeUrl = 'https://nodejs.org/dist/v' + version + '/' + (win ? 'win-x64/node.exe' : name + '.tar.gz')
  const nodePath = win ? '' : name + '/bin/node'
  const archive = await asset(nodeUrl, targets[rid])
  await fs.mkdir(path.join(root, 'runtime'), { recursive: true })
  if (win) await fs.copyFile(archive, nodeFile)
  else {
    await tar.extract({ file: archive, cwd: root, strict: true }, [nodePath, name + '/LICENSE'])
    await fs.rename(path.join(root, nodePath), nodeFile)
    if ((await hash(path.join(root, name, 'LICENSE'))) !== (await hash(path.join(work, 'LICENSE'))))
      throw new Error('Node license mismatch: ' + rid)
  }
  await fs.copyFile(path.join(work, 'LICENSE'), path.join(root, 'runtime/LICENSE'))
  await checkMachine(nodeFile, rid)
  for (const file of ['package.json', 'package-lock.json'])
    await fs.copyFile(path.join(work, file), path.join(root, file))
  const args = [
    'ci',
    '--omit=dev',
    '--include=optional',
    '--ignore-scripts',
    '--no-bin-links',
    '--no-audit',
    '--no-fund',
    '--prefer-offline',
    '--os=' + platform,
    '--cpu=' + cpu,
    '--registry=https://registry.npmjs.org',
    '--userconfig=' + path.join(work, 'empty.npmrc'),
    '--fetch-retries=2',
    '--fetch-timeout=60000',
  ]
  if (!win) args.push('--libc=glibc')
  execFileSync(process.execPath, [npmCli, ...args], { cwd: root, stdio: 'inherit', windowsHide: true })

  const native = []
  const expected = ['@img/sharp-' + platform + '-' + cpu]
  if (!win) expected.push('@img/sharp-libvips-' + rid)
  for (const pkg of expected) {
    const key = 'node_modules/' + pkg
    const { resolved: url, integrity } = lock.packages[key]
    if (!url.startsWith('https://registry.npmjs.org/' + pkg + '/-/') || !integrity.startsWith('sha512-'))
      throw new Error('Invalid package origin or integrity: ' + pkg)
    const tgz = await asset(url, integrity)
    // Fallback unpacks the official package/ tree. Check it yields exactly
    // the files in the prebuilt bundle, including the target native binary.
    const reference = path.join(work, 'verify-' + pkg.slice(5))
    await fs.mkdir(reference)
    await tar.extract({ file: tgz, cwd: reference, strict: true })
    const actual = (await listFiles(root, key)).sort()
    const entries = (await listFiles(reference, 'package')).sort()
    if (actual.length !== entries.length) throw new Error('Mismatched files in ' + pkg)
    let binaries = 0
    for (const entry of entries) {
      const actualFile = path.join(root, key, entry.slice(8))
      if ((await hash(actualFile)) !== (await hash(path.join(reference, entry))))
        throw new Error('Mismatched ' + entry)
      if (/\.(node|dll|so(?:\.\d+)*)$/i.test(entry)) {
        await checkMachine(actualFile, rid)
        binaries++
      }
    }
    if (!binaries) throw new Error('Missing native binary for ' + pkg)
    native.push({ name: pkg, url, integrity, size: (await fs.stat(tgz)).size, sha256: await hash(tgz) })
  }
  const files = await listFiles(root)
  const shared = files.filter((f) => !expected.some((pkg) => f.startsWith('node_modules/' + pkg + '/')))
  if (shared.some((f) => /\.(node|dll|so(?:\.\d+)*)$/i.test(f) || f.startsWith('node_modules/@img/sharp-')))
    throw new Error('Unexpected native asset in common package: ' + rid)
  shared.push('runtime/LICENSE')
  const common = await pack(root, shared, 'common.tgz')
  if (manifest.commonSha256 && manifest.commonSha256 !== common.sha256)
    throw new Error('Different shared dependency bytes for ' + rid)
  manifest.commonSha256 = common.sha256
  if (process.platform === platform && process.arch === cpu) {
    execFileSync(
      nodeFile,
      [
        '-e',
        "require('sharp')({create:{width:1,height:1,channels:3,background:'red'}}).png().toBuffer().then(b=>console.log('sharp PNG',b.length))",
      ],
      { cwd: root, stdio: 'inherit', windowsHide: true },
    )
  }
  const file = 'tsweb-runtime-' + version + '-' + manifest.lockSha256.slice(0, 12) + '-' + rid + '.tgz'
  const bundle = await pack(root, [node, 'runtime/LICENSE', ...files], file)
  console.log(rid, bundle.file, bundle.size, bundle.sha256)
  manifest.packages.push({
    rid,
    ...bundle,
    nodeUrl,
    nodeSize: (await fs.stat(archive)).size,
    nodeSha256: targets[rid],
    nodePath,
    nodeBinarySha256: await hash(nodeFile),
    native,
  })
}

await fs.mkdir(cache, { recursive: true })
await fs.mkdir(dest, { recursive: true })
const work = await fs.mkdtemp(path.join(cache, 'build-'))
try {
  const payloadMeta = JSON.parse(await fs.readFile(path.join(out, 'payload/manifest.json')))
  if ((await hash(payload)) !== payloadMeta.sha256) throw new Error('Embedded payload mismatch')
  await tar.extract({ file: payload, cwd: work, strict: true }, ['package.json', 'package-lock.json'])
  await fs.writeFile(path.join(work, 'empty.npmrc'), '')
  const lockFile = path.join(work, 'package-lock.json')
  const lock = JSON.parse(await fs.readFile(lockFile))
  for (const [key, p] of Object.entries(lock.packages)) {
    if (
      key &&
      (!p.resolved?.startsWith('https://registry.npmjs.org/') || !p.integrity?.startsWith('sha512-'))
    )
      throw new Error('Unsupported lockfile entry: ' + key)
  }
  const manifest = { version, lockSha256: await hash(lockFile), packages: [] }
  const name = 'node-v' + version + '-linux-x64'
  const linux = await asset(
    'https://nodejs.org/dist/v' + version + '/' + name + '.tar.gz',
    targets['linux-x64'],
  )
  await tar.extract({ file: linux, cwd: work, strict: true }, [name + '/LICENSE'])
  await fs.rename(path.join(work, name, 'LICENSE'), path.join(work, 'LICENSE'))
  for (const rid of Object.keys(targets)) await build(rid, lock, manifest)
  await fs.writeFile(path.join(work, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  for (const file of [...manifest.packages.map((p) => p.file), 'common.tgz', 'manifest.json'])
    await fs.rename(path.join(work, file), path.join(dest, file))
  console.log('Runtime packages ready:', dest)
} finally {
  if (path.dirname(path.resolve(work)) === path.resolve(cache) && path.basename(work).startsWith('build-'))
    await fs.rm(work, { recursive: true, force: true, maxRetries: 3 })
}
