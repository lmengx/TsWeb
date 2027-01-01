import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import access from '../../plugins/qq-serve/access.js'
import { PluginManager } from '../core/plugin-manager.js'

const dom = new JSDOM('<html><body><div id="tsweb-overlays"></div></body></html>', { url: 'http://localhost/' }).window
globalThis.getComputedStyle = dom.getComputedStyle.bind(dom)
for (const key of ['window', 'document', 'Document', 'ShadowRoot', 'Element', 'HTMLElement', 'SVGElement', 'Node', 'Event', 'history', 'location']) {
  Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom : dom[key] })
}

/**
 * QQ 控制台是唯一入口：绑定列表 / 渠道配置 / 群管理 / 身份协同 / 消息渲染 / 运行日志，
 * 每项配置只有一处归属。这里锁住四件事：
 *   1 页面注册数量与"没有藏起来的孤儿页"
 *   2 模式切换只发生在渠道配置，且缺项时前置拒绝
 *   3 OneBot 的端点/转移开关在 OneBot 页签保存，群管理独立且映射全自动
 *   4 官方机器人页签里是完整官方设置 + 指令开关（旧的恒 409 假开关已不存在）
 */
test('QQ 控制台：六页签、模式前置校验、群管理自动映射及各域接口', async () => {
  const { build } = await import('vite')
  const { default: vue } = await import('@vitejs/plugin-vue')
  const { mkdtemp } = await import('node:fs/promises')
  const { pathToFileURL } = await import('node:url')
  const directory = await mkdtemp(path.resolve('tmp/qq-serve-ui-'))
  await build({ configFile: false, plugins: [vue()],
    resolve: { alias: { '@tsweb/client': path.resolve('client/sdk.js') } },
    build: { outDir: directory, lib: { entry: path.resolve('plugins/qq-serve/ui/index.js'), formats: ['es'], fileName: () => 'views.mjs' },
      rollupOptions: { external: ['vue', 'vue-router'] } } })
  const mod = await import(pathToFileURL(path.join(directory, 'views.mjs')))
  assert.equal(typeof mod.default, 'function')
  const { mount, flushPromises } = await import('@vue/test-utils')
  const { reactive } = await import('vue')
  const { createRouter, createMemoryHistory } = await import('vue-router')

  const calls = [], errors = []
  let rendering = { installed: false, loaded: false, config: null, servers: [{ id: 's1', name: '测试服' }] }
  const config = {
    schema: 2, mode: 'onebot',
    official: { appId: '', hasSecret: false },
    onebot: { endpoint: 'http://127.0.0.1:5700', botQq: '123456', hasAccessToken: true, hasWebhookToken: true, allowTransfer: true },
  }
  const identity = {
    catalog: [{ id: 'menu', name: '菜单', group: '基础', scene: 'both', locked: false },
      { id: 'password', name: '改密码', group: '敏感', scene: 'private', locked: true }],
    commands: { menu: { enabled: true, scene: 'both' }, password: { enabled: true, scene: 'private' } },
    collab: { observation: true, assistQq: true, autoTransfer: false, autoTransferTrigger: ['menu'], writeBackLedger: true, windowMs: 5000, awaitMs: 2000, groupConfirmations: 5 },
    groups: [{ groupId: '7001', confirmations: 5 }],
  }
  const host = { state: reactive({ token: 'test', serverId: '', disposing: [] }), leaveGuards: new Set(),
    api: async (url, options = {}) => {
      calls.push([url, options])
      if (url === '/api/qq-serve/groups') return { mode: config.mode, groups: [{ id: '1234567', name: '测试群', joined: true, enabled: false, mappings: [] }], mappings: [] }
      if (url === '/api/qq-serve/rendering/preview') return { images: ['data:image/png;base64,iVBORw0KGgo='], sample: !options.json.live, pages: 1 }
      if (url === '/api/qq-serve/rendering') {
        if (options.json?.action === 'install') rendering = { ...rendering, installed: true, loaded: true, version: '1.2.0', supportedKinds: ['home', 'account', 'servers', 'players'], config: { enabled: true, theme: 'pixel', addresses: {}, revision: 'first' } }
        if (options.json?.action === 'save') rendering.config = { ...JSON.parse(JSON.stringify(options.json.config)), revision: 'saved' }
        return structuredClone(rendering)
      }
      if (url === '/api/qq-serve/test' || url === '/api/qq-official/test') return { ok: true, message: '测试成功（草稿）' }
      if (url === '/api/qq-official/identity') return structuredClone(identity)
      if (url === '/api/qq-official/config') return { appId: '', hasSecret: false, revision: 'r1', responseMode: 'text', keyboardMode: 'none' }
      if (url === '/api/qq-official/status') return { state: 'unconfigured', configured: false, connected: false, commands: [] }
      if (url === '/api/qq-official/logs') return { rows: [] }
      if (url.startsWith('/api/qq-bind/list')) return { rows: [{ username: 'Player1', qq: '123456', identity: { provider: 'qq-official', appId: '123', subject: 'OPENID_TEST_1234567890' } }], total: 1, summary: { total: 1, complete: 1, official: 0, qq: 0, empty: 0 } }
      if (url === '/api/qq-serve/status') return { mode: config.mode, adapters: { official: { connected: false }, onebot: { enabled: true, configured: true } }, failures: { official: '未配置官方凭据' } }
      if (url === '/api/qq-serve/config' && options.method === 'POST') {
        if (options.json?.mode) config.mode = options.json.mode
        if (options.json?.onebot) Object.assign(config.onebot, options.json.onebot)
        return structuredClone(config)
      }
      return structuredClone(config)
    } }
  const registry = { pages: [], sidebar: [], sections: [], columns: [], overviewPanels: [] }
  const manager = new PluginManager({ registry, loadStyle: async () => () => {}, importModule: async () => mod,
    context: { canFeature: id => access.features.some(f => f.id === id) }, onError: (name, error) => errors.push(error) })
  await manager.sync([{ name: 'qq-serve', clientApi: 2, client: 'test', enabled: true }])
  assert.deepEqual(errors, [])

  assert.equal(registry.pages.length, 3, '控制台 + 绑定台账直达页 + 官方机器人直达页')
  assert.equal(registry.sections.length, 1)
  assert.equal(registry.columns.length, 1)
  const consolePage = registry.pages.find(p => p.path === '/b/qq-serve')
  assert.ok(consolePage, '应注册 QQ 控制台页')
  assert.equal(registry.pages.find(p => p.path === '/b/qq-serve/classic'), undefined, '不应存在点不到的完整设置页')
  assert.ok(registry.pages.find(p => p.path === '/b/qq-bind'))
  assert.ok(registry.pages.find(p => p.path === '/b/qq-official'))

  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: consolePage.component }] })
  await router.push('/'); await router.isReady()
  const wrapper = mount(consolePage.component, { global: { plugins: [router], provide: { [Symbol.for('tsweb.vue.host')]: host } } })
  const posts = (url) => calls.filter(([u, o]) => u === url && o.method === 'POST')
  try {
    await flushPromises()
    assert.deepEqual(wrapper.findAll('.qs-tabs button').map(b => b.text()), ['绑定列表', '渠道配置', '群管理', '身份协同', '消息渲染', '运行日志'])
    assert.equal(wrapper.find('#qs-connect-tab').exists(), false, '连接配置页应已删除')
    // 默认落在绑定台账页签，且台账以 embedded 形式嵌入（不再多一层页标题）
    assert.equal(wrapper.get('#qs-bindings-tab').attributes('aria-selected'), 'true')
    assert.match(wrapper.text(), /OPENID_TEST_1234567890/)
    assert.equal(wrapper.findAll('h1').length, 1)

    await wrapper.get('#qs-groups-tab').trigger('click'); await flushPromises()
    assert.match(wrapper.get('[data-testid=group-management]').text(), /OneBot 模式/)
    assert.equal(wrapper.find('[data-testid=group-management] select').exists(), false)
    assert.equal(wrapper.find('[data-testid=group-management] input[name=qq-mode]').exists(), false)
    assert.ok(calls.some(([url]) => url === '/api/qq-serve/groups'))

    // 首页：模式卡 + 缺项前置拒绝
    await wrapper.get('#qs-channels-tab').trigger('click'); await flushPromises()
    assert.equal(wrapper.findAll('#qs-channels .qs-mode-card').length, 3)
    assert.equal(wrapper.findAll('#qs-channels .qs-mode-card.selected').length, 1)
    assert.match(wrapper.text(), /未配置官方凭据/, '接入未就绪要显示在首页')
    // 缺项时前置拒绝：点单选不提交，并说明缺哪一项
    const pickMode = async value => {
      const radio = wrapper.get(`input[name="qq-mode"][value="${value}"]`)
      radio.element.checked = true
      await radio.trigger('change')
      await flushPromises()
    }
    await pickMode('hybrid')
    assert.equal(posts('/api/qq-serve/config').length, 0, '缺 AppID 时不得提交模式切换')
    assert.match(wrapper.text(), /无法切换到混合.*AppID/)
    // 补齐官方凭据后允许切换（凭据在官方机器人页签填写，这里只验证放行条件）
    config.official = { appId: '123456', hasSecret: true }
    await wrapper.get('#qs-channels .qs-text-button').trigger('click'); await flushPromises()
    await pickMode('hybrid')
    assert.deepEqual(posts('/api/qq-serve/config').at(-1)[1].json, { mode: 'hybrid' })

    // OneBot 页签只保存连接和转移开关，手动群映射入口已移除。
    await wrapper.get('#qs-onebot-tab').trigger('click'); await flushPromises()
    assert.equal(wrapper.get('[data-testid="onebot-endpoint"]').element.value, 'http://127.0.0.1:5700')
    assert.equal(wrapper.get('[data-testid="onebot-token"]').element.value, '', '已保存的密钥绝不回显')
    assert.equal(wrapper.find('[data-testid="onebot-groups"]').exists(), false)
    await wrapper.get('[data-testid="onebot-endpoint"]').setValue('ws://127.0.0.1:6700')
    await wrapper.get('[data-testid="onebot-token"]').setValue('draft-token')
    await wrapper.get('[data-testid="onebot-transfer"]').setValue(false)
    for (const id of ['lottery-enabled', 'welcome-enabled', 'recall-enabled']) {
      assert.equal(wrapper.get('[data-testid="' + id + '"]').element.checked, false)
      await wrapper.get('[data-testid="' + id + '"]').setValue(true)
    }
    await wrapper.get('[data-testid="lottery-permission"]').setValue('everyone')
    await wrapper.get('[data-testid="welcome-text"]').setValue('欢迎新玩家，发送 help 查看帮助。')
    assert.match(wrapper.get('.ob-preview').text(), /@新成员.*欢迎新玩家/)
    assert.match(wrapper.get('.ob-save-actions').text(), /未保存/)
    const savesBeforeTest = posts('/api/qq-serve/config').length
    await wrapper.get('[data-testid="onebot-test"]').trigger('click'); await flushPromises()
    assert.deepEqual(posts('/api/qq-serve/test').at(-1)[1].json, { provider: 'onebot', onebot: { endpoint: 'ws://127.0.0.1:6700', botQq: '123456', accessToken: 'draft-token' } })
    assert.equal(posts('/api/qq-serve/config').length, savesBeforeTest, '测试不得保存配置')
    assert.equal(wrapper.get('[data-testid="onebot-token"]').element.value, 'draft-token')
    await wrapper.get('#qs-bindings-tab').trigger('click'); await wrapper.get('#qs-channels-tab').trigger('click')
    assert.equal(wrapper.get('[data-testid="onebot-token"]').element.value, 'draft-token', '切页签保留草稿')

    await wrapper.get('[data-testid="onebot-save"]').trigger('click'); await flushPromises()
    const savedOnebot = posts('/api/qq-serve/config').at(-1)[1].json
    assert.equal(savedOnebot.onebot.endpoint, 'ws://127.0.0.1:6700')
    assert.equal(savedOnebot.onebot.accessToken, 'draft-token')
    assert.equal(savedOnebot.onebot.allowTransfer, false)
    assert.deepEqual(savedOnebot.onebot.behavior, { lotteryEnabled: true, lotteryAdminsOnly: false, welcomeEnabled: true, welcomeText: '欢迎新玩家，发送 help 查看帮助。', recallPasswordEnabled: true })
    assert.equal(wrapper.get('[data-testid="welcome-text"]').element.value, '欢迎新玩家，发送 help 查看帮助。')
    assert.match(wrapper.get('.ob-save-actions').text(), /已与服务端同步/)
    const count = posts('/api/qq-serve/config').length
    await wrapper.get('[data-testid="welcome-text"]').setValue('  ')
    await wrapper.get('[data-testid="onebot-save"]').trigger('click'); await flushPromises()
    assert.equal(posts('/api/qq-serve/config').length, count)
    assert.match(wrapper.text(), /请填写欢迎语/)
    await wrapper.get('[data-testid="welcome-text"]').setValue('欢迎新玩家，发送 help 查看帮助。')
    assert.equal('groupMap' in savedOnebot.onebot, false, '群映射不再由连接配置写入')
    assert.equal('webhookToken' in savedOnebot.onebot, false, '未填写的密钥不得覆盖原值')
    assert.equal(wrapper.get('[data-testid="onebot-token"]').element.value, '', '保存后清空草稿密钥')

    // 协同开关（身份协同）走 identity 接口
    await wrapper.get('#qs-identity-tab').trigger('click'); await flushPromises()
    const collabToggle = wrapper.findAll('#qs-identity .qs-toggle-list input[type="checkbox"]')[0]
    await collabToggle.setValue(false); await flushPromises()
    assert.equal(posts('/api/qq-official/identity').length, 1)
    assert.equal(posts('/api/qq-official/identity')[0][1].json.collab.observation, false)

    // 官方机器人页签：完整官方设置（不含旧的三开关假控件）+ 指令开关
    await wrapper.get('#qs-channels-tab').trigger('click'); await flushPromises()
    await wrapper.get('#qs-official-tab').trigger('click'); await flushPromises()
    assert.equal(wrapper.find('[data-testid="menu-settings-shortcut"]').exists(), true, '菜单配置必须有可见直达入口')
    assert.equal(wrapper.find('#official-menu-settings').exists(), true)
    assert.equal(wrapper.find('#qs-official [data-testid="response-mode"]').exists(), true, '官方页签必须带完整富文本设置')
    assert.equal(wrapper.find('#qs-official [data-testid="clear-secret"]').exists(), false, '未保存密钥时不显示清除入口')
    const commandToggle = wrapper.findAll('#qs-official .qs-table input[type="checkbox"]').at(-1)
    await commandToggle.setValue(false); await flushPromises()
    const commandPost = posts('/api/qq-official/identity').at(-1)[1].json
    assert.ok(commandPost.commands, '指令开关必须走 identity 的 commands 补丁')
    assert.equal(posts('/api/qq-official/config').length, 0, '指令开关不得写成官方 config 补丁（那会恒 409）')

    await wrapper.get('#qs-logs-tab').trigger('click'); await flushPromises()
    assert.match(wrapper.get('#qs-logs').text(), /运行事件/)
    assert.equal(wrapper.find('#qs-logs input[type="password"]').exists(), false)
    await wrapper.get('#qs-bindings-tab').trigger('click'); await flushPromises()
    assert.match(wrapper.get('#qs-bindings').text(), /Player1/)
    // 消息渲染页签
    await wrapper.get('#qs-rendering-tab').trigger('click'); await flushPromises()
    assert.equal(wrapper.find('[data-testid="render-install"]').exists(), true)
    await wrapper.get('[data-testid="render-install"]').trigger('click'); await flushPromises()
    assert.equal(wrapper.findAll('[data-theme]').length, 3)
    assert.equal(wrapper.findAll('.qr-preview-tabs [role="tab"]').length, 3)
    assert.equal(wrapper.findAll('.qr-previews img').length, 1)
    assert.match(wrapper.get('.qr-previews').text(), /账户服务/)
    assert.equal(wrapper.find('#qr-home-tab').exists(), false)
    assert.match(wrapper.text(), /菜单只发送一条文字与原生按钮卡片/)
    await wrapper.get('#qr-account-tab').trigger('click'); await flushPromises()
    assert.match(wrapper.get('.qr-previews').text(), /演示资料.*不读取其他用户账号/)
    assert.equal(posts('/api/qq-serve/rendering/preview').some(([, request]) => request.json.kind === 'home'), false)
    assert.ok(posts('/api/qq-serve/rendering/preview').some(([, request]) => request.json.kind === 'account' && request.json.live === false))
    await wrapper.get('[data-theme="cream"]').trigger('click'); await flushPromises()
    assert.equal(rendering.config.theme, 'pixel', '选择风格只预览不保存')
    await wrapper.get('[aria-label="测试服游戏连接地址"]').setValue('play.example.com:7777')
    await wrapper.get('[data-testid="render-enabled"]').setValue(false)
    await wrapper.get('[data-testid="render-save"]').trigger('click'); await flushPromises()
    assert.equal(rendering.config.theme, 'cream')
    assert.equal(rendering.config.enabled, false)
    assert.equal(rendering.config.addresses.s1, 'play.example.com:7777')
  } finally { wrapper.unmount(); await manager.sync([]) }
  assert.equal(registry.pages.length, 0)
  assert.equal(host.leaveGuards.size, 0)
})
