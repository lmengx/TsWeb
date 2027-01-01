#!/usr/bin/env node
// Test staged market packages against the shipped host with no game servers.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import net from 'node:net'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { x as extract } from 'tar'
import { readPackageFromTgz } from './pack-plugin.mjs'
import { pluginCompatibility } from '../src/plugin-contract.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const market = path.resolve(process.argv[2])
const release = path.resolve(process.argv[3])
const indexBytes = await fs.readFile(path.join(market, 'market.json'))
const index = JSON.parse(indexBytes)
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
assert.ok(index.packages.length > 0, 'market index must not be empty')
for (const entry of index.packages) {
  const file = path.join(market, entry.url)
  const bytes = await fs.readFile(file)
  assert.equal(digest(bytes), entry.sha256, entry.name)
  assert.equal(bytes.length, entry.size, entry.name)
  const pkg = await readPackageFromTgz(file)
  assert.equal(pkg.name, entry.name)
  assert.equal(pkg.version, entry.version)
  assert.equal(pluginCompatibility(pkg), null, entry.name)
  assert.equal(entry.accessApi, pkg.tsweb.accessApi)
  assert.equal(entry.clientApi, pkg.tsweb.clientApi)
  assert.equal(entry.hasClient, !!pkg.tsweb.client)
}

