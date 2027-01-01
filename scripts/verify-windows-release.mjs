#!/usr/bin/env node
/** Verify real archives and smoke both launchers without touching deployed servers. */
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import net from 'node:net'
import http from 'node:http'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { RELEASE_PLUGINS, verifyRelease } from './build-windows-release.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sha = data => crypto.createHash('sha256').update(data).digest('hex')
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

async function tree(dir, rel = '') {
  const files = []
  for (const entry of await fs.readdir(path.join(dir, rel), { withFileTypes: true })) {
    const file = path.posix.join(rel, entry.name)
    if (entry.isDirectory()) files.push(...await tree(dir, file))
    else files.push(file)
  }
  return files.sort()
}

async function checkManifest(dir, full) {
  await verifyRelease(dir, full)
  const manifest = JSON.parse(await fs.readFile(path.join(dir, 'release.json'), 'utf8'))
  assert.equal(manifest.variant, full ? 'win' : 'win-lite')
  assert.equal(manifest.node.bundled, full)
  assert.deepEqual(manifest.plugins.map(p => p.name).sort(), [...RELEASE_PLUGINS].sort())
  const actualFiles = (await tree(dir)).filter(file => file !== 'release.json')
  assert.deepEqual(actualFiles, Object.keys(manifest.files).sort(), 'Manifest must cover every file')
  for (let i = 0; i < actualFiles.length; i += 32) {
    await Promise.all(actualFiles.slice(i, i + 32).map(async file => {
      const bytes = await fs.readFile(path.join(dir, file))
      assert.equal(bytes.length, manifest.files[file].size, file)
      assert.equal(sha(bytes), manifest.files[file].sha256, file)
    }))
  }
  return manifest
}

async function freePort() {
  const server = net.createServer()
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const port = server.address().port
  await new Promise(resolve => server.close(resolve))
  return port
}

async function fakeConsoleServer() {
  const token = crypto.randomBytes(24).toString('hex'), commands = []
  let sscEnabled = false
  const logs = [{ id: 1, time: Date.now(), segments: [{ t: 'verify-console: game log', c: 'Green' }] }]
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost')
    res.setHeader('Content-Type', 'application/json')
    if (url.pathname === '/tsweb/stream') { res.writeHead(404); return res.end('{}') }
    if (url.searchParams.get('token') !== token) { res.writeHead(403); return res.end('{}') }
    let data = { status: '200' }
    if (url.pathname === '/v3/server/rawcmd') {
      const raw = url.searchParams.get('cmd'); commands.push(raw)
      // Mirror the confirmed native parser behavior instead of accepting bare text.
      if (!raw?.startsWith('/')) { res.end(JSON.stringify({ status: '400', error: 'missing command prefix' })); return }
      const cmd = raw.slice(1)
      data = cmd === 'test-denied' ? { status: '403', response: 'verify-console: command denied' }
        : { status: '200', response: cmd === 'save' ? [] : [`verify-console: result ${cmd}`, '<script>not executable</script>'] }
    } else if (url.pathname === '/data/base/console/logs') {
      const after = url.searchParams.get('epoch') === 'test-session' ? Number(url.searchParams.get('after')) : 0
      data = { status: '200', epoch: 'test-session', cursor: logs.at(-1).id, logs: logs.filter(line => line.id > after), hasMore: false }
    } else if (url.pathname === '/v2/players/list') data.players = []
    else if (url.pathname === '/v2/server/status') Object.assign(data, { name: 'fake game', playercount: 0, maxplayers: 16, players: [], world: '' })
    else if (url.pathname === '/data/base/players/list') Object.assign(data, { users: [], total: 0, onlineCount: 0, page: 1, pageSize: 100 })
    else if (url.pathname === '/v3/bans/list') Object.assign(data, { bans: [], total: 0 })
    else if (url.pathname === '/data/base/worlds') Object.assign(data, { session: 'test-session', ready: true, stage: 'ready', directories: [] })
    else if (url.pathname === '/data/base/world/progress') Object.assign(data, { Bosses: [] })
    else if (url.pathname === '/data/base/groups/list') Object.assign(data, { groups: [{ GroupName: 'default' }] })
    else if (url.pathname === '/data/base/ssc' || url.pathname === '/data/base/ssc/save') {
      if (url.pathname.endsWith('/save')) {
        if (url.searchParams.get('version') !== sha(String(sscEnabled))) { res.end(JSON.stringify({ status: '409', error: '配置已变化' })); return }
        sscEnabled = url.searchParams.get('enabled') === 'true'
      }
      Object.assign(data, { enabled: sscEnabled, runtimeEnabled: false, version: sha(String(sscEnabled)), needsRestart: sscEnabled })
    }
    else if (url.pathname !== '/tokentest') { res.writeHead(404); data = { status: '404' } }
    res.end(JSON.stringify(data))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return { server, token, commands, logs, port: server.address().port }
}

