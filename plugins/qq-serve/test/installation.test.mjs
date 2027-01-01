/**
 * 合并后的整包安装验收（原「qq-official 独立打包安装」测试的替代）。
 *
 * 合并前这里验证 qq-official 能作为独立插件包安装；合并后该对象已不存在，
 * 改为验证**唯一的 qq-serve 包**：打包内容只含运行所需、真实宿主装载后三域服务
 * 同时就位、四类路由按合并契约鉴权、停用/重启用能释放并重建。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import express from 'express'
import { randomUUID, createHash } from 'node:crypto'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { LoaderService } from '../../../src/loader.js'
import { PluginRegistryService } from '../../../src/registry.js'
import { apply as applyAccounts } from '../../accounts/index.js'
import { validate, pack } from '../../../scripts/pack-plugin.mjs'
import { MarketService } from '../../market/index.js'

const root = fileURLToPath(new URL('../../../', import.meta.url))

/** 递归列出目录内全部相对路径（用于断言打包排除规则） */
async function listAll(dir, prefix = '') {
  const out = []
  for (const item of await fs.readdir(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${item.name}` : item.name
    if (item.isDirectory()) out.push(...await listAll(path.join(dir, item.name), rel))
    else out.push(rel)
  }
  return out
}

test('merged qq-serve package installs in real host, keeps three domains protected and survives disable/re-enable', async () => {
  const pluginDir = path.join(root, 'plugins/qq-serve')
  // 版本号从 package.json 读，避免每次发版都要改测试里的硬编码
  const pkg = JSON.parse(await fs.readFile(path.join(pluginDir, 'package.json'), 'utf8'))
  const output = path.join(root, 'dist/plugin-builds/qq-serve')
  let archive = process.env.TSWEB_QQ_SERVE_TEST_ARCHIVE
  if (!archive) {
    await validate(pluginDir, 'qq-serve', { build: true })
    archive = await pack(pluginDir, 'qq-serve', pkg.version, output)
  }
  const isolated = await fs.mkdtemp(path.join(root, 'tmp/qq-serve-install-'))
  const pluginsDir = path.join(isolated, 'plugins'), dataDir = path.join(isolated, 'data')
  await fs.mkdir(pluginsDir, { recursive: true })
  const ctx = new Context(), app = express().use(express.json())
  const servers = { loaded: true, servers: [], list: async () => [], getRaw: () => null }
  for (const [name, value] of Object.entries({
    webServer: { app }, terminal: { register() {}, unregister() {} },
    paths: { pluginsDir, dataDir, dataOf: name => path.join(dataDir, name) }, servers,
    tshock: { baseUrl: () => 'http://127.0.0.1:9/', request: async () => ({}) },
  })) ctx.provide(name, value)
  await applyAccounts(ctx)
  const loader = new LoaderService(ctx, { pluginsDir })
  const registry = new PluginRegistryService(ctx, { pluginsDir, dataDir })
  Object.assign(registry, { loader, servers, push: {} })
  let http
  try {
    const installed = await registry.installFromTgz(await fs.readFile(archive))
    assert.equal(installed.version, pkg.version)
    assert.equal(installed.enabled, true)
    assert.equal(loader.loaded.get('qq-serve').state, 'ready')

    // 三域服务由同一个插件提供：这是"合并为一个插件"的核心证据
    assert.equal(typeof ctx.qqServe.registerAdapter, 'function')
    assert.equal(typeof ctx.qqBind.registerCapability, 'function')
    assert.equal(typeof ctx.qqOfficial.registerAction, 'function')
    assert.equal(ctx.qqOfficial.status().state, 'unconfigured')

    // 打包内容只含运行所需：嵌套的开发目录与嵌套 dist 都不进包
    const installedDir = path.join(pluginsDir, 'qq-serve')
    const contents = await listAll(installedDir)
    const forbidden = contents.filter(rel => /(^|\/)(test|ui|client|engine)\//.test(rel) || /^(?!dist\/).+\/dist\//.test(rel) || rel.includes('node_modules/'))
    assert.deepEqual(forbidden, [], '发行包不应含源码/测试/旧构建产物')
    assert.ok(contents.includes('plugin/QqBind.dll'), '游戏服半必须随包下发')
    assert.ok(contents.includes('official/runtime/sdk.mjs'), '官方机器人运行时必须是构建产物')
    assert.equal(contents.includes('package-lock.json'), false)

    const sdk = await import(pathToFileURL(path.join(installedDir, 'official/runtime/sdk.mjs')).href)
    const bot = sdk.createBot({ appId: '123', appSecret: 'fake-not-a-real-credential' })
    assert.equal(typeof bot.start, 'function'); assert.equal(typeof bot.getGroupInfo, 'function'); bot.stop()

    // 四类路由按合并契约鉴权：未登录 401、无模块 403、授模块 200
    const password = randomUUID()
    await ctx.auth.createAccount('qq-admin', password, 'superadmin')
    await ctx.auth.createAccount('qq-denied', password, 'subadmin')
    await ctx.auth.createAccount('qq-delegated', password, 'subadmin',
      { globalPermissions: ['qq-serve.ui.settings', 'qq-bind.ui.qq-bind', 'qq-official.manage'] })
    const tokens = {}
    for (const user of ['admin', 'denied', 'delegated']) tokens[user] = await ctx.auth.issueToken(await ctx.auth.getAccount(`qq-${user}`))
    http = app.listen(0, '127.0.0.1'); await new Promise(resolve => http.once('listening', resolve))
    const base = `http://127.0.0.1:${http.address().port}`
    const call = (url, user, body) => fetch(base + url, {
      headers: { ...(user ? { Authorization: `Bearer ${tokens[user]}` } : {}), 'Content-Type': 'application/json' },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    })

    for (const url of ['/api/qq-serve/config', '/api/qq-serve/groups', '/api/qq-bind/list', '/api/qq-official/config']) {
      assert.equal((await call(url)).status, 401, `${url} 未登录必须 401`)
      assert.equal((await call(url, 'denied')).status, 403, `${url} 无模块必须 403`)
    }

    assert.equal((await call('/api/qq-official/test', null, { appId: '123' })).status, 401)
    assert.equal((await call('/api/qq-official/test', 'denied', { appId: '123' })).status, 403)
    assert.equal((await call('/api/qq-official/test', 'delegated', { appId: '123' })).status, 400, '官方管理授权可访问测试，未填写密钥只报校验错误')
    assert.equal((await call('/api/qq-serve/config', 'delegated')).status, 200)
    assert.equal((await call('/api/qq-bind/list', 'delegated')).status, 200)
    const officialConfig = await call('/api/qq-official/config', 'delegated')
    assert.equal(officialConfig.status, 200)
    assert.equal((await officialConfig.json()).hasSecret, false, '密钥不得回显')

    // 数据落在统一目录 data/qq-serve
    const config = await (await call('/api/qq-official/config', 'admin')).json()
    const credential = `fake-${randomUUID()}`
    const saved = await call('/api/qq-official/config', 'admin', { expectedRevision: config.revision,
      config: { appId: '1234567890', appSecret: credential, autoConnect: false, responseMode: 'text' } })
    assert.equal(saved.status, 200)
    assert.equal((await saved.text()).includes(credential), false)
    const stored = JSON.parse(await fs.readFile(path.join(dataDir, 'qq-serve/official-config.json'), 'utf8'))
    assert.equal(stored.config.appSecret, credential, '密钥只落统一数据目录')

    // Verify the real installed package persists the new controls through its
    // protected API and applies them to the adapter without connecting to QQ.
    const behavior = { lotteryEnabled: true, lotteryAdminsOnly: true, welcomeEnabled: true, welcomeText: '欢迎加入测试群', recallPasswordEnabled: true }
    assert.equal((await call('/api/qq-serve/config', 'denied', { onebot: { behavior } })).status, 403)
    const behaviorSaved = await call('/api/qq-serve/config', 'delegated', { onebot: { behavior } })
    assert.equal(behaviorSaved.status, 200)
    assert.deepEqual((await behaviorSaved.json()).onebot.behavior, behavior)
    assert.deepEqual(ctx.onebotBridge.config.behavior, behavior)
    assert.equal(ctx.onebotBridge.config.enabled, false, 'official mode keeps OneBot offline')

    ctx.qqServe.groups.observeOfficial('INSTALL_GROUP')
    for (const [url, body] of [
      ['/api/qq-serve/groups/enabled', { mode: 'official', id: 'INSTALL_GROUP', enabled: true }],
      ['/api/qq-serve/groups/refresh', {}],
      ['/api/qq-serve/groups/mappings/delete', { all: true }],
    ]) {
      assert.equal((await call(url, null, body)).status, 401)
      assert.equal((await call(url, 'denied', body)).status, 403)
      const response = await call(url, 'delegated', body)
      assert.equal(response.status, 200, `${url}: ${await response.text()}`)
    }
    assert.equal((await (await call('/api/qq-serve/groups', 'delegated')).json()).groups[0].enabled, true)

    // 停用必须真正释放官方机器人管理器并摘掉路由，重启用后恢复
    const previousManager = ctx.qqOfficial.manager
    await registry.disable('qq-serve')
    assert.equal(previousManager.disposed, true, '停用必须释放机器人管理器，而不是只摘路由')
    assert.equal((await call('/api/qq-official/config', 'admin')).status, 404)
    assert.equal((await call('/api/qq-bind/list', 'admin')).status, 404)
    assert.equal((await call('/api/qq-serve/groups', 'admin')).status, 404)
    await registry.enable('qq-serve')
    assert.deepEqual((await (await call('/api/qq-serve/config', 'delegated')).json()).onebot.behavior, behavior)
    assert.deepEqual(ctx.onebotBridge.config.behavior, behavior, 'new controls survive actual package reload')
    assert.equal((await call('/api/qq-official/config', 'admin')).status, 200)
    assert.equal((await call('/api/qq-bind/list', 'admin')).status, 200)
    assert.equal((await (await call('/api/qq-serve/groups', 'admin')).json()).groups[0].enabled, true, '群启用设置在重载后保留')
    // 合并后官方凭据只有一个权威来源：重启用必须仍认得已保存的 AppSecret
    assert.notEqual(ctx.qqOfficial.status().state, 'unconfigured', '重启用后不能丢掉已保存的官方凭据')
    assert.equal((await (await call('/api/qq-official/config', 'admin')).json()).hasSecret, true)

    // Production hosts do not carry optional renderer source directories. The
    // QQ download action must obtain the actual tgz through the market service.
    await assert.rejects(fs.access(path.join(pluginsDir, 'qq-render/package.json')), { code: 'ENOENT' })
    const renderDir = path.join(root, 'plugins/qq-render')
    const renderPkg = JSON.parse(await fs.readFile(path.join(renderDir, 'package.json'), 'utf8'))
    await validate(renderDir, 'qq-render', { build: true })
    const marketDir = path.join(isolated, 'market')
    await fs.mkdir(marketDir, { recursive: true })
    const renderArchive = await pack(renderDir, 'qq-render', renderPkg.version, marketDir)
    const renderBytes = await fs.readFile(renderArchive)
    await fs.writeFile(path.join(marketDir, 'market.json'), JSON.stringify({ schema: 1, packages: [
      { name: 'qq-serve', version: pkg.version, requires: [] },
      { name: 'qq-render', version: renderPkg.version, requires: ['qq-serve'], url: path.basename(renderArchive), size: renderBytes.length, sha256: createHash('sha256').update(renderBytes).digest('hex') },
    ] }))
    ctx.market = new MarketService(ctx, { localDir: marketDir })
    const rendererInstall = await call('/api/qq-serve/rendering', 'admin', { action: 'install' })
    const rendererState = await rendererInstall.json()
    assert.equal(rendererInstall.status, 200, JSON.stringify(rendererState))
    assert.equal(rendererState.version, renderPkg.version)
    assert.deepEqual(rendererState.supportedKinds, ['home', 'account', 'servers', 'players'])
    assert.equal(registry.get('qq-render').source, 'market')
    const savedRendering = await call('/api/qq-serve/rendering', 'admin', { action: 'save', revision: rendererState.config.revision, config: { theme: 'cream' } })
    assert.equal(savedRendering.status, 200)
    const rendererUpdate = await call('/api/qq-serve/rendering', 'admin', { action: 'update' })
    const updatedRendering = await rendererUpdate.json()
    assert.equal(rendererUpdate.status, 200, JSON.stringify(updatedRendering))
    assert.equal(updatedRendering.config.theme, 'cream', 'market hot update must preserve saved renderer preferences')
    const renderedHome = await call('/api/qq-serve/rendering/preview', 'admin', { kind: 'home', theme: 'cream' })
    assert.equal(renderedHome.status, 200)
    assert.match((await renderedHome.json()).images[0], /^data:image\/png;base64,iVBOR/)

    // Load the packaged vote plugin against the packaged QQ service/renderer.
    const voteDir = path.join(root, 'plugins/vote')
    const votePkg = JSON.parse(await fs.readFile(path.join(voteDir, 'package.json'), 'utf8'))
    await validate(voteDir, 'vote', { build: true })
    const voteArchive = await pack(voteDir, 'vote', votePkg.version, output)
    await registry.installFromTgz(await fs.readFile(voteArchive))
    await new Promise(resolve => setImmediate(resolve))
    const round = await ctx.vote.store.create({ title: '正式包回执验收', options: ['经典原版', '专家模式'], allowUnbound: true, maxVotesPerUser: 2, baseWeight: 1 }, 'installation-test')
    const principal = { kind: 'bot', adapter: 'onebot', qq: '123456' }
    await ctx.qqBind.invoke('vote.cast', { principal, params: { option: '1' } })
    const cast = await ctx.qqBind.invoke('vote.cast', { principal, params: { option: '2' } })
    assert.deepEqual(cast.castOption, { id: round.options[1].id, text: '专家模式', index: 2 })
    const voteRender = await import(pathToFileURL(path.join(pluginsDir, 'vote/render.js')).href)
    for (const theme of ['pixel', 'space', 'cream', 'mist']) {
      const { pages } = voteRender.buildVotePages({ theme, result: cast, action: 'cast' })
      assert.match(pages[0], /投票成功/)
      assert.match(pages[0], /data-option-index="1" data-current="false" data-voted="true"/)
      const current = pages[0].split('data-option-index="2"')[1]
      assert.match(current, /^ data-current="true" data-voted="true"/)
      assert.match(current, /专家模式/)
      assert.match(current, /\+1 分/)
      assert.equal((pages[0].match(/data-vote-check="true"/g) || []).length, 2)
      assert.doesNotMatch(pages[0], /data-command-card="vote"/)
      const image = await ctx.qqRenderer.render('vote/results', { theme, result: cast, action: 'cast' })
      assert.equal(image.images[0].subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
    }
    // 宿主在停用时摘掉了本插件的 API layer（层数不随启用次数累积），所以这里断言的是
    // "一次启用应当产生的层数 = 该路径注册的方法数"，可防某个域被重复装配（会成倍增长）。
    const layersOf = route => app.router.stack.filter(layer => layer.route?.path === route).length
    assert.equal(layersOf('/api/qq-serve/config'), 2, 'GET+POST 各一层')
    assert.equal(layersOf('/api/qq-bind/list'), 1, '仅 GET 一层')
    assert.equal(layersOf('/api/qq-official/config'), 2, 'GET+POST 各一层')

    const report = { testedAt: new Date().toISOString(), result: 'passed',
      checks: ['merged package installation', 'nested dev dirs excluded', 'bundled SDK and DLL',
        'four route families authorized by one merged contract', 'secret masking',
        'unified data dir', 'disable releases manager and re-enable restores',
        'new OneBot settings authorized, applied and restored after reload',
        'installed vote cast identifies exact option and renders all four themes',
        'renderer market install without a local source directory', 'renderer package hot update preserves preferences', 'home PNG preview from installed package'],
      livePlatform: 'not connected' }
    await fs.writeFile(path.join(output, 'installation-validation.json'), JSON.stringify(report, null, 2) + '\n')
  } finally {
    await registry.sync.stop()
    for (const name of [...loader.loaded.keys()]) await loader.disable(name)
    if (http) { http.closeAllConnections(); await new Promise(resolve => http.close(resolve)) }
    await ctx.dispose?.()
    await fs.rm(isolated, { recursive: true, force: true })
  }
})