const work = await fs.mkdtemp(path.join(root, 'tmp/market-release-'))
console.log('[verify] isolated workspace: ' + work)
const pluginsDir = path.join(work, 'plugins'), dataDir = path.join(work, 'data')
await fs.cp(path.join(release, 'plugins'), pluginsDir, { recursive: true })
await fs.cp(path.join(release, 'src'), path.join(work, 'src'), { recursive: true })
await fs.cp(path.join(root, 'shared'), path.join(work, 'shared'), { recursive: true })
await fs.rm(path.join(pluginsDir, 'market'), { recursive: true })
const self = index.packages.find(entry => entry.name === 'market')
await extract({ file: path.join(market, self.url), cwd: pluginsDir })
await fs.mkdir(path.join(dataDir, 'market'), { recursive: true })
await fs.writeFile(path.join(dataDir, 'market/config.json'), JSON.stringify({ localDir: market }))
const socket = net.createServer()
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve))
const port = socket.address().port
await new Promise(resolve => socket.close(resolve))
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^TSWEB_|^NODE_OPTIONS$|^NODE_PATH$/i.test(key)))
Object.assign(env, { TSWEB_PORT: String(port), TSWEB_PLUGINS_DIR: pluginsDir, TSWEB_DATA_DIR: dataDir, TSWEB_INCOMING_DIR: path.join(work, 'incoming'), TSWEB_HOST_DLL: path.join(release, 'resources/TsWebHost.dll'), TSWEB_NONINTERACTIVE: '1' })
const child = spawn(process.execPath, [path.join(work, 'src/index.js')], { cwd: work, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
let output = '', ended = false, browser, token
child.stdout.on('data', bytes => { output += bytes })
child.stderr.on('data', bytes => { output += bytes })
const exit = new Promise(resolve => child.once('exit', code => { ended = true; resolve(code) }))
const origin = `http://127.0.0.1:${port}`
async function request(url, json, authenticated = true) {
  const headers = { 'Content-Type': 'application/json', ...(authenticated && token ? { Authorization: `Bearer ${token}` } : {}) }
  const response = await fetch(origin + url, { method: json === undefined ? 'GET' : 'POST', headers, body: json === undefined ? undefined : JSON.stringify(json), signal: AbortSignal.timeout(json === undefined ? 30000 : 120000) }).catch(error => { throw new Error(url + ' ' + JSON.stringify(json || {}) + ': ' + error.message, { cause: error }) })
  assert.ok(response.ok, `${url}: ${response.status} ${await response.clone().text()}`)
  return response.json()
}
async function readyAll() {
  for (let i = 0; i < 100; i++) {
    const { plugins } = await request('/api/plugins')
    const bad = plugins.filter(p => !p.enabled || !p.backendLoaded || p.backendState !== 'ready')
    if (!bad.length) return plugins
    if (bad.some(p => p.backendState === 'failed')) assert.fail(JSON.stringify(bad))
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.fail(JSON.stringify((await request('/api/plugins')).plugins))
}
try {
  let ready = false
  for (let i = 0; i < 200 && !ended; i++) {
    try { if ((await fetch(origin + '/api/setup/check', { signal: AbortSignal.timeout(500) })).ok) { ready = true; break } } catch {}
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.ok(ready, output)
  token = (await request('/api/auth/create-admin', { username: 'market-release-test', password: 'isolated-release-test-password' }, false)).token
  assert.ok(token)
  const before = await request('/api/market/list?force=1')
  assert.equal(before.plugins.length, index.packages.length)
  assert.ok(before.plugins.every(p => p.compatible && !p.compatibilityError))
  // 安装完成后的插件总数 = 本机已有（自带插件）+ 索引里新增的插件（依赖会自动带上）
  const initialPlugins = (await request('/api/plugins')).plugins
  const localBefore = new Set(initialPlugins.map(p => p.name))
  const webBackendVersion = initialPlugins.find(p => p.name === 'web')?.version
  const webBackendFiles = ['index.js', 'package.json']
  const webBackendHashes = await Promise.all(webBackendFiles.map(async file => digest(await fs.readFile(path.join(pluginsDir, 'web', file)))))
  /**
   * 安装顺序：依赖先于消费方（world-preview 要先于 history / house），
   * 再让 file-manager 先于 config-anything（文档声明的伴随插件）。
   * installDeps=true 复刻"管理员在弹窗里确认先下载依赖"，且依赖已装时不再重复下载；
   * 已装条目直接跳过（base 等自带插件 + 被依赖自动装上的 world-preview）。
   */
  const requiresOf = (name) => (index.packages.find(p => p.name === name)?.requires || [])
  const byName = new Map(index.packages.map(p => [p.name, p]))
  const order = [], placed = new Set()
  const place = (name) => {
    if (placed.has(name) || !byName.has(name)) return
    placed.add(name)
    for (const dep of requiresOf(name)) place(dep)
    order.push(byName.get(name))
  }
  for (const dep of requiresOf('file-manager')) place(dep)
  for (const entry of index.packages) place(entry.name)
  const fileManagerFirst = order.filter(p => p.name === 'file-manager').concat(order.filter(p => p.name !== 'file-manager'))
  for (const entry of fileManagerFirst.filter(p => p.name !== 'market')) {
    const listed = (await request('/api/market/list?force=1')).plugins.find(p => p.name === entry.name)
    if (listed?.installed) {
      if (listed.hasUpdate || listed.installedVersion !== entry.version) {
        await request(entry.name === 'web' ? '/api/market/host-ui' : '/api/market/update', { name: entry.name })
        console.log(`[verify] market update: ${entry.name}@${entry.version}`)
      } else console.log(`[verify] skip installed: ${entry.name}@${entry.version}`)
      continue
    }
    await request('/api/market/install', { name: entry.name, installDeps: true })
    console.log(`[verify] market install: ${entry.name}@${entry.version}`)
  }
  let plugins = await readyAll()
  assert.equal(plugins.length, new Set([...localBefore, ...index.packages.map(p => p.name)]).size)
  for (const entry of index.packages) assert.equal(plugins.find(p => p.name === entry.name).version, entry.name === 'web' ? webBackendVersion : entry.version)
  for (const [i, file] of webBackendFiles.entries()) assert.equal(digest(await fs.readFile(path.join(pluginsDir, 'web', file))), webBackendHashes[i])
  // web 是宿主前端投放件（市场 UI 明确禁止停用），它的后端半负责登记 web:plugins 功能；
  // 通过裸 API 停掉它会让 /api/plugins 退化成本机视图，属于自伤，不在启停验收范围内。
  const critical = new Set(['accounts', 'base', 'market', 'servers', 'web'])
  for (const entry of index.packages.filter(p => !critical.has(p.name))) {
    await request(`/api/plugins/${entry.name}/disable`, {})
    assert.equal((await request('/api/plugins')).plugins.find(p => p.name === entry.name).backendLoaded, false)
    await request(`/api/plugins/${entry.name}/enable`, {})
  }
  plugins = await readyAll()
  const after = await request('/api/market/list?force=1')
  assert.equal(after.hostUi.version, index.packages.find(p => p.name === 'web').version)
  assert.equal(after.plugins.find(p => p.name === 'web').installedVersion, after.hostUi.version)
  assert.ok(after.plugins.every(p => p.compatible && p.installed && !p.hasUpdate))
  const { chromium } = await import(process.env.TSWEB_PLAYWRIGHT_MODULE)
  browser = await chromium.launch({ executablePath: process.env.TSWEB_CHROME, headless: true })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  const errors = [], badAssets = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('response', r => { if (r.status() >= 400 && /\.(js|css)(\?|$)/.test(r.url())) badAssets.push(r.url()) })
  await page.addInitScript(value => localStorage.setItem('tsweb_token', value), token)
  await page.goto(origin + '/#/b/plugins')
  await page.locator('.user-name').waitFor()
  const clientNames = plugins.filter(p => p.enabled && p.client).map(p => p.name).sort()
  await page.waitForFunction(expected => {
    const provides = document.querySelector('#app').__vue_app__._context.provides
    const host = Reflect.ownKeys(provides).map(key => provides[key]).find(value => value?.manager?.loaded && value?.state?.errors)
    return host && (Object.keys(host.state.errors).length || host.manager.loaded.size === expected)
  }, clientNames.length)
  const client = await page.evaluate(() => {
    const provides = document.querySelector('#app').__vue_app__._context.provides
    const host = Reflect.ownKeys(provides).map(key => provides[key]).find(value => value?.manager?.loaded && value?.state?.errors)
    return { names: [...host.manager.loaded.keys()].sort(), errors: { ...host.state.errors } }
  })
  assert.deepEqual(client.errors, {})
  assert.deepEqual(client.names, clientNames)
  assert.deepEqual(errors, [])
  assert.deepEqual(badAssets, [])
  await page.screenshot({ path: path.join(work, 'plugins.png'), fullPage: true })
  const report = { testedAt: new Date().toISOString(), result: 'passed', indexSha256: digest(indexBytes), marketPackages: index.packages.map(({ name, version, sha256 }) => ({ name, version, sha256 })), backendsReady: plugins.length, browserClientsLoaded: client.names, checks: ['package checksums and embedded compatibility', 'market list compatibility', 'actual market installer and guarded loader', 'disable and re-enable', 'actual Chrome frontend initialization'], realGameTested: false }
  await fs.writeFile(path.join(work, 'verification.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(`[verify] all ${index.packages.length} market packages, ${plugins.length} ready backends and ` + client.names.length + ' browser clients passed')
  console.log('[verify] report: ' + path.join(work, 'verification.json'))
} finally {
  if (browser) await browser.close()
  if (!ended) child.stdin.write('exit\n')
  const code = await Promise.race([exit, new Promise(resolve => { const timer = setTimeout(() => resolve('timeout'), 10000); timer.unref() })])
  if (!ended) { child.kill(); await exit }
  await fs.writeFile(path.join(work, 'boot.log'), output)
  assert.equal(code, 0, output)
}