async function smoke(dir, full, work) {
  const variant = full ? 'win' : 'win-lite'
  const dataDir = path.join(work, variant + '-state')
  const incoming = path.join(work, variant + '-incoming')
  const port = await freePort(), origin = `http://127.0.0.1:${port}`
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^TSWEB_|^NODE_OPTIONS$|^NODE_PATH$/i.test(key)))
  if (full) {
    for (const key of Object.keys(env)) if (key.toLowerCase() === 'path') delete env[key]
    env.Path = `${process.env.SystemRoot}\\System32;${process.env.SystemRoot}`
  }
  Object.assign(env, { TSWEB_PORT: String(port), TSWEB_DATA_DIR: dataDir, TSWEB_INCOMING_DIR: incoming, TSWEB_NONINTERACTIVE: '1' })
  const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'tsweb.bat'], { cwd: dir, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  let output = '', ended = false, exitCode
  child.stdout.on('data', bytes => { output += bytes.toString() })
  child.stderr.on('data', bytes => { output += bytes.toString() })
  child.on('exit', code => { ended = true; exitCode = code })
  child.on('error', error => { output += error.message; ended = true })
  const request = async (url, options = {}, expected = 200) => {
    const response = await fetch(origin + url, { ...options, signal: AbortSignal.timeout(10000) })
    assert.equal(response.status, expected, `${variant} ${url}: ${await response.clone().text()}`)
    return response
  }
  let browser, game
  try {
    let ready = false
    for (let i = 0; i < 200 && !ended; i++) {
      try { const response = await fetch(origin + '/api/setup/check', { signal: AbortSignal.timeout(700) }); if (response.ok) { ready = true; break } } catch {}
      await pause(150)
    }
    assert.ok(ready, `${variant} launcher failed (exit=${exitCode}): ${output}`)
    assert.deepEqual(await (await request('/api/setup/check')).json(), { configured: false, hasAccounts: false })
    await request('/api/plugins', {}, 401)
    const password = '局域网🔑-' + crypto.randomBytes(24).toString('base64url')
    const body = JSON.stringify({ username: 'release-smoke-admin', password })
    const jsonHeaders = { 'Content-Type': 'application/json' }
    const admin = await (await request('/api/auth/create-admin', { method: 'POST', headers: jsonHeaders, body })).json()
    assert.ok(admin.token)
    await request('/api/auth/create-admin', { method: 'POST', headers: jsonHeaders, body }, 409)
    const headers = { ...jsonHeaders, Authorization: 'Bearer ' + admin.token }
    const plugins = (await (await request('/api/plugins', { headers })).json()).plugins
    assert.deepEqual(plugins.map(p => p.name).sort(), [...RELEASE_PLUGINS].sort())
    assert.ok(plugins.every(p => p.backendLoaded && p.enabled && !p.missing), 'All eight plugin backends must load')
    for (const name of ['base', 'market']) {
      const plugin = plugins.find(p => p.name === name)
      assert.ok(plugin.client && plugin.styles.length)
      for (const url of [plugin.client, ...plugin.styles]) await request(url)
    }
    for (const url of ['/api/me', '/api/auth/permissions', '/api/servers', '/api/setup/platform']) await request(url, { headers })
    await request('/api/ui/context', { method: 'POST', headers, body: '{}' })
    const html = await (await request('/')).text()
    for (const [, url] of html.matchAll(/(?:src|href)="(\/[^\"]+)"/g)) await request(url)
    for (const url of ['/sdk.js', '/sdk.css', '/vendor/vue.js', '/vendor/vue-router.js']) await request(url)
    const fakeServer = path.join(work, variant + '-fake-game')
    await fs.mkdir(path.join(fakeServer, 'tshock'), { recursive: true })
    await fs.writeFile(path.join(fakeServer, 'tshock/config.json'), JSON.stringify({ Settings: { RestApiPort: 18787, RestApiEnabled: false } }))
    const setup = await (await request('/api/setup/auto-read', { method: 'POST', headers, body: JSON.stringify({ processPath: path.join(fakeServer, 'TShock.Server.exe') }) })).json()
    assert.equal(setup.success, true)
    assert.equal(setup.copyNote.status, 'copied')
    assert.equal(setup.warning, null)
    assert.equal(sha(await fs.readFile(path.join(fakeServer, 'ServerPlugins/TsWebHost.dll'))), sha(await fs.readFile(path.join(dir, 'resources/TsWebHost.dll'))))
    const setupAgain = await (await request('/api/setup/auto-read', { method: 'POST', headers, body: JSON.stringify({ processPath: path.join(fakeServer, 'TShock.Server.exe') }) })).json()
    assert.equal(setupAgain.copyNote.status, 'exists')
    assert.equal(setupAgain.configChanged, false)
    assert.equal(setupAgain.needsRestart, false)
    await fs.copyFile(path.join(dir, 'resources/TsWebHost.dll'), path.join(fakeServer, 'ServerPlugins/old-renamed.dll'))
    const cleaned = await (await request('/api/setup/auto-read', { method: 'POST', headers, body: JSON.stringify({ processPath: path.join(fakeServer, 'TShock.Server.exe') }) })).json()
    assert.equal(cleaned.copyNote.status, 'replaced')
    assert.equal(cleaned.copyNote.retired.length, 2)
    assert.equal(cleaned.warning, null)
    assert.ok(cleaned.copyNote.backup.startsWith(path.join(fakeServer, '.tsweb-backups')))
    assert.ok(!(await fs.readdir(dir)).includes('data'), 'Smoke state must remain outside package')
    game = await fakeConsoleServer()
    const registered = await (await request('/api/servers', { method: 'POST', headers, body: JSON.stringify({ name: '隔离控制台测试服', host: '127.0.0.1', port: game.port, token: game.token }) })).json()
    const serverId = registered.server.id
    const uiContext = await (await request('/api/ui/context', { method: 'POST', headers, body: JSON.stringify({ serverId }) })).json()
    for (const feature of ['web:overview', 'base:players', 'base:player-detail', 'base:terminal', 'base:groups']) {
      assert.equal(uiContext.features[feature], true, `${variant}: basic feature ${feature}`)
    }
    assert.equal(uiContext.actions['online-stats.get.online.stats.hourly'], undefined)
    // This fixture exposes REST only: even a successful native REST test must
    // not complete onboarding without a receiver and a confirmed Base hash.
    const pending = await (await request('/api/setup/auto-verify', { method: 'POST', headers, body: JSON.stringify({ host: '127.0.0.1', port: game.port, apiKey: game.token }) })).json()
    assert.equal(pending.success, false)
    assert.equal(pending.pending, true)
    assert.equal(pending.serverId, serverId)
    assert.equal((await (await request('/api/servers', { headers })).json()).servers.length, 1)
    const logsResponse = await (await request(`/api/servers/${serverId}/console/logs`, { headers })).json()
    assert.equal(logsResponse.logs[0].segments[0].t, 'verify-console: game log')
    await request(`/api/servers/${serverId}/console/logs`, {}, 401)
    await request(`/api/servers/${serverId}/command`, { method: 'POST', headers, body: JSON.stringify({ cmd: 'test-denied' }) }, 502)
    if (process.env.TSWEB_PLAYWRIGHT_MODULE) {
      const { chromium } = await import(process.env.TSWEB_PLAYWRIGHT_MODULE)
      browser = await chromium.launch({ executablePath: process.env.TSWEB_CHROME, headless: true, args: ['--host-resolver-rules=MAP tsweb-http.test 127.0.0.1', '--no-proxy-server'] })
      for (const insecure of [false, true]) {
        const mode = insecure ? 'http-fallback' : 'localhost-webcrypto'
        const browserOrigin = insecure ? `http://tsweb-http.test:${port}` : origin
        const context = await browser.newContext({ viewport: { width: 1440, height: 960 } })
        const page = await context.newPage(), pageErrors = [], failedAssets = [], optionalRequests = [], baseApiFailures = []
        page.on('pageerror', error => pageErrors.push(error.message))
        page.on('response', response => { if (response.status() >= 400 && /\.(?:js|css)(?:\?|$)/.test(response.url())) failedAssets.push(response.url()) })
        page.on('request', request => { if (/\/api\/(online-stats|file-manager|registration|anticheat)\//.test(request.url())) optionalRequests.push(request.url()) })
        const recordBaseFailure = response => { if (response.status() >= 400 && new URL(response.url()).pathname.startsWith('/api/')) baseApiFailures.push(new URL(response.url()).pathname) }
        // Supply an empty deterministic catalog; online index availability is a separate network check.
        await page.route('**/api/market/list*', route => route.fulfill({ json: { plugins: [], favorites: [] } }))
        await page.goto(browserOrigin + '/#/b/plugins')
        await page.locator('input[autocomplete="username"]').waitFor()
        const cryptoContext = await page.evaluate(() => ({ secure: isSecureContext, subtle: typeof globalThis.crypto?.subtle, random: typeof globalThis.crypto?.getRandomValues }))
        assert.equal(cryptoContext.secure, !insecure, mode)
        assert.equal(cryptoContext.subtle, insecure ? 'undefined' : 'object', mode)
        assert.equal(cryptoContext.random, 'function', mode)
        const challenges = new Set()
        const submitLogin = async (value, expected) => {
          await page.locator('input[autocomplete="username"]').fill('release-smoke-admin')
          await page.locator('input[type="password"]').fill(value)
          const pending = page.waitForResponse(response => response.url().endsWith('/api/auth/login') && response.request().method() === 'POST')
          await page.getByRole('button', { name: '登录', exact: true }).click()
          const response = await pending
          assert.equal(response.status(), expected, `${variant} ${mode}: login response`)
          const payload = response.request().postDataJSON()
          assert.equal(payload.username, 'release-smoke-admin')
          assert.ok(!Object.hasOwn(payload, 'password'), 'Login must never fall back to plaintext')
          assert.equal(Buffer.from(payload.encryptedPassword, 'base64').length, 256)
          assert.ok(payload.keyId && !challenges.has(payload.keyId), 'Each login attempt needs a fresh challenge')
          challenges.add(payload.keyId)
        }
        await submitLogin('incorrect-password', 401)
        await page.getByRole('alert').waitFor()
        await submitLogin(password, 200)
        await page.locator('.user-name').waitFor()
        assert.equal(await page.locator('.user-name').innerText(), 'release-smoke-admin')
        await page.reload()
        await page.locator('.user-name').waitFor()
        await page.getByRole('button', { name: '退出登录', exact: true }).click()
        await page.locator('input[autocomplete="username"]').waitFor()
        await submitLogin(password, 200)
        await page.locator('.user-name').waitFor()
        await page.goto(browserOrigin + '/#/b/plugins')
        await page.locator('.user-name').waitFor()
        await page.waitForTimeout(500)
        assert.ok((await page.locator('body').innerText()).includes('插件'))
        await page.screenshot({ path: path.join(work, `${variant}-${mode}-plugins.png`), fullPage: true })
        page.on('response', recordBaseFailure)
        await page.goto(browserOrigin + '/#/s/overview')
        await page.locator('.dashboard').waitFor()
        await page.locator('nav a[href="#/s/overview"]').waitFor()
        await page.locator('nav a[href="#/s/players"]').waitFor()
        await page.waitForTimeout(1200)
        assert.equal(await page.getByRole('alert').count(), 0, await page.locator('body').innerText())
        assert.ok((await page.locator('body').innerText()).includes('注册总数'))
        await page.screenshot({ path: path.join(work, `${variant}-${mode}-overview.png`), fullPage: true })
        await page.locator('nav a[href="#/s/players"]').click()
        await page.locator('.player-list-root').waitFor()
        await page.waitForTimeout(1000)
        assert.equal(await page.getByRole('alert').count(), 0, await page.locator('body').innerText())
        await page.screenshot({ path: path.join(work, `${variant}-${mode}-players.png`), fullPage: true })
        page.off('response', recordBaseFailure)
        assert.deepEqual(baseApiFailures, [], 'Basic pages must not fail upstream requests')
        assert.deepEqual(optionalRequests, [], 'Basic pages must not request absent optional statistics')
        await page.goto(browserOrigin + '/#/b/servers')
        await page.locator('.server-card').first().click()
        await page.getByRole('button', { name: '初始化设置', exact: true }).click()
        const init = page.getByRole('dialog', { name: '初始化插件设置', exact: true })
        await init.getByText('服务器面向哪类玩家？', { exact: true }).waitFor()
        const choose = async text => { const button = init.getByRole('button').filter({ hasText: text }); await button.click(); await button.click() }
        await choose('熟悉网友服')
        await init.getByText('SSC（服务器角色存储）', { exact: true }).waitFor()
        await choose('开启 SSC')
        await init.getByText('快速为玩家组添加常用权限', { exact: true }).waitFor()
        await init.getByRole('button', { name: '跳过权限添加', exact: true }).click()
        await init.getByText('确认初始化设置', { exact: true }).waitFor()
        const finish = init.getByRole('button', { name: /^确认完成初始化/ })
        await finish.click()
        const saveResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/base/ssc' && response.request().method() === 'POST')
        await init.getByRole('button', { name: /^再次点击确认完成/ }).click()
        assert.equal((await saveResponse).status(), 200)
        await init.getByText('初始化设置已保存', { exact: true }).waitFor()
        assert.equal(await init.getByText('SSC（服务器角色存储）：已保存', { exact: true }).count(), 1)
        await page.screenshot({ path: path.join(work, `${variant}-${mode}-initialization.png`), fullPage: true })
        await init.getByRole('button', { name: '完成', exact: true }).click()
        assert.deepEqual(optionalRequests, [], 'Initialization must use only declared Base endpoints')
        await page.goto(browserOrigin + '/#/s/terminal')
        const consoleCard = page.getByRole('region', { name: '服务器控制台' })
        // section[aria-label] is a region in the browser accessibility tree.
        await consoleCard.getByText('verify-console: game log', { exact: true }).waitFor()
        await consoleCard.locator('.status-dot.connected').waitFor()
        const submitCommand = async cmd => {
          await page.getByRole('textbox', { name: '服务器命令' }).fill(cmd)
          const pending = page.waitForResponse(response => response.url().endsWith(`/api/servers/${serverId}/command`))
          await page.getByRole('button', { name: '发送', exact: true }).click()
          return pending
        }
        assert.equal((await submitCommand('playing')).status(), 200)
        await consoleCard.getByText('verify-console: result playing', { exact: true }).waitFor()
        await consoleCard.getByText('<script>not executable</script>', { exact: true }).waitFor()
        assert.equal(await page.getByRole('textbox', { name: '服务器命令' }).inputValue(), '')
        assert.equal((await submitCommand('save')).status(), 200)
        await consoleCard.getByText('命令请求成功，服务器未返回输出。', { exact: true }).waitFor()
        assert.equal((await submitCommand('test-denied')).status(), 502)
        await consoleCard.getByRole('alert').filter({ hasText: 'verify-console: command denied' }).waitFor()
        assert.equal(await page.getByRole('textbox', { name: '服务器命令' }).inputValue(), 'test-denied')
        const logText = `verify-console: incremental ${variant} ${mode}`
        game.logs.push({ id: game.logs.at(-1).id + 1, time: Date.now(), segments: [{ t: logText, c: 'Yellow' }] })
        await consoleCard.getByText(logText, { exact: true }).waitFor()
        assert.equal(await consoleCard.getByText('verify-console: game log', { exact: true }).count(), 1)
        await consoleCard.getByRole('alert').filter({ hasText: 'verify-console: command denied' }).waitFor()
        await page.screenshot({ path: path.join(work, `${variant}-${mode}-console.png`), fullPage: true })
        await page.goto(browserOrigin + '/#/b/market')
        await page.waitForFunction(() => document.body.innerText.includes('插件市场'))
        await page.waitForTimeout(500)
        assert.ok(!(await page.locator('body').innerText()).includes('页面加载失败'))
        await page.screenshot({ path: path.join(work, `${variant}-${mode}-market.png`), fullPage: true })
        assert.deepEqual(pageErrors, [], 'Browser runtime errors')
        assert.deepEqual(failedAssets, [], 'Missing frontend assets')
        await context.close()
        console.log(`[verify] ${variant} ${mode}: RSA login, base overview and players, actual console command forms, empty output, logical errors and incremental game logs passed`)
      }
      await browser.close(); browser = null
    }
    console.log(`[verify] ${variant}: clean bootstrap, auth, eight backends, frontend assets, fake-server receiver installation${process.env.TSWEB_PLAYWRIGHT_MODULE ? ', browser UI' : ''} passed`)
    return { variant, plugins: plugins.map(p => ({ name: p.name, version: p.version })), browser: !!process.env.TSWEB_PLAYWRIGHT_MODULE, basePagesVerified: !!process.env.TSWEB_PLAYWRIGHT_MODULE, pluginInitializationVerified: !!process.env.TSWEB_PLAYWRIGHT_MODULE, loginContexts: process.env.TSWEB_PLAYWRIGHT_MODULE ? ['localhost-webcrypto', 'http-fallback'] : [], console: { transport: 'authenticated REST', backend: 'isolated fake TShock', submittedCommands: game.commands, realGameTested: false } }
  } finally {
    if (browser) await browser.close()
    if (!ended) {
      child.stdin.write('exit\n')
      for (let i = 0; i < 100 && !ended; i++) await pause(100)
      if (!ended) execFileSync('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true })
    }
    await fs.writeFile(path.join(work, variant + '-boot.log'), output)
    if (game) { game.server.closeAllConnections(); await new Promise(resolve => game.server.close(resolve)) }
  }
}

const out = path.resolve(process.argv[2] || '')
assert.ok(process.argv[2], 'Usage: node scripts/verify-windows-release.mjs <release-directory>')
const summary = JSON.parse(await fs.readFile(path.join(out, 'release-summary.json'), 'utf8'))
const checksumText = await fs.readFile(path.join(out, 'SHA256SUMS.txt'), 'utf8')
const work = await fs.mkdtemp(path.join(root, 'tmp', '发行 验证-'))
console.log('[verify] isolated workspace: ' + work)
const manifests = [], smokeResults = []
for (const archive of summary.archives) {
  assert.ok(checksumText.includes(`${archive.sha256}  ${archive.file}`))
  const zip = path.join(out, archive.file), bytes = await fs.readFile(zip)
  assert.equal(bytes.subarray(0, 4).toString('hex'), '504b0304')
  assert.equal(bytes.length, archive.size)
  assert.equal(sha(bytes), archive.sha256)
  const dest = path.join(work, archive.file.replace(/\.zip$/, ''))
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory($env:TSWEB_VERIFY_ZIP, $env:TSWEB_VERIFY_DEST)'], { env: { ...process.env, TSWEB_VERIFY_ZIP: zip, TSWEB_VERIFY_DEST: dest }, windowsHide: true })
  const dir = path.join(dest, archive.file.replace(/\.zip$/, ''))
  const full = !archive.file.includes('win-lite')
  const manifest = await checkManifest(dir, full)
  manifests.push(manifest)
  smokeResults.push(await smoke(dir, full, work))
  // Startup must not modify shipped application, dependencies or plugin files.
  await checkManifest(dir, full)
}
assert.equal(manifests.length, 2)
const comparable = m => Object.fromEntries(Object.entries(m.files).filter(([file]) => !['README.md', 'tsweb.bat'].includes(file) && !file.startsWith('runtime/')))
assert.deepEqual(comparable(manifests[0]), comparable(manifests[1]), 'Both variants must contain identical application and dependency files')
assert.equal(manifests[0].source.sha256, manifests[1].source.sha256)
await fs.writeFile(path.join(work, 'verification.json'), JSON.stringify({ testedAt: new Date().toISOString(), archives: summary.archives, results: smokeResults, commonFiles: Object.keys(comparable(manifests[0])).length }, null, 2) + '\n')
console.log('[verify] archive checksums, complete file manifests, variant parity and isolated startup all passed')
