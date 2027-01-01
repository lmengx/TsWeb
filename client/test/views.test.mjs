import { test, before } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import path from "node:path";
import { emptyLayout } from "../../plugins/web/navigation-model.js";
import { createServerListSync } from "../core/server-list-sync.js";
const document = new JSDOM(
  '<html><body><div id="tsweb-overlays" class="tsweb-ui"></div></body></html>',
  { url: "http://localhost/" },
).window;
for (const key of [
  "window",
  "document",
  "Document",
  "ShadowRoot",
  "Element",
  "HTMLElement",
  "SVGElement",
  "Node",
  "Event",
  "localStorage",
  "location",
  "history",
])
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value: key === "window" ? document : document[key],
  });
globalThis.confirm = () => true;
globalThis.prompt = () => null;
let mount, flushPromises, reactive, shallowReactive, views;
before(async () => {
  const { build } = await import("vite");
  const { default: vuePlugin } = await import("@vitejs/plugin-vue");
  await build({
    configFile: false,
    plugins: [vuePlugin()],
    resolve: { alias: { "@tsweb/client": path.resolve("client/sdk.js") } },
    build: {
      outDir: `tmp/client-test-${process.pid}`,
      emptyOutDir: true,
      lib: {
        entry: path.resolve("client/test/components-entry.js"),
        formats: ["es"],
        fileName: () => "views.mjs",
      },
      rollupOptions: { external: ["vue", "vue-router"] },
    },
  });
  ({ mount, flushPromises } = await import("@vue/test-utils"));
  ({ reactive, shallowReactive } = await import("vue"));
  views = await import(`../../tmp/client-test-${process.pid}/views.mjs`);
});
function fixture(component, api, props = {}, plugins = [], pluginPages = [], capabilities = {}) {
  if (component === views.Bans) props = { embedded: true, ...props };
  const calls = [];
  const state = reactive({
    user: { username: 'root', usergroup: 'superadmin' },
    serverId: "alpha",
    servers: [{ id: "alpha", name: "测试服" }],
    token: "test",
    notice: "",
    disposing: [],
    sidebarConfig: emptyLayout(),
  });
  const host = {
    state,
    canFeature: id => capabilities.canFeature ? capabilities.canFeature(id, state) : !id || ['accounts:self', 'web:overview'].includes(id) || (!['web:servers', 'web:plugins', 'web:sidebar', 'accounts:manage', 'base:player-tools', 'qq-bind:binding', 'qq-bind:qq-bind'].includes(id)) || state.user?.usergroup === 'superadmin',
    canAction: id => capabilities.canAction ? capabilities.canAction(id) : true,
    leaveGuards: new Set(),
    registry: shallowReactive({ pages: shallowReactive(pluginPages), sidebar: shallowReactive([]), sections: [], columns: [], overviewPanels: shallowReactive([]) }),
    manager: { clear() {} },
    restore: async () => {},
    resumeLogin: async () => {},
    logout: async () => {},
    api: async (url, options = {}) => {
      calls.push([url, options]);
      if (url === '/api/setup/check') return capabilities.setupStatus ? capabilities.setupStatus() : { hasAccounts: true };
      return api(url, options);
    },
    action: async (fn) => fn(),
    syncPlugins: async () => {},
    refreshSidebar: async () => JSON.parse(JSON.stringify(state.sidebarConfig)),
    saveSidebar: async (layout, revision) => { state.sidebarConfig = { ...layout, revision: revision + 1 }; return state.sidebarConfig; },
    refreshServers: async (options = {}) => {
      const result = await host.api('/api/servers', options);
      if (result.servers) state.servers = result.servers;
    },
    selectServer: id => { state.serverId = id; return true },
  };
  const wrapper = mount(component, {
    props,
    global: { plugins, stubs: component === views.Groups ? { transition: false } : {}, provide: { [Symbol.for("tsweb.vue.host")]: host } },
  });
  return { host, wrapper, calls };
}
test('base-only overview remains usable without requesting optional statistics APIs', async () => {
  const f = fixture(views.Overview, url => url.includes('/progress') ? { Bosses: [] }
    : url.includes('/status') ? { playercount: 0, players: [] }
    : url.includes('/bans') ? { total: 0, bans: [] } : { total: 0, users: [] }, {}, [], [], { canAction: () => false })
  try {
    await flushPromises()
    assert.equal(f.wrapper.find('.dashboard').exists(), true)
    assert.match(f.wrapper.text(), /注册总数/)
    assert.match(f.wrapper.text(), /在线统计插件未启用或无访问权限/)
    assert.equal(f.calls.some(([url]) => url.includes('/online')), false)
    assert.equal(f.wrapper.find('[role="alert"]').exists(), false)
  } finally { f.wrapper.unmount() }
})

test('registration keeps exact QQ notice in sync and saves only the selected server', async () => {
  let qqLoaded = true
  const f = fixture(views.Registration, (url, options) => {
    if (url === '/api/registration/status') return { qqLoaded }
    return { mode: options.json?.mode || 'default', qqLoaded }
  })
  try {
    await flushPromises()
    const notice = 'QQ登录会绕过白名单自动创建角色，未验证的连接无法通过自动注册抢占QQ绑定玩家的用户名'
    assert.equal(f.wrapper.get('.qq-login-note').text(), notice)
    await f.wrapper.get('input[value=block]').setValue()
    await new Promise(resolve => setTimeout(resolve, 550)); await flushPromises()
    assert.equal(f.calls.find(([url, options]) => url === '/api/registration/config' && options.method === 'POST')[1].json.mode, 'block')
    assert.match(f.wrapper.text(), /已保存/)
    qqLoaded = false; f.host.state.serverId = 'beta'; await flushPromises()
    assert.equal(f.wrapper.find('.qq-login-note').exists(), false)
    qqLoaded = true; f.host.state.serverId = 'alpha'; await flushPromises()
    assert.equal(f.wrapper.get('.qq-login-note').text(), notice)
  } finally { f.wrapper.unmount() }
})

test('registration ignores a late save reply after changing servers', async () => {
  let finish
  const f = fixture(views.Registration, (url, options) => options.method === 'POST'
    ? new Promise(resolve => { finish = resolve }) : { mode: 'default', qqLoaded: false })
  try {
    await flushPromises(); await f.wrapper.get('input[value=auto]').setValue()
    await new Promise(resolve => setTimeout(resolve, 550)); await flushPromises()
    f.host.state.serverId = 'beta'; await flushPromises()
    finish({ mode: 'auto', qqLoaded: true }); await flushPromises()
    assert.equal(f.wrapper.get('input[value=default]').element.checked, true)
    assert.equal(f.wrapper.find('.qq-login-note').exists(), false)
    assert.doesNotMatch(f.wrapper.text(), /已保存并生效/)
  } finally { f.wrapper.unmount() }
})

test('registration restores original cards and autosaves multiline password text without changing mode', async () => {
  let text = '原提示\n联系管理员', enabled = false
  const f = fixture(views.Registration, (url, options) => {
    if (url === '/api/registration/password-message') {
      if (options.json) { text = options.json.kickPasswordMessage; enabled = options.json.enabled }
      return { kickPasswordMessage: text, enabled }
    }
    return { mode: 'default', qqLoaded: false }
  })
  try {
    await flushPromises()
    assert.equal(f.wrapper.findAll('.section-card').length, 2)
    assert.equal(f.wrapper.findAll('.radio-item').length, 3)
    assert.equal(f.wrapper.get('.radio-item.active input').element.value, 'default')
    await f.wrapper.get('textarea').setValue('新的密码错误提示\n请联系管理员')
    await new Promise(resolve => setTimeout(resolve, 550)); await flushPromises()
    const posts = f.calls.filter(([, options]) => options.method === 'POST')
    assert.equal(posts.length, 1)
    assert.deepEqual(posts[0][1].json, { kickPasswordMessage: '新的密码错误提示\n请联系管理员', enabled: false })
    assert.equal(posts[0][1].headers['x-server-id'], 'alpha')
    assert.equal(f.wrapper.get('input[value=default]').element.checked, true)
    assert.match(f.wrapper.text(), /开启已有账号密码验证后使用此提示/)
    await f.wrapper.get('input[type=checkbox]').setValue(true)
    await new Promise(resolve => setTimeout(resolve, 550)); await flushPromises()
    assert.equal(enabled, true)
    assert.equal(f.calls.filter(([, options]) => options.method === 'POST').at(-1)[1].json.kickPasswordMessage, text)
    await f.wrapper.get('textarea').setValue('尚未保存')
    f.host.state.serverId = 'beta'; await flushPromises()
    await new Promise(resolve => setTimeout(resolve, 550)); await flushPromises()
    assert.equal(f.calls.filter(([, options]) => options.method === 'POST').length, 2)
  } finally { f.wrapper.unmount() }
})

test('market browse shows catalog entries and install state without local management controls', async () => {
  const market = [
    { name: 'anti-cheat', version: '2.0.0', installedVersion: '1.9.0', installed: true, hasUpdate: true, tags: ['反作弊'], description: '完整的物品与弹幕限制说明', favorite: true },
    { name: 'online-stats', version: '0.2.0', tags: ['数据统计'], description: '玩家在线趋势' },
    { name: 'market', version: '2.0.0', installed: true, self: true },
  ];
  const local = [{ name: 'anti-cheat', version: '1.9.0', source: 'local' }, { name: 'market', version: '2.0.0' }, { name: 'local-tool', version: '1.0.0', source: 'local', tags: ['本地分类'] }, { name: 'base', version: '2.0.0', source: 'builtin' }];
  const f = fixture(views.Market, url => url === '/api/market/list' ? { plugins: market } : { plugins: local });
  try {
    await flushPromises();
    // 核心组件只出现在独立页签，不占用普通插件的分页。
    assert.equal(f.wrapper.findAll('.market-card').length, 2);
    assert.equal(f.wrapper.find('.market-host').exists(), false);
    assert.equal(f.wrapper.find('[data-plugin="market"]').exists(), false);
    assert.equal(f.calls.some(([url]) => url === '/api/plugins'), false);
    assert.equal(f.wrapper.find('[data-plugin="local-tool"]').exists(), false);
    assert.equal(f.wrapper.find('[data-plugin="base"]').exists(), false);
    assert.equal(f.wrapper.get('select.market-category').text().includes('本地分类'), false);
    assert.equal(f.wrapper.get('select.market-sort').element.selectedOptions[0].textContent.trim(), '推荐排序');
    assert.equal(f.wrapper.find('.market-summaries').exists(), false);
    assert.doesNotMatch(f.wrapper.text(), /卸载|禁用|本地|来源|待更新|未安装|重新安装/);
    assert.match(f.wrapper.find('[data-plugin="anti-cheat"] .market-installed').text(), /已装 1.9.0/);
    assert.deepEqual(f.wrapper.find('[data-plugin="anti-cheat"]').findAll('.market-card-actions button').map(b => b.text()), ['更新']);
    const core = f.wrapper.findAll('.market-tabs button')[3];
    assert.match(core.text(), /核心组件/);
    await core.trigger('click');
    assert.equal(f.wrapper.find('.market-card').exists(), false);
    assert.equal(f.wrapper.find('[data-plugin="base"]').exists(), false);
    const marketCard = f.wrapper.get('.market-host-card[data-plugin="market"]');
    assert.match(marketCard.get('.core-versions').text(), /已安装/);
    assert.match(marketCard.get('.market-host-desc').text(), /查找和安装服务器插件/);
    await f.wrapper.findAll('.market-tabs button')[0].trigger('click');
    await f.wrapper.get('[data-plugin="anti-cheat"] .market-title').trigger('click'); await flushPromises();
    const detail = document.document.querySelector('.market-plugin-detail');
    assert.match(detail.textContent, /完整的物品与弹幕限制说明/);
    assert.equal(/卸载|禁用|本地|来源/.test(detail.textContent), false);
    document.document.dispatchEvent(new document.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await flushPromises();
    await f.wrapper.get('select.market-category').setValue('数据统计');
    assert.equal(f.wrapper.findAll('.market-card').length, 1);
    assert.equal(f.wrapper.get('.market-card').attributes('data-plugin'), 'online-stats');
    await f.wrapper.get('select.market-category').setValue('');
    assert.equal(f.wrapper.findAll('.market-card').length, 2);
    await f.wrapper.findAll('.market-tabs button')[1].trigger('click');
    assert.equal(f.wrapper.findAll('.market-card').length, 1);
    assert.equal(f.wrapper.find('.market-star').attributes('aria-pressed'), 'true');
    await f.wrapper.find('input[type="search"]').setValue(' 在线统计 ');
    assert.equal(f.wrapper.findAll('.market-card').length, 0);
    await f.wrapper.findAll('.market-tabs button')[0].trigger('click');
    assert.equal(f.wrapper.find('.market-card').attributes('data-plugin'), 'online-stats');
  } finally { f.wrapper.unmount(); }
});

test('market search includes authors and categories, resets numbered pages and shows available metadata only', async () => {
  const records = Array.from({ length: 110 }, (_, i) => ({ name: 'tool-' + i, version: '1.0.0' }));
  records[90] = { name: 'authored-tool', version: '2.1.0', author: { name: 'Example Maintainer' }, tags: ['辅助工具'], size: 2048, publishedAt: '2026-10-16T10:00:00Z' };
  const f = fixture(views.Market, url => url === '/api/market/list' ? { plugins: records } : { plugins: [] });
  try {
    await flushPromises();
    assert.match(f.wrapper.find('.market-result').text(), /110/);
    await f.wrapper.find('.market-pager [aria-label="第 10 页"]').trigger('click');
    assert.equal(f.wrapper.findAll('.market-card').length, 2);
    assert.equal(f.wrapper.find('.market-pager [aria-label="下一页"]').attributes('disabled'), '');
    await f.wrapper.find('input[type="search"]').setValue('  EXAMPLE maintainer  ');
    // 只剩一页时不再显示分页器（页首那个重复的分页器已去掉），页码必然回到第 1 页
    assert.equal(f.wrapper.find('.market-pager').exists(), false);
    assert.equal(f.wrapper.findAll('.market-card').length, 1);
    assert.match(f.wrapper.find('.market-meta').text(), /2.1.0.*2 KB/);
    await f.wrapper.find('.market-title').trigger('click'); await flushPromises();
    assert.match(document.document.querySelector('.market-plugin-detail').textContent, /Example Maintainer.*2026\/10\/16/s);
    document.document.dispatchEvent(new document.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await flushPromises();
    await f.wrapper.find('input[type="search"]').setValue('辅助工具');
    assert.equal(f.wrapper.findAll('.market-card').length, 1);
    await f.wrapper.find('input[type="search"]').setValue('tool-1');
    assert.equal(f.wrapper.find('.market-author').exists(), false);
    assert.equal(f.wrapper.find('.market-meta').text().includes('KB'), false);
    assert.equal(/下载量|评分|认证/.test(f.wrapper.text()), false);
  } finally { f.wrapper.unmount(); }
});

test('market install and update preserve errors and block duplicate submissions', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let job;
  const snapshot = () => ({ revision: 1, jobs: job ? [{ ...job }] : [] });
  const queued = action => {
    job = { id: action, action, name: 'status-panel', state: 'waiting' };
    return snapshot();
  };
  let installed = false, attempts = 0, finish, updateAttempts = 0, updated = false;
  const f = fixture(views.Market, (url, options) => {
    if (url === '/api/market/list') return { plugins: [{ name: 'status-panel', version: '2.0.0', installed, hasUpdate: installed && !updated, tags: ['管理工具'] }] };
    if (url === '/api/plugins') return { plugins: installed ? [{ name: 'status-panel', version: updated ? '2.0.0' : '1.0.0', source: 'market' }] : [] };
    if (url === '/api/market/tasks') {
      if (options.method !== 'POST') return snapshot();
      const action = installed ? 'update' : 'install';
      assert.deepEqual(options.json, { name: 'status-panel', action, installDeps: false });
      if (installed) { updateAttempts++; return queued(action); }
      attempts++;
      if (attempts === 1) throw new Error('暂时无法安装，请重试');
      return new Promise(resolve => { finish = () => resolve(queued(action)); });
    }
    return {};
  });
  try {
    await flushPromises();
    await f.wrapper.find('.market-install').trigger('click'); await flushPromises();
    assert.match(f.host.state.notice, /暂时无法安装/);
    await f.wrapper.find('.market-install').trigger('click'); await flushPromises();
    assert.equal(attempts, 2);
    assert.equal(f.wrapper.find('.market-install').attributes('disabled'), '');
    await f.wrapper.find('.market-install').trigger('click'); assert.equal(attempts, 2);
    finish(); await flushPromises();
    assert.equal(f.wrapper.get('.market-install').text(), '等待安装');
    installed = true;
    job.state = 'done';
    t.mock.timers.tick(3000); await flushPromises();
    await f.wrapper.find('.market-update').trigger('click'); await flushPromises();
    assert.equal(updateAttempts, 1);
    assert.equal(f.wrapper.get('.market-update').text(), '等待更新');
    updated = true;
    job.state = 'done';
    t.mock.timers.tick(3000); await flushPromises();
    assert.equal(f.wrapper.find('.market-update').exists(), false);
    assert.equal(f.wrapper.get('.market-card.is-complete .market-installed').text(), '已完成');
    t.mock.timers.tick(4299); await flushPromises();
    assert.equal(f.wrapper.get('.market-card.is-complete .market-installed').text(), '已完成');
    t.mock.timers.tick(1); await flushPromises();
    assert.equal(f.wrapper.find('.market-card.is-complete').exists(), false);
    assert.equal(f.wrapper.get('.market-installed').text(), '已安装');
    assert.equal(f.calls.some(([url]) => /uninstall|disable/.test(url)), false);
  } finally { f.wrapper.unmount(); }
});

test('market removing the last favorite clamps pagination and persists the favorite toggle', async () => {
  const records = Array.from({ length: 13 }, (_, i) => ({ name: 'tool-' + i, version: '1.0.0', favorite: true }));
  const f = fixture(views.Market, (url, options) => {
    if (url === '/api/market/list') return { plugins: records };
    if (url === '/api/plugins') return { plugins: [] };
    if (url === '/api/market/favorite') { records.find(p => p.name === options.json.name).favorite = options.json.favorite; return {}; }
    return {};
  });
  try {
    await flushPromises();
    await f.wrapper.findAll('.market-tabs button')[1].trigger('click');
    await f.wrapper.find('.market-pager [aria-label="下一页"]').trigger('click');
    assert.equal(f.wrapper.findAll('.market-card').length, 1);
    await f.wrapper.find('.market-star').trigger('click'); await flushPromises();
    assert.deepEqual(f.calls.find(([url]) => url === '/api/market/favorite')[1].json, { name: 'tool-12', favorite: false });
    assert.equal(f.wrapper.findAll('.market-card').length, 12);
    // 取消收藏后只剩 12 条 = 正好一页：分页器收起，页码被夹回第 1 页
    assert.equal(f.wrapper.find('.market-pager').exists(), false);
    await f.wrapper.findAll('.market-tabs button')[0].trigger('click');
    await f.wrapper.find('.market-pager [aria-label="下一页"]').trigger('click');
    assert.equal(f.wrapper.find('.market-star').attributes('aria-pressed'), 'false');
    assert.equal(f.wrapper.find('.market-star').classes().includes('saved'), false);
  } finally { f.wrapper.unmount(); }
});

test('account editor binds unchanged modules to individual servers with no subadmin baseline', async () => {
  const baseline = { id: 'fixture.baseline', permission: 'fixture.baseline', title: '原默认模块', roles: ['subadmin'], level: 'subadmin', scope: 'server' }
  const extra = { id: 'fixture.extra', permission: 'fixture.extra', title: '独立API不展示', roles: ['superadmin'], scope: 'server' }
  const module = { id: 'fixture.tools', permission: 'fixture.tools', title: '现有工具模块', roles: ['superadmin'], level: 'superadmin', scope: 'server' }
  const f = fixture(views.Accounts, url => url === '/api/auth/permissions'
    ? { modules: [{ ...baseline, owner: 'fixture' }, { ...module, owner: 'fixture' }], actions: [extra] }
    : { accounts: [{ username: 'limited', role: 'subadmin', globalPermissions: [], serverPermissions: { alpha: ['fixture.baseline'] } }] })
  try {
    f.host.state.servers.push({ id: 'beta', name: '额外服' })
    await flushPromises()
    await f.wrapper.find('tbody button').trigger('click')
    await flushPromises()
    const modal = document.document.querySelector('[role="dialog"][aria-label="编辑权限"]')
    const scope = modal.querySelector('[aria-label="授权位置"]')
    const select = id => chooseAccountOption(scope, id)
    const checkbox = permission => modal.querySelector('[data-permission="' + permission + '"] input')
    await select('alpha')
    assert.equal(checkbox('fixture.baseline').checked, true)
    assert.equal(checkbox('fixture.baseline').disabled, false)
    checkbox('fixture.tools').checked = true
    checkbox('fixture.tools').dispatchEvent(new Event('change', { bubbles: true }))
    await flushPromises()
    assert.equal(modal.textContent.includes('独立API不展示'), false)
    await select('beta')
    assert.equal(checkbox('fixture.tools').checked, false)
    assert.equal(checkbox('fixture.baseline').checked, false)
    checkbox('fixture.baseline').checked = true
    checkbox('fixture.baseline').dispatchEvent(new Event('change', { bubbles: true }))
    await flushPromises()
    modal.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flushPromises()
    const saved = f.calls.find(([url, options]) => url === '/api/auth/accounts/limited' && options.method === 'PUT')[1].json
    assert.deepEqual(saved.serverPermissions, { alpha: ['fixture.baseline', 'fixture.tools'], beta: ['fixture.baseline'] })
    assert.deepEqual(saved.globalPermissions, [])
    assert.equal(saved.role, 'subadmin')
    assert.equal(Object.hasOwn(saved, 'extraPermissions'), false)
    assert.equal(Object.hasOwn(saved, 'extraServerIds'), false)
  } finally { f.wrapper.unmount() }
})

test('account editor shows pure global votes only globally and removes stale server bindings without promoting them', async () => {
  const modules = [
    { id: 'vote.manage', permission: 'vote.manage', owner: 'fixture', title: '投票管理', roles: ['admin'], level: 'admin', scope: 'global', serverScoped: false },
    { id: 'fixture.server', permission: 'fixture.server', owner: 'fixture', title: '服务器操作', roles: ['admin'], level: 'admin', scope: 'server' },
    { id: 'fixture.mixed', permission: 'fixture.mixed', owner: 'fixture', title: '带服务器操作的全局模块', roles: ['admin'], level: 'admin', scope: 'global', serverScoped: true },
  ]
  const f = fixture(views.Accounts, url => url === '/api/auth/permissions' ? { modules }
    : { accounts: [{ username: 'limited', role: 'subadmin', globalPermissions: [], serverPermissions: { alpha: ['fixture.server'], beta: ['vote.manage'] } }] })
  try {
    f.host.state.servers.push({ id: 'beta', name: '额外服' })
    await flushPromises()
    await f.wrapper.find('tbody button').trigger('click')
    await flushPromises()
    const modal = document.document.querySelector('[role="dialog"][aria-label="编辑权限"]')
    const scope = modal.querySelector('[aria-label="授权位置"]')
    const select = id => chooseAccountOption(scope, id)
    const checkbox = permission => modal.querySelector('[data-permission="' + permission + '"] input')
    assert.equal(checkbox('vote.manage').checked, false, 'a stale server binding must not create a global grant')
    assert.equal(checkbox('fixture.server'), null)
    checkbox('vote.manage').checked = true
    checkbox('vote.manage').dispatchEvent(new Event('change', { bubbles: true }))
    await flushPromises()
    await select('alpha')
    assert.equal(checkbox('vote.manage'), null)
    assert.equal(checkbox('fixture.server').checked, true)
    assert.ok(checkbox('fixture.mixed'), 'real server support still accepts server bindings')
    await select('beta')
    assert.equal(checkbox('vote.manage'), null)
    assert.match(modal.querySelector('.legacy-grants').textContent, /vote.manage/)
    modal.querySelector('.legacy-grants button').click()
    await flushPromises()
    modal.querySelector('.global-scope-button').click(); await flushPromises()
    assert.equal(checkbox('vote.manage').checked, true)
    modal.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flushPromises()
    const saved = f.calls.find(([url, options]) => url === '/api/auth/accounts/limited' && options.method === 'PUT')[1].json
    assert.deepEqual(saved.globalPermissions, ['vote.manage'])
    assert.deepEqual(saved.serverPermissions, { alpha: ['fixture.server'] })
  } finally { f.wrapper.unmount() }
})

test('account list separates scope and QQ binding and groups current identity with password action', async () => {
  const f = fixture(views.Accounts, url => url === '/api/auth/permissions' ? { modules: [] } : { qqBindAvailable: false, accounts: [
    { username: 'root', role: 'superadmin' },
    { username: 'player', role: 'subadmin', serverPermissions: { alpha: ['fixture.basic'], beta: ['fixture.extra'] }, linkedTo: 'PlayerName', qq: '12345678' },
    { username: 'blank', role: 'subadmin' },
  ] })
  try {
    f.host.state.servers.push({ id: 'beta', name: '额外服' })
    await flushPromises()
    assert.deepEqual(f.wrapper.findAll('thead th').map(cell => cell.text()), ['用户名', '基础权限组', '管理范围', 'QQ 绑定', '操作'])
    const row = f.wrapper.findAll('tbody tr')[1]
    assert.deepEqual(row.findAll('.server-tag').map(tag => tag.text()), ['测试服', '额外服'])
    assert.equal(row.find('[data-label="管理范围"]').text().includes('12345678'), false)
    assert.match(row.find('[data-label="QQ 绑定"]').text(), /PlayerName.*QQ 12345678/)
    assert.ok(row.findAll('button').find(button => button.text() === '重置密码').attributes('disabled') !== undefined)
    assert.ok(f.wrapper.findAll('tbody tr')[0].find('button.danger').attributes('disabled') !== undefined)
    assert.equal(f.wrapper.findAll('tbody tr')[2].find('[data-label="管理范围"]').text(), '未授权服务器')
    const identity = f.wrapper.find('[aria-label="当前登录账户"]')
    assert.match(identity.text(), /root.*超级管理员/)
    assert.equal(identity.find('button').text(), '修改我的密码')
    assert.equal(f.wrapper.find('.accounts-toolbar button.primary').text(), '创建账户')
    f.host.state.user.usergroup = 'custom'
    await flushPromises()
    assert.equal(f.wrapper.find('.account-list').exists(), false)
    assert.equal(identity.find('button').exists(), true)
    f.host.state.user.linkedTo = 'PlayerName'
    await flushPromises()
    assert.equal(identity.find('button').exists(), false)
    assert.match(identity.text(), /请通过 QQ 或游戏修改密码/)
  } finally { f.wrapper.unmount() }
})

test('password modal masks fields independently, validates changes and prevents duplicate submissions', async () => {
  let finish
  const f = fixture(views.Accounts, (url) => {
    if (url === '/api/auth/change-password') return new Promise(resolve => { finish = resolve })
    return { accounts: [], modules: [], presets: [] }
  })
  try {
    await flushPromises()
    await f.wrapper.get('.my-password-button').trigger('click')
    await flushPromises()
    const dialog = () => document.document.querySelector('[role="dialog"][aria-label="修改密码"]')
    const old = dialog().querySelector('[name="oldPassword"]')
    const next = dialog().querySelector('[name="newPassword"]')
    const submit = dialog().querySelector('button[type="submit"]')
    assert.equal(document.document.activeElement, old)
    assert.equal(submit.disabled, true)
    for (const input of [old, next]) {
      input.value = 'old'
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    dialog().querySelector('[aria-label="显示当前密码"]').click()
    await flushPromises()
    assert.equal(old.type, 'text')
    assert.equal(next.type, 'password')
    assert.equal(submit.disabled, true)
    assert.match(dialog().textContent, /不能与当前密码相同/)
    next.value = 'changed'
    next.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()
    submit.click()
    submit.click()
    await flushPromises()
    assert.equal(submit.disabled, true)
    assert.equal(old.type, 'password')
    const calls = f.calls.filter(([url]) => url === '/api/auth/change-password')
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0][1].json, { oldPassword: 'old', newPassword: 'changed' })
    finish({ success: true })
    await flushPromises()
    assert.equal(dialog(), null)
    assert.match(f.host.state.notice, /重新登录/)
  } finally { f.wrapper.unmount() }
})

test('account pagination filters all records, resets on size changes and clamps after deletion', async () => {
  let accounts = Array.from({ length: 21 }, (_, i) => ({ username: `user-${i + 1}`, role: 'subadmin', ...(i === 20 ? { linkedTo: 'LastPlayer', qq: '99887766' } : {}) }))
  const f = fixture(views.Accounts, (url, options) => {
    if (options.method === 'DELETE') { accounts = accounts.filter(account => !url.endsWith('/' + account.username)); return { success: true } }
    return url === '/api/auth/permissions' ? { modules: [] } : { accounts }
  })
  try {
    await flushPromises()
    const next = () => f.wrapper.findAll('.ui-pager button')[1]
    assert.equal(f.wrapper.findAll('tbody tr').length, 10)
    assert.ok(f.wrapper.find('.ui-pager button').attributes('disabled') !== undefined)
    await next().trigger('click')
    assert.equal(f.wrapper.find('tbody .account-username').text(), 'user-11')
    await next().trigger('click')
    assert.equal(f.wrapper.findAll('tbody tr').length, 1)
    assert.ok(next().attributes('disabled') !== undefined)
    await f.wrapper.find('tbody button.danger').trigger('click')
    assert.equal(f.calls.some(([, opt]) => opt.method === 'DELETE'), false)
    document.document.querySelector('[aria-label="删除账户"] button[type="submit"]').click()
    await flushPromises()
    assert.equal(f.wrapper.findAll('tbody tr').length, 10)
    assert.match(f.wrapper.find('.ui-pager').text(), /第 2 页/)
    await chooseAccountOption(f.wrapper.get('[aria-label="每页账户数"]').element, 20)
    assert.equal(f.wrapper.findAll('tbody tr').length, 20)
    assert.match(f.wrapper.find('.ui-pager').text(), /第 1 页/)
    await f.wrapper.find('[aria-label="搜索账户"]').setValue('USER-19')
    assert.equal(f.wrapper.findAll('tbody tr').length, 1)
    assert.equal(f.wrapper.find('tbody .account-username').text(), 'user-19')
    await f.wrapper.find('[aria-label="搜索账户"]').setValue('missing')
    assert.match(f.wrapper.find('.accounts-empty').text(), /没有匹配/)
    accounts = [...accounts, { username: 'imported', role: 'subadmin', linkedTo: 'LastPlayer', qq: '99887766' }]
  } finally { f.wrapper.unmount() }
  const imported = fixture(views.Accounts, url => url === '/api/auth/permissions' ? { modules: [] } : { accounts })
  try {
    await flushPromises()
    for (const query of ['99887766', 'lastplayer']) {
      await imported.wrapper.find('[aria-label="搜索账户"]').setValue(query)
      assert.equal(imported.wrapper.find('tbody .account-username').text(), 'imported')
      assert.match(imported.wrapper.find('.ui-pager').text(), /第 1 页/)
    }
  } finally { imported.wrapper.unmount() }
})

function accountWizardFixture({ qqAvailable = false, respond = () => undefined } = {}) {
  return fixture(views.Accounts, async (url, options) => {
    const result = await respond(url, options)
    if (result !== undefined) return result
    if (url === '/api/auth/accounts/check') return { available: true, username: options.json.username || 'BoundPlayer', qq: options.json.qq, message: '登录名可用' }
    if (url.startsWith('/api/auth/accounts/qq-options')) return { available: true, rows: [
      { username: 'BoundPlayer', qq: '12345678', available: true },
      { username: 'BlockedPlayer', qq: '87654321', available: false, reason: '与已有管理员重名，请先处理' },
    ], total: 2, pageSize: 20 }
    if (url === '/api/auth/permissions') return { modules: [
      { id: 'fixture.baseline', permission: 'fixture.baseline', title: '默认模块', owner: 'fixture', roles: ['admin'], scope: 'server' },
      { id: 'fixture.extra', permission: 'fixture.extra', title: '全局附加模块', owner: 'fixture', roles: ['superadmin'], scope: 'global' },
    ] }
    return { accounts: [], qqBindAvailable: qqAvailable }
  })
}
const accountModal = () => document.document.querySelector('[role="dialog"][aria-label="创建账户"]')
async function openAccountWizard(f) {
  await flushPromises()
  await f.wrapper.findAll('button').find(button => button.text() === '创建账户').trigger('click')
  await flushPromises()
  return accountModal()
}
async function chooseAccountOption(trigger, value) {
  trigger.click()
  await flushPromises()
  const list = document.document.getElementById(trigger.getAttribute('aria-controls'))
  const option = [...list.querySelectorAll('[role="option"]')].find(o => o.dataset.value === String(value))
  assert.ok(option, 'option ' + value)
  option.click()
  await flushPromises()
  assert.equal(trigger.getAttribute('aria-expanded'), 'false')
}
async function setAccountField(selector, value) {
  const input = accountModal().querySelector(selector)
  assert.ok(input, selector)
  if (input.getAttribute('role') === 'combobox') return chooseAccountOption(input, value)
  input.value = value
  input.dispatchEvent(new Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  await flushPromises()
}
async function settleAccountCheck() {
  await new Promise(resolve => setTimeout(resolve, 340))
  await flushPromises()
}
async function submitAccountStep() {
  accountModal().querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await flushPromises()
}

test('account wizard without QQ plugin checks local names, preserves steps and saves plugin module grants', async () => {
  const f = accountWizardFixture()
  try {
    const modal = await openAccountWizard(f)
    const sources = modal.querySelectorAll('.account-source button')
    assert.equal(sources[1].disabled, true)
    assert.match(sources[1].textContent, /插件未启用/)
    assert.equal(modal.querySelector('[type="submit"]').disabled, true)
    assert.equal(modal.querySelector('.permissions-stage'), null)
    await setAccountField('[aria-label="用户名"]', 'NewAdmin')
    await setAccountField('[aria-label="密码"]', 'local-secret')
    await settleAccountCheck()
    assert.equal(modal.querySelector('[type="submit"]').disabled, false)
    assert.equal(f.calls.some(([url]) => url.includes('qq-options')), false)
    assert.deepEqual(f.calls.find(([url]) => url.endsWith('/check'))[1].json, { source: 'local', username: 'NewAdmin' })
    await submitAccountStep()
    assert.ok(modal.querySelector('[aria-label="个人附加权限"]'))
    assert.equal(modal.querySelector('[aria-label="用户名"]'), null)
    assert.equal(modal.querySelector('h4').textContent, 'fixture')
    assert.equal(modal.querySelector('[aria-label="权限筛选"]').value, 'adjustable')
    assert.equal(modal.querySelector('[data-permission="fixture.baseline"]'), null)
    await setAccountField('[aria-label="权限筛选"]', 'all')
    const baseline = [...modal.querySelectorAll('label')].find(label => label.textContent.includes('默认模块')).querySelector('input')
    assert.equal(baseline.checked, true)
    assert.equal(baseline.disabled, true)
    const extra = [...modal.querySelectorAll('label')].find(label => label.textContent.includes('全局附加模块')).querySelector('input')
    extra.checked = true
    extra.dispatchEvent(new Event('change', { bubbles: true }))
    ;[...modal.querySelectorAll('button')].find(button => button.textContent.trim() === '上一步').click()
    await flushPromises()
    assert.equal(modal.querySelector('[aria-label="用户名"]').value, 'NewAdmin')
    assert.equal(modal.querySelector('[aria-label="密码"]').value, 'local-secret')
    await submitAccountStep()
    await submitAccountStep()
    const saved = f.calls.find(([url, options]) => url === '/api/auth/accounts' && options.method === 'POST')[1].json
    assert.equal(saved.source, 'local')
    assert.equal(saved.username, 'NewAdmin')
    assert.equal(saved.password, 'local-secret')
    assert.deepEqual(saved.globalPermissions, ['fixture.extra'])
    assert.equal(accountModal(), null)
  } finally { f.wrapper.unmount() }
})

test('superadmin creation skips detailed permissions and submits from the first step', async () => {
  const f = accountWizardFixture()
  try {
    const modal = await openAccountWizard(f)
    await setAccountField('[aria-label="用户名"]', 'RootTwo')
    await setAccountField('[aria-label="密码"]', 'secret')
    await setAccountField('[aria-label="基础权限组"]', 'superadmin')
    await settleAccountCheck()
    assert.match(modal.textContent, /超级管理员无需配置详细权限/)
    assert.equal(modal.querySelector('[type="submit"]').textContent.trim(), '创建账户')
    await submitAccountStep()
    const saved = f.calls.find(([url, options]) => url === '/api/auth/accounts' && options.method === 'POST')[1].json
    assert.equal(saved.role, 'superadmin')
    assert.deepEqual(saved.globalPermissions, [])
    assert.equal(accountModal(), null)
  } finally { f.wrapper.unmount() }
})

test('QQ wizard displays blocked rows and submits the selected QQ without independent username or password', async () => {
  const f = accountWizardFixture({ qqAvailable: true })
  try {
    const modal = await openAccountWizard(f)
    modal.querySelectorAll('.account-source button')[1].click()
    await flushPromises()
    assert.equal(modal.querySelector('[aria-label="用户名"]'), null)
    assert.equal(modal.querySelector('[aria-label="密码"]'), null)
    const rows = modal.querySelectorAll('.qq-option')
    assert.equal(rows[1].disabled, true)
    assert.match(rows[1].textContent, /重名.*先处理/)
    rows[0].click()
    await settleAccountCheck()
    assert.match(modal.querySelector('.identity-summary').textContent, /BoundPlayer.*12345678/s)
    await submitAccountStep()
    await submitAccountStep()
    const saved = f.calls.find(([url, options]) => url === '/api/auth/accounts' && options.method === 'POST')[1].json
    assert.equal(saved.source, 'qq')
    assert.equal(saved.qq, '12345678')
    assert.equal(Object.hasOwn(saved, 'username'), false)
    assert.equal(Object.hasOwn(saved, 'password'), false)
    assert.equal(Object.hasOwn(saved, 'linkedTo'), false)
  } finally { f.wrapper.unmount() }
})

test('late username checks cannot enable the wizard for a newer conflicting name', async () => {
  let finishOld
  const f = accountWizardFixture({ respond: (url, options) => {
    if (url !== '/api/auth/accounts/check') return
    if (options.json.username === 'OldName') return new Promise(resolve => { finishOld = resolve })
    return { available: false, message: '用户名已存在，请先处理' }
  } })
  try {
    const modal = await openAccountWizard(f)
    await setAccountField('[aria-label="用户名"]', 'OldName')
    await setAccountField('[aria-label="密码"]', 'secret')
    await settleAccountCheck()
    await setAccountField('[aria-label="用户名"]', 'TakenName')
    await settleAccountCheck()
    finishOld({ available: true, message: '旧名可用' })
    await flushPromises()
    assert.match(modal.querySelector('.identity-status').textContent, /已存在/)
    assert.equal(modal.querySelector('[type="submit"]').disabled, true)
    assert.equal(f.calls.some(([url, options]) => url === '/api/auth/accounts' && options.method === 'POST'), false)
  } finally { f.wrapper.unmount() }
})

test('final wizard submission rechecks identity and returns to step one if a collision appeared', async () => {
  let available = true
  const f = accountWizardFixture({ respond: url => url === '/api/auth/accounts/check' ? { available, message: available ? '可用' : '与已有管理员重名，请先处理' } : undefined })
  try {
    const modal = await openAccountWizard(f)
    await setAccountField('[aria-label="用户名"]', 'Racing')
    await setAccountField('[aria-label="密码"]', 'secret')
    await settleAccountCheck()
    await submitAccountStep()
    available = false
    await submitAccountStep()
    assert.ok(modal.querySelector('[aria-label="用户名"]'))
    assert.match(modal.textContent, /与已有管理员重名，请先处理/)
    assert.equal(modal.querySelector('[type="submit"]').disabled, true)
    assert.equal(f.calls.some(([url, options]) => url === '/api/auth/accounts' && options.method === 'POST'), false)
  } finally { f.wrapper.unmount() }
})

test('QQ plugin disappearance leaves an actionable message and ordinary account creation usable', async () => {
  const f = accountWizardFixture({ qqAvailable: true, respond: url => url.includes('/qq-options') ? { available: false, rows: [], total: 0, pageSize: 20 } : undefined })
  try {
    const modal = await openAccountWizard(f)
    modal.querySelectorAll('.account-source button')[1].click()
    await flushPromises()
    assert.match(modal.textContent, /QQ 绑定插件已不可用，请切换为新建普通账户/)
    assert.equal(modal.querySelector('[type="submit"]').disabled, true)
    modal.querySelectorAll('.account-source button')[0].click()
    await flushPromises()
    await setAccountField('[aria-label="用户名"]', 'LocalRecovery')
    await setAccountField('[aria-label="密码"]', 'secret')
    await settleAccountCheck()
    await submitAccountStep()
    await submitAccountStep()
    assert.equal(f.calls.filter(([url]) => url.includes('/qq-options')).length, 1)
    assert.equal(f.calls.find(([url, options]) => url === '/api/auth/accounts' && options.method === 'POST')[1].json.source, 'local')
  } finally { f.wrapper.unmount() }
})

test('permission tags locate the plugin and exact permission across search without removing grants', async () => {
  const modules = [
    { owner: 'anti-cheat', permission: 'anti-cheat.ui.items', title: '反作弊配置', roles: ['admin'], scope: 'server' },
    { owner: 'anti-cheat', permission: 'anti-cheat.ui.logs', title: '反作弊日志', roles: ['admin'], scope: 'server' },
    { owner: 'task-scheduler', permission: 'task-scheduler.ui.tasks', title: '自动任务', roles: ['admin'], scope: 'server' },
  ]
  const wrapper = mount(views.PermissionEditor, { attachTo: document.document.body, props: { role: 'subadmin', modules, modelValue: modules.map(item => item.permission) } })
  try {
    assert.equal(wrapper.findAll('.scroll-area').length, 2)
    assert.equal(wrapper.find('[data-owner="anti-cheat"]').attributes('aria-pressed'), 'true')
    assert.equal(wrapper.find('[data-permission="task-scheduler.ui.tasks"]').exists(), false)
    await wrapper.find('[aria-label="搜索权限"]').setValue('反作弊')
    assert.equal(wrapper.find('[data-owner="task-scheduler"]').exists(), false)
    await wrapper.find('[aria-label="定位权限：自动任务"]').trigger('click')
    await flushPromises()
    assert.equal(wrapper.find('[aria-label="搜索权限"]').element.value, '')
    assert.equal(wrapper.find('[data-owner="task-scheduler"]').attributes('aria-pressed'), 'true')
    assert.equal(wrapper.find('[data-permission="task-scheduler.ui.tasks"]').classes().includes('highlighted'), true)
    assert.equal(document.document.activeElement, wrapper.find('[data-permission="task-scheduler.ui.tasks"] input').element)
    assert.equal(wrapper.emitted('update:modelValue'), undefined, 'locating a tag must not change any grants')
    assert.equal(wrapper.findAll('.permission-tag').length, 3)
    await wrapper.find('[aria-label="定位权限：反作弊日志"]').trigger('click')
    await flushPromises()
    assert.equal(wrapper.find('[data-permission="anti-cheat.ui.logs"]').classes().includes('highlighted'), true)
    assert.equal(wrapper.emitted('update:modelValue'), undefined)
  } finally { wrapper.unmount() }
})

test('plugin batch selection preserves the role floor and unknown records; search and busy controls are coherent', async () => {
  let wrapper
  wrapper = mount(views.PermissionEditor, { props: {
    role: 'admin',
    modules: [
      { owner: 'base', permission: 'base.ui.players', title: '玩家管理', roles: ['admin'], scope: 'server' },
      { owner: 'base', permission: 'base.ui.player-tools', title: '后端存档与预设', roles: ['superadmin'], scope: 'server' },
    ],
    modelValue: ['base.ui.player-tools', 'old.module'],
    'onUpdate:modelValue': values => wrapper.setProps({ modelValue: values }),
  } })
  try {
    await chooseAccountOption(wrapper.get('[aria-label="权限筛选"]').element, 'all')
    const baseline = wrapper.find('[data-permission="base.ui.players"] input')
    assert.equal(baseline.element.checked, true)
    assert.equal(baseline.element.disabled, true)
    await wrapper.findAll('.permission-batch button')[1].trigger('click')
    await flushPromises()
    assert.deepEqual(wrapper.props('modelValue'), ['old.module'])
    assert.equal(baseline.element.checked, true)
    await wrapper.findAll('.permission-batch button')[0].trigger('click')
    await flushPromises()
    assert.deepEqual(wrapper.props('modelValue'), ['old.module', 'base.ui.player-tools'])
    await wrapper.find('[aria-label="搜索权限"]').setValue('不匹配')
    assert.match(wrapper.text(), /没有匹配的插件或权限/)
    await wrapper.find('[aria-label="定位权限：后端存档与预设"]').trigger('click')
    await flushPromises()
    assert.equal(wrapper.find('[data-permission="base.ui.player-tools"]').exists(), true)
    await wrapper.setProps({ disabled: true })
    assert.ok(wrapper.findAll('button,input').every(control => control.element.disabled))
  } finally { wrapper.unmount() }
})

test('permission search and batch actions affect only visible matching modules', async () => {
  let wrapper
  wrapper = mount(views.PermissionEditor, { props: {
    role: 'subadmin',
    modules: [
      { owner: 'vote', permission: 'vote.manage', title: '投票管理', level: 'admin', scope: 'global' },
      { owner: 'vote', permission: 'vote.settings', title: '投票设置', level: 'superadmin', scope: 'global' },
      { owner: 'vote', permission: 'vote.locked', title: '不可授予', superadminOnly: true, scope: 'global' },
    ],
    modelValue: ['legacy.unknown'],
    'onUpdate:modelValue': values => wrapper.setProps({ modelValue: values }),
  } })
  try {
    await wrapper.find('[aria-label="搜索权限"]').setValue('vote.settings')
    assert.equal(wrapper.findAll('[data-permission]').length, 1)
    await wrapper.findAll('.permission-batch button')[0].trigger('click'); await flushPromises()
    assert.deepEqual(wrapper.props('modelValue'), ['legacy.unknown', 'vote.settings'])
    await wrapper.find('[aria-label="搜索权限"]').setValue('')
    await chooseAccountOption(wrapper.get('[aria-label="权限筛选"]').element, 'selected')
    assert.equal(wrapper.findAll('[data-permission]').length, 1)
    await wrapper.findAll('.permission-batch button')[1].trigger('click'); await flushPromises()
    assert.deepEqual(wrapper.props('modelValue'), ['legacy.unknown'])
    assert.match(wrapper.text(), /当前筛选下没有权限/)
    await wrapper.find('.permission-empty button').trigger('click')
    assert.equal(wrapper.findAll('[data-permission]').length, 2)
    assert.equal(wrapper.find('[data-permission="vote.locked"]').exists(), false)
  } finally { wrapper.unmount() }
})

test('admin editor accepts level-only declarations, defaults to extra grants and protects baseline', async () => {
  const wrapper = mount(views.PermissionEditor, { props: { role: 'admin', modules: [
    { owner: 'fixture', permission: 'fixture.basic', title: '角色权限', level: 'admin', scope: 'global' },
    { owner: 'fixture', permission: 'fixture.extra', title: '可附加权限', level: 'superadmin', scope: 'global' },
  ], modelValue: [] } })
  try {
    assert.equal(wrapper.find('[data-permission="fixture.basic"]').exists(), false)
    assert.equal(wrapper.find('[data-permission="fixture.extra"] input').element.disabled, false)
    assert.match(wrapper.find('.permission-overview').text(), /角色自带 1 项/)
    await chooseAccountOption(wrapper.get('[aria-label="权限筛选"]').element, 'all')
    assert.equal(wrapper.find('[data-permission="fixture.basic"] input').element.checked, true)
    assert.equal(wrapper.find('[data-permission="fixture.basic"] input').element.disabled, true)
  } finally { wrapper.unmount() }
})

test('旧开档授权可单独撤销手动备份，不会获得 R2 配置权限', async () => {
  const { default: automation } = await import('../../plugins/automation/access.js')
  const modules = automation.modules.map(module => ({ ...module, owner: 'automation' }))
  for (const role of ['admin', 'subadmin']) {
    const existing = ['automation.manage']
    const account = { username: 'operator', role, globalPermissions: role === 'admin' ? existing : [],
      serverPermissions: role === 'admin' ? {} : { alpha: existing } }
    const f = accountWizardFixture({ respond: (url, opts) => {
      if (url === '/api/auth/permissions') return { modules }
      if (url === '/api/auth/accounts' && !opts.method) return { accounts: [account] }
      if (opts.method === 'PUT') return { success: true }
    } })
    try {
      await flushPromises()
      await f.wrapper.find('tbody button').trigger('click')
      await flushPromises()
      const modal = document.document.querySelector('[role="dialog"][aria-label="编辑权限"]')
      if (role === 'subadmin') {
        modal.querySelector('.scope-shortcuts button').click()
        await flushPromises()
      }
      const checkbox = name => modal.querySelector('[data-permission="automation.' + name + '"] input')
      assert.equal(checkbox('manage'), null)
      assert.equal(checkbox('local'), null)
      assert.equal(checkbox('reset').checked, true)
      assert.equal(checkbox('backup').checked, true)
      assert.equal(checkbox('r2').checked, false)
      checkbox('backup').click()
      await flushPromises()
      modal.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await flushPromises()
      const body = f.calls.find(([, opts]) => opts.method === 'PUT')[1].json
      assert.deepEqual(role === 'admin' ? body.globalPermissions : body.serverPermissions.alpha, ['automation.reset'])
      assert.deepEqual(existing, ['automation.manage'])
    } finally { f.wrapper.unmount() }
  }
})

test('permission scope shortcuts preserve grants and cancelling an edited draft asks before discarding', async t => {
  const account = { username: 'limited', role: 'subadmin', globalPermissions: [], serverPermissions: { alpha: ['fixture.baseline'] } }
  const f = accountWizardFixture({ respond: (url, options) => url === '/api/auth/accounts' && !options.method ? { accounts: [account] } : undefined })
  try {
    await flushPromises(); await f.wrapper.find('tbody button').trigger('click'); await flushPromises()
    let modal = document.document.querySelector('[role="dialog"][aria-label="编辑权限"]')
    assert.match(modal.querySelector('.permission-summary').textContent, /全局 0 项.*1 台服务器/)
    modal.querySelector('.scope-shortcuts button').click(); await flushPromises()
    assert.equal(modal.querySelector('[aria-label="授权位置"]').value, 'alpha')
    assert.equal(modal.querySelector('[data-permission="fixture.baseline"] input').checked, true)
    modal.querySelector('.global-scope-button').click(); await flushPromises()
    const input = modal.querySelector('[data-permission="fixture.extra"] input')
    input.checked = true; input.dispatchEvent(new Event('change', { bubbles: true })); await flushPromises()
    assert.match(modal.querySelector('.permission-summary').textContent, /未保存/)
    const confirm = t.mock.method(globalThis, 'confirm', () => false)
    const discard = () => document.document.querySelector('[role="dialog"][aria-label="放弃修改"]')
    modal.querySelector('.account-footer button[type="button"]').click(); await flushPromises()
    assert.ok(discard())
    discard().querySelector('footer button[type="button"]').click(); await flushPromises()
    assert.equal(discard(), null)
    assert.equal(input.checked, true)
    modal.querySelector('.account-footer button[type="button"]').click(); await flushPromises()
    discard().querySelector('button[type="submit"]').click(); await flushPromises()
    assert.equal(confirm.mock.calls.length, 0)
    assert.equal(document.document.querySelector('[role="dialog"]'), null)
    assert.equal(f.calls.some(([, options]) => options.method === 'PUT'), false)
    assert.deepEqual(account.globalPermissions, [])
    assert.deepEqual(account.serverPermissions, { alpha: ['fixture.baseline'] })
  } finally { f.wrapper.unmount() }
})

test('blank subadmin may be created without a server; global grants stay separate from server bindings', async () => {
  const f = accountWizardFixture()
  try {
    const modal = await openAccountWizard(f)
    await setAccountField('[aria-label="用户名"]', 'Blank')
    await setAccountField('[aria-label="密码"]', 'secret')
    await setAccountField('[aria-label="基础权限组"]', 'subadmin')
    await settleAccountCheck()
    await submitAccountStep()
    assert.equal(modal.querySelector('[aria-label="指定服务器"]'), null)
    assert.equal(modal.querySelector('[data-permission="fixture.baseline"]'), null)
    const extra = modal.querySelector('[data-permission="fixture.extra"] input')
    assert.equal(extra.checked, false)
    extra.checked = true
    extra.dispatchEvent(new Event('change', { bubbles: true }))
    await flushPromises()
    await submitAccountStep()
    const saved = f.calls.find(([url, options]) => url === '/api/auth/accounts' && options.method === 'POST')[1].json
    assert.equal(saved.role, 'subadmin')
    assert.deepEqual(saved.globalPermissions, ['fixture.extra'])
    assert.deepEqual(saved.serverPermissions, {})
  } finally { f.wrapper.unmount() }
})

test('group members can add across searches, check the destination and transfer the entire filtered list', async () => {
  const groups = ['early','late','empty'].map(id => ({id,name:id,revision:3,role:'subadmin',globalPermissions:[],serverPermissions:{alpha:['fixture.baseline']}}))
  const accounts = [
    {username:'Ada',role:'subadmin',groupId:'early',membershipKey:'a',qq:'1234567'},
    {username:'Bob',role:'subadmin',groupId:'late',membershipKey:'b',linkedTo:'BobPlayer'},
    {username:'Charlie',role:'subadmin',groupId:'late',membershipKey:'c'},
    {username:'Root',role:'superadmin'},{username:'Owner',role:'admin'},
  ]
  let fail=true
  const f=accountWizardFixture({respond:(url,options)=>{
    if(url==='/api/auth/accounts') return {accounts,permissionGroups:groups}
    if(url.endsWith('/members')){
      if(fail) throw new Error('名单变更')
      return {moved:options.json.members.length}
    }
  }})
  try {
    await flushPromises()
    await f.wrapper.findAll('.directory-tabs button')[1].trigger('click')
    const manage=async id=>{
      await f.wrapper.get('[aria-label="管理 '+id+' 的成员"]').trigger('click')
      await flushPromises()
      return document.document.querySelector('[role="dialog"]')
    }
    const dialog=await manage('empty')
    assert.equal(dialog.querySelectorAll('.person').length,3)
    assert.doesNotMatch(dialog.textContent,/Root|Owner/)
    const selectText=async value=>{
      const search=dialog.querySelector('[aria-label="搜索成员"]')
      search.value=value
      search.dispatchEvent(new Event('input',{bubbles:true}))
      await flushPromises()
      dialog.querySelector('.list-head input').click()
      await flushPromises()
    }
    await selectText('1234567')
    await selectText('bobplayer')
    const click=async label=>{
      const button=[...dialog.querySelectorAll('button')].find(b=>b.textContent.trim()===label)
      assert.ok(button,label)
      button.click()
      await flushPromises()
    }
    await click('批量添加 2 人')
    assert.match(dialog.querySelector('.review').textContent,/Ada.*Bob/)
    assert.equal(f.calls.some(([url])=>url.endsWith('/members')),false)
    await click('返回选择')
    await click('批量添加 2 人')
    await click('确认添加 2 人')
    assert.match(dialog.textContent,/名单变更/)
    assert.deepEqual(f.calls.find(([url])=>url.endsWith('/empty/members'))[1].json,
      {revision:3,members:[{username:'Ada',membershipKey:'a'},{username:'Bob',membershipKey:'b'}]})
    fail=false
    await click('刷新名单')
    const late=await manage('late')
    late.querySelector('.list-head input').click()
    await flushPromises()
    assert.equal(late.querySelector('button[type="submit"]').disabled,true)
    await chooseAccountOption(late.querySelector('[aria-label="目标权限组"]'),'early')
    for(let i=0;i<2;i++){late.querySelector('button[type="submit"]').click();await flushPromises()}
    assert.equal(document.document.querySelector('[role="dialog"]'),null)
    assert.deepEqual(f.calls.find(([url])=>url.endsWith('/early/members'))[1].json.members.map(m=>m.username),['Bob','Charlie'])
  } finally {f.wrapper.unmount()}
})

test('group membership has no personal editor and only submits one selected group or a fixed identity', async () => {
  const groups = ['first', 'second'].map(id => ({ id, name: id + '组', role: 'subadmin', revision: 1,
    globalPermissions: [], serverPermissions: { alpha: ['fixture.baseline'] } }))
  const accounts = [{username:'Mika',role:'subadmin',groupId:'first',globalPermissions:[],serverPermissions:groups[0].serverPermissions}]
  const f = accountWizardFixture({qqAvailable:true,respond: (url, options) => {
    if (url === '/api/auth/accounts' && !options.method) return {accounts,permissionGroups:groups,qqBindAvailable:true}
    if (url === '/api/auth/permission-groups/first') return {group:{...groups[0],...options.json}}
  }})
  try {
    await flushPromises()
    const modal = () => document.document.querySelector('[role="dialog"]')
    const submit = async () => {
      modal().querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))
      await flushPromises()
    }
    const edit = () => f.wrapper.get('button[aria-label="编辑 Mika 的身份"]').trigger('click')
    await edit()
    assert.equal(modal().querySelector('.permission-editor'),null)
    assert.equal(modal().querySelector('[type="submit"]').disabled,true)
    await chooseAccountOption(modal().querySelector('[aria-label="权限组"]'),'second')
    await submit()
    assert.deepEqual(f.calls.find(([url,o])=>url.endsWith('/accounts/Mika') && o.method === 'PUT')[1].json,
      { username:'Mika',role:'subadmin',groupId:'second',groupRevision:1 })
    await edit()
    await chooseAccountOption(modal().querySelector('[aria-label="身份"]'),'admin')
    assert.equal(modal().querySelector('[aria-label="权限组"]'),null)
    await submit()
    assert.deepEqual(f.calls.filter(([url])=>url.endsWith('/accounts/Mika')).at(-1)[1].json,{username:'Mika',role:'admin'})
    const wizard=await openAccountWizard(f)
    wizard.querySelectorAll('.account-source button')[1].click()
    await flushPromises()
    wizard.querySelector('.qq-option').click()
    await settleAccountCheck()
    assert.equal(wizard.querySelector('[type="submit"]').disabled,true)
    await chooseAccountOption(wizard.querySelector('[aria-label="权限组"]'),'first')
    await submit()
    assert.deepEqual(f.calls.find(([url,o])=>url.endsWith('/accounts') && o.method==='POST')[1].json,
      {source:'qq',qq:'12345678',role:'subadmin',groupId:'first',groupRevision:1})
    await f.wrapper.findAll('.directory-tabs button')[1].trigger('click')
    assert.equal(f.wrapper.get('[aria-label="删除权限组 first组"]').element.disabled,true)
    await f.wrapper.get('[aria-label="编辑权限组 first组"]').trigger('click')
    assert.ok(modal().querySelector('.permission-editor'))
    assert.match(modal().textContent,/1 名成员/)
    assert.equal(modal().querySelector('[aria-label="身份"]'),null)
    const name=modal().querySelector('[aria-label="权限组名称"]')
    name.value='新组名'
    name.dispatchEvent(new Event('input',{bubbles:true}))
    await submit()
    const saved=f.calls.find(([url,o])=>url.endsWith('/permission-groups/first') && o.method==='PUT')[1].json
    assert.deepEqual(saved,{name:'新组名',role:'subadmin',revision:1,globalPermissions:[],serverPermissions:groups[0].serverPermissions})
  } finally {f.wrapper.unmount()}
})

test('account permission presets and direct copies replace only the draft role and grants', async () => {
  const source = { username: 'source', qq: '12345678', linkedTo: 'Player', role: 'subadmin', globalPermissions: ['fixture.extra'], serverPermissions: { alpha: ['fixture.baseline'] } }
  const target = { username: 'target', role: 'admin', globalPermissions: [], serverPermissions: {} }
  const preset = { id: 'preset-1', name: '指定服工具', role: 'subadmin', globalPermissions: [], serverPermissions: { alpha: ['fixture.baseline'] } }
  const f = accountWizardFixture({ respond: (url, options) => {
    if (url === '/api/auth/accounts' && !options.method) return { accounts: [source, target] }
    if (url === '/api/auth/permission-presets' && !options.method) return { presets: [preset] }
    if (url === '/api/auth/permission-presets' && options.method === 'POST') return { preset }
  } })
  try {
    await flushPromises()
    await f.wrapper.findAll('tbody tr')[0].findAll('button').find(b => b.text() === '保存权限预设').trigger('click')
    await flushPromises()
    let modal = document.document.querySelector('[role="dialog"]')
    const name = modal.querySelector('[aria-label="预设名称"]')
    name.value = '我的预设'; name.dispatchEvent(new Event('input', { bubbles: true }))
    modal.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flushPromises()
    assert.deepEqual(f.calls.find(([url, options]) => url === '/api/auth/permission-presets' && options.method === 'POST')[1].json, { username: 'source', name: '我的预设' })
    await f.wrapper.findAll('tbody tr')[1].find('button').trigger('click')
    await flushPromises()
    modal = document.document.querySelector('[role="dialog"]')
    const modes = modal.querySelectorAll('.reuse-modes button')
    assert.equal(modes.length, 2)
    assert.equal(modes[0].closest('details'), null)
    assert.equal(modes[0].getAttribute('aria-pressed'), 'true')
    assert.equal(modal.querySelector('[aria-label="应用预设"]').disabled, true)
    modes[1].click()
    await flushPromises()
    const from = modal.querySelector('[aria-label="复制权限来源"]')
    await chooseAccountOption(from, 'source')
    assert.equal(modal.querySelector('[aria-label="基础权限组"]').value, 'admin')
    assert.match(modal.querySelector('.reuse-line').textContent, /将替换当前角色和授权/)
    modal.querySelector('[aria-label="复制权限"]').click()
    await flushPromises()
    assert.equal(modal.querySelector('[aria-label="基础权限组"]').value, 'subadmin')
    modes[0].click()
    await flushPromises()
    assert.equal(modal.querySelector('.reuse-line'), null)
    const saved = modal.querySelector('[aria-label="权限预设"]')
    await chooseAccountOption(saved, 'preset-1')
    assert.equal(saved.textContent.trim(), preset.name)
    modal.querySelector('[aria-label="应用预设"]').click()
    await flushPromises()
    assert.equal(f.calls.some(([, options]) => options.method === 'PUT'), false)
    modal.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flushPromises()
    const payload = f.calls.find(([url, options]) => url === '/api/auth/accounts/target' && options.method === 'PUT')[1].json
    assert.equal(payload.username, 'target')
    assert.equal(payload.role, 'subadmin')
    assert.deepEqual(payload.globalPermissions, [])
    assert.deepEqual(payload.serverPermissions, preset.serverPermissions)
    assert.equal(Object.hasOwn(payload, 'qq'), false)
    assert.equal(Object.hasOwn(payload, 'password'), false)
    assert.deepEqual(source.serverPermissions, { alpha: ['fixture.baseline'] })
  } finally { f.wrapper.unmount() }
})

test('account copy searches player name and QQ, and Escape closes only the menu', async () => {
  const accounts = Array.from({ length: 7 }, (_, i) => ({
    username: 'user' + i, qq: '1234567' + i, linkedTo: 'Player' + i,
    role: 'admin', globalPermissions: [], serverPermissions: {},
  }))
  const f = accountWizardFixture({ respond: url => url === '/api/auth/accounts' ? { accounts } : undefined })
  try {
    await flushPromises()
    await f.wrapper.findAll('tbody tr')[0].find('button').trigger('click')
    await flushPromises()
    const modal = document.document.querySelector('[role="dialog"]')
    const from = modal.querySelector('[aria-label="复制权限来源"]')
    from.click()
    await flushPromises()
    const search = document.document.querySelector('[aria-label="搜索账户、玩家名或 QQ"]')
    const filter = async value => {
      search.value = value
      search.dispatchEvent(new Event('input', { bubbles: true }))
      await flushPromises()
      return [...document.document.querySelectorAll('[role="option"]')].map(o => o.dataset.value)
    }
    assert.deepEqual(await filter('missing'), [])
    assert.deepEqual(await filter('12345673'), ['user3'])
    assert.deepEqual(await filter('player4'), ['user4'])
    search.dispatchEvent(new document.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flushPromises()
    assert.equal(from.value, 'user4')
    from.click()
    await flushPromises()
    assert.equal(document.document.querySelectorAll('[role="option"]').length, 7)
    document.document.querySelector('[aria-label="搜索账户、玩家名或 QQ"]').dispatchEvent(
      new document.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    assert.equal(document.document.querySelector('[role="dialog"]'), modal)
    assert.equal(from.getAttribute('aria-expanded'), 'false')
    assert.equal(from.value, 'user4')
    assert.equal(f.calls.some(([, options]) => options.method === 'PUT'), false)
  } finally { f.wrapper.unmount() }
})

test('account promotion warns about single-server grants and never expands them into global permissions', async () => {
  const account = { username: 'limited', role: 'subadmin', globalPermissions: [], serverPermissions: { alpha: ['fixture.baseline'] } }
  const f = accountWizardFixture({ respond: (url, options) =>
    url === '/api/auth/accounts' && !options.method ? { accounts: [account] } : undefined })
  try {
    await flushPromises()
    await f.wrapper.findAll('tbody tr')[0].findAll('button').find(button => button.text() === '编辑权限').trigger('click')
    await flushPromises()
    const modal = document.document.querySelector('[role="dialog"][aria-label="编辑权限"]')
    const role = modal.querySelector('[aria-label="基础权限组"]')
    await chooseAccountOption(role, 'admin')
    await flushPromises()
    assert.match(modal.textContent, /会清除原单服授权/)
    modal.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flushPromises()
    const payload = f.calls.find(([url, options]) => url === '/api/auth/accounts/limited' && options.method === 'PUT')[1].json
    assert.equal(payload.role, 'admin')
    assert.deepEqual(payload.globalPermissions, [])
    assert.deepEqual(payload.serverPermissions, {})
    assert.deepEqual(account.serverPermissions, { alpha: ['fixture.baseline'] })
  } finally { f.wrapper.unmount() }
})

test('custom scrollbars resize, seek, drag, support keyboard navigation and release their listeners', async () => {
  const previousResize = document.ResizeObserver
  let callback, disconnected = 0
  document.ResizeObserver = class { constructor(fn) { callback = fn } observe() {} disconnect() { disconnected++ } }
  const wrapper = mount(views.ScrollArea, { attachTo: document.document.body, props: { label: '测试区域' }, slots: { default: '<div>长内容</div>' } })
  const pointer = (target, type, y, id = 1) => {
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperties(event, { clientY: { value: y }, pointerId: { value: id }, button: { value: 0 } })
    target.dispatchEvent(event)
  }
  try {
    const viewport = wrapper.find('.scroll-viewport').element
    let total = 1000
    Object.defineProperties(viewport, { clientHeight: { configurable: true, value: 160 }, scrollHeight: { configurable: true, get: () => total } })
    callback()
    await flushPromises()
    const thumb = () => wrapper.find('[role="scrollbar"]')
    assert.equal(thumb().attributes('aria-valuemax'), '840')
    assert.equal(thumb().attributes('aria-controls'), viewport.id)
    await thumb().trigger('keydown', { key: 'End' })
    assert.equal(viewport.scrollTop, 840)
    await thumb().trigger('keydown', { key: 'Home' })
    await thumb().trigger('keydown', { key: 'ArrowDown' })
    assert.equal(viewport.scrollTop, 40)
    await thumb().trigger('keydown', { key: 'Home' })
    pointer(thumb().element, 'pointerdown', 10)
    pointer(document, 'pointermove', 60, 2)
    assert.equal(viewport.scrollTop, 0, 'ignore another active pointer')
    pointer(document, 'pointermove', 60)
    assert.ok(viewport.scrollTop > 300 && viewport.scrollTop < 400)
    pointer(document, 'pointerup', 60)
    const stopped = viewport.scrollTop
    pointer(document, 'pointermove', 100)
    assert.equal(viewport.scrollTop, stopped)
    pointer(wrapper.find('.scroll-rail').element, 'pointerdown', 130)
    assert.ok(viewport.scrollTop > 600)
    await flushPromises()
    assert.equal(Number(thumb().attributes('aria-valuenow')), Math.round(viewport.scrollTop))
    total = 160
    viewport.scrollTop = 0
    callback()
    await flushPromises()
    assert.equal(wrapper.find('.scroll-rail').exists(), false)
    wrapper.unmount()
    assert.equal(disconnected, 1)
    pointer(document, 'pointermove', 100)
    assert.equal(viewport.scrollTop, 0)
  } finally { if (wrapper.exists()) wrapper.unmount(); document.ResizeObserver = previousResize }
})

test('original players: list row navigates to the standalone encoded detail route', async () => {
  const { createRouter, createMemoryHistory } = await import('vue-router')
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/s/players', component: {} }, { path: '/s/players/:username', component: {} },
  ] })
  await router.push('/s/players')
  const f = fixture(views.OriginalPlayers, url => url.includes('/servers/') ? { players: [] }
    : { users: [{ ID: 1, Username: 'A / B', Usergroup: 'vip', IsOnline: true }], total: 1, onlineCount: 1 }, {}, [router])
  await flushPromises()
  assert.match(f.wrapper.text(), /玩家列表/)
  assert.match(f.wrapper.text(), /A \/ B/)
  await f.wrapper.find('tbody tr').trigger('click')
  await flushPromises()
  assert.equal(router.currentRoute.value.params.username, 'A / B')
  assert.match(router.currentRoute.value.path, /A%20%2F%20B/)
  f.wrapper.unmount()
})

test('original player detail: no character keeps account actions and shows both SSC errors', async () => {
  const { createRouter, createMemoryHistory } = await import('vue-router')
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/s/players/:username', component: {} }] })
  await router.push('/s/players/Alice')
  const previousFetch = globalThis.fetch
  globalThis.fetch = async () => ({ json: async () => ({ list: [], dict: {} }) })
  const f = fixture(views.OriginalPlayerDetail, url => {
    if (url.includes('/bans/')) return { bans: [] }
    if (url.includes('/list')) return { users: [], groups: [] }
    if (url.includes('/online-stats/')) return { days: [], hours: [] }
    return { document: { account: { id: 1, username: 'Alice', group: 'vip', knownIPs: [] }, exists: false } }
  }, {}, [router])
  try {
    await flushPromises()
    assert.match(f.wrapper.text(), /Alice/)
    assert.match(f.wrapper.text(), /管理操作/)
    assert.match(f.wrapper.text(), /角色属性/)
    assert.match(f.wrapper.text(), /背包信息/)
    assert.equal((f.wrapper.text().match(/没有 SSC 角色数据/g) || []).length, 2)
  } finally {
    f.wrapper.unmount()
    globalThis.fetch = previousFetch
  }
})
async function banOverview(respond) {
  const { createRouter, createMemoryHistory } = await import('vue-router');
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/s/overview', component: {} }, { path: '/s/bans', component: {} }, { path: '/s/players/:username', component: {} }] });
  await router.push('/s/overview');
  return fixture(views.Overview, async url => {
    if (url.includes('/bans/') || url.includes('/unban?')) return respond(url);
    if (url.includes('/status')) return { playercount: 0, players: [] };
    if (url.includes('/players/list')) return { total: 1, users: [] };
    return { ranking: [], hours: [] };
  }, {}, [router]);
}

async function progressOverview(respond) {
  const { createRouter, createMemoryHistory } = await import('vue-router');
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/s/overview', component: {} }, { path: '/s/world-info', component: {} },
  ] });
  await router.push('/s/overview');
  return fixture(views.Overview, async url => {
    if (url.endsWith('/progress')) return respond(url);
    if (url.includes('/status')) return { playercount: 0, players: [] };
    if (url.includes('/players/list')) return { total: 0, users: [] };
    if (url.includes('/bans/list')) return { total: 0, bans: [] };
    return { ranking: [], hours: [] };
  }, {}, [router]);
}

test('overview links to the current server boss journal only when available and authorized', async () => {
  const f = await progressOverview(() => ({ Bosses: [{ Name: '蜂后', Downed: false }] }));
  try {
    const { state, registry } = f.host;
    const link = () => f.wrapper.find('.progress-card a');
    await flushPromises();
    assert.equal(link().exists(), false);
    f.host.canFeature = id => id === 'world-info:manage' && state.serverId === 'beta';
    registry.pages.push({ owner: 'world-info', id: 'world-info', feature: 'world-info:manage', path: '/s/world-info' });
    await flushPromises();
    assert.equal(link().exists(), false);
    state.serverId = 'beta';
    await flushPromises();
    assert.equal(link().attributes('href'), '/s/world-info?section=bosses');
    await link().trigger('click');
    await flushPromises();
    assert.equal(f.wrapper.vm.$router.currentRoute.value.fullPath, '/s/world-info?section=bosses');
    assert.equal(state.serverId, 'beta');
    state.disposing.push('world-info');
    await flushPromises();
    assert.equal(link().exists(), false);
    state.disposing.length = 0;
    state.serverId = '';
    await flushPromises();
    assert.equal(link().exists(), false);
  } finally { f.wrapper.unmount(); }
});

test('overview progress chooses the last downed boss in world-info order alongside the hourly chart', async () => {
  const f = await progressOverview(() => ({ Bosses: [
    { Name: '史莱姆王', Downed: true, KillCount: 100 },
    { Name: '毁灭者', Downed: false, KillCount: 10 },
    { Name: '机械骷髅王', Downed: true, KillCount: 0 },
    { Name: '双子魔眼', Downed: true, KillCount: 1 },
    { Name: '月亮领主', Downed: false, KillCount: 1 },
  ] }));
  try {
    await flushPromises();
    const card = f.wrapper.find('[aria-label="服务器进度"]');
    assert.equal(card.find('.progress-name').text(), '双子魔眼');
    assert.match(card.text(), /已击败/);
    assert.deepEqual(f.wrapper.find('.bottom-split').findAll('section').map(el => el.classes()[1]), ['hourly-card', 'progress-card', 'terminal-wrapper']);
    assert.equal(card.find('progress').element.value, 3);
    assert.equal(card.find('progress').element.max, 5);
  } finally { f.wrapper.unmount(); }
});

test('overview progress distinguishes unbeaten worlds, failed reads and no selected server', async () => {
  for (const [response, expected] of [
    [{ Bosses: [{ Name: '月亮领主', Downed: false, KillCount: 5 }] }, '尚未击败 Boss'],
    [{}, '服务器进度数据不可用'],
    [new Error('游戏服插件不可用'), '游戏服插件不可用'],
  ]) {
    const f = await progressOverview(() => { if (response instanceof Error) throw response; return response; });
    try {
      await flushPromises();
      assert.match(f.wrapper.find('.progress-card').text(), new RegExp(expected));
      f.host.state.serverId = '';
      await flushPromises();
      assert.match(f.wrapper.find('.progress-card').text(), /请选择服务器/);
    } finally { f.wrapper.unmount(); }
  }
});

test('overview progress clears on switching servers and ignores late responses from the previous server', async () => {
  let finishOld;
  const f = await progressOverview(url => url.includes('/alpha/')
    ? new Promise(resolve => { finishOld = resolve; })
    : { Bosses: [{ Name: '蜂后', Downed: true }] });
  try {
    await flushPromises();
    f.host.state.serverId = 'beta';
    await flushPromises();
    assert.equal(f.wrapper.find('.progress-name').text(), '蜂后');
    finishOld({ Bosses: [{ Name: '月亮领主', Downed: true }] });
    await flushPromises();
    assert.equal(f.wrapper.find('.progress-name').text(), '蜂后');
  } finally { f.wrapper.unmount(); }
});

test('upstream ban authentication failure preserves panel session while panel 401 expires it', async () => {
  const { createHost } = await import('../host.js');
  const { readBanResponse } = await import('../../plugins/base/ban-response.js');
  const host = createHost({});
  const previousFetch = globalThis.fetch;
  const previousToken = localStorage.getItem('tsweb_token');
  host.state.user = { username: 'admin', usergroup: 'superadmin' };
  host.state.token = 'valid-panel-token';
  localStorage.setItem('tsweb_token', host.state.token);
  try {
    let upstreamError;
    try { readBanResponse({ ok: true, status: 200, data: { status: '401', response: 'Invalid token' } }); }
    catch (err) { upstreamError = err; }
    assert.ok(upstreamError);
    globalThis.fetch = async () => new Response(JSON.stringify({ error: upstreamError.message }), { status: upstreamError.status });
    await assert.rejects(host.api('/api/base/bans/list'), /Invalid token/);
    assert.equal(host.state.user.username, 'admin');
    assert.equal(host.state.token, 'valid-panel-token');
    assert.equal(localStorage.getItem('tsweb_token'), 'valid-panel-token');
    globalThis.fetch = async () => new Response(JSON.stringify({ error: 'Panel token expired' }), { status: 401 });
    await assert.rejects(host.api('/api/me'), /Panel token expired/);
    assert.equal(host.state.user, null);
    assert.equal(host.state.token, '');
    assert.equal(localStorage.getItem('tsweb_token'), null);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousToken === null) localStorage.removeItem('tsweb_token');
    else localStorage.setItem('tsweb_token', previousToken);
  }
});

test('host API reports HTML errors clearly and still expires sessions on non-JSON 401', async () => {
  const { createHost } = await import('../host.js');
  const host = createHost({});
  const previousFetch = globalThis.fetch;
  try {
    host.state.user = { username: 'root', usergroup: 'superadmin' };
    host.state.token = 'test';
    globalThis.fetch = async () => new Response('<!DOCTYPE html><title>Not found</title>', { status: 404 });
    await assert.rejects(host.api('/api/servers/alpha/progress'), /当前功能暂不可用/);
    assert.equal(host.state.user.username, 'root');
    globalThis.fetch = async () => new Response('<!DOCTYPE html><title>Unauthorized</title>', { status: 401 });
    await assert.rejects(host.api('/api/servers/alpha/progress'), /请求失败/);
    assert.equal(host.state.user, null);
    assert.equal(host.state.token, '');
  } finally { globalThis.fetch = previousFetch; }
});

test('base registers a bans management page and retains the overview panel', () => {
  const pages = [], panels = [];
  views.registerBase({ page: item => pages.push(item), overviewPanel: item => panels.push(item), initStep() {} });
  assert.equal(pages.find(p => p.path === '/s/bans').feature, 'base:bans');
  assert.equal(pages.find(p => p.path === '/s/bans').ownHeader, true);
  assert.equal(panels.find(p => p.id === 'bans').component, views.Bans);
  assert.equal(panels.find(p => p.id === 'terminal').feature, 'web:overview');
  assert.equal(panels.find(p => p.id === 'terminal').component, views.Console);
  assert.equal(pages.find(p => p.path === '/s/terminal').feature, 'base:terminal');
  assert.equal(pages.find(p => p.id === 'duplicateips').hidden, true);
});

test('overview ban modal lists all records and unban immediately refreshes the badge', async () => {
  let bans = Array.from({ length: 8 }, (_, i) => ({ ticket: i + 1, identifier: `acc:User${i}`, reason: '测试', startMs: Date.now() - i, permanent: true }));
  const f = await banOverview(url => {
    if (url.includes('/unban?')) { bans = bans.slice(1); return { ok: true }; }
    return { bans, total: bans.length, activeCount: bans.length };
  });
  f.host.registry.overviewPanels.push({ id: 'bans', owner: 'base', component: views.Bans });
  try {
    await flushPromises();
    const card = f.wrapper.findAll('.stat-card')[3];
    assert.equal(card.find('.card-badge').text(), '8');
    assert.equal(card.findAll('.ban-mini-item').length, 6);
    assert.match(card.find('.ban-list-entry').text(), /封禁名单 · 8 条/);
    assert.equal(card.find('.ban-history-entry').text(), '封禁后进入记录 →');
    await card.trigger('click');
    await flushPromises();
    const modal = document.document.querySelector('.modal-body-area');
    assert.equal(modal.querySelectorAll('h1, h2, h3').length, 0, 'the modal body must not repeat the outer title');
    assert.equal(modal.querySelectorAll('tbody tr').length, 8);
    modal.querySelector('tbody .unban-link').click();
    await flushPromises();
    document.document.querySelector('.ui-modal .danger').click();
    await flushPromises();
    assert.equal(card.find('.card-badge').text(), '7');
    assert.equal(modal.querySelectorAll('tbody tr').length, 7);
    assert.ok(f.calls.some(([url]) => url.includes('/unban?ticket=1&fullDelete=false')));
  } finally { f.wrapper.unmount(); }
});

const banRecords = count => Array.from({ length: count }, (_, i) => ({ ticket: i + 1, identifier: `acc:User${i + 1}`, reason: '测试', permanent: true, expired: false }));

for (const [selector, module] of [['.ban-list-entry', 'bans'], ['.ban-history-entry', 'entries']]) {
test(`overview: ${module} entry navigates directly to its own module`, async () => {
  const f = await banOverview(() => ({bans:[],total:0}));
  f.host.registry.overviewPanels.push({id:'bans',owner:'base',component:views.Bans});
  try {
    await flushPromises();
    await f.wrapper.find(selector).trigger('click');
    await flushPromises();
    assert.equal(f.wrapper.vm.$router.currentRoute.value.path, '/s/bans');
    assert.equal(f.wrapper.vm.$router.currentRoute.value.query.tab, module);
    assert.equal(document.document.querySelector('.modal-body-area'), null);
  } finally { f.wrapper.unmount(); }
});
}

test('bans: identifier badges preserve full targets and account links encode names', async () => {
  const bans = ['acc:A / B', 'acc：中文账户', 'ip:127.0.0.1', 'uuid:12345678901234567890', 'legacy-target'].map((identifier, i) => ({ ticket: i + 1, identifier }));
  const f = fixture(views.Bans, () => ({ bans }));
  try {
    await flushPromises();
    assert.equal(f.wrapper.find('.ban-toolbar').element.firstElementChild, f.wrapper.find('.ban-search').element);
    assert.deepEqual(f.wrapper.findAll('.ban-type').map(b => b.text()), ['账户', '账户', 'IP', 'UUID', '未知']);
    assert.match(f.wrapper.find('tbody').text(), /12345678901234567890/);
    assert.equal(f.wrapper.find('tbody a').exists(), false);
    await f.wrapper.find('.target-copy strong').trigger('click');
    const links = f.wrapper.findAll('.ban-account-link');
    assert.equal(links.length, 1);
    assert.equal(links[0].attributes('href'), '#/s/players/A%20%2F%20B');
    const nativeUrl = new URL(links[0].attributes('href'), window.location.href);
    assert.equal(nativeUrl.pathname, '/');
    assert.equal(nativeUrl.hash, '#/s/players/A%20%2F%20B');
    for (const modifiers of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) {
      const event = new window.MouseEvent('click', { bubbles: true, cancelable: true, ...modifiers });
      links[0].element.dispatchEvent(event);
      assert.equal(event.defaultPrevented, false);
    }
    assert.equal(f.wrapper.emitted('open-player'), undefined);
    await links[0].trigger('click');
    await f.wrapper.findAll('tbody tr')[1].trigger('click');
    await f.wrapper.get('.ban-account-link').trigger('click');
    assert.deepEqual(f.wrapper.emitted('open-player'), [['A / B'], ['中文账户']]);
  } finally { f.wrapper.unmount(); }
});

test('overview: preview and list open ban details before account navigation', async () => {
  for (const fromModal of [false, true]) {
    const f = await banOverview(() => ({ bans: [{ ticket: 1, identifier: 'acc：A / B' }] }));
    f.host.registry.overviewPanels.push({ id: 'bans', owner: 'base', component: views.Bans });
    try {
      await flushPromises();
      const card = f.wrapper.find('.ban-card');
      if (fromModal) {
        await card.trigger('click');
        await flushPromises();
        document.document.querySelector('.modal-body-area tbody tr').click();
      } else await card.get('.ban-mini-item').trigger('click');
      await flushPromises();
      assert.equal(f.wrapper.vm.$router.currentRoute.value.path, '/s/overview');
      document.document.querySelector('.modal-body-area .ban-inspector .ban-account-link').click();
      await flushPromises();
      assert.equal(f.wrapper.vm.$router.currentRoute.value.params.username, 'A / B');
      assert.equal(document.document.querySelector('.modal-body-area'), null);
    } finally { f.wrapper.unmount(); }
  }
});

test('bans: default all statuses, pagination, page size and search work together', async () => {
  const bans = [...banRecords(23), { ticket: 24, identifier: 'expired-user', expired: true }];
  const f = fixture(views.Bans, () => ({ bans }));
  try {
    await flushPromises();
    const filter = f.wrapper.find('[aria-label="封禁状态"]');
    assert.equal(filter.element.value, '');
    await chooseAccountOption(filter.element, 'active');
    assert.equal(f.wrapper.findAll('tbody tr').length, 10);
    assert.match(f.wrapper.find('.ui-pager').text(), /第 1 页 \/ 共 3 页/);
    await buttonWith(f.wrapper, '下一页').trigger('click');
    assert.match(f.wrapper.find('tbody').text(), /#11/);
    await f.wrapper.find('.ban-search').setValue('User23');
    assert.equal(f.wrapper.findAll('tbody tr').length, 1);
    assert.match(f.wrapper.find('.ui-pager').text(), /第 1 页/);
    await f.wrapper.find('.ban-search').setValue('');
    await buttonWith(f.wrapper, '下一页').trigger('click');
    await chooseAccountOption(filter.element, '');
    assert.match(f.wrapper.find('.ui-pager').text(), /第 1 页/);
    await chooseAccountOption(f.wrapper.get('[aria-label="每页封禁条数"]').element, 20);
    assert.equal(f.wrapper.findAll('tbody tr').length, 20);
    await buttonWith(f.wrapper, '下一页').trigger('click');
    assert.equal(f.wrapper.findAll('tbody tr').length, 4);
    assert.match(f.wrapper.find('tbody').text(), /expired-user/);
    await chooseAccountOption(filter.element, 'active');
    assert.equal(f.wrapper.findAll('tbody tr').length, 20);
    assert.doesNotMatch(f.wrapper.find('tbody').text(), /expired-user/);
  } finally { f.wrapper.unmount(); }
});

test('bans: page selection persists across pages and partial batch failures remain selected', async () => {
  let bans = banRecords(12);
  const unbanned = [];
  const f = fixture(views.Bans, url => {
    if (!url.includes('/unban?')) return { bans };
    const ticket = Number(new URL(url, 'http://localhost').searchParams.get('ticket'));
    unbanned.push(ticket);
    if (ticket === 2) throw new Error('权限不足');
    bans = bans.filter(row => row.ticket !== ticket);
    return { ok: true };
  });
  try {
    await flushPromises();
    await f.wrapper.find('thead input').setValue(true);
    assert.match(f.wrapper.find('.ban-selection').text(), /已选 10 条/);
    await buttonWith(f.wrapper, '下一页').trigger('click');
    assert.equal(f.wrapper.find('thead input').element.checked, false);
    assert.ok(f.wrapper.findAll('tbody input').every(input => !input.element.checked));
    await f.wrapper.find('tbody input').setValue(true);
    assert.equal(f.wrapper.find('thead input').element.indeterminate, true);
    await f.wrapper.find('.batch-unban').trigger('click');
    await flushPromises();
    document.document.querySelector('.ui-modal .danger').click();
    await flushPromises();
    assert.deepEqual(unbanned, Array.from({ length: 11 }, (_, i) => i + 1));
    assert.match(f.wrapper.text(), /成功 10 条，失败 1 条/);
    assert.match(f.wrapper.find('[role=alert]').text(), /#2：权限不足/);
    assert.match(f.wrapper.find('.ban-selection').text(), /已选 1 条/);
    assert.equal(f.wrapper.find('tbody input').element.checked, true);
    assert.match(f.wrapper.find('.ui-pager').text(), /第 1 页 \/ 共 1 页/);
    assert.equal(f.wrapper.emitted('changed').length, 1);
  } finally { f.wrapper.unmount(); }
});

for (const interrupt of ['server change', 'unmount']) {
  test(`bans: ${interrupt} stops remaining batch requests`, async () => {
    let release;
    const f = fixture(views.Bans, url => url.includes('/unban?')
      ? new Promise(resolve => { release = resolve; }) : { bans: banRecords(3) });
    let unmounted = false;
    try {
      await flushPromises();
      await f.wrapper.find('thead input').setValue(true);
      await f.wrapper.find('.batch-unban').trigger('click');
      await flushPromises();
      document.document.querySelector('.ui-modal .danger').click();
      await flushPromises();
      assert.equal(f.calls.filter(([url]) => url.includes('/unban?')).length, 1);
      if (interrupt === 'unmount') { f.wrapper.unmount(); unmounted = true; }
      else { f.host.state.serverId = 'beta'; await flushPromises(); }
      release({ ok: true });
      await flushPromises();
      assert.equal(f.calls.filter(([url]) => url.includes('/unban?')).length, 1);
      assert.equal(f.wrapper.emitted('changed'), undefined);
      if (!unmounted) assert.match(f.wrapper.find('.ban-selection').text(), /已选 0 条/);
    } finally { if (!unmounted) f.wrapper.unmount(); }
  });
}

test('ban preview fits available height and releases its resize observer', async () => {
  const previousObserver = globalThis.ResizeObserver;
  let resize, observed, disconnected = false;
  globalThis.ResizeObserver = class {
    constructor(callback) { resize = callback; }
    observe(element) { observed = element; }
    disconnect() { disconnected = true; }
  };
  let f;
  try {
    f = await banOverview(() => ({ total: 20, bans: Array.from({ length: 20 }, (_, i) => ({ ticket: i, identifier: `acc:User${i}` })) }));
    f.host.registry.overviewPanels.push({ id: 'bans', owner: 'base', component: views.Bans });
    await flushPromises();
    const card = f.wrapper.find('.ban-card');
    assert.equal(observed, card.find('.ban-preview-viewport').element);
    resize([{ contentRect: { height: 215 } }]);
    await flushPromises();
    assert.equal(card.findAll('.ban-mini-item').length, 6);
    resize([{ contentRect: { height: 285 } }]);
    await flushPromises();
    assert.equal(card.findAll('.ban-mini-item').length, 8);
    resize([{ contentRect: { height: 110 } }]);
    await flushPromises();
    assert.equal(card.findAll('.ban-mini-item').length, 3);
    assert.equal(card.find('.ban-list-entry').text(), '封禁名单 · 20 条');
  } finally {
    f?.wrapper.unmount();
    globalThis.ResizeObserver = previousObserver;
  }
  assert.equal(disconnected, true);
});

test('overview shows ban read failure in the card instead of an empty list', async () => {
  const f = await banOverview(() => { throw new Error('缺少 rest.viewbans 权限'); });
  try {
    await flushPromises();
    const card = f.wrapper.findAll('.stat-card')[3];
    assert.equal(card.find('.card-badge').text(), '—');
    assert.match(card.text(), /rest.viewbans/);
    assert.doesNotMatch(card.text(), /暂无封禁/);
  } finally { f.wrapper.unmount(); }
});

test('overview immediately reloads bans on server selection and ignores stale responses', async () => {
  let resolveOld, count = 0;
  const f = await banOverview(() => {
    if (++count === 1) return new Promise(resolve => { resolveOld = resolve; });
    return { total: 6, bans: [{ ticket: 1, identifier: 'acc:NewServer', startMs: null }] };
  });
  try {
    await flushPromises();
    f.host.state.serverId = 'beta';
    await flushPromises();
    const card = f.wrapper.findAll('.stat-card')[3];
    assert.equal(card.find('.card-badge').text(), '6');
    assert.match(card.text(), /NewServer/);
    assert.match(card.text(), /时间未知/);
    resolveOld({ total: 1, bans: [{ ticket: 2, identifier: 'acc:OldServer' }] });
    await flushPromises();
    assert.equal(card.find('.card-badge').text(), '6');
    assert.doesNotMatch(card.text(), /OldServer/);
  } finally { f.wrapper.unmount(); }
});

test('overview uses total account count, optional QQ total, live players and themed ranking pagination', async () => {
  const { createRouter, createMemoryHistory } = await import('vue-router')
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/s/overview', component: {} }, { path: '/s/players/:username', component: {} },
  ] })
  await router.push('/s/overview')
  const f = fixture(views.Overview, url => {
    if (url.includes('/status')) return { playercount: 1, players: [{ username: 'A / B' }] }
    if (url.includes('/qq-bind/')) return { total: 23 }
    if (url.includes('/players/list')) return { total: 1611, users: [{ Username: 'Alice' }] }
    if (url.includes('/bans/')) return { bans: [] }
    if (url.includes('/ranking-stats')) return { ranking: [{ name: 'Alice', value: 90 }], total: 12 }
    return { hours: [{ hour_ts: 2026101301, online_players: ['Alice'] }] }
  }, {}, [router], [{ owner: 'qq-bind' }])
  try {
    await flushPromises()
    assert.match(f.wrapper.find('.stat-cards').text(), /注册总数1611/)
    assert.match(f.wrapper.find('.stat-cards').text(), /QQ 绑定23/)
    assert.match(f.wrapper.find('.rank-mini-list').text(), /1h 30m/)
    assert.equal(f.wrapper.findAll('.bar-col').length, 24)
    await f.wrapper.findAll('.stat-card')[2].trigger('click')
    await flushPromises()
    const modal = document.document.querySelector('.modal-rank-container')
    assert.match(modal.textContent, /共 12 人/)
    modal.querySelectorAll('.page-btn')[2].click()
    await flushPromises()
    assert.ok(f.calls.some(([url]) => url.includes('page=2&pageSize=10')))
    await chooseAccountOption(modal.querySelector('[aria-label="排行榜每页条数"]'), 20)
    assert.ok(f.calls.some(([url]) => url.includes('page=1&pageSize=20')))
    await f.wrapper.find('.online-tag').trigger('click')
    await flushPromises()
    assert.equal(router.currentRoute.value.path, '/s/players/A%20%2F%20B')
  } finally { f.wrapper.unmount() }
})

test('overview reads the merged QQ plugin only with permission and displays capacity and the selected day peak', async () => {
  const page = { owner: 'qq-serve', id: 'qq-bind', feature: 'qq-bind:qq-bind', path: '/b/qq-bind' }
  for (const allowed of [true, false]) {
    const f = fixture(views.Overview, url => {
      if (url.includes('/status')) return { status: { playercount: 4, maxplayers: 32 } }
      if (url.includes('/qq-bind/')) return { total: 123 }
      if (url.includes('/hourly')) return { hours: [{ hour_ts: 2026101323, online_players: ['A', 'B', 'C'] }] }
      if (url.includes('/progress')) return { Bosses: [] }
      return { total: 0, bans: [], ranking: [] }
    }, { initialDate: '2026-10-13' }, [], [page])
    try {
      if (!allowed) {
        f.calls.length = 0
        f.host.state.user.usergroup = 'subadmin'
        f.host.state.serverId = 'beta'
      }
      await flushPromises()
      const metrics = f.wrapper.findAll('.metric')
      assert.match(metrics[0].text(), /4\s*\/ 32/)
      assert.equal(metrics[2].text(), allowed ? 'QQ 绑定123' : 'QQ 绑定无权限')
      assert.equal(metrics[2].element.disabled, !allowed)
      assert.equal(f.wrapper.find('.peak b').text(), '3')
      assert.equal(f.calls.some(([url]) => url.includes('/qq-bind/')), allowed)
    } finally { f.wrapper.unmount() }
  }
})

test('overview keeps core statistics when optional statistics fail and never queries absent QQ plugin', async () => {
  const { createRouter, createMemoryHistory } = await import('vue-router')
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/s/overview', component: {} }] })
  await router.push('/s/overview')
  const f = fixture(views.Overview, url => {
    if (url.includes('/online-stats/')) throw new Error('统计插件不可用')
    if (url.includes('/status')) return { playercount: 0, players: [] }
    if (url.includes('/players/list')) return { total: 1611, users: [] }
    return { bans: [] }
  }, {}, [router])
  try {
    await flushPromises()
    assert.match(f.wrapper.text(), /1611/)
    assert.match(f.wrapper.text(), /QQ 绑定未安装/)
    assert.equal(f.calls.some(([url]) => url.includes('/qq-bind/')), false)
    assert.ok(f.wrapper.findAll('[role="alert"]').some(node => node.text() === '统计插件不可用'))
  } finally { f.wrapper.unmount() }
})

test('overview ignores stale ranking pages and hourly date responses', async () => {
  const { createRouter, createMemoryHistory } = await import('vue-router')
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: {} }] })
  await router.push('/')
  const hourly = [], pages = []
  const f = fixture(views.Overview, url => {
    if (url.includes('/hourly')) return new Promise((resolve, reject) => hourly.push({ resolve, reject }))
    if (url.includes('/ranking-stats')) {
      if (/page=[23]&pageSize=10/.test(url)) return new Promise(resolve => pages.push(resolve))
      return { ranking: [{ name: 'Page1', value: 1 }], total: 30 }
    }
    return { total: 0, bans: [], players: [] }
  }, {}, [router])
  try {
    await flushPromises()
    await f.wrapper.find('input[type="date"]').setValue('2020-01-01')
    hourly[1].resolve({ hours: [{ hour_ts: 2020010101, online_players: ['NewDate'] }] })
    await flushPromises()
    hourly[0].reject(new Error('stale failure'))
    await flushPromises()
    assert.doesNotMatch(f.wrapper.text(), /stale failure/)
    await f.wrapper.findAll('.bar-col')[1].trigger('mouseenter', { clientX: 0, clientY: 0 })
    assert.equal(document.document.querySelector('.tooltip-ids').textContent, 'NewDate')
    await f.wrapper.findAll('.stat-card')[2].trigger('click')
    await flushPromises()
    const modal = document.document.querySelector('.modal-rank-container')
    modal.querySelectorAll('.page-btn')[2].click()
    await flushPromises()
    modal.querySelectorAll('.page-btn')[2].click()
    await flushPromises()
    pages[1]({ ranking: [{ name: 'Page3', value: 3 }], total: 30 })
    await flushPromises()
    pages[0]({ ranking: [{ name: 'Page2', value: 2 }], total: 30 })
    await flushPromises()
    assert.equal(modal.querySelector('.page-indicator').textContent, '3 / 3')
    assert.equal(modal.querySelector('tbody .col-n').textContent, 'Page3')
    await f.wrapper.find('input[type="date"]').setValue('2020-01-02')
    await f.wrapper.find('input[type="date"]').setValue('2020-01-03')
    hourly[3].resolve({ hours: [{ hour_ts: 2020010301, online_players: ['LatestDate'] }] })
    await flushPromises()
    hourly[2].resolve({ hours: [{ hour_ts: 2020010201, online_players: ['StaleDate'] }] })
    await flushPromises()
    await f.wrapper.findAll('.bar-col')[1].trigger('mouseenter', { clientX: 0, clientY: 0 })
    assert.equal(document.document.querySelector('.tooltip-ids').textContent, 'LatestDate')
  } finally { f.wrapper.unmount() }
})

test('overview refreshes hourly snapshots across hours and midnight and cleans up its timers', async () => {
  const { createRouter, createMemoryHistory } = await import('vue-router')
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: {} }] })
  await router.push('/')
  const RealDate = globalThis.Date, originalInterval = globalThis.setInterval, originalClear = globalThis.clearInterval
  let now = new RealDate(2026, 9, 13, 10, 59)
  const timers = new Map()
  globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [now.getTime()])) }
  }
  globalThis.setInterval = (fn, ms) => { const id = Symbol(); timers.set(id, { fn, ms }); return id }
  globalThis.clearInterval = id => timers.delete(id)
  let f
  try {
    f = fixture(views.Overview, url => url.includes('ranking') ? { ranking: [], total: 0 }
      : url.includes('/hourly') ? { hours: [{ hour_ts: 2026101311, online_players: ['Fresh'] }] }
      : { bans: [], total: 0, players: [] }, {}, [router])
    await flushPromises()
    assert.equal(f.wrapper.findAll('.bar-col')[11].classes().includes('future'), true)
    const tick = [...timers.values()].find(timer => timer.ms === 10000).fn
    now = new RealDate(2026, 9, 13, 11, 0)
    tick()
    await flushPromises()
    assert.equal(f.wrapper.findAll('.bar-col')[11].classes().includes('future'), false)
    assert.equal(f.calls.filter(([url]) => url.includes('/hourly')).length, 2)
    now = new RealDate(2026, 9, 14, 0, 0)
    tick()
    await flushPromises()
    assert.equal(f.wrapper.find('input[type="date"]').element.value, '2026-10-14')
    assert.ok(f.calls.some(([url]) => url.endsWith('/hourly?date=2026-10-14')))
    await f.wrapper.find('input[type="date"]').setValue('2026-10-12')
    await flushPromises()
    now = new RealDate(2026, 9, 15, 0, 0)
    tick()
    await flushPromises()
    assert.equal(f.wrapper.find('input[type="date"]').element.value, '2026-10-12')
    assert.equal(f.wrapper.findAll('.bar-col.future').length, 0)
    f.wrapper.unmount()
    f = null
    assert.equal(timers.size, 0)
  } finally {
    f?.wrapper.unmount()
    globalThis.Date = RealDate
    globalThis.setInterval = originalInterval
    globalThis.clearInterval = originalClear
  }
})

test('builtin page labels and navigation match unnamed routes without a generic host header', async () => {
  const { createRouter, createMemoryHistory } = await import('vue-router')
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/b/accounts', component: { template: '<div>账户内容</div>' } },
    { path: '/b/servers', component: views.Servers },
    { path: '/b/plugins', component: views.Plugins },
  ] })
  await router.push('/b/accounts')
  const f = fixture(views.App, () => ({ hasAccounts: true }), {}, [router])
  f.host.manager = { clear() {} }
  f.host.state.user = { username: 'admin', usergroup: 'superadmin' }
  try {
    for (const [url, title] of [['/b/accounts', '账户管理'], ['/b/servers', '服务器管理'], ['/b/plugins', '已安装插件']]) {
      await router.push(url)
      await flushPromises()
      assert.equal(f.wrapper.get('.workspace').attributes('aria-label'), title)
      assert.equal(f.wrapper.get('.workspace-location strong').text(), title)
      assert.equal(f.wrapper.find('.tab-shell, .workspace-search').exists(), false)
      assert.equal(f.wrapper.find('.workspace > .page-header').exists(), false)
      if (url === '/b/servers') assert.equal(f.wrapper.get('.section-header :is(h1, h2)').text(), title)
      if (url === '/b/plugins') assert.equal(f.wrapper.get('.installed-page h1').text(), title)
      if (url === '/b/servers' || url === '/b/plugins') {
        assert.equal(f.wrapper.find(`nav a[href="#${url}"]`).exists(), false)
      } else assert.equal(f.wrapper.find('nav a.active').text(), title)
    }
  } finally { f.wrapper.unmount() }
})

test('dimensions appears under server settings through standard sidebar rendering without duplication', async () => {
  const { createRouter, createMemoryHistory } = await import('vue-router');
  const page = { id: 'dimensions', owner: 'dimensions', key: 'dimensions:dimensions', title: '维度多服中转', path: '/b/dimensions', section: 'server', feature: 'dimensions:manage', sidebar: { order: -100 }, component: { template: '<div>dimensions</div>' } };
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: page.path, component: page.component }] });
  await router.push(page.path);
  const f = fixture(views.App, () => ({}), {}, [router], [page]);
  f.host.canFeature = () => f.host.state.user?.usergroup === 'superadmin';
  try {
    await flushPromises();
    const nav = f.wrapper.get('#main-sidebar nav');
    assert.equal(nav.element.firstElementChild.tagName, 'H2');
    assert.equal(nav.element.firstElementChild.textContent, '服务器设置');
    assert.equal(nav.element.firstElementChild.nextElementSibling.querySelector('a')?.getAttribute('href') || nav.element.firstElementChild.nextElementSibling.getAttribute('href'), '#/b/dimensions');
    assert.equal(nav.findAll('a[href="#/b/dimensions"]').length, 1);
    assert.equal(nav.get('a[href="#/b/dimensions"]').classes().includes('active'), true);
    f.host.state.user = { username: 'restricted', usergroup: 'member' };
    await flushPromises();
    assert.equal(nav.find('a[href="#/b/dimensions"]').exists(), false);
  } finally { f.wrapper.unmount(); }
});

test('plugin pages keep their own heading without an extra host heading regardless of legacy ownHeader', async () => {
  const { createRouter, createMemoryHistory } = await import('vue-router');
  const pages = [
    { id: 'world', key: 'example:world', title: '世界信息', path: '/s/example-world', section: 'server', feature: 'example:world', component: { template: '<section><header class="page-heading"><h1>世界信息</h1><button>重新读取</button></header></section>' } },
    { id: 'gameplay', key: 'example:gameplay', title: '玩法设置', path: '/s/example-gameplay', section: 'server', feature: 'example:gameplay', ownHeader: false, component: { template: '<section><h1>玩法设置</h1></section>' } },
    { id: 'custom', key: 'example:custom', title: '自定义页面', path: '/b/example-custom', section: 'backend', feature: 'example:custom', ownHeader: true, component: { template: '<section><header class="page-header"><h1>自定义页面</h1></header></section>' } },
  ];
  const router = createRouter({ history: createMemoryHistory(), routes: pages.map(page => ({ path: page.path, name: page.key, component: page.component })) });
  await router.push(pages[0].path);
  const f = fixture(views.App, () => ({}), {}, [router], pages);
  try {
    for (const page of pages) {
      await router.push(page.path); await flushPromises();
      assert.equal(f.wrapper.get('.workspace').attributes('aria-label'), page.title);
      assert.deepEqual(f.wrapper.findAll('.workspace h1').map(n => n.text()), [page.title]);
      assert.equal(f.wrapper.find('.workspace > .page-header').exists(), false);
      assert.equal(f.wrapper.find('.workspace > .page-server').exists(), false);
    }
    await router.push(pages[0].path); await flushPromises();
    assert.equal(f.wrapper.get('.page-heading button').text(), '重新读取');
    assert.equal(f.wrapper.find('#main-sidebar').exists(), true);
    assert.equal(f.wrapper.find('.topbar').exists(), true);
  } finally { f.wrapper.unmount(); }
});

test('server management keeps its instance through access verification and revision changes, but closes on denial', async () => {
  const { createRouter, createMemoryHistory } = await import('vue-router');
  const { h } = await import('vue');
  let mounts = 0;
  const page = { setup() { mounts++; return () => h('div', { class: 'retained-server-view' }, 'server content'); } };
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/b/servers', component: page }] });
  await router.push('/b/servers');
  const f = fixture(views.App, () => ({}), {}, [router]);
  f.host.state.authorized = true;
  f.host.canFeature = () => f.host.state.authorized;
  f.host.state.user = { username: 'root', usergroup: 'superadmin' };
  try {
    await flushPromises();
    const element = f.wrapper.get('.retained-server-view').element;
    f.host.state.accessPending = true;
    f.host.state.authorized = false;
    await flushPromises();
    assert.equal(f.wrapper.get('.retained-server-view').element, element);
    assert.equal(element.hasAttribute('inert'), true);
    assert.equal(mounts, 1);
    f.host.state.access = { revision: 'new-server-context' };
    f.host.state.authorized = true;
    f.host.state.accessPending = false;
    await flushPromises();
    assert.equal(f.wrapper.get('.retained-server-view').element, element);
    assert.equal(element.hasAttribute('inert'), false);
    assert.equal(mounts, 1);
    f.host.state.authorized = false;
    await flushPromises();
    assert.equal(f.wrapper.find('.retained-server-view').exists(), false);
    assert.match(f.wrapper.text(), /没有管理权限/);
  } finally { f.wrapper.unmount(); }
});

test('QQ sidebar registers for admin settings without enabling restricted routes or player extensions', () => {
  for (const role of ['admin', 'superadmin']) {
    const entries = [], pages = [], sections = [], columns = [];
    views.registerQq({ state: { user: { usergroup: role } }, sidebar: entry => entries.push(entry),
      page: page => pages.push(page), playerSection: section => sections.push(section), playerColumn: column => columns.push(column) });
    assert.equal(entries.length, 1);
    assert.equal(entries[0].page, 'qq-bind');
    assert.equal(pages.length, 1);
    assert.equal(pages[0].feature, 'qq-bind:qq-bind');
    assert.equal(sections.length, 1);
    assert.equal(columns.length, 1);
    if (pages.length) assert.equal(pages[0].sidebar, false);
  }
});

test('default sidebar order keeps overview first regardless of base and anti-cheat load order', async () => {
  const { builtinPages } = await import('../core/builtin-pages.js');
  const { collectSidebar, sidebarTree } = await import('../core/sidebar.js');
  const { PluginManager } = await import('../core/plugin-manager.js');
  for (const names of [['base', 'anti-cheat'], ['anti-cheat', 'base']]) {
    const registry = { pages: [], sidebar: [], sections: [], columns: [], overviewPanels: shallowReactive([]) };
    const manager = new PluginManager({ registry, loadStyle: async () => () => {}, context: { api: async () => ({}) },
      importModule: async url => ({ default: url === 'base' ? views.registerBase : views.registerAntiCheat }) });
    try {
      await manager.sync(names.map(name => ({ name, enabled: true, clientApi: 2, client: name })));
      const pages = [...builtinPages, ...registry.pages];
      const navigation = sidebarTree(collectSidebar(pages, registry.sidebar), pages);
      const server = navigation.filter(node => node.section === 'server');
      assert.deepEqual(server.map(node => node.title), ['总览', '控制台', '玩家管理', '用户组', '封禁管理', '反作弊']);
      assert.deepEqual(server.at(-1).children.map(node => node.title), ['物品限制', '弹幕限制', '分级处罚', '杂项', '反作弊日志']);
    } finally { await manager.clear(); }
  }
});

test('modal backdrop closes only after a press starting on the backdrop, never after dragging out of its content', async () => {
  const wrapper=mount(views.Modal,{attachTo:document.document.body,props:{title:'编辑内容'},slots:{default:'<textarea aria-label="内容"></textarea>'}})
  try {
    const backdrop=document.document.querySelector('.ui-backdrop')
    const textarea=backdrop.querySelector('textarea')
    const down=target=>{const event=new document.Event('pointerdown',{bubbles:true});Object.defineProperty(event,'button',{value:0});target.dispatchEvent(event)}
    down(textarea);backdrop.dispatchEvent(new document.Event('click',{bubbles:true}));await flushPromises()
    assert.equal(wrapper.emitted('close'),undefined)
    down(backdrop);backdrop.dispatchEvent(new document.Event('click',{bubbles:true}));await flushPromises()
    assert.equal(wrapper.emitted('close').length,1)
    await wrapper.setProps({closeOnBackdrop:false})
    down(backdrop);backdrop.dispatchEvent(new document.Event('click',{bubbles:true}));await flushPromises()
    assert.equal(wrapper.emitted('close').length,1)
  } finally {wrapper.unmount()}
});

test('sidebar editor is superadmin-only, stays open after saves and excludes fixed backend pages', async () => {
  const { createRouter, createMemoryHistory } = await import('vue-router');
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/b/sidebar', component: views.Sidebar }] });
  await router.push('/b/sidebar');
  const f = fixture(views.App, () => ({}), {}, [router]);
  try {
    await flushPromises();
    assert.equal(f.wrapper.get('.workspace').attributes('aria-label'), '侧边栏设置');
    assert.equal(f.wrapper.find('.sidebar-bottom a.active').text(), '侧边栏设置');
    assert.deepEqual(f.wrapper.findAll('[data-setting-key]').map(row => row.attributes('data-setting-key')), ['host:overview']);
    const overview = () => f.wrapper.find('[data-setting-key="host:overview"] input');
    await overview().setValue(false);
    await f.wrapper.find('.sidebar-settings-actions button.primary').trigger('click'); await flushPromises();
    assert.match(f.wrapper.find('.workspace [role="status"]').text(), /已保存/);
    assert.equal(router.currentRoute.value.path, '/b/sidebar');
    assert.equal(f.wrapper.find('nav a[href="#/s/overview"]').exists(), false);
    assert.equal(f.wrapper.find('nav a[href="#/b/sidebar"]').exists(), false);
    assert.equal(f.wrapper.find('.sidebar-bottom a[href="#/b/sidebar"]').exists(), true);
    for (const role of ['admin', 'subadmin']) {
      f.host.state.user.usergroup = role; await flushPromises();
      assert.equal(f.wrapper.find('.sidebar-settings-table').exists(), false);
      assert.equal(f.wrapper.find('.sidebar-bottom a[href="#/b/sidebar"]').exists(), false);
      assert.match(f.wrapper.text(), /没有管理权限/);
    }
  } finally { f.wrapper.unmount(); }
});

test('single-level groups follow active route and preserve manual collapse and permission filtering', async () => {
  const { createRouter, createMemoryHistory } = await import('vue-router');
  const { sidebarDefinition } = await import('../core/sidebar.js');
  const pages = ['a', 'b'].map(owner => ({ owner, id: 'logs', key: `${owner}:logs`, title: `${owner}日志`, path: `/s/${owner}`, section: 'server', sidebar: { parent: 'tools' } }));
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/s/overview', component: { template: '<div />' } }, ...pages.map(p => ({ path: p.path, name: p.key, component: { template: '<div />' } })),
  ] });
  await router.push('/s/a');
  const f = fixture(views.App, () => ({}), {}, [router], pages);
  f.host.registry.sidebar.push(sidebarDefinition('a', { id: 'tools', type: 'group', title: '父折叠栏', section: 'server' }));
  f.host.registry.sidebar.push(sidebarDefinition('b', { id: 'tools', type: 'group', title: '子折叠栏', section: 'server', parent: 'a:tools' }));
  const group = () => f.wrapper.find('[data-sidebar-key="a:tools"] .nav-group-toggle');
  try {
    await flushPromises();
    assert.equal(group().attributes('aria-expanded'), 'true');
    assert.equal(f.wrapper.findAll('nav a.active').length, 1);
    assert.equal(f.wrapper.find('nav a.active').text(), 'a日志');
    await group().trigger('click');
    f.host.state.notice = 'rerender'; await flushPromises();
    assert.equal(group().attributes('aria-expanded'), 'false');
    await router.push('/s/b'); await flushPromises();
    assert.equal(group().attributes('aria-expanded'), 'false');
    assert.equal(f.wrapper.find('nav a.active').text(), 'b日志');
    assert.equal(f.wrapper.find('[data-sidebar-key="b:tools"] .nav-group-toggle').attributes('aria-expanded'), 'true');
    f.host.state.sidebarConfig.overrides['b:tools'] = { visible: false }; await flushPromises();
    assert.equal(f.wrapper.find('nav a[href="#/s/b"]').exists(), false);
    assert.equal(f.wrapper.get('.workspace').attributes('aria-label'), 'b日志');
    delete f.host.state.sidebarConfig.overrides['b:tools'];
    f.host.registry.sidebar.splice(0, 1); f.host.registry.pages.splice(0, 1); await flushPromises();
    assert.equal(group().exists(), false);
    assert.equal(f.wrapper.find('nav a[href="#/s/b"]').exists(), true);
    f.host.registry.pages.splice(0); await flushPromises();
    assert.equal(f.wrapper.find('nav a[href="#/s/b"]').exists(), false);
    f.host.state.user.usergroup = 'admin'; await flushPromises();
    assert.equal(f.wrapper.find('.sidebar-bottom a[href="#/b/sidebar"]').exists(), false);
    f.host.state.user.usergroup = 'subadmin'; await flushPromises();
    assert.equal(f.wrapper.find('.sidebar-bottom a[href="#/b/sidebar"]').exists(), false);
  } finally { f.wrapper.unmount(); }
});

test('sidebar settings lists default hidden registrations, saves order and visibility, and preserves draft on conflict', async () => {
  const { pageSidebar, sidebarDefinition } = await import('../core/sidebar.js');
  const pages = ['one', 'two'].map((id, index) => ({ owner: 'test', id, key: `test:${id}`, title: id, path: '/s/' + id, section: 'server', hidden: index === 1 }));
  const entries = [sidebarDefinition('test', { id: 'tools', type: 'group', title: 'tools', section: 'server', order: -10 }), ...pages.map(pageSidebar)];
  const f = fixture(views.SidebarSettings, () => ({}), { entries, pages });
  try {
    await flushPromises();
    const dialog = () => window.document.querySelector('[aria-label="侧边栏设置"]');
    const row = key => dialog().querySelector(`[data-setting-key="test:${key}"]`);
    const two = row('two').querySelector('input');
    assert.equal(two.checked, false);
    two.checked = true; two.dispatchEvent(new Event('change', { bubbles: true }));
    row('two').querySelector('.drag-handle').dispatchEvent(Object.assign(new Event('dragstart', { bubbles: true }), { dataTransfer: { setData() {} } }));
    await flushPromises();
    dialog().querySelector('[data-drop-id="before:test:one"]').dispatchEvent(new Event('drop', { bubbles: true })); await flushPromises();
    assert.deepEqual([...dialog().querySelectorAll('[data-setting-key]')].map(el => el.dataset.settingKey), ['test:tools', 'test:two', 'test:one']);
    row('two').querySelector('.drag-handle').dispatchEvent(Object.assign(new Event('dragstart', { bubbles: true }), { dataTransfer: { setData() {} } })); await flushPromises();
    dialog().querySelector('[data-drop-id="before:test:two"]').dispatchEvent(new Event('drop', { bubbles: true })); await flushPromises();
    assert.deepEqual([...dialog().querySelectorAll('[data-setting-key]')].map(el => el.dataset.settingKey), ['test:tools', 'test:two', 'test:one']);
    let submitted;
    f.host.saveSidebar = async (layout, revision) => { submitted = { layout, revision }; throw new Error('配置已被更新'); };
    dialog().querySelector('.save-button').click(); await flushPromises();
    assert.equal(submitted.layout.overrides['test:two'].visible, true);
    assert.ok(submitted.layout.childrenOrder.$root.indexOf('test:two') < submitted.layout.childrenOrder.$root.indexOf('test:one'));
    assert.match(dialog().textContent, /配置已被更新/);
    assert.equal(row('two').querySelector('input').checked, true);
    f.host.saveSidebar = async (layout, revision) => { f.host.state.sidebarConfig = { ...layout, revision: revision + 1 }; return f.host.state.sidebarConfig; };
    dialog().querySelector('.save-button').click(); await flushPromises();
    assert.match(dialog().textContent, /已保存/);
    assert.equal(f.host.state.sidebarConfig.overrides['test:two'].visible, true);
  } finally { f.wrapper.unmount(); }
});

test('sidebar unsaved guard keeps cancelled changes and restores saved layout when discarded or closed', async () => {
  const { pageSidebar } = await import('../core/sidebar.js');
  const pages = [{ owner: 'test', id: 'one', key: 'test:one', title: 'one', path: '/s/one', section: 'server' }];
  const f = fixture(views.SidebarSettings, () => ({}), { entries: pages.map(pageSidebar), pages });
  const editor = () => window.document.querySelector('[aria-label="侧边栏设置"]');
  const confirm = () => window.document.querySelector('[aria-label="放弃未保存的修改"]');
  const toggle = () => editor().querySelector('.editor-row input[type="checkbox"]');
  try {
    await flushPromises();
    const guard = [...f.host.leaveGuards][0];
    toggle().click(); await flushPromises();
    assert.equal(guard(), false); await flushPromises();
    confirm().querySelector('button:not(.icon-button)').click(); await flushPromises();
    assert.equal(toggle().checked, false);
    assert.equal(guard(), false); await flushPromises();
    confirm().querySelector('button.primary').click(); await flushPromises();
    assert.equal(toggle().checked, true);
    assert.equal(guard(), true);
    toggle().click(); await flushPromises();
    editor().querySelector('button[aria-label="关闭"]').click(); await flushPromises();
    confirm().querySelector('button.primary').click(); await flushPromises();
    assert.equal(f.wrapper.emitted('close').length, 1);
    assert.equal(toggle().checked, true);
  } finally { f.wrapper.unmount(); }
});

test('sidebar split editor drags catalog copies into groups, reorders without numeric overrides and preserves pages on group deletion', async () => {
  const { pageSidebar } = await import('../core/sidebar.js');
  const pages = ['one', 'two'].map(id => ({ owner: 'test', id, key: `test:${id}`, title: id, path: '/s/' + id, section: 'server' }));
  const f = fixture(views.SidebarSettings, () => ({}), { entries: pages.map(pageSidebar), pages, embedded: true });
  const modal = title => window.document.querySelector(`[aria-label="${title}"]`);
  const click = (root, title) => [...root.querySelectorAll('button')].find(button => button.textContent.trim() === title).click();
  const drag = async (source, target) => { await source.trigger('dragstart', { dataTransfer: { setData() {} } }); await flushPromises(); await target.trigger('drop'); await flushPromises(); };
  try {
    await flushPromises();
    assert.equal(f.wrapper.findAll('.catalog-plugin').length, 1);
    assert.equal(f.wrapper.findAll('.order-buttons, select').length, 0);
    await f.wrapper.find('[aria-label="新分组名称"]').setValue('常用');
    await f.wrapper.find('.create-group').trigger('submit'); await flushPromises();
    const key = f.wrapper.find('[data-setting-key^="custom:"]').attributes('data-setting-key');
    await drag(f.wrapper.find('[data-page-key="test:one"] .catalog-drag'), f.wrapper.find(`[data-drop-id="into:${key}"]`));
    await f.wrapper.find('[aria-label="搜索分页"]').setValue('two'); await flushPromises();
    assert.equal(f.wrapper.findAll('.catalog-page').length, 1);
    await drag(f.wrapper.find('[data-page-key="test:two"] .catalog-drag'), f.wrapper.find(`[data-drop-id="into:${key}"]`));
    assert.equal(f.wrapper.findAll('.group-content [data-setting-key]').length, 2);
    await drag(f.wrapper.find('[data-setting-key="test:one"] .drag-handle'), f.wrapper.find(`[data-drop-id="into:${key}"]`));
    assert.equal(f.wrapper.findAll('.group-content [data-setting-key]').length, 3);
    assert.equal(f.host.state.sidebarConfig.nodes[key], undefined);
    await f.wrapper.find('[aria-label="搜索分页"]').setValue('');
    await f.wrapper.find('[data-page-key="test:one"] .catalog-add').trigger('click'); await flushPromises();
    assert.match(f.wrapper.find('[data-page-key="test:one"]').text(), /已有 3 个入口/);
    await f.wrapper.find(`[data-setting-key="${key}"] .collapse-button`).trigger('click'); await flushPromises();
    assert.equal(f.wrapper.find('.group-content').exists(), false);
    await f.wrapper.find(`[data-setting-key="${key}"] .node-title`).trigger('click'); await flushPromises();
    click(modal('编辑分组'), '删除分组'); await flushPromises();
    click(modal('移除栏位'), '将分页移至顶层'); await flushPromises();
    assert.equal(f.wrapper.findAll('.group-content').length, 0);
    assert.equal(f.wrapper.findAll('[data-setting-key]').length, 5);
    await f.wrapper.find('.save-button').trigger('click'); await flushPromises();
    assert.equal(Object.keys(f.host.state.sidebarConfig.nodes).length, 3);
    assert.ok(Object.values(f.host.state.sidebarConfig.nodes).every(node => node.parent === null));
    assert.ok(Object.values(f.host.state.sidebarConfig.overrides).every(node => node.order === undefined));
    assert.equal(f.host.state.sidebarConfig.childrenOrder.$root.length, 5);
  } finally { f.wrapper.unmount(); }
});

test('original detail online status remains correct when account response arrives last', async () => {
  const { createRouter, createMemoryHistory } = await import('vue-router')
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/s/players/:username', component: views.OriginalPlayerDetail }] })
  await router.push('/s/players/Alice')
  const previousFetch = globalThis.fetch
  globalThis.fetch = async () => ({ json: async () => ({ list: [], dict: {} }) })
  let release
  const account = new Promise(resolve => { release = resolve })
  const f = fixture(views.OriginalPlayerDetail, url => {
    if (url.includes('/bans/')) return { bans: [] }
    if (url.includes('/list')) return { users: [{ Username: 'Alice', IsOnline: true }] }
    if (url.includes('/online-stats/')) return { days: [], hours: [] }
    return account
  }, {}, [router])
  try {
    await flushPromises()
    release({ document: { account: { username: 'Alice', group: 'vip', knownIPs: [] }, exists: false } })
    await flushPromises()
    assert.equal(f.wrapper.find('.online-status').text(), '在线')
    assert.equal(f.wrapper.find('.kick-btn').attributes('disabled'), undefined)
  } finally { f.wrapper.unmount(); globalThis.fetch = previousFetch }
})

test('optional anti-cheat failure preserves inventory; dirty attributes guard route, server and reload', async () => {
  const { createRouter, createMemoryHistory, RouterView } = await import('vue-router')
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/s/players/:username', component: views.OriginalPlayerDetail },
    { path: '/s/players', component: { template: '<div>列表</div>' } },
  ] })
  await router.push('/s/players/Alice')
  const previousFetch = globalThis.fetch, previousConfirm = globalThis.confirm
  globalThis.fetch = async () => ({ json: async () => ({ list: [], dict: {} }) })
  globalThis.confirm = () => false
  let maxHealth = 100
  const f = fixture(RouterView, (url, options) => {
    if (url.includes('/anticheat/')) throw new Error('配置读取失败')
    if (url.includes('/bans/')) return { bans: [] }
    if (url.includes('/list')) return { users: [] }
    if (url.includes('/online-stats/')) return { days: [], hours: [] }
    if (options.method === 'PATCH') {
      maxHealth = options.json.ops.find(op => op.path === '/stats/maxHealth').value
      return { applied: options.json.ops.length }
    }
    return { document: { account: { username: 'Alice', group: 'vip', knownIPs: [] }, exists: true,
      stats: { maxHealth, maxMana: 20 }, inventory: [{ slot: 0, netID: 123, stack: 1, prefix: 0 }] } }
  }, {}, [router], [{ owner: 'anti-cheat' }])
  try {
    await flushPromises()
    assert.match(f.wrapper.text(), /异常物品检测不可用：配置读取失败/)
    assert.match(f.wrapper.text(), /共 1 件物品/)
    assert.ok(f.calls.some(([url]) => url === '/api/base/players/by-name/detail?player=Alice'))
    await f.wrapper.find('input[type="number"]').setValue('200')
    assert.equal([...f.host.leaveGuards][0](), false)
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    assert.equal(event.defaultPrevented, true)
    await router.push('/s/players')
    assert.equal(router.currentRoute.value.path, '/s/players/Alice')
    await f.wrapper.findAll('button').find(b => b.text() === '保存属性').trigger('click')
    await flushPromises()
    assert.equal(maxHealth, 200)
    assert.equal([...f.host.leaveGuards][0](), true)
    const cleanEvent = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(cleanEvent)
    assert.equal(cleanEvent.defaultPrevented, false)
    await router.push('/s/players')
    await flushPromises()
    assert.equal(router.currentRoute.value.path, '/s/players')
    assert.equal(f.host.leaveGuards.size, 0)
  } finally { f.wrapper.unmount(); globalThis.fetch = previousFetch; globalThis.confirm = previousConfirm }
})

test("players: an account without character keeps account actions and hides stat editor", async () => {
  const f = fixture(views.Players, (url) =>
    url.includes("/list")
      ? {
          users: [{ ID: 1, Username: "新玩家", Usergroup: "default" }],
          total: 1,
        }
      : {
          document: {
            account: { username: "新玩家", group: "default" },
            exists: false,
          },
        },
  );
  await flushPromises();
  assert.match(f.wrapper.text(), /新玩家/);
  await f.wrapper
    .findAll("button")
    .find((b) => b.text() === "查看详情")
    .trigger("click");
  await flushPromises();
  assert.match(document.document.body.textContent, /修改用户组/);
  [...document.document.querySelectorAll("button")]
    .find((b) => b.textContent === "角色属性")
    .click();
  await flushPromises();
  assert.match(document.document.body.textContent, /尚无角色/);
  f.wrapper.unmount();
});
test("groups: server response GroupName is preserved in update payload", async () => {
  const f = fixture(views.Groups, () => ({
    groups: [
      {
        GroupName: "vip",
        Parent: "default",
        ChatColor: "1,2,3",
        Prefix: "VIP",
      },
    ],
  }));
  await flushPromises();
  await f.wrapper.find('.group-card').trigger('click');
  await flushPromises();
  const form = document.document.querySelector("form");
  form.dispatchEvent(
    new document.Event("submit", { bubbles: true, cancelable: true }),
  );
  await flushPromises();
  const update = f.calls.find(([url]) => url.endsWith("/update"));
  assert.equal(update[1].json.groupName, "vip");
  f.wrapper.unmount();
});
test('groups: original cards display metadata, Chinese permissions and a copy/remove menu', async () => {
  const f = fixture(views.Groups, () => ({ groups: [{ GroupName: 'vip', Parent: 'default', ChatColor: '1,2,3', Prefix: '[VIP]', Suffix: '后缀', Commands: 'tshock.tp.home,!tshock.npc.summonboss' }] }));
  try {
    await flushPromises();
    assert.equal(f.wrapper.findAll('.group-card').length, 1);
    assert.equal(f.wrapper.find('table').exists(), false);
    assert.match(f.wrapper.find('.group-info').text(), /default.*1,2,3.*\[VIP\].*后缀/);
    await f.wrapper.find('.group-card').trigger('click'); await flushPromises();
    const tags = [...document.document.querySelectorAll('.group-detail-modal .permission-tag')];
    assert.match(tags[0].textContent, /tshock.tp.home \(.+\)/);
    assert.ok(tags[1].classList.contains('negated'));
    tags[1].dispatchEvent(new document.MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 100 }));
    await flushPromises();
    assert.match(document.document.querySelector('[role="menu"]').textContent, /复制权限名称.*删除权限/);
    document.document.querySelector('[role="menu"] .danger').click();
    await flushPromises();
    const request = f.calls.find(([url]) => url.endsWith('/permission/remove'));
    assert.deepEqual(request[1].json, { groupName: 'vip', permission: '!tshock.npc.summonboss' });
    assert.equal(request[1].headers['x-server-id'], 'alpha');
  } finally { f.wrapper.unmount(); }
});

test('groups: five preview permissions open full details and editing without expanding the grid', async () => {
  const permissions = Array.from({ length: 40 }, (_, i) => `test.permission.${i}`);
  const f = fixture(views.Groups, () => ({ groups: [
    { GroupName: 'first', Commands: permissions.join(',') },
    { GroupName: 'second', Commands: permissions.join(',') },
  ] }));
  const body = document.document;
  try {
    await flushPromises();
    const cards = f.wrapper.findAll('.group-card');
    assert.equal(cards[0].findAll('.permission-tag').length, 5);
    assert.equal(cards[1].findAll('.permission-tag').length, 5);
    assert.equal(f.wrapper.find('[title="编辑"]').exists(), false);
    await cards[0].trigger('click'); await flushPromises();
    assert.equal(body.querySelectorAll('.group-detail-modal .permission-tag').length, 40);
    assert.equal(body.querySelector('.group-detail-form input').value, 'first');
    assert.equal(cards[0].attributes('aria-expanded'), 'true');
    assert.equal(cards[0].findAll('.permission-tag').length, 5);
    body.querySelector('[aria-label="关闭组详情"]').click(); await flushPromises();
    assert.equal(body.querySelector('[role="dialog"]'), null);
    assert.equal(cards[0].attributes('aria-expanded'), 'false');
    await cards[1].trigger('keydown', { key: 'Enter' }); await flushPromises();
    assert.equal(body.querySelector('.group-detail-form input').value, 'second');
    f.host.state.serverId = 'beta'; await flushPromises();
    assert.equal(body.querySelector('[role="dialog"]'), null);
    assert.equal(f.wrapper.find('.group-card').findAll('.permission-tag').length, 5);
  } finally { f.wrapper.unmount(); }
});
test('groups: Chinese search suggestions submit the selected node and creation keeps metadata', async () => {
  const f = fixture(views.Groups, () => ({ groups: [{ GroupName: 'vip' }] }));
  const body = document.document;
  try {
    await flushPromises();
    await f.wrapper.find('.group-card').trigger('click'); await flushPromises();
    body.querySelector('.group-detail-modal .btn-add-small').click(); await flushPromises();
    const input = body.querySelector('[aria-label="权限名称"]');
    input.value = '传送'; input.dispatchEvent(new document.Event('input', { bubbles: true }));
    await flushPromises();
    const suggestion = body.querySelector('.suggestion-item');
    assert.ok(suggestion);
    const permission = suggestion.querySelector('span').textContent;
    suggestion.click(); await flushPromises();
    body.querySelector('.group-permission-form').dispatchEvent(new document.Event('submit', { bubbles: true, cancelable: true }));
    await flushPromises();
    assert.deepEqual(f.calls.find(([url]) => url.endsWith('/permission/add'))[1].json, { groupName: 'vip', permission });
    body.querySelector('[aria-label="关闭组详情"]')?.click(); await flushPromises();
    await f.wrapper.find('.header-actions .btn-primary').trigger('click');
    const inputs = body.querySelectorAll('form input');
    for (const [index, value] of ['new-group', 'default', '3,4,5', '前', '后', 'tshock.tp.home'].entries()) {
      inputs[index].value = value; inputs[index].dispatchEvent(new document.Event('input', { bubbles: true }));
    }
    body.querySelector('form').dispatchEvent(new document.Event('submit', { bubbles: true, cancelable: true }));
    await flushPromises();
    assert.deepEqual(f.calls.find(([url]) => url.endsWith('/create'))[1].json, { groupName: 'new-group', parent: 'default', chatColor: '3,4,5', prefix: '前', suffix: '后', commands: 'tshock.tp.home' });
  } finally { f.wrapper.unmount(); }
});

test('groups: quick permissions switch categories, exclude guest and retry only failed nodes', async () => {
  let failed = false;
  const f = fixture(views.Groups, (url, options) => {
    if (url.endsWith('/permission/add') && options.json.permission === 'tshock.tp.home' && !failed) { failed = true; throw new Error('权限写入失败'); }
    return { groups: [{ GroupName: 'guest' }, { GroupName: 'vip' }] };
  });
  const body = document.document;
  try {
    await flushPromises(); await f.wrapper.find('.header-actions .btn-quick').trigger('click');
    assert.equal(body.querySelectorAll('.permission-card input:checked').length, 15);
    const target = body.querySelector('[aria-label="选择目标组"]');
    assert.equal(target.textContent.trim(), '请选择组');
    body.querySelectorAll('[role="tab"]')[1].click(); await flushPromises();
    assert.equal(body.querySelectorAll('.permission-card input:checked').length, 4);
    target.click();
    await flushPromises();
    const options = body.getElementById(target.getAttribute('aria-controls')).querySelectorAll('[role="option"]');
    assert.deepEqual([...options].map(n => n.dataset.value), ['vip']);
    options[0].click();
    await flushPromises();
    body.querySelector('form').dispatchEvent(new document.Event('submit', { bubbles: true, cancelable: true }));
    await flushPromises();
    assert.match(body.body.textContent, /成功添加 3 个权限，失败 1 个/);
    assert.deepEqual([...body.querySelectorAll('.permission-card input:checked')].map(n => n.value), ['tshock.tp.home']);
    body.querySelector('form').dispatchEvent(new document.Event('submit', { bubbles: true, cancelable: true }));
    await flushPromises();
    assert.equal(f.calls.filter(([url]) => url.endsWith('/permission/add')).length, 5);
    assert.equal(body.querySelector('[role="dialog"]'), null);
  } finally { f.wrapper.unmount(); }
});

test('groups: switching servers cancels a pending bulk operation before the next permission', async () => {
  let resolve;
  const f = fixture(views.Groups, url => url.endsWith('/permission/add') ? new Promise(done => { resolve = done; }) : { groups: [{ GroupName: 'vip' }] });
  const body = document.document;
  try {
    await flushPromises(); await f.wrapper.find('.header-actions .btn-quick').trigger('click');
    await chooseAccountOption(body.querySelector('[aria-label="选择目标组"]'), 'vip');
    await flushPromises();
    body.querySelector('form').dispatchEvent(new document.Event('submit', { bubbles: true, cancelable: true }));
    await flushPromises();
    const request = f.calls.find(([url]) => url.endsWith('/permission/add'));
    f.host.state.serverId = 'beta'; await flushPromises();
    assert.equal(request[1].signal.aborted, true);
    resolve({}); await flushPromises();
    assert.equal(f.calls.filter(([url]) => url.endsWith('/permission/add')).length, 1);
    assert.equal(body.querySelector('[role="dialog"]'), null);
  } finally { f.wrapper.unmount(); }
});

test('groups: delete requires an inline confirmation and preserves errors for retry', async () => {
  let failed = false;
  const f = fixture(views.Groups, url => {
    if (url.endsWith('/delete') && !failed) { failed = true; return { error: '用户组仍被使用' }; }
    return { groups: [{ GroupName: 'vip' }] };
  });
  const body = document.document;
  try {
    await flushPromises(); await f.wrapper.find('.group-card').trigger('click'); await flushPromises(); body.querySelector('[title="删除"]').click(); await flushPromises();
    assert.equal(f.calls.some(([url]) => url.endsWith('/delete')), false);
    body.querySelector('.ui-modal .danger').click(); await flushPromises();
    assert.match(body.querySelector('[role="alert"]').textContent, /仍被使用/);
    body.querySelector('.ui-modal .danger').click(); await flushPromises();
    assert.equal(body.querySelector('[role="dialog"]'), null);
    assert.equal(f.calls.filter(([url]) => url.endsWith('/delete')).length, 2);
  } finally { f.wrapper.unmount(); }
});

test("tasks: editing and saving preserves the task body and command array", async () => {
  const task = {
    id: "one",
    name: "每日公告",
    enabled: true,
    triggerMode: "daily",
    dailyTime: "04:00",
    intervalSeconds: 600,
    condition: {
      type: "always",
      not: false,
      params: { min: 0, max: 9999, bossNames: [], playerNames: [] },
    },
    execMode: "sequential",
    commands: ["say hello"],
  };
  const f = fixture(views.Tasks, (url) =>
    url.includes("/list")
      ? { tasks: [task] }
      : url.includes("/get?")
        ? { task: structuredClone(task) }
        : { pushOk: true },
  );
  await flushPromises();
  await f.wrapper
    .findAll("button")
    .find((b) => b.text() === "编辑任务")
    .trigger("click");
  await flushPromises();
  f.wrapper.element
    .querySelector("form")
    .dispatchEvent(
      new document.Event("submit", { bubbles: true, cancelable: true }),
    );
  await flushPromises();
  const save = f.calls.find(([url]) => url.endsWith("/save"));
  assert.deepEqual(save[1].json.task.commands, ["say hello"]);
  assert.equal(save[1].json.task.dailyTime, "04:00");
  f.wrapper.unmount();
});
test("status panel: selected server config keeps unknown row metadata when saved", async () => {
  const config = {
    enabled: true,
    spacerWidth: 60,
    logLevel: "INFO",
    panels: {
      default: [
        {
          typeName: "DynamicText",
          text: "在线：{OnlinePlayersCount}",
          updateInterval: 60,
          custom: "keep",
        },
      ],
    },
    panelSpacers: {},
  };
  const f = fixture(views.StatusPanel, () => ({
    ok: true,
    config: structuredClone(config),
    defaults: { placeholders: ["{OnlinePlayersCount}"] },
  }));
  await flushPromises();
  await f.wrapper
    .findAll("button")
    .find((b) => b.text() === "保存")
    .trigger("click");
  await flushPromises();
  const save = f.calls.find(([, options]) => options.method === "POST");
  assert.equal(save[1].json.config.panels.default[0].custom, "keep");
  f.wrapper.unmount();
});
test("QQ binding: settings use updates contract instead of replacing masked config", async () => {
  const f = fixture(views.Bindings, (url) =>
    url.endsWith("/config")
      ? {
          config: {
            binding: {
              allowSelfRegister: true,
              requireOnlineForBind: false,
              defaultServerId: "",
            },
            servers: {},
          },
        }
      : { rows: [], total: 0 },
  );
  await flushPromises();
  await f.wrapper
    .findAll("button")
    .find((b) => b.text() === "绑定规则")
    .trigger("click");
  await flushPromises();
  const save = [...document.document.querySelectorAll("button")].find(
    (b) => b.textContent === "保存设置",
  );
  save.click();
  await flushPromises();
  const call = f.calls.find(([, options]) => options.method === "POST");
  assert.ok(call[1].json.updates);
  assert.equal(call[1].json.config, undefined);
  f.wrapper.unmount();
});
test("console: polls Base logs with a cursor, renders colors and stops on unmount", async () => {
  const f = fixture(views.Console, () => ({ epoch: "first", cursor: 42, logs: [
    { time: '2026-10-13T08:09:10Z', segments: [{ t: '彩色日志', c: 'Red' }] },
    { message: '历史日志' },
  ] }), { compact: true });
  try {
    await flushPromises();
    assert.match(f.wrapper.text(), /历史日志/);
    assert.equal(f.wrapper.findAll('.terminal-line').length, 2);
    assert.equal(f.wrapper.find('.line-text > span').element.style.color, 'var(--accent-error)');
    assert.equal(f.wrapper.find('.status-dot').classes().includes('connected'), true);
    await new Promise(resolve => setTimeout(resolve, 1050));
    await flushPromises();
    assert.match(f.calls.filter(([url]) => url.includes('/console/logs'))[1][0], /epoch=first&after=42/);
  } finally { f.wrapper.unmount(); }
  const count = f.calls.length;
  await new Promise(resolve => setTimeout(resolve, 1050));
  assert.equal(f.calls.length, count);
});

test("overview: chat works without a registered terminal page and does not load logs or world controls", async () => {
  const f = fixture(views.Overview, url => url.startsWith('/api/base/chat?')
    ? { epoch: 'chat', cursor: 1, messages: [{ text: '<A> 你好' }], logs: ['secret'] }
    : url.includes('/progress') ? { Bosses: [] } : { players: [], bans: [], users: [], total: 0 },
    {}, [], [], { canAction: () => false });
  try {
    f.host.canFeature = id => id === 'web:overview';
    f.host.registry.overviewPanels.push({ owner: 'base', id: 'terminal', component: views.Console });
    await flushPromises();
    const card = f.wrapper.get('.terminal-wrapper');
    assert.match(card.text(), /玩家聊天.*<A> 你好/s);
    assert.doesNotMatch(card.text(), /控制台|secret/);
    assert.equal(card.find('button, input, form').exists(), false);
    assert.equal(f.calls.some(([url]) => /console|worlds|command/.test(url)), false);
    assert.equal(f.calls.find(([url]) => url.includes('/base/chat'))[1].headers['x-server-id'], 'alpha');
  } finally { f.wrapper.unmount(); }
});

test("overview: switch feeds, discard stale logs and enforce a server permission change", async () => {
  let finish;
  const f = fixture(views.Console, url => url.includes('/console/logs')
    ? new Promise(resolve => { finish = resolve; })
    : url.includes('/base/chat') ? { epoch: 'chat', cursor: 1, messages: [{ text: '玩家消息' }] } : {}, { compact: true },
    [], [], { canFeature: (id, state) => id === 'base:terminal' && state.serverId === 'alpha', canAction: () => false });
  try {
    await flushPromises();
    assert.equal(f.calls.some(([url]) => url.includes('/worlds')), false);
    assert.ok(f.wrapper.find('form').exists());
    await f.wrapper.findAll('button')[1].trigger('click');
    finish({ epoch: 'logs', cursor: 2, logs: ['private'] });
    await flushPromises();
    assert.equal(f.wrapper.get('.line-text').text(), '玩家消息');
    assert.doesNotMatch(f.wrapper.text(), /private/);
    assert.equal(f.wrapper.find('form').exists(), false);
    await f.wrapper.get('button').trigger('click');
    await flushPromises();
    assert.ok(f.wrapper.find('form').exists());
    assert.doesNotMatch(f.wrapper.text(), /玩家消息/);
    const old = f.calls.length;
    f.host.state.serverId = 'beta';
    await flushPromises();
    finish({ epoch: 'logs', cursor: 3, logs: ['private'] });
    await flushPromises();
    assert.equal(f.calls.length, old + 1);
    assert.match(f.calls.at(-1)[0], /base\/chat\?epoch=&after=0/);
    assert.equal(f.calls.at(-1)[1].headers['x-server-id'], 'beta');
    assert.doesNotMatch(f.wrapper.text(), /控制台|private/);
    assert.equal(f.wrapper.find('button, input, form').exists(), false);
  } finally { f.wrapper.unmount(); }
});

test("console: player chat uses theme colors in overview and standalone logs", async () => {
  for (const compact of [true, false]) {
    const segments = [
      { t: "<玩家>", c: "Gray" },
      { t: " 白天也能看见", c: "White" },
      { t: " 提醒", c: "Yellow" },
      { t: " 无颜色", c: null },
    ];
    const f = fixture(views.Console, () => ({
      epoch: "chat", cursor: 1, logs: [{ segments }],
    }), { compact });
    try {
      await flushPromises();
      const spans = f.wrapper.findAll(".line-text > span");
      assert.deepEqual(spans.map(s => s.element.style.color), [
        "var(--text-primary)", "var(--text-primary)", "var(--accent-warning)", "",
      ]);
      assert.equal(f.wrapper.find(".line-text").text(), segments.map(s => s.t).join(""));
    } finally { f.wrapper.unmount(); }
  }
});

test("console: actual form displays command output and acknowledges empty responses", async () => {
  let response = ["在线玩家: alice", "完成"];
  const f = fixture(views.Console, (url) => url.includes('/console/logs')
    ? { epoch: 'a', cursor: 0, logs: [] } : { status: '200', response });
  try {
    await flushPromises();
    await f.wrapper.get('input').setValue('playing');
    await f.wrapper.get('form').trigger('submit');
    await flushPromises();
    assert.match(f.wrapper.text(), /❯ playing/);
    assert.match(f.wrapper.text(), /在线玩家: alice/);
    assert.match(f.wrapper.text(), /完成/);
    assert.equal(f.wrapper.get('input').element.value, '');
    assert.deepEqual(f.calls.find(([, o]) => o.method === 'POST')[1].json, { cmd: 'playing' });
    response = '';
    await f.wrapper.get('input').setValue('save');
    await f.wrapper.get('form').trigger('submit'); await flushPromises();
    assert.match(f.wrapper.text(), /服务器未返回输出/);
  } finally { f.wrapper.unmount(); }
});

test("console: command failures keep input and survive successful log polls", async () => {
  const f = fixture(views.Console, (url) => url.includes('/console/logs')
    ? { epoch: 'a', cursor: 0, logs: [] } : { status: '403', error: '没有命令权限' });
  try {
    await flushPromises(); await f.wrapper.get('input').setValue('save');
    await f.wrapper.get('form').trigger('submit'); await flushPromises();
    assert.equal(f.wrapper.get('input').element.value, 'save');
    assert.match(f.wrapper.get('[role=alert]').text(), /没有命令权限/);
    await new Promise(resolve => setTimeout(resolve, 1050)); await flushPromises();
    assert.match(f.wrapper.get('[role=alert]').text(), /没有命令权限/);
  } finally { f.wrapper.unmount(); }
});

test("console: duplicate submissions and late command output cannot cross servers", async () => {
  let resolveCommand;
  const f = fixture(views.Console, (url) => url.includes('/console/logs')
    ? { epoch: 'a', cursor: 0, logs: [] } : new Promise(resolve => { resolveCommand = resolve; }));
  try {
    await flushPromises(); await f.wrapper.get('input').setValue('playing');
    await f.wrapper.get('form').trigger('submit');
    await f.wrapper.get('form').trigger('submit');
    assert.equal(f.calls.filter(([, o]) => o.method === 'POST').length, 1);
    f.host.state.serverId = 'beta'; await flushPromises();
    resolveCommand({ response: 'alpha secret' }); await flushPromises();
    assert.doesNotMatch(f.wrapper.text(), /alpha secret/);
    assert.equal(f.wrapper.get('input').element.value, 'playing');
  } finally { f.wrapper.unmount(); }
});

test("console: missing game-side log service is visible while commands remain usable", async () => {
  const f = fixture(views.Console, (url) => {
    if (url.includes('/console/logs')) throw new Error('请更新 Base.dll');
    return { response: '成功' };
  });
  try {
    await flushPromises();
    assert.match(f.wrapper.text(), /请更新 Base.dll/);
    assert.equal(f.wrapper.find('.status-dot').classes().includes('connected'), false);
    await f.wrapper.get('input').setValue('playing');
    await f.wrapper.get('form').trigger('submit'); await flushPromises();
    assert.match(f.wrapper.text(), /成功/);
  } finally { f.wrapper.unmount(); }
});

test("import: preview is required again after input changes", async () => {
  const f = fixture(views.LegacyImport, (url) =>
    url.endsWith("/modules")
      ? { modules: [{ id: "qq-ledger", title: "QQ 台账", available: true }] }
      : { ok: true },
  );
  await flushPromises();
  await f.wrapper.find("select").setValue("qq-ledger");
  await f.wrapper.find("textarea").setValue("{}");
  await f.wrapper
    .findAll("button")
    .find((b) => b.text() === "预览导入结果")
    .trigger("click");
  await flushPromises();
  const confirm = f.wrapper
    .findAll("button")
    .find((b) => b.text() === "确认导入");
  assert.equal(confirm.element.disabled, false);
  await f.wrapper.find("textarea").setValue('{"changed":true}');
  assert.equal(confirm.element.disabled, true);
  f.wrapper.unmount();
});

test("players: editing Vue reactive character produces a valid patch and clears dirty state after saving", async () => {
  const record = {
    account: { username: "bob" },
    exists: true,
    stats: { health: 100 },
    inventory: [],
  };
  const f = fixture(views.Players, (url, options) => {
    if (url.includes("/list"))
      return { users: [{ Username: "bob" }], total: 1 };
    if (options.method === "PATCH") {
      record.stats.health = options.json.ops[0].value;
      return { success: true };
    }
    return { document: structuredClone(record) };
  });
  await flushPromises();
  await f.wrapper
    .findAll("button")
    .find((b) => b.text() === "查看详情")
    .trigger("click");
  await flushPromises();
  assert.equal(f.host.state.notice, "");
  [...document.document.querySelectorAll("button")]
    .find((b) => b.textContent === "角色属性")
    .click();
  await flushPromises();
  const field = document.document.querySelector("input[type=number]");
  field.value = "200";
  field.dispatchEvent(new document.Event("input", { bubbles: true }));
  await flushPromises();
  globalThis.confirm = () => false;
  assert.equal([...f.host.leaveGuards][0](), false);
  globalThis.confirm = () => true;
  [...document.document.querySelectorAll("button")]
    .find((b) => b.textContent.trim() === "保存修改")
    .click();
  await flushPromises();
  const patch = f.calls.find(([, o]) => o.method === "PATCH");
  assert.deepEqual(patch[1].json.ops, [
    { op: "replace", path: "/stats/health", value: 200 },
  ]);
  globalThis.confirm = () => false;
  assert.equal([...f.host.leaveGuards][0](), true);
  globalThis.confirm = () => true;
  f.wrapper.unmount();
  assert.equal(f.host.leaveGuards.size, 0);
});
test("player tools: PLR stored on host is imported using the real base64 field", async () => {
  const f = fixture(
    views.PlayerTools,
    (url) =>
      url.endsWith("/presets/list")
        ? { presets: [] }
        : url.endsWith("/plr/list")
          ? { files: [{ filename: "bob.plr" }] }
          : url.includes("/plr/file?")
            ? { base64: "dGVzdA==" }
            : { success: true },
    { document: { exists: true, stats: {}, inventory: [] }, username: "bob" },
  );
  await flushPromises();
  await f.wrapper
    .findAll("button")
    .find((b) => b.text() === "读取存档列表")
    .trigger("click");
  await flushPromises();
  await f.wrapper
    .findAll("button")
    .find((b) => b.text() === "导入到此玩家")
    .trigger("click");
  await flushPromises();
  const request = f.calls.find(([url]) => url.endsWith("/players/import"));
  assert.deepEqual(request[1].json, { player: "bob", plrBase64: "dGVzdA==" });
  f.wrapper.unmount();
});

test('item holders: online first, manual stored-player search, all results link to account detail', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ list: [{ id: 42, chinese: '测试物品' }], dict: {} }) });
  const { createRouter, createMemoryHistory } = await import('vue-router');
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/s/item-restrict', component: {} }, { path: '/s/players/:username', component: {} }] });
  await router.push('/s/item-restrict');
  const calls = [];
  views.configureAntiCheat(async (url, options) => {
    if (!url.includes('itemscan-by-id')) return { 启用: false, 限制列表: [] };
    calls.push(options.json);
    const players = options.json.scope === 'all'
      ? Array.from({ length: 12 }, (_, i) => ({ name: `角色${i}`, accountName: i === 0 ? 'A / B' : `Account${i}`, stack: 3 }))
      : [];
    return { scope: options.json.scope, players, scannedPlayers: 15, count: players.length, durationMs: 2 };
  });
  const f = fixture(views.ItemRestrict, () => ({}), {}, [router]);
  try {
    await flushPromises();
    await f.wrapper.find('.scan-search-btn').trigger('click');
    await flushPromises();
    document.document.querySelector('.item-card').click();
    await flushPromises();
    assert.deepEqual(calls, [{ itemId: 42, scope: 'online' }]);
    assert.match(document.document.querySelector('.scan-results-container').textContent, /没有玩家持有/);
    document.document.querySelector('.scan-all-players').click();
    await flushPromises();
    assert.deepEqual(calls[1], { itemId: 42, scope: 'all' });
    assert.equal(document.document.querySelectorAll('.scan-player-row').length, 12);
    assert.match(document.document.querySelector('.scan-result-meta').textContent, /有数据的玩家/);
    assert.equal(document.document.querySelector('.scan-player-more'), null);
    const link = document.document.querySelector('.scan-player-name');
    assert.equal(link.getAttribute('href'), '#/s/players/A%20%2F%20B');
    const modified = new window.MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
    link.dispatchEvent(modified);
    assert.equal(modified.defaultPrevented, false);
    assert.equal(router.currentRoute.value.path, '/s/item-restrict');
    link.click();
    await flushPromises();
    assert.equal(router.currentRoute.value.params.username, 'A / B');
  } finally { f.wrapper.unmount(); globalThis.fetch = originalFetch; views.configureAntiCheat(null); }
});

test('item holders: failed all-player search can retry and a server change ignores its response', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ list: [{ id: 42, chinese: '测试物品' }], dict: {} }) });
  let release, fail = true;
  views.configureAntiCheat(async (url, options) => {
    if (!url.includes('itemscan-by-id')) return { 启用: false, 限制列表: [] };
    if (options.json.scope === 'online') return { players: [], durationMs: 1, scannedPlayers: 0 };
    if (fail) { fail = false; throw new Error('搜索超时'); }
    return new Promise(resolve => { release = resolve; });
  });
  const f = fixture(views.ItemRestrict, () => ({}));
  try {
    await flushPromises();
    await f.wrapper.find('.scan-search-btn').trigger('click');
    await flushPromises();
    document.document.querySelector('.item-card').click();
    await flushPromises();
    document.document.querySelector('.scan-all-players').click();
    await flushPromises();
    const error = document.document.querySelector('.scan-error-result');
    assert.match(error.textContent, /搜索超时/);
    error.querySelector('button').click();
    await flushPromises();
    assert.ok(release);
    f.host.state.serverId = 'beta';
    await flushPromises();
    release({ scope: 'all', players: [{ name: 'OldServer', stack: 1 }], count: 1 });
    await flushPromises();
    assert.equal(document.document.querySelector('.search-dialog-overlay'), null);
    await f.wrapper.find('.scan-search-btn').trigger('click');
    await flushPromises();
    assert.ok(document.document.querySelector('.item-card'));
    assert.equal(document.document.querySelector('.scan-player-row'), null);
  } finally { f.wrapper.unmount(); globalThis.fetch = originalFetch; views.configureAntiCheat(null); }
});

// The preset library loads separately from the live game configuration.
// An empty library enables the direct save path exercised by these tests.
function emptyRuleLibrary(kind) {
  return (url, options) => {
    assert.equal(url, '/api/anticheat/presets?kind=' + kind);
    assert.equal(options.method, 'GET');
    return { library: { selectedId: '', presets: [] } };
  };
}

test("anti-cheat: held-item review saves independently and restores the saved switch", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ json: async () => ({ list: [], dict: {} }) });
  let config = { 启用: true, 自动扫描: false, 扫描间隔: 60, 没收违禁物品: false, 限制列表: [] };
  const writes = [];
  views.configureAntiCheat(async (_url, options = {}) => {
    if (options.method === 'POST') {
      writes.push(options.json);
      config = structuredClone(options.json);
      return { status: 200 };
    }
    return structuredClone(config);
  });
  let f = fixture(views.ItemRestrict, emptyRuleLibrary('item'));
  try {
    await flushPromises();
    assert.equal(f.wrapper.find('#review-held-items').element.checked, false);
    assert.equal(f.wrapper.get('label[for="review-held-items"]').text(), '检测手持');
    await f.wrapper.find('#review-held-items').setValue(true);
    assert.equal(f.wrapper.get('.save-btn').element.disabled, false);
    await f.wrapper.get('.save-btn').trigger('click');
    await flushPromises();
    assert.equal(writes[0]['实时审查手持物品'], true);
    assert.equal(writes[0]['自动扫描'], false);
    assert.equal(writes[0]['启用'], true);
    f.wrapper.unmount();
    f = fixture(views.ItemRestrict, emptyRuleLibrary('item'));
    await flushPromises();
    assert.equal(f.wrapper.find('#review-held-items').element.checked, true);
    await f.wrapper.find('#review-held-items').setValue(false);
    assert.equal(f.wrapper.get('.save-btn').element.disabled, false);
    await f.wrapper.get('.save-btn').trigger('click');
    await flushPromises();
    assert.equal(writes[1]['实时审查手持物品'], false);
    assert.equal(writes[1]['自动扫描'], false);
  } finally {
    f.wrapper.unmount();
    globalThis.fetch = originalFetch;
    views.configureAntiCheat(null);
  }
});

test("anti-cheat: a failed initial config load displays the real error and retry control", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    json: async () => ({ list: [], dict: {} }),
  });
  views.configureAntiCheat(async () => {
    throw new Error("未选择服务器");
  });
  const f = fixture(views.ItemRestrict, () => ({}));
  try {
    await flushPromises();
    assert.match(f.wrapper.find("[role=alert]").text(), /未选择服务器/);
    assert.ok(f.wrapper.findAll("button").some((b) => b.text() === "重试"));
  } finally {
    f.wrapper.unmount();
    globalThis.fetch = originalFetch;
    views.configureAntiCheat(null);
  }
});

function serverFixture(component, handler, props = {}, qq = false) {
  const calls = [], state = reactive({ serverId: 'alpha', servers: [], notice: '', qqAvailable: qq })
  const sync = createServerListSync(state)
  const host = {
    state, canFeature: id => id !== 'qq-bind:qq-bind' || state.qqAvailable, canAction: () => true, registry: shallowReactive({ pages: qq ? [{ owner: 'qq-serve' }] : [], initSteps: shallowReactive([]) }),
    api: async (url, options = {}) => {
      calls.push([url, options])
      const data = await handler(url, options)
      if (data.success === false) throw new Error(data.error)
      return data
    },
    refreshServers: async (options = {}) => {
      const request = sync.begin(); if (request === null) return false;
      const result = await host.api('/api/servers', options);
      if (!sync.current(request) || options.signal?.aborted) return false;
      sync.reconcile(result.servers || []); return true;
    },
    deferServerSync: sync.defer,
    upsertServer: sync.upsert,
    removeServer: sync.remove,
    selectServer: id => { state.serverId = id; return true },
  }
  const wrapper = mount(component, { props, global: { stubs: { teleport: true, transition: true }, provide: { [Symbol.for('tsweb.vue.host')]: host } } })
  return { host, wrapper, calls }
}
const buttonWith = (wrapper, text) => wrapper.findAll('button').find(button => button.text().trim() === text)
async function manualForm(wrapper) {
  await buttonWith(wrapper, '手动填写手动输入服务器地址、REST 端口和 API 密钥')?.trigger('click')
  if (!wrapper.find('.form-row').exists()) await wrapper.findAll('.mode-card')[0].trigger('click')
  const fields = wrapper.findAll('.form-row input')
  await fields[0].setValue('新服'); await fields[1].setValue('example.test'); await fields[3].setValue('test-only-token')
}
test('servers: hold and drop applies order once immediately, preserving current server; failure rolls back', async () => {
  for (const fail of [false, true]) {
    const list = ['alpha', 'beta', 'gamma'].map(id => ({ id, name: id, host: 'localhost', port: 7878 }));
    const f = serverFixture(views.Servers, (url) => url === '/api/servers/order'
      ? { success: !fail, error: 'disk unavailable' } : { servers: list, success: true });
    const oldElementFromPoint = document.document.elementFromPoint;
    try {
      await flushPromises();
      const cards = f.wrapper.findAll('[data-server-id]');
      document.document.elementFromPoint = () => cards[2].element;
      await cards[0].trigger('pointerdown', { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
      await new Promise(resolve => setTimeout(resolve, 450));
      await cards[0].trigger('pointermove', { pointerId: 1, clientX: 100, clientY: 100 });
      await cards[0].trigger('pointerup', { pointerId: 1, clientX: 100, clientY: 100 });
      await flushPromises();
      const writes = f.calls.filter(([url]) => url === '/api/servers/order');
      assert.equal(writes.length, 1);
      assert.deepEqual(writes[0][1].json.ids, ['beta', 'gamma', 'alpha']);
      assert.deepEqual(f.host.state.servers.map(s => s.id), fail ? ['alpha', 'beta', 'gamma'] : ['beta', 'gamma', 'alpha']);
      assert.equal(f.host.state.serverId, 'alpha');
      assert.equal(f.wrapper.find('.server-details-layer').exists(), false);
      assert.equal(globalThis.document.querySelector('.server-sort-ghost'), null);
    } finally {
      document.document.elementFromPoint = oldElementFromPoint;
      f.wrapper.unmount();
    }
  }
});

test('servers: short pointer movement and cancelled hold never save a new order', async () => {
  const list = ['alpha', 'beta'].map(id => ({ id, name: id }));
  const f = serverFixture(views.Servers, () => ({ servers: list, success: true }));
  try {
    await flushPromises();
    const card = f.wrapper.get('[data-server-id="alpha"]');
    await card.trigger('pointerdown', { button: 0, pointerId: 2, clientX: 0, clientY: 0 });
    await card.trigger('pointermove', { pointerId: 2, clientX: 0, clientY: 30 });
    await new Promise(resolve => setTimeout(resolve, 450));
    assert.equal(globalThis.document.querySelector('.server-sort-ghost'), null);
    await card.trigger('pointerup', { pointerId: 2 });
    await card.trigger('pointerdown', { button: 0, pointerId: 3, clientX: 0, clientY: 0 });
    await new Promise(resolve => setTimeout(resolve, 450));
    await card.trigger('pointercancel', { pointerId: 3 });
    assert.equal(f.calls.some(([url]) => url === '/api/servers/order'), false);
    assert.equal(globalThis.document.querySelector('.server-sort-ghost'), null);
  } finally { f.wrapper.unmount(); }
});

test('servers: cards open details, selection stays local, editing preserves token and deletion requires confirmation', async () => {
  const list = [{ id: 'alpha', name: '主服', host: 'localhost', port: 7878, hasToken: true, connected: true }, { id: 'beta', name: '二服', host: 'other', port: 7878, hasToken: false }]
  const f = serverFixture(views.Servers, () => ({ servers: list, success: true }))
  try {
    await flushPromises()
    assert.equal(f.wrapper.findAll('.server-card').length, 2)
    assert.equal(f.wrapper.find('.server-card.current .card-name').text(), '主服')
    await buttonWith(f.wrapper.findAll('.server-card')[1], '设为当前').trigger('click')
    assert.equal(f.host.state.serverId, 'beta')
    assert.equal(f.calls.length, 1, 'selection must not send server requests')
    await f.wrapper.findAll('.server-card')[0].trigger('click'); await flushPromises()
    await f.wrapper.get('button[aria-label="重命名服务器"]').trigger('click')
    await f.wrapper.find('.detail-editor input').setValue('改名')
    await f.wrapper.find('.detail-editor').trigger('submit')
    await flushPromises()
    const edit = f.calls.find(([, options]) => options.method === 'PUT')
    assert.equal(edit[1].json.name, '改名'); assert.equal('token' in edit[1].json, false)
    await f.wrapper.findAll('.server-card')[0].trigger('click'); await flushPromises()
    await buttonWith(f.wrapper, '删除服务器').trigger('click')
    assert.equal(f.calls.some(([, options]) => options.method === 'DELETE'), false)
    await buttonWith(f.wrapper, '确认删除').trigger('click'); await flushPromises()
    assert.equal(f.calls.some(([url, options]) => url === '/api/servers/alpha' && options.method === 'DELETE'), true)
  } finally { f.wrapper.unmount() }
})
test('servers: existing server initialization opens for the inspected server without switching the selection', async () => {
  const list = [{ id: 'alpha', name: '主服', host: 'localhost', port: 7878 }, { id: 'beta', name: '二服', host: 'other', port: 7878 }];
  const f = serverFixture(views.Servers, (url, options) => {
    if (url === '/api/ui/context') return { schema: 1, serverId: options.json.serverId, actions: {
      'base.ssc.read': true, 'base.ssc.save': true, 'base.get.base.groups.list': true, 'base.post.base.groups.permission.add': true } };
    if (url === '/api/base/ssc') return { enabled: true, runtimeEnabled: true, version: 'a'.repeat(64) };
    if (url.endsWith('/groups/list')) return { groups: [{ GroupName: 'default' }] };
    return { servers: list, success: true, plugins: [], Bosses: [] };
  });
  views.registerBase({ page() {}, overviewPanel() {}, initStep: step => f.host.registry.initSteps.push({ ...step, owner: 'base', key: 'base:' + step.id }) });
  try {
    await flushPromises();
    await f.wrapper.findAll('.server-card')[1].trigger('click'); await flushPromises();
    await buttonWith(f.wrapper, '初始化设置').trigger('click'); await flushPromises();
    assert.match(f.wrapper.get('.init-head').text(), /二服/);
    assert.match(f.wrapper.get('.init-body').text(), /服务器面向哪类玩家/);
    assert.equal(f.host.state.serverId, 'alpha');
    const reads = f.calls.filter(([url]) => url === '/api/base/ssc' || url === '/api/base/groups/list');
    assert.equal(reads.length, 2);
    assert.ok(reads.every(([, options]) => options.headers['x-server-id'] === 'beta' && !options.method));
    assert.equal(f.calls.some(([url]) => /\/api\/(registration|file-manager|anticheat)\//.test(url)), false);
    await f.wrapper.get('.init-head .icon-btn').trigger('click');
    assert.equal(f.wrapper.find('.init-mask').exists(), false);
  } finally { f.wrapper.unmount(); }
});

test('servers: deletion confirmation overlays details and cancelling or Escape preserves the same detail', async () => {
  const list = [{ id: 'alpha', name: '主服', host: 'localhost', port: 7878 }];
  const f = fixture(views.Servers, () => ({ servers: list, plugins: [], Bosses: [], status: null }));
  const query = selector => document.document.querySelector(selector);
  const click = (root, text) => [...root.querySelectorAll('button')].find(button => button.textContent.trim() === text).click();
  try {
    await flushPromises();
    await f.wrapper.find('.server-card').trigger('click'); await flushPromises();
    const detail = query('.server-layer');
    for (const cancel of ['button', 'escape']) {
      click(detail, '删除服务器'); await flushPromises();
      assert.equal(query('.server-layer'), detail);
      assert.equal(detail.hasAttribute('inert'), true);
      assert.ok(query('.ui-modal'));
      assert.equal(f.calls.some(([, options]) => options.method === 'DELETE'), false);
      if (cancel === 'button') click(query('.ui-modal'), '取消');
      else document.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await flushPromises();
      assert.equal(query('.ui-modal'), null);
      assert.equal(query('.server-layer'), detail);
      assert.equal(detail.hasAttribute('inert'), false);
      assert.equal(detail.getAttribute('aria-hidden'), null);
    }
  } finally { f.wrapper.unmount(); }
});

for (const action of ['edit', 'delete']) {
  test(`servers: ${action} refresh supersedes a pending pre-mutation list`, async () => {
    const previousFetch = globalThis.fetch;
    const pending = [];
    globalThis.fetch = async (_url, options) => {
      const response = data => ({ ok: true, status: 200, json: async () => data });
      if (_url.endsWith('/details')) return response({ status: null, registeredCount: null, errors: [] });
      if (_url.endsWith('/progress')) return response({ Bosses: [] });
      if (_url.startsWith('/api/plugins/servers/')) return response({ plugins: [] });
      if (options.method) return response({ success: true });
      return new Promise(resolve => pending.push(data => resolve(response(data))));
    };
    const { createHost } = await import('../host.js');
    const host = createHost({});
    const original = { id: 'alpha', name: '主服', host: 'localhost', port: 7878 };
    host.state.servers = [original];
    host.selectServer('alpha');
    const wrapper = mount(views.Servers, { global: { stubs: { teleport: true, transition: true }, provide: { [Symbol.for('tsweb.vue.host')]: host } } });
    try {
      await flushPromises();
      assert.equal(pending.length, 1);
      await wrapper.find('.server-card').trigger('click'); await flushPromises();
      if (action === 'edit') {
        await wrapper.get('button[aria-label="重命名服务器"]').trigger('click');
        await wrapper.find('.detail-editor input').setValue('改名');
        await wrapper.find('.detail-editor').trigger('submit');
      } else {
        await buttonWith(wrapper, '删除服务器').trigger('click');
        await buttonWith(wrapper, '确认删除').trigger('click');
      }
      await flushPromises();
      assert.equal(pending.length, 2, 'mutation must request a fresh list immediately');
      pending[1]({ servers: action === 'edit' ? [{ ...original, name: '改名' }] : [] });
      await flushPromises();
      pending[0]({ servers: [original] });
      await flushPromises();
      if (action === 'edit') assert.equal(wrapper.find('.card-name').text(), '改名');
      else {
        assert.equal(wrapper.findAll('.server-card').length, 0);
        assert.equal(host.state.serverId, '');
      }
    } finally {
      wrapper.unmount();
      pending.forEach(resolve => resolve({ servers: [] }));
      await flushPromises();
      globalThis.fetch = previousFetch;
    }
  });
}

test('servers: modal editors preserve the detail layer and token; failed saves retain input', async () => {
  const server = { id: 'alpha', name: '主服', host: 'localhost', port: 7878, hasToken: true };
  let fail = true;
  const f = serverFixture(views.Servers, (url, options) => {
    if (url === '/api/servers') return { servers: [server] };
    if (options.method === 'PUT') {
      if (fail) throw new Error('保存失败，请重试');
      Object.assign(server, options.json);
      return { success: true };
    }
    return { plugins: [], Bosses: [], status: null };
  });
  try {
    await flushPromises();
    await f.wrapper.find('.server-card').trigger('click'); await flushPromises();
    await f.wrapper.get('button[aria-label="重命名服务器"]').trigger('click');
    assert.equal(f.wrapper.findAll('.detail-editor input').length, 1);
    await f.wrapper.find('.detail-editor input').setValue('新名字');
    await f.wrapper.find('.detail-editor').trigger('submit'); await flushPromises();
    assert.match(f.wrapper.find('.detail-editor').text(), /保存失败，请重试/);
    assert.equal(f.wrapper.find('.detail-editor input').element.value, '新名字');
    fail = false;
    await f.wrapper.find('.detail-editor').trigger('submit'); await flushPromises();
    assert.equal(f.wrapper.find('.detail-editor').exists(), false);
    assert.equal(f.wrapper.find('.server-layer').exists(), true);
    assert.equal(f.host.state.serverId, 'alpha');
    assert.deepEqual(f.calls.find(([, options]) => options.method === 'PUT')[1].json, { name: '新名字' });
    await f.wrapper.get('button[aria-label="调整连接属性"]').trigger('click');
    await f.wrapper.find('.detail-editor').trigger('submit'); await flushPromises();
    const json = f.calls.filter(([, options]) => options.method === 'PUT').at(-1)[1].json;
    assert.equal('token' in json, false);
    assert.equal('hostPort' in json, false);
    assert.doesNotMatch(f.wrapper.text(), /TsWebHost 端口/);
    assert.equal(f.wrapper.find('.server-layer').exists(), true);
  } finally { f.wrapper.unmount(); }
});

test('servers: enabled switch preserves edits on failure and locks keyboard controls while saving', async () => {
  const server = { id: 'alpha', name: '主服', host: 'localhost', port: 7878, enabled: true, hasToken: true };
  let finish;
  const f = serverFixture(views.Servers, (url, options) => {
    if (url === '/api/servers') return { servers: [server] };
    if (options.method === 'PUT') return new Promise(resolve => { finish = resolve; });
    return { plugins: [], Bosses: [], status: null };
  });
  document.document.body.append(f.wrapper.element);
  try {
    await flushPromises();
    await f.wrapper.get('.server-card').trigger('click'); await flushPromises();
    await f.wrapper.get('button[aria-label="调整连接属性"]').trigger('click'); await flushPromises();
    const toggle = f.wrapper.get('input[role="switch"][aria-label="启用服务器"]');
    assert.equal(toggle.element.checked, true);
    await toggle.setValue(false);
    await f.wrapper.get('.detail-editor').trigger('submit'); await flushPromises();
    const payload = f.calls.find(([, options]) => options.method === 'PUT')[1].json;
    assert.equal(payload.enabled, false);
    assert.equal('token' in payload, false);
    assert.equal(f.wrapper.get('input[aria-label="启用服务器"]').element.matches(':disabled'), true);
    // fieldset disables descendants even though each input.disabled is false.
    const tab = new document.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    document.document.dispatchEvent(tab);
    assert.equal(tab.defaultPrevented, true);
    await f.wrapper.get('button[aria-label="关闭连接编辑"]').trigger('click');
    assert.equal(f.wrapper.find('.detail-editor').exists(), true);
    finish({ success: false, error: '保存失败，请重试' }); await flushPromises();
    assert.equal(f.wrapper.get('input[aria-label="启用服务器"]').element.checked, false);
    assert.equal(f.wrapper.get('input[aria-label="启用服务器"]').element.matches(':disabled'), false);
    assert.match(f.wrapper.get('.detail-editor').text(), /保存失败，请重试/);
    await f.wrapper.get('button[aria-label="取消编辑"]').trigger('click');
    await f.wrapper.get('button[aria-label="调整连接属性"]').trigger('click'); await flushPromises();
    assert.equal(f.wrapper.get('input[aria-label="启用服务器"]').element.checked, true);
  } finally { f.wrapper.unmount(); }
});

test('servers: header edit controls focus the visible editor after it mounts', async () => {
  const server = { id: 'alpha', name: '主服', host: 'localhost', port: 7878 };
  const f = serverFixture(views.Servers, url => url === '/api/servers' ? { servers: [server] } : { plugins: [], Bosses: [] });
  const element = f.wrapper.element;
  document.document.body.append(element);
  try {
    await flushPromises();
    await f.wrapper.find('.server-card').trigger('click'); await flushPromises();
    for (const label of ['重命名服务器', '调整连接属性']) {
      await f.wrapper.get(`button[aria-label="${label}"]`).trigger('click'); await flushPromises();
      assert.equal(document.document.activeElement, f.wrapper.get('.detail-editor input').element);
      await f.wrapper.get('button[aria-label="取消编辑"]').trigger('click');
    }
  } finally { f.wrapper.unmount(); element.remove(); }
});

for (const mode of ['rename', 'connection']) {
  test(`servers: ${mode} remains saved when list refresh fails and retries only the refresh`, async () => {
    const original = { id: 'alpha', name: '主服', host: 'localhost', port: 7878, hasToken: true };
    let persisted = { ...original };
    let refreshFails = false;
    const f = serverFixture(views.Servers, (url, options) => {
      if (url === '/api/servers') {
        if (refreshFails) throw new Error('列表暂不可用');
        return { servers: [{ ...persisted }] };
      }
      if (options.method === 'PUT') {
        persisted = { ...persisted, ...options.json };
        refreshFails = true;
        return { success: true, server: { ...persisted } };
      }
      return { plugins: [], Bosses: [] };
    });
    try {
      await flushPromises();
      await f.wrapper.find('.server-card').trigger('click'); await flushPromises();
      const label = mode === 'rename' ? '重命名服务器' : '调整连接属性';
      await f.wrapper.get(`button[aria-label="${label}"]`).trigger('click');
      const fields = f.wrapper.findAll('.detail-editor input');
      if (mode === 'rename') await fields[0].setValue('保存的新名字');
      else await fields[1].setValue('saved.example.test');
      await f.wrapper.find('.detail-editor').trigger('submit'); await flushPromises();
      assert.equal(f.wrapper.find('.detail-editor').exists(), false);
      assert.match(f.wrapper.get('.server-details > .detail-feedback').text(), /已保存/);
      assert.match(f.wrapper.get('.detail-refresh-warning').text(), /已保存.*列表刷新失败.*列表暂不可用/);
      if (mode === 'rename') assert.match(f.wrapper.get('.layer-title h2').text(), /保存的新名字/);
      else assert.match(f.wrapper.get('.server-endpoint').text(), /saved\.example\.test:7878/);
      assert.equal(f.calls.filter(([, options]) => options.method === 'PUT').length, 1);
      refreshFails = false;
      await buttonWith(f.wrapper, '重试刷新').trigger('click'); await flushPromises();
      assert.equal(f.wrapper.find('.detail-refresh-warning').exists(), false);
      assert.equal(f.wrapper.find('.server-layer').exists(), true);
      assert.equal(f.host.state.serverId, 'alpha');
      assert.equal(f.calls.filter(([, options]) => options.method === 'PUT').length, 1, 'refresh retry must not resubmit saved settings');
    } finally { f.wrapper.unmount(); }
  });
}

test('servers: connection badges distinguish REST failure, REST fallback and live SSE', async () => {
  const list = [
    { id: 'alpha', name: '实时服', host: 'a', port: 7878, status: 'connected', connected: true },
    { id: 'beta', name: '轮询服', host: 'b', port: 7878, status: 'degraded', connected: true },
    { id: 'gamma', name: '离线服', host: 'c', port: 7878, status: 'failed', connected: false },
  ]
  const f = serverFixture(views.Servers, () => ({ servers: list }))
  try {
    await flushPromises()
    assert.deepEqual(f.wrapper.findAll('.connection-badge').map(b => b.text()), ['SSE 已连接', 'SSE 重连中', 'REST API 未连接'])
    assert.match(f.wrapper.findAll('.connection-badge')[1].attributes('title'), /REST API 已连接/)
    f.host.state.servers[1] = { ...list[1], status: 'reconnecting', restConnected: true, hasSse: false }
    await flushPromises()
    assert.equal(f.wrapper.findAll('.connection-badge')[1].text(), 'SSE 重连中')
    f.host.state.servers[1] = { ...list[1], status: 'failed', restConnected: true, hasSse: false, deploymentError: 'REST token 需要 tshock.rest.manage 权限' }
    await flushPromises()
    assert.equal(f.wrapper.findAll('.connection-badge')[1].text(), 'SSE 连接错误')
    assert.match(f.wrapper.findAll('.connection-badge')[1].attributes('title'), /tshock.rest.manage/)
    const firstColour = f.wrapper.find('.server-card').attributes('style')
    f.host.state.servers = [...list].reverse(); await flushPromises()
    assert.equal(f.wrapper.findAll('.server-card')[2].attributes('style'), firstColour)
    await f.wrapper.find('.server-card').trigger('keydown', { key: 'Enter' }); await flushPromises()
    assert.equal(f.wrapper.find('[role=dialog]').attributes('aria-label'), '离线服')
  } finally { f.wrapper.unmount() }
})

test('servers: detail requests stay on the inspected server and ignore late results after switching', async () => {
  const pending = []
  const list = [{ id: 'alpha', name: '一服', host: 'a', port: 7878 }, { id: 'beta', name: '二服', host: 'b', port: 7878 }]
  const f = serverFixture(views.Servers, url => {
    if (url === '/api/servers') return { servers: list }
    if (url.endsWith('/details')) return new Promise(resolve => pending.push({ url, resolve }))
    return { plugins: [
      { name: 'base', version: '2.0.0', hasDll: true, state: 'loaded', sync: { state: 'synced', runningHash: 'hash' } },
      { name: 'not-installed', version: '1.0.0', hasDll: true, state: null },
      { name: 'web', hasDll: false, state: 'loaded' },
    ] }
  })
  try {
    await flushPromises()
    await f.wrapper.findAll('.server-card')[1].trigger('click'); await flushPromises()
    assert.equal(f.host.state.serverId, 'alpha', 'opening details must not switch the current server')
    assert.equal(pending[0].url, '/api/servers/beta/details')
    assert.equal(f.wrapper.findAll('.plugin-row').length, 1)
    assert.match(f.wrapper.find('.plugin-row').text(), /base/)
    await buttonWith(f.wrapper, '完成').trigger('click'); await flushPromises()
    await f.wrapper.findAll('.server-card')[0].trigger('click'); await flushPromises()
    pending[1].resolve({ status: { world: '一服世界', playercount: 4 }, registeredCount: 117, errors: [] }); await flushPromises()
    pending[0].resolve({ status: { world: '旧世界', playercount: 999 }, registeredCount: 999, errors: [] }); await flushPromises()
    assert.match(f.wrapper.find('[role=dialog]').text(), /一服世界/)
    assert.doesNotMatch(f.wrapper.find('[role=dialog]').text(), /旧世界|999|not-installed/)
    assert.match(f.wrapper.find('.detail-stats').text(), /117/)
  } finally { f.wrapper.unmount(); pending.forEach(item => item.resolve({})) }
})

test('servers: uptime ticks from the start timestamp without polling and progress uses the inspected world', async t => {
  const now = Date.UTC(2026, 9, 16, 12);
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now });
  const list = [{ id: 'alpha', name: '当前服', connected: true }, { id: 'beta', name: '查看服', connected: true }];
  const f = serverFixture(views.Servers, url => {
    if (url === '/api/servers') return { servers: list };
    if (url.endsWith('/details')) return { status: { playercount: 2, startedAt: now - 62000 }, registeredCount: 100, errors: [] };
    if (url.endsWith('/progress')) return { Bosses: [{ Name: '史莱姆王', Downed: true, IsKilled: false }, { Name: '蜂后', Downed: true }, { Name: '月亮领主', Downed: false }] };
    return { plugins: [] };
  });
  try {
    await flushPromises();
    await f.wrapper.findAll('.server-card')[1].trigger('click'); await flushPromises();
    const clock = () => f.wrapper.findAll('.runtime-number').map(unit => unit.text());
    assert.deepEqual(clock(), ['00', '00', '01', '02']);
    const before = f.calls.length;
    t.mock.timers.tick(3000); await flushPromises();
    assert.deepEqual(clock(), ['00', '00', '01', '05']);
    assert.equal(f.calls.length, before, 'the clock must advance without network requests');
    assert.ok(f.calls.some(([url]) => url === '/api/servers/beta/progress'));
    assert.equal(f.host.state.serverId, 'alpha');
    assert.equal(f.wrapper.findAll('.boss-milestone.downed').length, 2, 'use world Downed flags, not kill counters');
    assert.match(f.wrapper.find('.progress-current strong').text(), /蜂后/);
    assert.match(f.wrapper.find('.boss-milestone img').attributes('src'), /King_Slime\.png$/);
    assert.equal(f.wrapper.find('[role=progressbar]').attributes('aria-valuenow'), '67');
    assert.equal(f.wrapper.find('.detail-summary button').exists(), false);
    assert.equal(buttonWith(f.wrapper.find('.connection-section'), '测试连接').exists(), true);
    assert.equal(buttonWith(f.wrapper.find('.layer-header'), '设为当前').exists(), true);
  } finally { f.wrapper.unmount(); t.mock.timers.reset(); }
});

test('servers: selecting a current server respects a rejected leave guard', async () => {
  const list = [{ id: 'alpha', name: '当前服' }, { id: 'beta', name: '其他服' }];
  const f = serverFixture(views.Servers, url => url === '/api/servers' ? { servers: list } : { plugins: [], Bosses: [] });
  f.host.selectServer = () => false;
  try {
    await flushPromises();
    await buttonWith(f.wrapper.findAll('.server-card')[1], '设为当前').trigger('click'); await flushPromises();
    assert.equal(f.host.state.serverId, 'alpha');
    await f.wrapper.findAll('.server-card')[1].trigger('click'); await flushPromises();
    await buttonWith(f.wrapper.find('.layer-header'), '设为当前').trigger('click'); await flushPromises();
    assert.equal(f.host.state.serverId, 'alpha');
    assert.equal(document.document.querySelector('.server-selection-flight'), null);
  } finally { f.wrapper.unmount(); }
});

test('servers: merged qq-serve exposes QQ switches, uses plugin flag paths and rolls back on failure', async () => {
  let fail = false
  const f = serverFixture(views.Servers, (url, options) => {
    if (url === '/api/servers') return { servers: [{ id: 'alpha', name: '主服', host: 'localhost', port: 7878 }] }
    if (options.method === 'POST') { if (fail) throw new Error('保存失败'); return { success: true } }
    return { config: { servers: { alpha: { syncCredentials: false } } } }
  }, {}, true)
  try {
    await flushPromises()
    await f.wrapper.find('.server-card').trigger('click'); await flushPromises()
    assert.deepEqual(f.host.registry.pages.map(page => page.owner), ['qq-serve'])
    assert.doesNotMatch(f.wrapper.text(), /启用 QQ 绑定插件后/)
    assert.match(f.wrapper.text(), /同步 QQ 绑定角色的登录凭据/)
    assert.equal(f.wrapper.findAll('.sync-check').length, 2, 'credentials and duplicate-session settings are the only two switches')
    await f.wrapper.find('.sync-check').setValue(true); await flushPromises()
    assert.deepEqual(f.calls.find(([, o]) => o.method === 'POST')[1].json, { updates: { 'servers.alpha.syncCredentials': true } })
    fail = true
    await f.wrapper.find('.sync-check').setValue(false); await flushPromises()
    assert.equal(f.wrapper.find('.sync-check').element.checked, true)
    assert.ok(f.wrapper.findAll('.server-details [role=alert]').some(alert => /保存失败/.test(alert.text())))
    assert.match(f.wrapper.text(), /保存失败/)
    f.host.state.qqAvailable = false
    f.host.registry.pages = []; await flushPromises()
    assert.equal(f.wrapper.find('.card-sync').exists(), false)
  } finally { f.wrapper.unmount() }
})
test('servers: QQ settings require feature access even with qq-serve pages registered', async () => {
  const f = serverFixture(views.Servers, url => url === '/api/servers'
    ? { servers: [{ id: 'alpha', name: '主服', host: 'localhost', port: 7878 }] }
    : { plugins: [], Bosses: [] })
  f.host.registry.pages.push({ owner: 'qq-serve' })
  try {
    await flushPromises()
    await f.wrapper.find('.server-card').trigger('click'); await flushPromises()
    assert.equal(f.wrapper.find('.card-sync').exists(), false)
    assert.equal(f.calls.some(([url]) => url === '/api/qq-bind/config'), false)
  } finally { f.wrapper.unmount() }
})
test('servers: a deletion response from a previous login cannot mutate the new session', async () => {
  let release;
  const list = [{ id: 'alpha', name: '主服', host: 'localhost', port: 7878 }];
  const f = serverFixture(views.Servers, (url, options) => {
    if (options.method === 'DELETE') return new Promise(resolve => { release = resolve; });
    return { servers: list, plugins: [], Bosses: [] };
  });
  try {
    f.host.state.token = 'old-session';
    await flushPromises();
    await f.wrapper.find('.server-card').trigger('click'); await flushPromises();
    await buttonWith(f.wrapper, '删除服务器').trigger('click'); await flushPromises();
    await buttonWith(f.wrapper, '确认删除').trigger('click'); await flushPromises();
    f.host.state.token = 'new-session';
    release({ success: true }); await flushPromises();
    assert.equal(f.host.state.servers[0].id, 'alpha');
    assert.equal(f.wrapper.find('.server-card').exists(), true);
    assert.equal(await f.host.refreshServers(), true, 'the old operation releases its synchronization lock');
  } finally { f.wrapper.unmount(); }
});

test('servers: failed deletion preserves the card; a successful retry survives refresh failure', async () => {
  const list = [{ id: 'alpha', name: '主服', host: 'localhost', port: 7878 }, { id: 'beta', name: '二服', host: 'other', port: 7878 }];
  let failDelete = true, deleted = false;
  const f = serverFixture(views.Servers, (url, options) => {
    if (options.method === 'DELETE') {
      if (failDelete) throw new Error('删除失败，请重试');
      deleted = true; return { success: true };
    }
    if (url === '/api/servers' && deleted) throw new Error('刷新暂不可用');
    return { servers: list, plugins: [], Bosses: [], status: null };
  });
  try {
    await flushPromises();
    await f.wrapper.find('.server-card').trigger('click'); await flushPromises();
    await buttonWith(f.wrapper, '删除服务器').trigger('click'); await flushPromises();
    await buttonWith(f.wrapper, '确认删除').trigger('click'); await flushPromises();
    assert.equal(f.wrapper.findAll('.server-card').length, 2);
    assert.equal(f.wrapper.find('.server-dissolve-fragment').exists(), false);
    assert.match(f.wrapper.text(), /删除失败，请重试/);
    assert.equal(f.wrapper.find('.server-layer[inert]').exists(), true, 'failed deletion keeps details beneath the confirmation');
    failDelete = false;
    await buttonWith(f.wrapper, '确认删除').trigger('click'); await flushPromises();
    assert.equal(f.wrapper.findAll('.server-card').length, 1);
    assert.equal(f.wrapper.find('.server-card').attributes('data-server-id'), 'beta');
    assert.equal(f.host.state.serverId, 'beta');
    assert.match(f.host.state.notice, /服务器已删除，后台核对暂未完成/);
    assert.equal(f.calls.filter(([, options]) => options.method === 'DELETE').length, 2);
  } finally { f.wrapper.unmount(); }
});

for (const interrupt of [false, true]) {
  test(`servers: deletion delays host refresh until dissolution and ${interrupt ? 'cleans up on unmount' : 'switches current only after the animation'}`, async () => {
    const list = [{ id: 'alpha', name: '主服', host: 'localhost', port: 7878 }, { id: 'beta', name: '二服', host: 'other', port: 7878 }];
    let deleted = false;
    const f = serverFixture(views.Servers, (url, options) => {
      if (options.method === 'DELETE') { deleted = true; return { success: true }; }
      return { servers: deleted ? list.slice(1) : [...list], plugins: [], Bosses: [], status: null };
    });
    const originalAnimate = Element.prototype.animate, animations = [];
    const originalSelect = f.host.selectServer;
    let switches = 0;
    f.host.selectServer = id => {
      switches++;
      assert.equal(root.querySelectorAll('.server-dissolve-fragment').length, 0, 'permission refresh may unmount the page, so the animation must finish first');
      return originalSelect(id);
    };
    const root = f.wrapper.element;
    document.document.body.append(root);
    let unmounted = false;
    try {
      await flushPromises();
      await f.wrapper.find('.server-card').trigger('click'); await flushPromises();
      await buttonWith(f.wrapper, '删除服务器').trigger('click'); await flushPromises();
      const tile = f.wrapper.find('.server-card').element;
      tile.getBoundingClientRect = () => ({ left: 0, top: 0, right: 320, bottom: 280, width: 320, height: 280 });
      Element.prototype.animate = function() {
        let finish;
        const animation = { finished: new Promise(resolve => { finish = resolve; }), cancel() { finish(); }, finish() { finish(); } };
        animations.push(animation); return animation;
      };
      await buttonWith(f.wrapper, '确认删除').trigger('click'); await flushPromises();
      assert.equal(f.host.state.servers.some(server => server.id === 'alpha'), false, 'commit locally while the removed tile retains its visual slot');
      assert.equal(f.calls.filter(([url]) => url === '/api/servers').length, 1, 'do not refresh the list under the animation');
      assert.equal(switches, 0);
      assert.equal(f.wrapper.findAll('.server-card').length, 2, 'keep the visual slot until dissolution completes');
      assert.ok(tile.querySelectorAll('.server-dissolve-fragment').length > 0);
      if (interrupt) { f.wrapper.unmount(); unmounted = true; }
      else animations.forEach(animation => animation.finish());
      await flushPromises();
      assert.equal(tile.querySelectorAll('.server-dissolve-fragment').length, 0);
      if (!interrupt) {
        assert.equal(f.wrapper.findAll('.server-card').length, 1);
        assert.equal(f.wrapper.find('.removal-notice').text(), '服务器已删除');
        assert.equal(f.wrapper.find('.add-server-pack').element.disabled, false);
        assert.equal(switches, 1);
        assert.equal(f.host.state.serverId, 'beta');
      }
    } finally {
      if (!unmounted) f.wrapper.unmount();
      Element.prototype.animate = originalAnimate;
      root.remove();
    }
  });
}

test('servers: trailing pack supports an empty list, cancellation and a single manual creation', async () => {
  const list = [];
  const f = serverFixture(views.Servers, (url, options) => {
    if (url === '/api/setup/auto-verify' && options.method === 'POST') {
      const server = { id: 'new', ...options.json, hasToken: true };
      list.push(server);
      return { success: true, serverId: server.id, name: server.name, ready: true };
    }
    return { success: true, servers: [...list] };
  });
  try {
    await flushPromises();
    assert.equal(f.wrapper.find('.server-toolbar button').exists(), false);
    assert.equal(f.wrapper.findAll('.server-grid > .server-card, .server-grid > .add-server-pack').at(-1).classes().includes('add-server-pack'), true);
    await f.wrapper.find('.add-server-pack').trigger('click'); await flushPromises();
    assert.equal(f.wrapper.findAll('.mode-card').length, 3);
    await buttonWith(f.wrapper, '取消').trigger('click'); await flushPromises();
    assert.equal(f.wrapper.findAll('.mode-card').length, 0);
    assert.equal(f.wrapper.find('.add-server-pack').element.disabled, false);
    await f.wrapper.find('.add-server-pack').trigger('click'); await flushPromises();
    await manualForm(f.wrapper);
    await buttonWith(f.wrapper, '仅测试连接').trigger('click'); await flushPromises();
    await buttonWith(f.wrapper, '添加服务器').trigger('click'); await flushPromises();
    assert.equal(f.host.state.serverId, 'alpha', 'keep the current server until the return animation completes');
    assert.equal(f.wrapper.find('.add-server-pack').element.disabled, true);
    await buttonWith(f.wrapper, '完成').trigger('click'); await flushPromises();
    assert.equal(f.wrapper.findAll('.server-card').length, 1);
    assert.equal(f.wrapper.find('.server-card').attributes('data-server-id'), 'new');
    assert.equal(f.wrapper.findAll('.mode-card').length, 0);
    assert.equal(f.wrapper.find('.wizard-overlay').exists(), false);
    assert.equal(f.wrapper.find('.init-mask').exists(), true, 'open initialization after the new server arrives');
    assert.ok(f.calls.filter(([url]) => url.startsWith('/api/registration/')).every(([, options]) => options.headers['x-server-id'] === 'new'));
    await f.wrapper.get('.init-head .icon-btn').trigger('click');
    assert.equal(f.wrapper.find('.init-mask').exists(), false);
    assert.equal(f.wrapper.find('.server-arriving').exists(), false);
    assert.equal(f.wrapper.find('.add-server-pack').element.disabled, false);
    assert.equal(f.calls.filter(([url, o]) => url === '/api/setup/auto-verify' && o.method === 'POST').length, 1);
  } finally { f.wrapper.unmount(); }
});

test('servers: successful addition returns before background verification and survives its failure or unmount', async () => {
  for (const unmount of [false, true]) {
    let release, refreshes = 0;
    const f = serverFixture(views.Servers, (url, options) => {
      if (url === '/api/setup/auto-verify' && options.method === 'POST')
        return { success: true, serverId: 'new', name: '新服', ready: true };
      if (url === '/api/servers' && ++refreshes > 1)
        return new Promise((resolve, reject) => { release = () => unmount ? resolve({ servers: [{ id: 'new', name: '新服', host: 'example.test', port: 7878 }] }) : reject(new Error('核对失败')); });
      return { success: true, servers: [] };
    });
    try {
      await flushPromises();
      await f.wrapper.find('.add-server-pack').trigger('click'); await flushPromises();
      await manualForm(f.wrapper);
      await buttonWith(f.wrapper, '仅测试连接').trigger('click'); await flushPromises();
      await buttonWith(f.wrapper, '添加服务器').trigger('click'); await flushPromises();
      assert.equal(refreshes, 1, 'do not fetch the list during the wizard or return');
      assert.equal(f.host.state.servers[0].id, 'new', 'the successful write is already visible in local state');
      await buttonWith(f.wrapper, '完成').trigger('click'); await flushPromises();
      assert.equal(f.wrapper.find('.add-server-pack').element.disabled, false, 'background verification must not delay completion');
      if (unmount) f.wrapper.unmount();
      release(); await flushPromises();
      if (!unmount) {
        assert.equal(f.wrapper.findAll('.server-card').length, 1);
        assert.equal(f.wrapper.find('.add-server-pack').element.disabled, false);
        assert.match(f.host.state.notice, /服务器已添加，后台核对暂未完成/);
      }
      assert.equal(f.calls.filter(([url, o]) => url === '/api/setup/auto-verify' && o.method === 'POST').length, 1);
    } finally { if (!unmount) f.wrapper.unmount(); }
  }
});

test('servers: missing receiver blocks completion and initialization', async () => {
  let added = false;
  const f = serverFixture(views.Servers, url => {
    if (url.includes('/probe?')) return { found: true, mode: 'name', instances: [{ pid: 42, path: 'C:/test/TShock.Server.exe', ports: [7777] }] };
    if (url.endsWith('/auto-read')) return { success: true, restPort: 7878, tokenKey: 'test-only-token', warning: '请安装 TsWebHost.dll' };
    if (url.endsWith('/auto-verify')) { added = true; return { success: true, serverId: 'local' }; }
    return { success: true, servers: added ? [{ id: 'local', name: '本机服务器', host: '127.0.0.1', port: 7878, hasToken: true }] : [] };
  });
  try {
    await flushPromises();
    await f.wrapper.find('.add-server-pack').trigger('click'); await flushPromises();
    await f.wrapper.findAll('.mode-card')[1].trigger('click');
    await buttonWith(f.wrapper, '扫描').trigger('click'); await flushPromises();
    await f.wrapper.find('.inst-card').trigger('click');
    await buttonWith(f.wrapper, '热接入并添加').trigger('click'); await flushPromises();
    assert.match(f.wrapper.text(), /请安装 TsWebHost.dll/);
    assert.equal(f.wrapper.find('.init-mask').exists(), false, 'keep the DLL warning visible before opening initialization');
    assert.equal(f.wrapper.find('.add-server-pack').element.disabled, true);
    assert.equal(added, false, 'do not verify or register when receiver preparation failed');
    assert.equal(f.wrapper.findAll('button').some(button => button.text() === '完成'), false);
    assert.equal(f.wrapper.find('.server-card').exists(), false);
  } finally { f.wrapper.unmount(); }
});

test('wizard: manual REST test gates readiness verification, sends apiKey, selects new server and invalidates changed credentials', async () => {
  const f = serverFixture(views.AddServerWizard, (url) => url === '/api/setup/auto-verify' ? { success: true, serverId: 'new', name: '新服', ready: true } : { success: true, servers: [{ id: 'new' }] }, { show: true })
  try {
    await flushPromises(); await manualForm(f.wrapper)
    assert.equal(buttonWith(f.wrapper, '添加服务器').element.disabled, true)
    await buttonWith(f.wrapper, '仅测试连接').trigger('click'); await flushPromises()
    assert.deepEqual(f.calls.find(([url]) => url === '/api/servers/test')[1].json, { host: 'example.test', port: 7878, token: 'test-only-token' })
    await f.wrapper.findAll('.form-row input')[1].setValue('changed.test')
    assert.equal(buttonWith(f.wrapper, '添加服务器').element.disabled, true)
    await buttonWith(f.wrapper, '仅测试连接').trigger('click'); await flushPromises()
    await buttonWith(f.wrapper, '添加服务器').trigger('click'); await flushPromises()
    assert.equal(f.host.state.serverId, 'new'); assert.match(f.wrapper.text(), /已添加成功/)
    const add = f.calls.find(([url, o]) => url === '/api/setup/auto-verify' && o.method === 'POST')
    assert.equal(add[1].json.apiKey, 'test-only-token'); assert.equal('token' in add[1].json, false)
  } finally { f.wrapper.unmount() }
})
test('wizard: stale manual test cannot approve edited credentials or a reopened dialog', async () => {
  let release
  const f = serverFixture(views.AddServerWizard, url => url === '/api/servers/test' ? new Promise(resolve => { release = resolve }) : {}, { show: true })
  try {
    await flushPromises(); await manualForm(f.wrapper)
    await buttonWith(f.wrapper, '仅测试连接').trigger('click')
    await f.wrapper.findAll('.form-row input')[1].setValue('other.test')
    release({ success: true }); await flushPromises()
    assert.equal(buttonWith(f.wrapper, '添加服务器').element.disabled, true)
    await buttonWith(f.wrapper, '仅测试连接').trigger('click')
    const pending = f.calls.at(-1)[1].signal
    await f.wrapper.setProps({ show: false }); await f.wrapper.setProps({ show: true })
    release({ success: true }); await flushPromises()
    assert.equal(pending.aborted, true); assert.equal(f.wrapper.findAll('.mode-card').length, 3)
    assert.equal(f.wrapper.emitted('added'), undefined)
  } finally { f.wrapper.unmount() }
})

test('wizard: a verified pre-world deployment completes with an explicit pending activation message', async () => {
  const message = '基础插件已下发并校验，世界启动后自动启用，无需再次重启'
  const f = serverFixture(views.AddServerWizard, url => url === '/api/setup/auto-verify'
    ? { success: true, serverId: 'new', name: '新服', ready: false, deployed: true, activation: 'waiting-for-world', message }
    : { success: true, servers: [] }, { show: true })
  try {
    await flushPromises(); await manualForm(f.wrapper)
    await buttonWith(f.wrapper, '仅测试连接').trigger('click'); await flushPromises()
    await buttonWith(f.wrapper, '添加服务器').trigger('click'); await flushPromises()
    assert.match(f.wrapper.text(), /已添加成功/)
    assert.ok(f.wrapper.text().includes(message))
    assert.equal(f.wrapper.emitted('added')[0][0].baseReady, false)
    assert.equal(f.calls.filter(([url]) => url === '/api/setup/auto-verify').length, 1)
  } finally { f.wrapper.unmount() }
})
test('wizard: local process selection calls setup routes and exposes missing host DLL warning', async () => {
  const f = serverFixture(views.AddServerWizard, url => {
    if (url.includes('/probe')) return { found: true, mode: 'name', instances: [{ pid: 42, path: 'C:/test/TShock.Server.exe', ports: [7777] }] }
    if (url.endsWith('/auto-read')) return { success: true, restPort: 7878, tokenKey: 'local-token', warning: '请安装 TsWebHost.dll' }
    if (url.endsWith('/auto-verify')) return new Promise(() => {})
    return {}
  }, { show: true })
  try {
    await flushPromises(); await f.wrapper.findAll('.mode-card')[1].trigger('click')
    assert.equal(f.calls.some(([url]) => url.includes('/probe')), false)
    await buttonWith(f.wrapper, '扫描').trigger('click'); await flushPromises()
    assert.equal(buttonWith(f.wrapper, '热接入并添加').element.disabled, true)
    await f.wrapper.find('.inst-card').trigger('click')
    await buttonWith(f.wrapper, '热接入并添加').trigger('click'); await flushPromises()
    assert.match(f.wrapper.text(), /请安装 TsWebHost.dll/)
    assert.deepEqual(f.calls.find(([url]) => url.endsWith('/auto-read'))[1].json, { processPath: 'C:/test/TShock.Server.exe', pid: 42, restPort: 7878, restPortConfirmed: true });
    assert.equal(f.calls.some(([url]) => url.endsWith('/auto-verify')), false)
    assert.equal(f.wrapper.emitted('added'), undefined)
  } finally { f.wrapper.unmount() }
})
test('wizard: successful first hotload uses the actual REST address and never offers or calls restart', async () => {
  const f = serverFixture(views.AddServerWizard, url => {
    if (url.includes('/probe')) return { found: true, mode: 'name', instances: [{ pid: 42, path: 'C:/test/TShock.Server.exe', ports: [7777] }] };
    if (url.endsWith('/auto-read')) return { success: true, restPort: 28779, connectHost: '192.0.2.5', tokenKey: 'hotload-token', needsRestart: false, restart: { available: false }, hotload: { success: true, phase: 'host-ready', message: '已热接入，无需重启' } };
    if (url.endsWith('/auto-verify')) return { success: true, ready: true, serverId: 'local-hotload', name: '热接入测试' };
    return {};
  }, { show: true });
  try {
    await flushPromises(); await f.wrapper.findAll('.mode-card')[1].trigger('click');
    await buttonWith(f.wrapper, '扫描').trigger('click'); await flushPromises();
    await f.wrapper.find('.inst-card').trigger('click');
    await buttonWith(f.wrapper, '热接入并添加').trigger('click'); await flushPromises();
    const verification = f.calls.find(([url]) => url.endsWith('/auto-verify'))[1].json;
    assert.equal(verification.host, '192.0.2.5');
    assert.equal(verification.port, 28779);
    assert.equal(verification.apiKey, 'hotload-token');
    assert.equal(f.calls.some(([url]) => url.endsWith('/local-restart')), false);
    assert.equal(buttonWith(f.wrapper, '一键重启游戏服'), undefined);
    assert.equal(f.wrapper.emitted('added')[0][0].localRestartId, undefined);
    assert.match(f.wrapper.text(), /已添加成功/);
  } finally { f.wrapper.unmount(); }
});

test('wizard: 已监听 REST 的实例默认复用它自身的端口，不再降到最小空闲端口', async () => {
  const f = serverFixture(views.AddServerWizard, url => {
    if (url.includes('/probe')) return { found: true, mode: 'name', suggestedRestPort: 7879,
      bundledReceiver: { version: '2.3.1.0', moduleId: 'host-module' },
      instances: [{ pid: 42, path: 'C:/test/TShock.Server.exe', ports: [7777, 7878], restPort: 7878,
        restListening: true, restConflict: false, restSource: 'listening',
        receiver: { copies: 1, matches: true, version: '2.3.1.0' } }] };
    if (url.endsWith('/auto-read')) return { success: true, restPort: 7878, tokenKey: 'local-token',
      needsRestart: false, restart: { available: false }, hotload: { success: true, message: '已热接入，无需重启' } };
    if (url.endsWith('/auto-verify')) return { success: true, ready: true, serverId: 'local', name: '本机服' };
    return {};
  }, { show: true });
  try {
    await flushPromises(); await f.wrapper.findAll('.mode-card')[1].trigger('click');
    await buttonWith(f.wrapper, '扫描').trigger('click'); await flushPromises();
    await f.wrapper.find('.inst-card').trigger('click');
    assert.match(f.wrapper.text(), /直接复用/);
    await buttonWith(f.wrapper, '热接入并添加').trigger('click'); await flushPromises();
    assert.equal(f.calls.find(([url]) => url.endsWith('/auto-read'))[1].json.restPort, 7878);
    assert.equal(f.calls.find(([url]) => url.endsWith('/auto-read'))[1].json.restPortConfirmed, true);
    assert.match(f.wrapper.text(), /已添加成功/);
  } finally { f.wrapper.unmount(); }
});

test('wizard: 接收端版本不一致时给出重启入口，且不把它当成接入完成', async () => {
  const f = serverFixture(views.AddServerWizard, url => {
    if (url.includes('/probe')) return { found: true, mode: 'name', suggestedRestPort: 7879,
      bundledReceiver: { version: '2.3.1.0', moduleId: 'host-module' },
      instances: [{ pid: 42, path: 'C:/test/TShock.Server.exe', ports: [7777], restPort: 7878,
        restListening: false, restConflict: false,
        receiver: { copies: 1, matches: false, version: '2.0.0.0' } }] };
    if (url.endsWith('/auto-read')) return { success: true, ready: false, receiverMismatch: true,
      needsRestart: true, restPort: 7878, tokenKey: 'local-token',
      warning: '运行中的接收端与宿主配套版本不一致，已写入配套 DLL，请重启一次 TShock 后重新接入。',
      restart: { available: true, id: 'restart-ticket' }, hotload: { success: true, message: '已复用运行中的配套 Host' } };
    if (url.endsWith('/auto-verify')) return { success: true, ready: true, serverId: 'local', name: '本机服' };
    return {};
  }, { show: true });
  try {
    await flushPromises(); await f.wrapper.findAll('.mode-card')[1].trigger('click');
    await buttonWith(f.wrapper, '扫描').trigger('click'); await flushPromises();
    await f.wrapper.find('.inst-card').trigger('click');
    assert.match(f.wrapper.text(), /不一致/);
    await buttonWith(f.wrapper, '热接入并添加').trigger('click'); await flushPromises();
    assert.match(f.wrapper.text(), /重启一次 TShock/);
    assert.ok(buttonWith(f.wrapper, '一键重启游戏服'));
    assert.ok(buttonWith(f.wrapper, '重新扫描'), '版本不一致阶段要能重新扫描自救');
    assert.equal(f.calls.some(([url]) => url.endsWith('/auto-verify')), false);
    assert.equal(f.wrapper.emitted('added'), undefined);
  } finally { f.wrapper.unmount(); }
});

test('wizard: local restart cancels the old poll, prevents duplicate clicks and resumes readiness without rewriting config', async () => {
  let restart, restarted = false;
  const f = serverFixture(views.AddServerWizard, url => {
    if (url.includes('/probe')) return { found: true, mode: 'name', instances: [{ pid: 42, path: 'C:/test/TShock.Server.exe', ports: [7777] }] };
    if (url.endsWith('/auto-read')) return { success: true, restPort: 7878, tokenKey: 'local-token', needsRestart: true, restart: { available: true, id: 'selected-instance' } };
    if (url.endsWith('/local-restart')) return new Promise(resolve => { restart = () => { restarted = true; resolve({ success: true, restartId: 'new-instance', message: '游戏服已重新启动' }); }; });
    if (url.endsWith('/auto-verify')) return restarted ? { success: true, ready: true, serverId: 'local', name: '本机服' } : new Promise(() => {});
    return {};
  }, { show: true });
  try {
    await flushPromises(); await f.wrapper.findAll('.mode-card')[1].trigger('click');
    await buttonWith(f.wrapper, '扫描').trigger('click'); await flushPromises();
    await f.wrapper.find('.inst-card').trigger('click');
    await buttonWith(f.wrapper, '热接入并添加').trigger('click'); await flushPromises();
    assert.equal(f.calls.some(([url]) => url.endsWith('/local-restart')), false);
    const oldPoll = f.calls.find(([url]) => url.endsWith('/auto-verify'));
    await buttonWith(f.wrapper, '一键重启游戏服').trigger('click'); await flushPromises();
    assert.equal(oldPoll[1].signal.aborted, true);
    assert.equal(buttonWith(f.wrapper, '正在保存并重启…').element.disabled, true);
    assert.deepEqual(f.calls.find(([url]) => url.endsWith('/local-restart'))[1].json, { restartId: 'selected-instance' });
    restart(); await flushPromises();
    assert.equal(f.calls.filter(([url]) => url.endsWith('/auto-read')).length, 1);
    assert.equal(f.calls.filter(([url]) => url.endsWith('/local-restart')).length, 1);
    assert.equal(f.wrapper.emitted('added')[0][0].localRestartId, 'new-instance');
    assert.match(f.wrapper.text(), /已添加成功/);
  } finally { f.wrapper.unmount(); }
});

test('wizard: failed local restart stays on the selected instance and does not report an added server', async () => {
  const f = serverFixture(views.AddServerWizard, url => {
    if (url.includes('/probe')) return { found: true, mode: 'name', instances: [{ pid: 42, path: 'C:/test/TShock.Server.exe', ports: [7777] }] };
    if (url.endsWith('/auto-read')) return { success: true, restPort: 7878, tokenKey: 'local-token', needsRestart: true, restart: { available: true, id: 'selected-instance' } };
    if (url.endsWith('/local-restart')) throw new Error('保存退出超时，未强制结束进程');
    if (url.endsWith('/auto-verify')) return new Promise(() => {});
    return {};
  }, { show: true });
  try {
    await flushPromises(); await f.wrapper.findAll('.mode-card')[1].trigger('click');
    await buttonWith(f.wrapper, '扫描').trigger('click'); await flushPromises();
    await f.wrapper.find('.inst-card').trigger('click');
    await buttonWith(f.wrapper, '热接入并添加').trigger('click'); await flushPromises();
    await buttonWith(f.wrapper, '一键重启游戏服').trigger('click'); await flushPromises();
    assert.match(f.wrapper.text(), /保存退出超时/);
    assert.equal(f.wrapper.emitted('added'), undefined);
    assert.equal(f.calls.filter(([url]) => url.endsWith('/local-restart')).length, 1);
  } finally { f.wrapper.unmount(); }
});

test('wizard: unsupported local restart explains the manual path instead of offering a broken button', async () => {
  const f = serverFixture(views.AddServerWizard, url => {
    if (url.includes('/probe')) return { found: true, mode: 'name', instances: [{ pid: 42, path: '/game/TShock.Server', ports: [7777] }] };
    if (url.endsWith('/auto-read')) return { success: true, restPort: 7878, tokenKey: 'local-token', needsRestart: true, restart: { available: false, reason: '当前一键重启支持 Windows 本机控制台实例' } };
    if (url.endsWith('/auto-verify')) return new Promise(() => {});
    return {};
  }, { show: true });
  try {
    await flushPromises(); await f.wrapper.findAll('.mode-card')[1].trigger('click');
    await buttonWith(f.wrapper, '扫描').trigger('click'); await flushPromises();
    await f.wrapper.find('.inst-card').trigger('click');
    await buttonWith(f.wrapper, '热接入并添加').trigger('click'); await flushPromises();
    assert.match(f.wrapper.text(), /Windows 本机控制台/);
    assert.equal(buttonWith(f.wrapper, '一键重启游戏服'), undefined);
  } finally { f.wrapper.unmount(); }
});

test('wizard: remote parser uses configRaw, verifies generated key and rejects invalid ports', async () => {
  const f = serverFixture(views.AddServerWizard, url => {
    if (url.endsWith('/auto-remote')) return { success: true, restPort: 7878, tokenKey: 'remote-token', modifiedRaw: '{}' }
    if (url.endsWith('/auto-verify')) return { success: true, serverId: 'remote', name: '远程服' }
    return { servers: [] }
  }, { show: true })
  try {
    await flushPromises(); await f.wrapper.findAll('.mode-card')[2].trigger('click')
    await f.wrapper.find('textarea').setValue('{"Settings":{"RestApiPort":7878}}')
    await buttonWith(f.wrapper, '解析并修改').trigger('click'); await flushPromises()
    assert.equal(f.calls.find(([url]) => url.endsWith('/auto-remote'))[1].json.configRaw, '{"Settings":{"RestApiPort":7878}}')
    assert.equal(buttonWith(f.wrapper, '验证并添加').element.disabled, true)
    await f.wrapper.find('.remote-replaced input').setValue(true)
    const inputs = f.wrapper.findAll('.form-row input')
    await inputs[1].setValue('remote.test'); await inputs[2].setValue('7878oops')
    await buttonWith(f.wrapper, '验证并添加').trigger('click'); await flushPromises()
    assert.equal(f.calls.some(([url]) => url.endsWith('/auto-verify')), false)
    await inputs[2].setValue('7878'); await buttonWith(f.wrapper, '验证并添加').trigger('click'); await flushPromises()
    assert.deepEqual(f.calls.find(([url]) => url.endsWith('/auto-verify'))[1].json, { name: '', host: 'remote.test', port: 7878, apiKey: 'remote-token' })
    assert.equal(f.host.state.serverId, 'remote')
  } finally { f.wrapper.unmount() }
})
test('wizard: manual registration waits for receiver and Base readiness before completing', async () => {
  let complete;
  const f = serverFixture(views.AddServerWizard, url => {
    if (url === '/api/setup/auto-verify') return new Promise(resolve => { complete = resolve });
    return { success: true, servers: [] };
  }, { show: true });
  try {
    await flushPromises(); await manualForm(f.wrapper);
    await buttonWith(f.wrapper, '仅测试连接').trigger('click'); await flushPromises();
    await buttonWith(f.wrapper, '添加服务器').trigger('click'); await flushPromises();
    assert.equal(f.wrapper.emitted('added'), undefined);
    assert.equal(f.wrapper.text().includes('已添加成功'), false);
    assert.equal(f.calls.some(([url, o]) => url === '/api/servers' && o.method === 'POST'), false);
    complete({ success: true, ready: true, serverId: 'ready', name: '就绪服' });
    await flushPromises();
    assert.equal(f.wrapper.emitted('added')[0][0].id, 'ready');
    assert.match(f.wrapper.text(), /已添加成功/);
  } finally { f.wrapper.unmount(); }
});

test('wizard: pending manual setup displays the cause and cancellation stops polling', async () => {
  const f = serverFixture(views.AddServerWizard, url => {
    if (url === '/api/setup/auto-verify') return { success: false, pending: true, serverId: 'pending', error: '接收端已连接，正在热加载基础插件 base' };
    return { success: true, servers: [] };
  }, { show: true });
  try {
    await flushPromises(); await manualForm(f.wrapper);
    await buttonWith(f.wrapper, '仅测试连接').trigger('click'); await flushPromises();
    await buttonWith(f.wrapper, '添加服务器').trigger('click'); await flushPromises();
    assert.match(f.wrapper.text(), /正在热加载基础插件 base/);
    assert.equal(f.wrapper.emitted('added'), undefined);
    const verify = f.calls.find(([url]) => url === '/api/setup/auto-verify');
    await f.wrapper.setProps({ show: false }); await flushPromises();
    assert.equal(verify[1].signal.aborted, true);
    assert.equal(f.calls.filter(([url]) => url === '/api/setup/auto-verify').length, 1);
  } finally { f.wrapper.unmount(); }
});

test('wizard: failed refresh after successful add cannot trigger duplicate creation', async () => {
  const f = serverFixture(views.AddServerWizard, (url, options) => {
    if (url === '/api/setup/auto-verify' && options.method === 'POST') return { success: true, serverId: 'created', name: '新服', ready: true }
    if (url === '/api/servers') throw new Error('暂时无法刷新')
    return { success: true }
  }, { show: true })
  try {
    await flushPromises(); await manualForm(f.wrapper)
    await buttonWith(f.wrapper, '仅测试连接').trigger('click'); await flushPromises()
    await buttonWith(f.wrapper, '添加服务器').trigger('click'); await flushPromises()
    assert.match(f.wrapper.text(), /已添加成功/); assert.equal(f.wrapper.emitted('added').length, 1)
    assert.match(f.host.state.notice, /服务器已添加，后台核对暂未完成/)
  } finally { f.wrapper.unmount() }
})


test('switcher: desktop dropdown selects locally and only its footer opens management; mobile respects selection guard', async () => {
  const { createRouter, createMemoryHistory } = await import('vue-router')
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/s/overview', component: {} }, { path: '/b/servers', component: {} }] })
  await router.push('/s/overview')
  const desktop = fixture(views.ServerSwitcher, () => ({}), {}, [router])
  desktop.host.state.user = { usergroup: 'superadmin' }
  desktop.host.state.servers.push({ id: 'beta', name: '二服' })
  try {
    await flushPromises(); await desktop.wrapper.find('.sw-pill').trigger('click'); await flushPromises()
    assert.equal(router.currentRoute.value.path, '/s/overview')
    assert.equal(desktop.wrapper.find('.sw-pill').attributes('aria-expanded'), 'true')
    assert.equal(window.document.querySelectorAll('.sw-dropdown .sw-item').length, 2)
    window.document.querySelectorAll('.sw-dropdown .sw-item')[1].click()
    await flushPromises()
    assert.equal(desktop.host.state.serverId, 'beta')
    assert.equal(router.currentRoute.value.path, '/s/overview')
    assert.equal(window.document.querySelector('.sw-dropdown'), null)
    await desktop.wrapper.find('.sw-pill').trigger('click'); await flushPromises()
    assert.ok(window.document.querySelector('.sw-dropdown').style.top)
    window.document.querySelector('.sw-dropdown .sw-manage').click(); await flushPromises()
    assert.equal(router.currentRoute.value.path, '/b/servers')
  } finally { desktop.wrapper.unmount() }
  await router.push('/s/overview')
  const mobile = fixture(views.ServerSwitcher, () => ({}), { variant: 'mobile' }, [router])
  mobile.host.state.user = { usergroup: 'admin' }
  mobile.host.state.servers.push({ id: 'beta', name: '二服' })
  mobile.host.selectServer = () => false
  try {
    await flushPromises(); await mobile.wrapper.find('.sw-bar').trigger('click'); await flushPromises()
    const option = window.document.querySelectorAll('.sw-item')[1]
    option.click(); await flushPromises()
    assert.equal(mobile.host.state.serverId, 'alpha')
    await router.push('/b/servers'); await flushPromises()
    assert.equal(mobile.wrapper.find('.sw-bar').exists(), false)
  } finally { mobile.wrapper.unmount() }
})
test('switcher: resize preserves input focus when closed and restores trigger focus when open', async () => {
  const { createRouter, createMemoryHistory } = await import('vue-router');
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/s/overview', component: {} }] });
  await router.push('/s/overview');
  const host = { canFeature: () => false, state: reactive({ user: { usergroup: 'admin' }, servers: [], serverId: '' }) };
  const wrapper = mount(views.ServerSwitcher, { attachTo: window.document.body, props: { variant: 'mobile' }, global: { plugins: [router], provide: { [Symbol.for('tsweb.vue.host')]: host } } });
  const input = window.document.createElement('input');
  window.document.body.append(input);
  try {
    input.focus();
    window.dispatchEvent(new Event('resize'));
    assert.equal(window.document.activeElement, input);
    await wrapper.find('.sw-bar').trigger('click');
    await flushPromises();
    window.dispatchEvent(new Event('resize'));
    await flushPromises();
    assert.equal(window.document.querySelector('.sw-sheet'), null);
    assert.equal(window.document.activeElement, wrapper.find('.sw-bar').element);
  } finally { wrapper.unmount(); input.remove(); }
});

test('host: overlapping server refresh cannot replace newer list or reset selected server', async () => {
  const previousFetch = globalThis.fetch
  const pending = []
  globalThis.fetch = () => new Promise(resolve => pending.push(data => resolve({ ok: true, status: 200, json: async () => data })))
  const { createHost } = await import('../host.js')
  const host = createHost({})
  host.selectServer('beta')
  try {
    const older = host.refreshServers(), newer = host.refreshServers()
    pending[1]({ servers: [{ id: 'beta' }] }); await newer
    pending[0]({ servers: [{ id: 'alpha' }] }); await older
    assert.equal(host.state.servers[0].id, 'beta'); assert.equal(host.state.serverId, 'beta')
    assert.equal(localStorage.getItem('tsweb_server'), 'beta')
    host.leaveGuards.add(() => false)
    assert.equal(host.selectServer('alpha'), false); assert.equal(host.state.serverId, 'beta')
  } finally { globalThis.fetch = previousFetch }
})
test('host: stale sidebar reads cannot undo a save or restore configuration after logout', async () => {
  const { createHost } = await import('../host.js');
  const host = createHost({});
  const previousFetch = globalThis.fetch;
  let resolveRead, submitted;
  host.state.token = 'sidebar-test';
  host.state.sidebarConfig = emptyLayout(1);
  globalThis.fetch = async (_url, options = {}) => {
    if (options.method === 'PUT') {
      submitted = JSON.parse(options.body);
      return new Response(JSON.stringify({ ...submitted, revision: 2 }));
    }
    return new Promise(resolve => { resolveRead = config => resolve(new Response(JSON.stringify(config))); });
  };
  try {
    const pending = host.refreshSidebar();
    await host.saveSidebar({ ...emptyLayout(1), overrides: { 'test:logs': { visible: false } } }, 1);
    assert.equal(submitted.revision, 1);
    resolveRead({ revision: 1, items: {} }); await pending;
    assert.equal(host.state.sidebarConfig.revision, 2);
    assert.equal(host.state.sidebarConfig.overrides['test:logs'].visible, false);
    const afterLogout = host.refreshSidebar();
    await host.logout();
    resolveRead({ revision: 3, items: { 'test:logs': { visible: true } } }); await afterLogout;
    assert.deepEqual(JSON.parse(JSON.stringify(host.state.sidebarConfig)), emptyLayout());
  } finally { globalThis.fetch = previousFetch; }
});

test('host: logout prevents in-flight server list from repopulating cleared state', async () => {
  const previousFetch = globalThis.fetch
  let release
  globalThis.fetch = () => new Promise(resolve => { release = data => resolve({ ok: true, status: 200, json: async () => data }) })
  const { createHost } = await import('../host.js'), host = createHost({})
  try {
    const request = host.refreshServers()
    await host.logout(); release({ servers: [{ id: 'alpha' }] }); await request
    assert.deepEqual([...host.state.servers], [])
  } finally { globalThis.fetch = previousFetch }
})

test('installed plugins keep selected detail when moving between enabled groups and preserve state on failure', async () => {
  let enabled = true, finish, fail = false;
  const f = fixture(views.Plugins, (url, options) => {
    if (url === '/api/plugins') return { plugins: [{ name: 'anti-cheat', enabled, version: '1', dlls: [] }] };
    if (fail) throw new Error('启用失败');
    return new Promise(resolve => { finish = () => { enabled = url.endsWith('/enable'); resolve({ success: true }); }; });
  });
  try {
    await flushPromises();
    assert.match(f.wrapper.find('[data-group="enabled"]').text(), /反作弊/);
    assert.match(f.wrapper.find('[data-group="inactive"]').text(), /暂无插件/);
    await f.wrapper.find('[role="switch"]').setValue(false);
    assert.equal(f.wrapper.find('[role="switch"]').element.checked, true);
    assert.equal(f.wrapper.find('[role="switch"]').element.disabled, true);
    assert.equal(f.calls.filter(([url, opts]) => opts.method === 'POST').length, 1);
    finish(); await flushPromises();
    assert.equal(f.wrapper.find('[data-group="inactive"] [data-plugin="anti-cheat"]').exists(), true);
    assert.equal(f.wrapper.find('[data-detail="anti-cheat"]').exists(), true);
    assert.equal(f.wrapper.find('[role="switch"]').element.checked, false);
    fail = true; await f.wrapper.find('[role="switch"]').setValue(true); await flushPromises();
    assert.equal(f.wrapper.find('[role="switch"]').element.checked, false);
    assert.equal(f.wrapper.find('[data-group="inactive"] [data-plugin="anti-cheat"]').exists(), true);
    assert.match(f.wrapper.find('[role="alert"]').text(), /启用失败/);
  } finally { f.wrapper.unmount(); }
});

test('installed plugin uninstall requires confirmation and preserves errors for retry', async () => {
  let removed = false, attempts = 0, finish;
  const f = fixture(views.Plugins, (url, options) => {
    if (url === '/api/plugins') return { plugins: [{ name: 'base', source: 'builtin', enabled: true }, ...removed ? [] : [{ name: 'custom', enabled: false }]] };
    if (options.method === 'DELETE') {
      if (++attempts === 1) throw new Error('卸载失败');
      return new Promise(resolve => { finish = () => { removed = true; resolve({ success: true }); }; });
    }
    return {};
  });
  try {
    await flushPromises();
    assert.equal(f.wrapper.find('.installed-management button').exists(), false);
    await f.wrapper.find('[data-plugin="custom"]').trigger('click');
    await f.wrapper.find('.installed-management button').trigger('click');await flushPromises();
    assert.equal(attempts, 0);
    let modal = document.document.querySelector('.ui-modal');
    [...modal.querySelectorAll('button')].find(button => button.textContent === '取消').click(); await flushPromises();
    assert.equal(attempts, 0); assert.equal(document.document.querySelector('.ui-modal'), null);
    await f.wrapper.find('.installed-management button').trigger('click');await flushPromises();
    document.document.querySelector('.confirm-uninstall').click();await flushPromises();
    assert.match(document.document.querySelector('.ui-modal').textContent, /卸载失败/);
    assert.equal(f.wrapper.find('[data-plugin="custom"]').exists(), true);
    document.document.querySelector('.confirm-uninstall').click();await flushPromises();
    modal = document.document.querySelector('.ui-modal');assert.equal(modal.querySelector('.confirm-uninstall').disabled, true);
    modal.querySelector('button[aria-label="关闭"]').click();await flushPromises();assert.ok(document.document.querySelector('.ui-modal'));
    assert.equal(attempts, 2);finish();await flushPromises();
    assert.equal(document.document.querySelector('.ui-modal'), null);
    assert.equal(f.wrapper.find('[data-plugin="custom"]').exists(), false);
    assert.equal(f.wrapper.find('[data-detail="base"]').exists(), true);
  } finally { f.wrapper.unmount(); }
});

test('installed plugin search keeps both groups visible, handles empty results and unknown titles', async () => {
  const f = fixture(views.Plugins, () => ({ plugins: [
    { name: 'anti-cheat', enabled: true }, { name: 'qq-bind', enabled: false }, { name: 'my-long-local-tool', enabled: false },
  ] }));
  try {
    await flushPromises();
    await f.wrapper.find('[type="search"]').setValue('  QQ  ');
    assert.equal(f.wrapper.findAll('.installed-group').length, 2);
    assert.equal(f.wrapper.findAll('[data-plugin]').length, 1);
    assert.equal(f.wrapper.find('[data-detail="qq-bind"]').exists(), true);
    await f.wrapper.find('[type="search"]').setValue('no-match');
    assert.equal(f.wrapper.findAll('.installed-group').length, 2);
    assert.equal(f.wrapper.findAll('[data-plugin]').length, 0);
    assert.match(f.wrapper.text(), /没有匹配的插件/);
    await f.wrapper.find('[type="search"]').setValue('local');
    assert.match(f.wrapper.find('.installed-title').text(), /my-long-local-tool/);
    assert.match(f.wrapper.find('.installed-results').text(), /1 个插件/);
  } finally { f.wrapper.unmount(); }
});

test('installed plugin lists summarize deployment progress, failures and withdrawals without selecting details', async () => {
  let phase = 'applying';
  const f = fixture(views.Plugins, () => ({ plugins: [
    { name: 'host-only', enabled: true, dlls: [] },
    { name: 'progress', enabled: true, dlls: [{}], sync: { alpha: { phase: 'synced' }, beta: { phase } } },
    { name: 'excluded', enabled: true, dlls: [{}], sync: { alpha: { phase: 'synced' }, beta: { phase: 'unloaded', excluded: true } } },
    { name: 'retry', enabled: true, dlls: [{}], sync: { alpha: { phase: 'retry', error: '回执超时' } } },
    { name: 'blocked', enabled: true, dlls: [{}], sync: { alpha: { phase: 'blocked' }, beta: { phase: 'applying' } } },
    { name: 'failed', enabled: true, dlls: [{}], sync: { alpha: { phase: 'error' } } },
    { name: 'waiting', enabled: true, dlls: [{}], sync: { alpha: { phase: 'waiting' } } },
    { name: 'checking', enabled: true, dlls: [{}], sync: { alpha: { phase: 'checking' } } },
    { name: 'new', enabled: false, dlls: [{}] },
    { name: 'disabled', enabled: false, dlls: [{}], sync: { alpha: { phase: 'synced' } } },
    { name: 'disabled-done', enabled: false, requestedEnabled: false, dlls: [{}], sync: { alpha: { phase: 'unloaded', manual: true } } },
    { name: 'backend-waiting', enabled: false, requestedEnabled: true, backendState: 'waiting', dlls: [{}], sync: { alpha: { phase: 'queued' } } },
    { name: 'retired', enabled: false, removing: true, dlls: [], sync: { alpha: { phase } } },
  ] }));
  try {
    await flushPromises();
    const status = name => f.wrapper.find(`[data-plugin="${name}"] .installed-deployment`);
    assert.equal(status('host-only').exists(), false);
    assert.equal(status('progress').text(), '下发中 1/2');
    assert.equal(status('excluded').text(), '已同步 1/1');
    assert.equal(status('excluded').classes().includes('synced'), true);
    assert.equal(status('retry').text(), '失败重试 0/1');
    assert.match(status('retry').attributes('title'), /测试服：失败重试（回执超时）/);
    assert.equal(status('blocked').text(), '等待修复 0/2');
    assert.equal(status('blocked').classes().includes('failed'), true);
    assert.equal(status('failed').text(), '下发失败 0/1');
    assert.equal(status('waiting').text(), '等待连接 0/1');
    assert.equal(status('checking').text(), '核对哈希 0/1');
    assert.equal(status('new').text(), '全局停用');
    assert.equal(status('disabled').text(), '等待撤下 0/1');
    assert.equal(status('disabled-done').text(), '已撤下 1/1');
    assert.equal(status('backend-waiting').text(), '待后端就绪');
    assert.equal(status('retired').text(), '撤下中 0/1');
    phase = 'synced';
    await f.wrapper.findAll('button').find(button => button.text() === '刷新').trigger('click'); await flushPromises();
    assert.equal(status('progress').text(), '已同步 2/2');
    assert.equal(f.wrapper.find('[data-detail="host-only"]').exists(), true);
    phase = 'unloaded';
    await f.wrapper.findAll('button').find(button => button.text() === '刷新').trigger('click'); await flushPromises();
    assert.equal(status('retired').text(), '已撤下 1/1');
  } finally { f.wrapper.unmount(); }
});

test('installed deployment summaries agree across list and detail for mixed server operations', async () => {
  let sync = {};
  const f = fixture(views.Plugins, () => ({ plugins: [{ name: 'mixed', enabled: true, dlls: ['Example.dll'], sync }] }));
  try {
    await flushPromises();
    const scenarios = [
      [{ alpha: { phase: 'synced' }, beta: { phase: 'applying', excluded: true } }, '撤下中 1/2'],
      [{ alpha: { phase: 'synced' }, beta: { phase: 'error', excluded: true } }, '撤下失败 1/2'],
      [{ alpha: { phase: 'synced' }, beta: { phase: 'unloaded', excluded: true } }, '已同步 1/1'],
      [{ alpha: { phase: 'applying' }, beta: { phase: 'unloaded', excluded: true } }, '下发中 1/2'],
      [{ alpha: { phase: 'applying' }, beta: { phase: 'applying', excluded: true } }, '同步中 0/2'],
      [{ alpha: { phase: 'error' }, beta: { phase: 'applying', excluded: true } }, '同步失败 0/2'],
      [{ alpha: { phase: 'unloaded', excluded: true }, beta: { phase: 'unloaded', excluded: true } }, '已撤下 2/2'],
    ];
    for (const [states, expected] of scenarios) {
      sync = states;
      await f.wrapper.findAll('button').find(button => button.text() === '刷新').trigger('click');
      await flushPromises();
      assert.equal(f.wrapper.find('[data-plugin="mixed"] .installed-deployment').text(), expected);
      assert.equal(f.wrapper.find('.installed-sync-summary').text(), expected);
    }
  } finally { f.wrapper.unmount(); }
});

test('plugin sync shows pending and completed withdrawal after all DLL declarations are removed', async () => {
  let phase = 'applying';
  const f = fixture(views.Plugins, () => ({ plugins: [{ name: 'business', enabled: true, dlls: [],
    sync: { alpha: { phase, desiredHash: null, runningHash: phase === 'applying' ? 'a'.repeat(64) : null } } }] }));
  try {
    await flushPromises();
    assert.equal(f.wrapper.find('.installed-sync-summary').text(), '撤下中 0/1');
    assert.match(f.wrapper.find('.sync-status').text(), /应用中/);
    assert.match(f.wrapper.find('.sync-status').text(), /撤下游戏服插件/);
    assert.doesNotMatch(f.wrapper.find('.sync-status').text(), /无需游戏服插件/);
    phase = 'unloaded';
    await f.wrapper.findAll('button').find(button => button.text() === '刷新').trigger('click');
    await flushPromises();
    assert.equal(f.wrapper.find('.installed-sync-summary').text(), '已撤下 1/1');
  } finally { f.wrapper.unmount(); }
});

test('plugin file failures distinguish unavailable local hash from unknown remote state and show retirement', async () => {
  const f = fixture(views.Plugins, () => ({ plugins: [
    { name: 'missing', version: '1', enabled: true, missing: true, dlls: [{}],
      fileIssue: { code: 'missing-directory', message: '本地插件目录缺失，请重新安装插件' },
      sync: { alpha: { phase: 'blocked', desiredUnavailable: true, inventoryKnown: false } } },
    { name: 'patch', version: '1', enabled: true, dlls: [{}],
      fileIssue: { code: 'missing-dll', message: '本地插件缺少 DLL，请重新构建或安装插件' },
      sync: { alpha: { phase: 'blocked', desiredUnavailable: true, inventoryKnown: true } } },
    { name: 'players', version: '1', enabled: false, removing: true, retiredBy: 'base', dlls: [{}],
      sync: { alpha: { phase: 'waiting', excluded: true, inventoryKnown: false } } },
    { name: 'stale', enabled: true, dlls: [{}], sync: { alpha: {
      phase: 'blocked', desiredUnavailable: true, inventoryKnown: false, runningHash: 'a'.repeat(64) } } },
    { name: 'unloaded-backend', enabled: true, backendLoaded: false, dlls: [] },
  ] }));
  try {
    await flushPromises();
    const detail = () => f.wrapper.find('.installed-detail').text();
    assert.match(detail(), /文件缺失/);
    assert.match(detail(), /等待修复本地文件/);
    assert.match(detail(), /目标哈希：无法计算/);
    assert.match(detail(), /运行哈希：未核对/);
    assert.doesNotMatch(detail(), /运行哈希：未加载/);
    await f.wrapper.find('[data-plugin="patch"]').trigger('click');
    assert.match(detail(), /DLL 缺失/);
    assert.match(detail(), /运行哈希：未加载/);
    await f.wrapper.find('[data-plugin="players"]').trigger('click');
    assert.match(detail(), /旧版插件退役中/);
    assert.match(detail(), /等待连接 0\/1/);
    assert.match(detail(), /目标哈希：撤下游戏服插件/);
    await f.wrapper.find('[data-plugin="stale"]').trigger('click');
    assert.match(detail(), /上次运行哈希：aaaaaaaaaaaa/);
    await f.wrapper.find('[data-plugin="unloaded-backend"]').trigger('click');
    assert.match(detail(), /后端未加载/);
    await f.wrapper.find('.plugin-state button').trigger('click');
    await flushPromises();
    assert.ok(f.calls.some(([url]) => url === '/api/plugins/unloaded-backend/enable'));
  } finally { f.wrapper.unmount(); }
});

test('plugin scope: re-enabling an excluded server sends only that server', async () => {
  const f = fixture(views.Plugins, url => url === '/api/plugins'
    ? { plugins: [{ name: 'anti-cheat', version: '2.0.3', enabled: true, dlls: ['AntiCheat.dll'], sync: { alpha: { excluded: true, phase: 'unloaded' } } }] }
    : { success: true });
  try {
    await flushPromises();
    await f.wrapper.find('.installed-text-button').trigger('click');
    const modal = document.document.querySelector('.ui-modal');
    assert.equal(modal.querySelector('input[value="alpha"]').checked, false);
    modal.querySelector('input[value="alpha"]').click();
    assert.equal(modal.querySelector('.confirm-deployment').disabled, false);
    modal.querySelector('.confirm-deployment').click(); await flushPromises();
    const writes = f.calls.filter(([url]) => url.endsWith('/deploy'));
    assert.equal(writes.length, 1);
    assert.equal(writes[0][0], '/api/plugins/anti-cheat/deploy');
    assert.equal(writes[0][1].method, 'POST');
    assert.deepEqual(writes[0][1].json, { serverId: 'alpha' });
    assert.equal(document.document.querySelector('.ui-modal'), null);
    assert.match(f.host.state.notice, /已更新 1 台/);
  } finally { f.wrapper.unmount(); }
});

test('plugin scope: partial failures retain only failed changes for retry', async () => {
  let betaAttempts = 0;
  const f = fixture(views.Plugins, (url, options) => {
    if (url === '/api/plugins') return { plugins: [{ name: 'anti-cheat', enabled: true, dlls: ['AntiCheat.dll'], sync: { alpha: { excluded: true, phase: 'unloaded' }, beta: { phase: 'synced' } } }] };
    if (options.json.serverId === 'beta' && ++betaAttempts === 1) throw new Error('下行通道未连接');
    return { success: true };
  });
  f.host.state.servers = [{ id: 'alpha', name: '当前服' }, { id: 'beta', name: '第二服' }, { id: 'disabled', enabled: false }];
  try {
    await flushPromises();
    await f.wrapper.find('.installed-text-button').trigger('click');
    let modal = document.document.querySelector('.ui-modal');
    assert.equal(modal.querySelectorAll('input[type="checkbox"]').length, 2);
    modal.querySelector('input[value="alpha"]').click();
    modal.querySelector('input[value="beta"]').click(); await flushPromises();
    modal.querySelector('.confirm-deployment').click(); await flushPromises();
    modal = document.document.querySelector('.ui-modal');
    assert.match(modal.textContent, /第二服：下行通道未连接/);
    assert.match(f.host.state.notice, /1 台失败/);
    modal.querySelector('.confirm-deployment').click(); await flushPromises();
    assert.deepEqual(f.calls.filter(([url]) => url.endsWith('/deploy') || url.endsWith('/undeploy')).map(([url, options]) => [url.split('/').pop(), options.json]),
      [['undeploy', { serverId: 'beta' }], ['undeploy', { serverId: 'beta' }]]);
    assert.equal(document.document.querySelector('.ui-modal'), null);
  } finally { f.wrapper.unmount(); }
});

test('plugin scope: loading missing server list restores excluded state and blocks duplicate submissions', async () => {
  let finishServers, finishDeploy;
  const f = fixture(views.Plugins, url => {
    if (url === '/api/plugins') return { plugins: [{ name: 'anti-cheat', enabled: true, dlls: ['AntiCheat.dll'], sync: { alpha: { excluded: true, phase: 'unloaded' } } }] };
    if (url === '/api/servers') return new Promise(resolve => { finishServers = resolve; });
    return new Promise(resolve => { finishDeploy = resolve; });
  });
  f.host.state.servers = [];
  try {
    await flushPromises();
    await f.wrapper.find('.installed-text-button').trigger('click');
    let modal = document.document.querySelector('.ui-modal');
    assert.equal(modal.querySelector('.confirm-deployment').disabled, true);
    finishServers({ servers: [{ id: 'alpha', name: '当前服' }] }); await flushPromises();
    assert.equal(modal.querySelector('input[value="alpha"]').checked, false);
    modal.querySelector('input[value="alpha"]').click();
    assert.equal(modal.querySelector('.confirm-deployment').disabled, false);
    modal.querySelector('.confirm-deployment').click(); await flushPromises();
    assert.equal(modal.querySelector('.confirm-deployment').disabled, true);
    assert.equal(modal.querySelector('input[value="alpha"]').disabled, true);
    modal.querySelector('button[aria-label="关闭"]').click(); await flushPromises();
    assert.ok(document.document.querySelector('.ui-modal'));
    assert.equal(f.calls.filter(([url]) => url.endsWith('/deploy')).length, 1);
    finishDeploy({ success: true }); await flushPromises();
    assert.equal(document.document.querySelector('.ui-modal'), null);
  } finally { f.wrapper.unmount(); }
});

test('plugin scope: multiple servers default to enabled unless explicitly excluded', async () => {
  const f = fixture(views.Plugins, () => ({ plugins: [{ name: 'anti-cheat', enabled: true, dlls: ['AntiCheat.dll'] }] }));
  f.host.state.serverId = 'removed';
  f.host.state.servers = [{ id: 'alpha' }, { id: 'beta' }];
  try {
    await flushPromises();
    await f.wrapper.find('.installed-text-button').trigger('click');
    const modal = document.document.querySelector('.ui-modal');
    assert.equal(modal.querySelector('.confirm-deployment').disabled, false);
    assert.equal(modal.querySelector('input[value="alpha"]').checked, true);
    assert.equal(modal.querySelector('input[value="beta"]').checked, true);
  } finally { f.wrapper.unmount(); }
});

test('item abuse settings: defaults, strict numeric validation and independent server-scoped saving', async () => {
  const config = { multiChest: true, itemFlood: true, rangeViolationThreshold: 9, rangeDistanceTiles: 3, dropRateLimit: true, dropsPerSecond: 10, luckyCoinDropsPerSecond: 60, fishingReelLimit: true, fishingReelIntervalMs: 500 };
  const f = fixture(views.ItemAbuseSettings, (url, options) => ({ status: '200', config: options.json || config }));
  try {
    await flushPromises();
    assert.equal(f.wrapper.findAll('input[type="checkbox"]').length, 4);
    assert.equal(f.wrapper.find('input[aria-label="最短渔获间隔"]').element.value, '500');
    assert.equal(f.wrapper.find('input[aria-label="5 秒内违规阈值"]').element.value, '9');
    assert.equal(f.wrapper.find('input[aria-label="每秒丢出上限"]').element.value, '10');
    assert.equal(f.wrapper.find('input[aria-label="幸运币钱币每秒上限"]').element.value, '60');
    assert.match(f.wrapper.text(), /超频静默丢弃/);
    assert.equal(f.wrapper.find('button.primary').attributes('disabled'), '');
    for (const value of ['', '0', '1.5', '10001']) {
      await f.wrapper.find('input[aria-label="5 秒内违规阈值"]').setValue(value);
      assert.equal(f.wrapper.find('button.primary').attributes('disabled'), '');
    }
    await f.wrapper.find('input[aria-label="5 秒内违规阈值"]').setValue('12');
    await f.wrapper.find('input[aria-label="每秒丢出上限"]').setValue('20');
    for (const value of ['', '0', '1.5', '60001']) {
      await f.wrapper.find('input[aria-label="最短渔获间隔"]').setValue(value);
      assert.equal(f.wrapper.find('button.primary').attributes('disabled'), '');
    }
    await f.wrapper.find('input[aria-label="最短渔获间隔"]').setValue('750');
    for (const value of ['', '0', '1.5', '10001']) {
      await f.wrapper.find('input[aria-label="幸运币钱币每秒上限"]').setValue(value);
      assert.equal(f.wrapper.find('button.primary').attributes('disabled'), '');
    }
    await f.wrapper.find('input[aria-label="幸运币钱币每秒上限"]').setValue('80');
    await f.wrapper.find('input[aria-label="多箱保护（防双箱）"]').setValue(false);
    await f.wrapper.find('button.primary').trigger('click');
    await flushPromises();
    const write = f.calls.find(([, options]) => options.method === 'POST');
    assert.equal(write[0], '/api/anticheat/item-abuse/set');
    assert.equal(write[1].headers['x-server-id'], 'alpha');
    assert.deepEqual(write[1].json, { ...config, rangeViolationThreshold: 12, dropsPerSecond: 20, luckyCoinDropsPerSecond: 80, multiChest: false, fishingReelIntervalMs: 750 });
    assert.match(f.wrapper.text(), /已保存/);
    assert.equal(f.wrapper.find('button.primary').attributes('disabled'), '');
    assert.equal([...f.host.leaveGuards][0](), true);
    await f.wrapper.find('input[aria-label="防物品洪水"]').setValue(false);
    assert.equal(f.wrapper.find('input[aria-label="5 秒内违规阈值"]').attributes('disabled'), '');
    assert.equal(f.wrapper.find('input[aria-label="幸运币钱币每秒上限"]').attributes('disabled'), undefined);
    await f.wrapper.find('input[aria-label="物品丢出限流"]').setValue(false);
    assert.equal(f.wrapper.find('input[aria-label="幸运币钱币每秒上限"]').attributes('disabled'), '');
    await f.wrapper.find('input[aria-label="抛竿与渔获限制"]').setValue(false);
    assert.equal(f.wrapper.find('input[aria-label="最短渔获间隔"]').attributes('disabled'), '');
  } finally { f.wrapper.unmount(); }
});

test('item abuse settings: failed read offers retry and failed write keeps changes dirty', async () => {
  const config = { multiChest: true, itemFlood: true, rangeViolationThreshold: 9, rangeDistanceTiles: 3, dropRateLimit: true, dropsPerSecond: 10, luckyCoinDropsPerSecond: 60, fishingReelLimit: true, fishingReelIntervalMs: 500 };
  let failRead = true;
  const f = fixture(views.ItemAbuseSettings, (url, options) => options.method === 'POST' ? { status: '502', error: '游戏服拒绝配置' }
    : failRead ? { error: '连接失败' } : { config });
  try {
    await flushPromises();
    assert.match(f.wrapper.text(), /连接失败/);
    assert.equal(f.wrapper.find('button.primary').exists(), false);
    failRead = false;
    await f.wrapper.find('button').trigger('click'); await flushPromises();
    await f.wrapper.find('input[aria-label="每秒丢出上限"]').setValue('15');
    await f.wrapper.find('button.primary').trigger('click'); await flushPromises();
    assert.match(f.wrapper.text(), /游戏服拒绝配置/);
    assert.equal(f.wrapper.find('input[aria-label="每秒丢出上限"]').element.value, '15');
    assert.equal([...f.host.leaveGuards][0](), true);
    assert.equal(f.wrapper.find('button.primary').attributes('disabled'), undefined);
  } finally { f.wrapper.unmount(); }
});

test('item abuse settings: switching servers ignores a late save response', async () => {
  const config = { multiChest: true, itemFlood: true, rangeViolationThreshold: 9, rangeDistanceTiles: 3, dropRateLimit: true, dropsPerSecond: 10, luckyCoinDropsPerSecond: 60, fishingReelLimit: true, fishingReelIntervalMs: 500 };
  let finish, reads = 0;
  const f = fixture(views.ItemAbuseSettings, (url, options) => options.method === 'POST' ? new Promise(resolve => { finish = resolve; })
    : { config: { ...config, dropsPerSecond: ++reads > 1 ? 30 : 10 } });
  try {
    await flushPromises();
    await f.wrapper.find('input[aria-label="每秒丢出上限"]').setValue('15');
    await f.wrapper.find('button.primary').trigger('click'); await flushPromises();
    f.host.state.serverId = 'beta'; await flushPromises();
    finish({ config: { ...config, dropsPerSecond: 15 } }); await flushPromises();
    assert.equal(f.wrapper.find('input[aria-label="每秒丢出上限"]').element.value, '30');
    assert.doesNotMatch(f.wrapper.text(), /已保存/);
    assert.equal([...f.host.leaveGuards][0](), true);
  } finally { f.wrapper.unmount(); }
});

test('item abuse settings: old DLL without coin cap requires an update', async () => {
  const f = fixture(views.ItemAbuseSettings, () => ({ config: { multiChest: true, itemFlood: true, rangeViolationThreshold: 9, rangeDistanceTiles: 3, dropRateLimit: true, dropsPerSecond: 10, fishingReelLimit: true, fishingReelIntervalMs: 500 } }));
  try {
    await flushPromises();
    assert.match(f.wrapper.text(), /请更新 AntiCheat.dll/);
    assert.equal(f.wrapper.find('button.primary').exists(), false);
  } finally { f.wrapper.unmount(); }
});

test('anti-cheat misc: protection never reads or writes projectile settings', async () => {
  const f = fixture(views.MiscAntiCheat, (url, options) => {
    if (url.includes('/item-abuse')) return { error: '独立配置未加载' };
    if (options.method === 'POST') return { status: '200' };
    if (url.endsWith('/bugfix')) return { status: '200', config: { enabled: false, loginFix: true, chestFix: false, minionLimit: true, lightning: true } };
    throw new Error('unexpected API ' + url);
  });
  try {
    await flushPromises();
    assert.match(f.wrapper.text(), /杂项/);
    assert.doesNotMatch(f.wrapper.text(), /伤害上限|弹幕伤害限制/);
    assert.equal(f.wrapper.find('#damage-limit, .damage-card').exists(), false);
    assert.equal(f.wrapper.findAll('input[type="checkbox"]').length, 8);
    assert.equal(f.wrapper.find('input[aria-label="登录修复"]').exists(), false);
    await f.wrapper.find('input[aria-label="启用防恶性功能"]').setValue(true);
    assert.equal(f.wrapper.find('input[aria-label="Boss 召唤条件检测"]').element.checked, true);
    assert.equal(f.wrapper.find('input[aria-label="点亮全图检测"]').element.checked, true);
    assert.equal(f.wrapper.find('input[aria-label="地图画／蓝图自动建造检测"]').element.checked, true);
    await f.wrapper.find('input[aria-label="地图画／蓝图自动建造检测"]').setValue(false);
    await f.wrapper.find('input[aria-label="点亮全图检测"]').setValue(false);
    await f.wrapper.find('input[aria-label="Boss 召唤条件检测"]').setValue(false);
    await f.wrapper.find('input[aria-label="黑名单粒子踢出"]').setValue(false);
    await f.wrapper.find('.protection-card button.primary').trigger('click');
    await flushPromises();
    const protection = f.calls.find(([url, options]) => url.endsWith('/bugfix/set') && options.method === 'POST');
    assert.deepEqual(protection[1].json, { enabled: true, autoBuildDetection: false, mapRevealDetection: false, bossSummonConditions: false, chestFix: false, minionLimit: true, particleBlacklistKick: false, particleWhitelistReview: true });
    assert.equal(f.calls.some(([url]) => url.includes('/proj-config')), false);
    assert.equal(f.host.leaveGuards.values().next().value(), true);
  } finally { f.wrapper.unmount(); }
});

test('anti-cheat misc: failed protection read can be retried without loading projectiles', async () => {
  let retry = false;
  const f = fixture(views.MiscAntiCheat, url => {
    if (url.endsWith('/bugfix')) return retry ? { config: { enabled: true } } : { status: '500', error: '防护配置不可用' };
    return { error: '独立配置未加载' };
  });
  try {
    await flushPromises();
    const card = f.wrapper.get('.protection-card');
    assert.match(card.text(), /防护配置不可用/);
    assert.equal(card.find('button.primary').exists(), false);
    retry = true;
    await card.get('button.secondary').trigger('click');
    await flushPromises();
    assert.equal(card.get('input[aria-label="启用防恶性功能"]').element.checked, true);
    assert.equal(f.calls.some(([url, options]) => url.includes('/proj-config') || options.method === 'POST'), false);
  } finally { f.wrapper.unmount(); }
});

test('projectile rules: saving preserves the latest server-wide damage limit', async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ json: async () => ({ list: [], dict: {} }) });
  let reads = 0;
  const latest = { 启用: true, 伤害上限: 16000, 限制列表: [], futureOption: 'keep' };
  const writes = [];
  const api = (url, options) => {
    if (options.method === 'POST') { writes.push(options.json); return { status: '200' }; }
    return { config: { ...latest, 伤害上限: ++reads === 1 ? 20000 : 16000 } };
  };
  views.configureAntiCheat(api);
  const f = fixture(views.ProjRestrict, emptyRuleLibrary('proj'));
  try {
    await flushPromises();
    assert.equal(f.wrapper.find('input[type="number"].damage-input').exists(), false);
    const save = f.wrapper.findAll('button').find(button => button.text() === '保存配置');
    assert.equal(reads, 1);
    assert.equal(save.element.disabled, false);
    await save.trigger('click');
    await flushPromises();
    assert.equal(reads, 2);
    assert.deepEqual(writes, [latest]);
  } finally {
    f.wrapper.unmount();
    views.configureAntiCheat(null);
    globalThis.fetch = previousFetch;
  }
});

for (const kind of ['item', 'proj']) {
  test(`reset ${kind}: requires confirmation and sends a new backend request on every reset`, async () => {
    const config = { 启用: true, 限制列表: [], ...(kind === 'proj' ? { 伤害上限: 20000 } : {}) };
    const f = fixture(views.ResetDefaults, () => ({ status: '200', config }), { kind });
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        await f.wrapper.find('.reset-button').trigger('click');
        assert.equal(f.calls.length, attempt);
        assert.match(document.document.querySelector('.ui-modal').textContent, /开启检测/);
        document.document.querySelector('.confirm-reset').click();
        await flushPromises();
        assert.equal(f.calls.length, attempt + 1);
        assert.equal(f.calls.at(-1)[0], '/api/anticheat/reset-defaults');
        assert.deepEqual(f.calls.at(-1)[1].json, { kind });
        assert.equal(f.calls.at(-1)[1].headers['x-server-id'], 'alpha');
      }
      assert.deepEqual(f.wrapper.emitted('reset').at(-1), [config]);
      assert.match(f.wrapper.text(), /已重置并下发/);
    } finally { f.wrapper.unmount(); }
  });
}

test('reset defaults: a failed downlink preserves the editor and allows retry', async () => {
  const f = fixture(views.ResetDefaults, () => ({ status: '502', error: '下发失败' }), { kind: 'proj' });
  try {
    await f.wrapper.find('.reset-button').trigger('click');
    document.document.querySelector('.confirm-reset').click();
    await flushPromises();
    assert.match(document.document.querySelector('.ui-modal').textContent, /下发失败/);
    assert.equal(f.wrapper.emitted('reset'), undefined);
    assert.equal(document.document.querySelector('.confirm-reset').disabled, false);
  } finally { f.wrapper.unmount(); }
});

test('anti-cheat logs: map reveal audits display and filter by their own category', async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ json: async () => ({ list: [], dict: {} }) });
  const requests = [];
  views.configureAntiCheat(async (url) => {
    requests.push(url);
    return url.endsWith('/stats') ? { status: '200', total: 1, byCategory: { 'map-reveal': 1 } }
      : { status: '200', total: 1, facets: { players: [], categories: [{ value: 'map-reveal', count: 1 }] },
        rows: [{ id: 1, playerName: '测试玩家', category: 'map-reveal', method: 'drop', detail: '5 秒窗口请求至少 8 个不同的远处区块' }] };
  });
  const f = fixture(views.AntiCheatLog, () => ({}));
  try {
    await flushPromises();
    assert.equal(f.wrapper.find('.cat-tag').text(), '疑似点亮全图');
    assert.equal(f.wrapper.find('.method-tag').text(), '丢弃');
    assert.match(f.wrapper.text(), /8 个不同的远处区块/);
    const facet = f.wrapper.find('[data-facet="category"] [data-value="map-reveal"]');
    assert.match(facet.text(), /疑似点亮全图/);
    await facet.trigger('click'); await flushPromises();
    const query = new URL(requests.filter(url => url.includes('/logs?')).at(-1), 'http://test').searchParams;
    assert.deepEqual(JSON.parse(query.get('categories')), ['map-reveal']);
  } finally {
    f.wrapper.unmount(); views.configureAntiCheat(null); globalThis.fetch = previousFetch;
  }
});

test('anti-cheat logs: auto-build audits display and filter by their own category', async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ json: async () => ({ list: [], dict: {} }) });
  const requests = [];
  views.configureAntiCheat(async (url) => {
    requests.push(url);
    return url.endsWith('/stats') ? { status: '200', total: 1, byCategory: { 'auto-build': 1 } }
      : { status: '200', total: 1, facets: { players: [], categories: [{ value: 'auto-build', count: 1 }] },
        rows: [{ id: 1, playerName: '测试玩家', category: 'auto-build', method: 'log', detail: '2 秒内 24 次放置请求，6 种材料' }] };
  });
  const f = fixture(views.AntiCheatLog, () => ({}));
  try {
    await flushPromises();
    assert.equal(f.wrapper.find('.cat-tag').text(), '疑似自动建造');
    assert.equal(f.wrapper.find('.method-tag').text(), '记录');
    assert.match(f.wrapper.text(), /24 次放置请求/);
    const facet = f.wrapper.find('[data-facet="category"] [data-value="auto-build"]');
    assert.match(facet.text(), /疑似自动建造/);
    await facet.trigger('click'); await flushPromises();
    const query = new URL(requests.filter(url => url.includes('/logs?')).at(-1), 'http://test').searchParams;
    assert.deepEqual(JSON.parse(query.get('categories')), ['auto-build']);
  } finally {
    f.wrapper.unmount(); views.configureAntiCheat(null); globalThis.fetch = previousFetch;
  }
});

test('anti-cheat logs: item balance has its own filter, stats and expandable complete details', async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ json: async () => ({ list: [], dict: {} }) });
  const requests = [];
  const detail = '物品：木材；ID：9；前缀：3；净变化：+15；来源：背包/装备/银行槽 800：+15；仅记录待核查。';
  views.configureAntiCheat(async (url, options) => {
    requests.push([url, options]);
    return url.endsWith('/stats') ? { status: '200', total: 2, byCategory: { 'item-balance': 1 } }
      : { status: '200', total: 1, facets: { players: [{ value: '测试玩家', count: 1 }], categories: [{ value: 'item-balance', count: 1 }] }, rows: [{ id: 1, playerName: '测试玩家', category: 'item-balance',
        method: 'log', itemId: 9, itemName: '木材', detail }] };
  });
  const f = fixture(views.AntiCheatLog, () => ({}));
  try {
    await flushPromises();
    assert.match(f.wrapper.find('.stat-card.balance').text(), /1.*物品收支异常/s);
    assert.equal(f.wrapper.find('.cat-tag').text(), '物品收支异常');
    assert.equal(f.wrapper.find('.method-tag').text(), '记录');
    assert.match(f.wrapper.find('.balance-summary').text(), /木材.*堆叠 15/s);
    assert.equal(f.wrapper.find('.balance-toggle').attributes('aria-expanded'), 'false');
    await f.wrapper.find('.balance-toggle').trigger('click');
    assert.equal(f.wrapper.find('.balance-toggle').attributes('aria-expanded'), 'true');
    assert.equal(f.wrapper.find('.raw-balance-detail p').text(), detail);
    assert.equal(f.wrapper.findAll('.bag-cell .delta-tile').length, 0);
    assert.match(f.wrapper.find('.source-card').text(), /银行槽 800/);
    await f.wrapper.find('[data-facet="category"] [data-value="item-balance"]').trigger('click');
    await f.wrapper.find('select[aria-label="处理方式"]').setValue('log');
    await f.wrapper.find('input[placeholder="玩家名"]').setValue('测试玩家');
    await f.wrapper.find('input[aria-label="搜索物品或详情"]').setValue('木材');
    await f.wrapper.find('.filter-bar').trigger('submit');
    await flushPromises();
    const url = new URL(requests.filter(([url]) => url.includes('/logs?')).at(-1)[0], 'http://test');
    assert.deepEqual(JSON.parse(url.searchParams.get('categories')), ['item-balance']);
    assert.equal(url.searchParams.get('method'), 'log');
    assert.equal(url.searchParams.get('player'), '测试玩家');
    assert.equal(url.searchParams.get('q'), '木材');
    assert.equal(url.searchParams.get('page'), '1');
    assert.match(f.wrapper.find('.balance-hint').text(), /历史收支异常仅供核查.*物品流水与导出/);
    await f.wrapper.find('.reset-btn').trigger('click');
    await flushPromises();
    const reset = new URL(requests.filter(([url]) => url.includes('/logs?')).at(-1)[0], 'http://test');
    assert.equal(reset.searchParams.has('categories'), false);
  } finally {
    f.wrapper.unmount(); views.configureAntiCheat(null); globalThis.fetch = previousFetch;
  }
});

test('anti-cheat log tags: top five, all categories, multi-select, inversion and reset', async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ json: async () => ({ list: [], dict: {} }) });
  const requests = [];
  let changedRanking = false;
  views.configureAntiCheat(async (url) => {
    requests.push(url);
    return url.endsWith('/stats') ? { status: '200', total: 120 } : { status: '200', total: 110, rows: [], facets: {
      players: (changedRanking ? ['G', 'F', 'E', 'D', 'C'] : ['F', 'C', 'A', 'B', 'E', 'D']).map(value => ({ value, count: { A: 10, B: 6, C: 4, D: 3, E: 2, F: 1, G: 20 }[value] })),
      categories: [{ value: 'proj', count: 20 }, { value: 'item-balance', count: 100 }, { value: 'new-category', count: 1 }],
    } };
  });
  const f = fixture(views.AntiCheatLog, () => ({}));
  const query = () => new URL(requests.filter(url => url.includes('/logs?')).at(-1), 'http://test').searchParams;
  const tags = (kind) => f.wrapper.findAll(`[data-facet="${kind}"] .facet-tag`);
  try {
    await flushPromises();
    assert.deepEqual(tags('player').map(tag => tag.attributes('data-value')), ['A', 'B', 'C', 'D', 'E']);
    assert.deepEqual(tags('category').map(tag => tag.attributes('data-value')), ['item-balance', 'proj', 'new-category']);
    assert.match(tags('category')[0].text(), /100条/);
    assert.equal(f.wrapper.find('.banned-toggle input').element.checked, false);
    assert.equal(query().has('hideBanned'), false);
    assert.equal(f.wrapper.find('#log-filter-help').exists(), false);
    await f.wrapper.find('.help-btn').trigger('click');
    assert.match(f.wrapper.find('#log-filter-help').text(), /标签可多选/);
    assert.equal(f.wrapper.find('.help-btn').attributes('aria-expanded'), 'true');
    await f.wrapper.find('.help-btn').trigger('click');
    assert.equal(f.wrapper.find('#log-filter-help').exists(), false);
    await f.wrapper.find('[data-facet="player"] [data-value="A"]').trigger('click');
    await flushPromises();
    await f.wrapper.find('[data-facet="player"] [data-value="B"]').trigger('click');
    await flushPromises();
    assert.deepEqual(JSON.parse(query().get('players')), ['A', 'B']);
    assert.equal(query().get('playerMode'), 'include');
    await f.wrapper.find('select[aria-label="玩家选择方式"]').setValue('exclude');
    await flushPromises();
    assert.equal(query().get('playerMode'), 'exclude');
    assert.deepEqual(JSON.parse(query().get('players')), ['A', 'B']);
    await f.wrapper.find('[data-facet="category"] [data-value="proj"]').trigger('click');
    await flushPromises();
    assert.deepEqual(JSON.parse(query().get('categories')), ['proj']);
    changedRanking = true;
    await f.wrapper.find('[data-facet="category"] [data-value="item-balance"]').trigger('click');
    await flushPromises();
    assert.deepEqual(JSON.parse(query().get('categories')), ['proj', 'item-balance']);
    assert.equal(tags('player').some(tag => tag.attributes('data-value') === 'A'), false);
    assert.equal(f.wrapper.find('[aria-label="取消玩家筛选：A"]').exists(), true, 'selected names outside top five remain removable');
    await f.wrapper.find('[aria-label="取消玩家筛选：A"]').trigger('click');
    await flushPromises();
    assert.deepEqual(JSON.parse(query().get('players')), ['B']);
    await f.wrapper.find('.banned-toggle input').setValue(true);
    await flushPromises();
    assert.equal(query().get('hideBanned'), 'true');
    await f.wrapper.find('.reset-btn').trigger('click');
    await flushPromises();
    for (const key of ['players', 'playerMode', 'categories', 'categoryMode', 'hideBanned']) assert.equal(query().has(key), false);
    assert.equal(f.wrapper.find('.banned-toggle input').element.checked, false);
    assert.match(f.wrapper.text(), /匹配 110 条日志/);
    assert.equal(f.wrapper.find('.reset-btn').attributes('disabled'), '');
  } finally { f.wrapper.unmount(); views.configureAntiCheat(null); globalThis.fetch = previousFetch; }
});

test('anti-cheat log tags: time presets, inclusive dates, pagination and last-tag deselection', async () => {
  const requests = [];
  views.configureAntiCheat(async url => {
    requests.push(url);
    return url.endsWith('/stats') ? { status: '200', total: 110 } : { status: '200', total: 110, rows: [], facets: {
      players: [{ value: 'A', count: 10 }], categories: [{ value: 'item', count: 10 }],
    } };
  });
  const f = fixture(views.AntiCheatLog, () => ({}));
  const query = () => new URL(requests.filter(url => url.includes('/logs?')).at(-1), 'http://test').searchParams;
  try {
    await flushPromises();
    await f.wrapper.find('.pager button:nth-of-type(2)').trigger('click'); await flushPromises();
    assert.equal(query().get('page'), '2');
    await f.wrapper.find('select[aria-label="时间范围"]').setValue('7d'); await flushPromises();
    assert.equal(query().get('page'), '1');
    const from = new Date(query().get('timeFrom').replace(' ', 'T'));
    const to = new Date(query().get('timeTo').replace(' ', 'T'));
    const calendarDays = (Date.UTC(to.getFullYear(), to.getMonth(), to.getDate()) - Date.UTC(from.getFullYear(), from.getMonth(), from.getDate())) / 86400000;
    assert.equal(calendarDays, 6);
    assert.match(query().get('timeFrom'), /00:00:00$/);
    assert.match(query().get('timeTo'), /23:59:59$/);
    await f.wrapper.find('select[aria-label="时间范围"]').setValue('custom'); await flushPromises();
    await f.wrapper.find('input[aria-label="开始日期"]').setValue('2026-01-03'); await flushPromises();
    await f.wrapper.find('input[aria-label="结束日期"]').setValue('2026-01-02'); await flushPromises();
    assert.match(f.wrapper.find('.flash.error').text(), /开始日期不能晚于结束日期/);
    assert.match(f.wrapper.find('.td-center').text(), /未能加载/);
    await f.wrapper.find('input[aria-label="结束日期"]').setValue('2026-01-03'); await flushPromises();
    assert.equal(query().get('timeFrom'), '2026-01-03 00:00:00');
    assert.equal(query().get('timeTo'), '2026-01-03 23:59:59');
    await f.wrapper.find('[data-facet="player"] [data-value="A"]').trigger('click'); await flushPromises();
    await f.wrapper.find('[data-facet="player"] [data-value="A"]').trigger('click'); await flushPromises();
    assert.equal(query().has('players'), false);
    await f.wrapper.find('select[aria-label="时间范围"]').setValue('all'); await flushPromises();
    assert.equal(query().has('timeFrom'), false); assert.equal(query().has('timeTo'), false);
  } finally { f.wrapper.unmount(); views.configureAntiCheat(null); }
});

test('anti-cheat log tags: stale filters and server responses never replace the current result', async () => {
  const pending = [];
  const data = name => ({ status: '200', total: 1, rows: [{ id: 1, playerName: name, category: 'item', method: 'log' }], facets: { players: [{ value: name, count: 1 }], categories: [{ value: 'item', count: 1 }] } });
  views.configureAntiCheat((url, options) => url.endsWith('/stats') ? { status: '200', total: 1 }
    : new Promise(resolve => pending.push({ resolve, options, url })));
  const f = fixture(views.AntiCheatLog, () => ({}));
  try {
    await flushPromises();
    await f.wrapper.find('select[aria-label="时间范围"]').setValue('today'); await flushPromises();
    assert.equal(pending[0].options.signal.aborted, true);
    pending[1].resolve(data('new')); await flushPromises();
    pending[0].resolve(data('old')); await flushPromises();
    assert.equal(f.wrapper.find('.td-player').text(), 'new');
    await f.wrapper.find('[data-facet="player"] [data-value="new"]').trigger('click'); await flushPromises();
    f.host.state.serverId = 'beta'; await flushPromises();
    assert.equal(pending[2].options.signal.aborted, true);
    assert.equal(new URL(pending[3].url, 'http://test').searchParams.has('players'), false);
    pending[3].resolve(data('beta player')); await flushPromises();
    pending[2].resolve(data('alpha player')); await flushPromises();
    assert.equal(f.wrapper.find('.td-player').text(), 'beta player');
    await f.wrapper.find('.refresh-btn').trigger('click'); await flushPromises();
    f.wrapper.unmount();
    assert.equal(pending[4].options.signal.aborted, true);
    pending[4].resolve(data('unmounted')); await flushPromises();
  } finally { if (f.wrapper.exists()) f.wrapper.unmount(); views.configureAntiCheat(null); }
});

test('balance visual: crystal stacks occupy column 6 row 4 and column 8 row 5', async () => {
  const record = { itemId: 29, itemName: '生命水晶', detail: '物品：生命水晶；ID：29；前缀：0；净变化：+19998；来源：背包/装备/银行槽 35：+9999；背包/装备/银行槽 47：+9999；结算：连续 180 个更新无物品变动。' };
  const f = fixture(views.ItemBalanceVisual, () => ({}), { record });
  try {
    assert.equal(f.wrapper.findAll('.bag-cell').length, 50);
    assert.equal(f.wrapper.findAll('.bag-cell .positive').length, 2);
    for (const [slot, coordinate] of [[35, '背包（6，4）'], [47, '背包（8，5）']]) {
      const tile = f.wrapper.find(`[data-slot="${slot}"] .delta-tile`);
      assert.match(tile.attributes('aria-label'), new RegExp(coordinate));
      assert.equal(tile.find('.delta-stack').text(), '9999');
      assert.equal(tile.find('.delta-badge').text(), '+');
      assert.equal(tile.find('img').attributes('src'), '/plugins/data-items/client/img/img/Item_29.png');
    }
    await f.wrapper.setProps({ summary: true });
    assert.match(f.wrapper.text(), /生命水晶.*堆叠 19998/s);
    await f.wrapper.find('img').trigger('error');
    assert.equal(f.wrapper.find('.icon-fallback').text(), '#29');
    assert.match(f.wrapper.text(), /19998/);
  } finally { f.wrapper.unmount(); }
});

test('balance visual: iron pickaxe shows slot 49, positive drop and negative pickup', async () => {
  const record = { itemId: 1, itemName: '铁镐', detail: '物品：铁镐；ID：1；前缀：0；净变化：+9999；来源：新丢出物品：+9999；地面物品 0（拾取移除）：-9999；背包/装备/银行槽 49：+9999；结算：连续 180 个更新无物品变动。' };
  const f = fixture(views.ItemBalanceVisual, () => ({}), { record });
  try {
    assert.match(f.wrapper.find('[data-slot="49"] .delta-tile').attributes('aria-label'), /背包（10，5）/);
    const cards = f.wrapper.findAll('.source-card');
    assert.equal(cards.length, 2);
    assert.equal(cards[0].find('strong').text(), '丢出');
    assert.equal(cards[0].find('.delta-badge').text(), '+');
    assert.ok(cards[0].classes().includes('positive'));
    assert.equal(cards[1].find('strong').text(), '拾取');
    assert.equal(cards[1].find('.delta-badge').text(), '−');
    assert.ok(cards[1].classes().includes('negative'));
    assert.ok(cards.every(card => card.find('.delta-stack').text() === '9999'));
  } finally { f.wrapper.unmount(); }
});


function statusPanelConfig(text='[i:757][c/ff0000:欢迎] {PlayerName}') {
 return {enabled:true,spacerWidth:60,logLevel:'INFO',panels:{default:[{typeName:'DynamicText',text,updateInterval:60,custom:'keep'},
   {typeName:'StaticText',text:'second {PlayerName}',updateInterval:120}]},panelSpacers:{default:80}}
}
function panelFixture(handler) {
 return fixture(views.StatusPanel, (url,options) => handler ? handler(url,options) : ({config:statusPanelConfig(),ok:true}))
}
function buttonText(wrapper,text) { return wrapper.findAll('button').find(b=>b.text()===text) }
function panelBlocksUnload() {
  const e = new window.Event('beforeunload', { cancelable: true })
  window.dispatchEvent(e)
  return e.defaultPrevented
}
test('status panel protects number input immediately and clears protection on undo', async t => {
  const f = panelFixture()
  t.after(() => f.wrapper.unmount())
  await flushPromises()
  const input = f.wrapper.get('.sp-delay input')
  input.element.value = '0'
  await input.trigger('input')
  assert.equal(panelBlocksUnload(), true)
  assert.ok(f.wrapper.get('.sp-save').element.disabled)
  assert.match(f.wrapper.get('[role=alert]').text(), /更新间隔/)
  await input.setValue(60)
  assert.equal(panelBlocksUnload(), false)
  await new Promise(resolve => setTimeout(resolve, 550))
  assert.equal(f.calls.filter(([, o]) => o.method === 'POST').length, 0)
})
test('status panel serializes writes and saves a revert made during an in-flight request', async t => {
  const writes = []
  const f = panelFixture((url, o) => o.method === 'POST'
    ? new Promise(resolve => writes.push({ resolve, text: o.json.config.panels.default[0].text }))
    : { config: statusPanelConfig('original') })
  t.after(() => f.wrapper.unmount())
  await flushPromises()
  const row = f.wrapper.get('.line-text')
  await row.setValue('pending')
  await buttonText(f.wrapper, '保存').trigger('click')
  await row.setValue('other')
  await row.setValue('original')
  assert.equal(panelBlocksUnload(), true)
  await new Promise(resolve => setTimeout(resolve, 550))
  assert.equal(writes.length, 1)
  writes[0].resolve({ ok: true })
  await flushPromises()
  assert.deepEqual(writes.map(w => w.text), ['pending', 'original'])
  assert.equal(panelBlocksUnload(), true)
  assert.doesNotMatch(f.wrapper.get('.sp-status').text(), /已保存/)
  writes[1].resolve({ ok: true })
  await flushPromises()
  assert.equal(panelBlocksUnload(), false)
  assert.match(f.wrapper.get('.sp-status').text(), /已保存/)
})
test('status panel pauses autosave on leave, retries rejection and then switches to the intended server', async t => {
  let writes = 0
  const f = panelFixture((url, o) => o.method === 'POST'
    ? (++writes === 1 ? { ok: false, error: '保存被拒绝' } : { ok: true })
    : { config: statusPanelConfig() })
  t.after(() => f.wrapper.unmount())
  await flushPromises()
  const guard = [...f.host.leaveGuards][0]
  await f.wrapper.get('.line-text').setValue('draft')
  assert.equal(guard({ type: 'server', serverId: 'beta' }), false)
  await new Promise(resolve => setTimeout(resolve, 550))
  assert.equal(writes, 0)
  const click = async text => {
    Array.from(window.document.querySelectorAll('.sp-dialog button')).find(b => b.textContent.trim() === text).click()
    await flushPromises()
  }
  await click('保存并离开')
  assert.match(window.document.querySelector('.sp-dialog').textContent, /保存被拒绝/)
  assert.equal(f.host.state.serverId, 'alpha')
  assert.equal(panelBlocksUnload(), true)
  await click('保存并离开')
  assert.equal(writes, 2)
  assert.equal(f.host.state.serverId, 'beta')
  assert.equal(panelBlocksUnload(), false)
})
test('status panel previews Boss states and escaped variables without changing the template', async t => {
  const text = '[i:1557]{CurrentBossName}[i:{CurrentBossSpawnItemId}] {{PlayerName}}'
  const f = panelFixture(() => ({ config: statusPanelConfig(text), defaults: { rows: [{ text: 'reset', updateInterval: 60 }] } }))
  t.after(() => f.wrapper.unmount())
  await flushPromises()
  await f.wrapper.get('.sp-preview select').setValue('尚未击败')
  assert.equal(f.wrapper.findAll('.preview-item-icon').length, 1)
  assert.equal(f.wrapper.get('.preview-line').text(), '尚未击败 {PlayerName}')
  assert.equal(f.wrapper.get('.line-text').element.value, text)
  assert.equal(panelBlocksUnload(), false)
  await buttonText(f.wrapper, '恢复默认模板').trigger('click')
  assert.equal(f.wrapper.get('.line-text').element.value, 'reset')
  assert.equal(panelBlocksUnload(), true)
})
const gradientDialog = selector => window.document.querySelector('.sp-gradient ' + selector)
async function gradientButton(label) {
  const button = [...window.document.querySelectorAll('.sp-gradient button')].find(el => el.textContent.trim() === label)
  assert.ok(button, 'missing gradient action ' + label)
  button.click()
  await flushPromises()
}
async function gradientInput(selector, value, type = 'input') {
  const field = gradientDialog(selector)
  field.value = value
  field.dispatchEvent(new window.Event(type, { bubbles: true }))
  await flushPromises()
}
test('status panel lists every legacy gradient in order, supports RGB and preserves custom colors', async t => {
  const original = '<gradient color="00ff00 ff00ff">{PlayerName}</gradient>'
  const f = panelFixture(() => ({ config: statusPanelConfig(original) }))
  t.after(() => f.wrapper.unmount())
  await flushPromises()
  await f.wrapper.get('.sp-paint').trigger('click')
  const expected = {
    '彩虹': 'ff0000 ffa500 ffff00 00ff00 0000ff 4b0082 9400d3',
    '热力': '0000ff 00ffff 00ff00 ffff00 ff8000 ff0000',
    '终端': '000000 008000 00ff00',
    '灰色渐变': 'ffffff c8c8c8 969696 646464 323232 000000',
    '组合': 'ff0080 8000ff 0080ff 00ff80 80ff00 ff8000',
    '日落': 'ff5127 ff7745 ffb347 ff6b95 8e54e9',
    '极光': '00f260 64f5a8 2bd2ff 7b68ee 9b59b6',
    '糖果': 'ff9a9e ffc3a0 fff5c3 d4fc79 a1c4fd',
    '火焰': 'ff0000 ff4500 ff8c00 ffa500 ffd700',
    '海洋': '000428 004e92 00b4db 48c9b0 7fffd4',
    '森林': '134e5e 1e8449 27ae60 7dcea0 a9dfbf',
    '梦幻紫': '667eea 764ba2 a855f7 d946ef f0abfc',
    '冰霜': 'e0eafc cfdef3 a1c4fd 76b2fe 3b82f6',
    '金色': 'ffd700 ffc107 ffa000 f57c00 e65100',
    '霓虹': 'ff00ff 00ffff 39ff14 ffff00 8a2be2',
    '晴空': '5cf4df 62b8ff b7a2ff',
    '蜜桃': 'ffcd79 ff798a ef87ff',
  }
  const library = gradientDialog('.gd-presets')
  assert.deepEqual([...library.querySelectorAll('button')].map(el => el.textContent.trim()), Object.keys(expected))
  assert.equal(library.querySelector('[aria-pressed="true"]'), null)
  for (const [name, colors] of Object.entries(expected)) {
    await gradientButton(name)
    assert.equal(gradientDialog('.output-textarea').value, original.replace('00ff00 ff00ff', colors))
  }
  await gradientInput('.gd-rgb input', 33, 'change')
  assert.match(gradientDialog('.output-textarea').value, /color="21cd79 /)
  await gradientButton('还原配色')
  assert.equal(gradientDialog('.output-textarea').value, original)
  assert.equal(panelBlocksUnload(), false)
})
test('status panel switches compact editor rows and recolors one of several gradients', async t => {
  const first = '<gradient color="ff0000 000000">A</gradient>'
  const second = '<gradient color="0000ff ffffff">B</gradient>'
  const f = panelFixture(() => ({ config: statusPanelConfig(first + ' / ' + second) }))
  t.after(() => f.wrapper.unmount())
  await flushPromises()
  const rows = f.wrapper.findAll('.sp-summary')
  assert.equal(rows[0].get('.sp-row-title').text(), 'A / B')
  assert.equal(rows[1].attributes('aria-expanded'), 'false')
  await buttonText(f.wrapper, '全部展开').trigger('click')
  assert.equal(rows[1].attributes('aria-expanded'), 'true')
  await rows[1].trigger('click')
  await buttonText(f.wrapper, '单行编辑').trigger('click')
  assert.equal(rows[0].attributes('aria-expanded'), 'false')
  await f.wrapper.get('.sp-paint').trigger('click')
  await gradientButton('第 2 段')
  assert.equal(gradientDialog('.output-textarea').value, second)
  await gradientButton('反向渐变')
  await gradientButton('应用渐变')
  assert.equal(f.wrapper.get('.line-text').element.value, first + ' / ' + second.replace('0000ff ffffff', 'ffffff 0000ff'))
})
test('status panel restores rich preview, item icons, static rows, panel spacing and gradient insertion at cursor', async t=>{
 const f=panelFixture();await flushPromises()
 t.after(() => f.wrapper.unmount())
 assert.equal(f.wrapper.find('.preview-color').attributes('style'),'color: rgb(255, 0, 0);')
 assert.equal(f.wrapper.find('.preview-item-icon').attributes('src'),'/plugins/data-items/client/img/img/Item_757.png')
 assert.match(f.wrapper.find('.preview-box').text(),/Steve/)
 assert.match(f.wrapper.find('.preview-box').text(),/second \{PlayerName\}/)
 const row=f.wrapper.find('.line-text'); await row.setValue('AB'); await row.trigger('focus')
 row.element.setSelectionRange(1,1)
 await f.wrapper.get('.sp-paint').trigger('click')
 await gradientButton('光标插入')
 await gradientInput('.input-textarea', '彩虹')
 await gradientButton('应用渐变')
 assert.match(row.element.value,/^A<gradient color="[a-f0-9 ]+">彩虹<\/gradient>B$/i)
 assert.equal(f.wrapper.get('.preview-line').text(), 'A彩虹B')
 await buttonText(f.wrapper,'保存').trigger('click');await flushPromises()
 const saved=f.calls.find(([,o])=>o.method==='POST')[1].json.config
 assert.equal(saved.panels.default[0].custom,'keep')
 assert.equal(saved.panels.default[1].typeName,'StaticText')
 assert.equal(saved.panelSpacers.default,80)
})
test('status panel edits a selected gradient and saves the unexpanded Boss template', async t => {
  const template = '<gradient color="00ff00 ff00ff">boss进度：{CurrentBossName}</gradient>'
  const line = '[i:1557]' + template + '[i:{CurrentBossSpawnItemId}]'
  const f = panelFixture(() => ({ ok: true, config: statusPanelConfig(line) }))
  t.after(() => f.wrapper.unmount())
  await flushPromises()
  const row = f.wrapper.get('.line-text')
  await row.trigger('focus')
  await f.wrapper.get('.sp-paint').trigger('click')
  assert.equal(gradientDialog('.output-textarea').value, template)
  await gradientInput('.gd-stage select', '尚未击败', 'change')
  assert.equal(gradientDialog('.preview-area').textContent.trim(), 'boss进度：尚未击败')
  assert.equal(f.wrapper.get('.preview-line').findAll('img').length, 1)
  const colored = f.wrapper.get('.preview-line').findAll('.preview-color')
  assert.equal(colored.length, 11)
  assert.equal(colored[5].attributes('style'), 'color: rgb(128, 128, 128);')
  assert.equal(colored.at(-1).attributes('style'), 'color: rgb(255, 0, 255);')
  await gradientInput('.gd-stage select', '蜂后', 'change')
  assert.equal(f.wrapper.get('.preview-line').text(), 'boss进度：蜂后')
  assert.equal(f.wrapper.get('.preview-line').findAll('img').length, 2)
  assert.equal(f.wrapper.get('.preview-line').findAll('.preview-color').at(-1).attributes('style'), 'color: rgb(255, 0, 255);')
  assert.equal(panelBlocksUnload(), false)
  await gradientButton('反向渐变')
  assert.equal(row.element.value, line)
  assert.equal(panelBlocksUnload(), true)
  assert.equal([...f.host.leaveGuards][0]({ type: 'server', serverId: 'beta' }), false)
  await gradientButton('应用渐变')
  const reversed = line.replace('00ff00 ff00ff', 'ff00ff 00ff00')
  assert.equal(row.element.value, reversed)
  await buttonText(f.wrapper, '保存').trigger('click')
  await flushPromises()
  assert.equal(f.calls.find(([, o]) => o.method === 'POST')[1].json.config.panels.default[0].text, reversed)
})
test('status panel gradient draft isolates edits, converts legacy colors and removes only the chosen span', async t => {
  const line = '[i:1557][c/ffcc00:进度]：{CurrentBossName}'
  const f = panelFixture(() => ({ config: statusPanelConfig(line) }))
  t.after(() => f.wrapper.unmount())
  await flushPromises()
  const row = f.wrapper.get('.line-text')
  await f.wrapper.get('.sp-paint').trigger('click')
  assert.equal(gradientDialog('.input-textarea').value, '进度：{CurrentBossName}')
  await gradientInput('.gd-hex input', 'bad')
  assert.equal(gradientDialog('.gd-footer .primary').disabled, true)
  await gradientButton('取消')
  assert.equal(row.element.value, line)
  assert.equal(panelBlocksUnload(), false)
  row.element.setSelectionRange(line.indexOf('Boss'), line.indexOf('Boss') + 4)
  await f.wrapper.get('.sp-paint').trigger('click')
  assert.equal(gradientDialog('.input-textarea').value, '{CurrentBossName}')
  await gradientButton('晴空')
  await gradientButton('应用渐变')
  assert.equal(row.element.value, line.replace('{CurrentBossName}', '<gradient color="5cf4df 62b8ff b7a2ff">{CurrentBossName}</gradient>'))
  await f.wrapper.get('.sp-paint').trigger('click')
  await gradientButton('移除渐变')
  assert.equal(row.element.value, line)
  assert.equal(panelBlocksUnload(), false)
  await f.wrapper.findAll('.line-card')[1].get('.sp-paint').trigger('click')
  assert.equal(gradientDialog('.gd-var'), null)
  assert.equal(gradientDialog('.preview-area').textContent.trim(), 'second {PlayerName}')
  await gradientButton('取消')
})
test('status panel autosaves directly and retains unsaved changes when the game rejects saving',async()=>{
 const f=panelFixture((url,o)=>o.method==='POST'?{ok:false,error:'连接失败'}:{config:statusPanelConfig()})
 await flushPromises();await f.wrapper.find('.line-text').setValue('edited')
 await new Promise(r=>setTimeout(r,560));await flushPromises()
 assert.equal(f.calls.filter(([,o])=>o.method==='POST').length,1)
 assert.match(f.wrapper.find('[role=alert]').text(),/保存失败.*连接失败/)
 assert.doesNotMatch(f.wrapper.text(),/已保存并下发/)
 f.wrapper.unmount()
})

test('status panel displays a previous disk failure and clears it after a successful retry', async()=>{
 const f=panelFixture((url,o)=>o.method==='POST'?{ok:true}:{config:statusPanelConfig(),saveError:'disk full'})
 try {
  await flushPromises()
  assert.match(f.wrapper.find('[role=alert]').text(),/尚未保存到游戏服磁盘.*disk full/)
  assert.equal(f.wrapper.find('.line-text').exists(),true)
  assert.equal(f.calls.filter(([,o])=>o.method==='POST').length,0)
  await buttonText(f.wrapper,'重试保存').trigger('click');await flushPromises()
  assert.equal(f.calls.filter(([,o])=>o.method==='POST').length,1)
  assert.doesNotMatch(f.wrapper.text(),/disk full/)
  assert.match(f.wrapper.text(),/已保存/)
 } finally { f.wrapper.unmount() }
})
test('status panel cancels delayed autosave on server change and ignores the previous save response',async()=>{
 let resolve
 const f=panelFixture((url,o)=>o.method==='POST'?new Promise(r=>resolve=r):{config:statusPanelConfig()})
 await flushPromises();await f.wrapper.find('.line-text').setValue('alpha edit')
 f.host.state.serverId='beta';await flushPromises()
 await new Promise(r=>setTimeout(r,540));assert.equal(f.calls.filter(([,o])=>o.method==='POST').length,0)
 await buttonText(f.wrapper,'保存').trigger('click');await flushPromises()
 f.host.state.serverId='gamma';await flushPromises()
 resolve({ok:false,push:{ok:false,servers:[{error:'旧服错误'}]}});await flushPromises()
 assert.doesNotMatch(f.wrapper.text(),/旧服错误/)
 f.wrapper.unmount()
})
test('status panel down/up sorting and default reset preserve a coherent editable configuration',async()=>{
 const f=panelFixture();await flushPromises()
 await f.wrapper.find('button[title="下移"]').trigger('click')
 assert.equal(f.wrapper.find('.line-text').element.value,'second {PlayerName}')
 await f.wrapper.find('button[title="上移"]:not(:disabled)').trigger('click')
 assert.match(f.wrapper.find('.line-text').element.value,/欢迎/)
 await buttonText(f.wrapper,'恢复默认模板').trigger('click');await flushPromises()
 assert.equal(f.wrapper.findAll('.line-text').length,4)
 await buttonText(f.wrapper,'保存').trigger('click');await flushPromises()
 const saved=f.calls.find(([,o])=>o.method==='POST')[1].json.config
 assert.ok(saved.panels.default.every(row=>row.typeName==='DynamicText'))
 f.wrapper.unmount()
})
test('status panel does not autosave after unmount and failed reads never expose an editable default',async()=>{
 const f=panelFixture();await flushPromises();await f.wrapper.find('.line-text').setValue('unsaved')
 f.wrapper.unmount();await new Promise(r=>setTimeout(r,540))
 assert.equal(f.calls.filter(([,o])=>o.method==='POST').length,0)
 const failed=panelFixture(()=>{throw new Error('读取被拒绝')});await flushPromises()
 assert.match(failed.wrapper.text(),/读取被拒绝/)
 assert.equal(failed.wrapper.find('.line-text').exists(),false)
 failed.wrapper.unmount()
})


test('status panel drag sorting works from the handle while dropping into a textarea does not move rows',async()=>{
 const f=panelFixture();await flushPromises()
 const transfer={setData(){},effectAllowed:''}
 await f.wrapper.find('.drag-handle').trigger('dragstart',{dataTransfer:transfer})
 await f.wrapper.findAll('.line-card')[1].trigger('dragover',{clientY:10,dataTransfer:transfer})
 await f.wrapper.findAll('.line-card')[1].trigger('drop',{dataTransfer:transfer})
 assert.equal(f.wrapper.find('.line-text').element.value,'second {PlayerName}')
 await f.wrapper.find('.drag-handle').trigger('dragstart',{dataTransfer:transfer})
 await f.wrapper.findAll('.line-text')[1].trigger('drop',{dataTransfer:transfer})
 assert.equal(f.wrapper.find('.line-text').element.value,'second {PlayerName}')
 f.wrapper.unmount()
})
test('status panel reads the selected game configuration automatically and only offers saving', async()=>{
 let reads=0
 const f=panelFixture((url,o)=>({ok:true,config:statusPanelConfig(o.method==='POST'?'saved':++reads===1?'alpha config':'beta config')}))
 await flushPromises()
 assert.equal(f.wrapper.find('.line-text').element.value,'alpha config')
 assert.equal(buttonText(f.wrapper,'从游戏服导入'),undefined)
 assert.equal(buttonText(f.wrapper,'保存并下发'),undefined)
 assert.equal(buttonText(f.wrapper,'保存').exists(),true)
 assert.doesNotMatch(f.wrapper.text(),/下发结果|等待应用/)
 f.host.state.serverId='beta';await flushPromises()
 assert.equal(f.wrapper.find('.line-text').element.value,'beta config')
 assert.equal(f.calls.filter(([url,o])=>url.endsWith('/config')&&o.method!=='POST').length,2)
 assert.equal(f.calls.filter(([,o])=>o.method==='POST').length,0)
 await f.wrapper.find('.line-text').setValue('beta edited')
 await buttonText(f.wrapper,'保存').trigger('click');await flushPromises()
 assert.match(f.wrapper.text(),/已保存/)
 assert.equal(f.calls.at(-1)[1].json.config.panels.default[0].text,'beta edited')
 assert.equal(f.host.leaveGuards.size,1)
 assert.equal([...f.host.leaveGuards][0](),true)
 f.wrapper.unmount()
})

test('first-run gate waits for setup status and offers an explicit connection retry', async () => {
  const { wrapper } = fixture(views.AuthGate, () => ({}), { checking: true })
  try {
    assert.equal(wrapper.find('form').exists(), false)
    assert.match(wrapper.text(), /正在连接面板/)
    await wrapper.setProps({ checking: false, checkFailed: true, error: '服务暂不可用' })
    assert.equal(wrapper.find('form').exists(), false)
    await wrapper.get('.entry-submit').trigger('click')
    assert.equal(wrapper.emitted('retry').length, 1)
  } finally { wrapper.unmount() }
})

test('first-run gate validates confirmation before submitting and disables all fields during creation', async () => {
  const { wrapper } = fixture(views.AuthGate, () => ({}), { setup: true })
  try {
    await wrapper.get('#entry-username').setValue('  admin  ')
    await wrapper.get('#entry-password').setValue('correct-password')
    await wrapper.get('#entry-confirmation').setValue('different-password')
    await wrapper.get('form').trigger('submit')
    assert.equal(wrapper.emitted('submit'), undefined)
    assert.match(wrapper.get('[role=alert]').text(), /不一致/)
    await wrapper.get('#entry-confirmation').setValue('correct-password')
    await wrapper.get('form').trigger('submit')
    assert.deepEqual(wrapper.emitted('submit')[0][0], { username: 'admin', password: 'correct-password' })
    await wrapper.setProps({ busy: true })
    assert.equal(wrapper.get('fieldset').attributes('disabled'), '')
    await wrapper.get('form').trigger('submit')
    assert.equal(wrapper.emitted('submit').length, 1)
  } finally { wrapper.unmount() }
})

test('a completed account creation exposes only session recovery and clears the creation password', async () => {
  const { wrapper } = fixture(views.AuthGate, () => ({}), { setup: true })
  try {
    await wrapper.get('#entry-password').setValue('creation-password')
    await wrapper.setProps({ setup: false, recovering: true, error: '加载面板失败' })
    assert.equal(wrapper.find('form').exists(), false)
    assert.match(wrapper.text(), /无需重新创建/)
    await wrapper.get('.entry-submit').trigger('click')
    assert.equal(wrapper.emitted('resume').length, 1)
    assert.equal(wrapper.emitted('submit'), undefined)
    await wrapper.setProps({ recovering: false })
    assert.equal(wrapper.get('#entry-password').element.value, '')
    assert.equal(wrapper.find('#entry-confirmation').exists(), false)
  } finally { wrapper.unmount() }
})

test('regular login has its own layout and never renders onboarding steps or account creation fields', async () => {
  const { wrapper } = fixture(views.AuthGate, () => ({}))
  try {
    assert.equal(wrapper.find('.entry-login').exists(), true)
    assert.equal(wrapper.find('.entry-setup').exists(), false)
    assert.equal(wrapper.find('.entry-steps').exists(), false)
    assert.equal(wrapper.find('#entry-confirmation').exists(), false)
    assert.equal(wrapper.get('h1').text(), '登录 TSWeb')
    assert.doesNotMatch(wrapper.text(), /首次|初始化|创建管理员|连接服务器/)
    assert.equal(wrapper.get('#entry-password').attributes('autocomplete'), 'current-password')
    await wrapper.get('#entry-username').setValue('  returning-admin  ')
    await wrapper.get('#entry-password').setValue('login-password')
    await wrapper.get('form').trigger('submit')
    assert.deepEqual(wrapper.emitted('submit')[0][0], { username: 'returning-admin', password: 'login-password' })
  } finally { wrapper.unmount() }
})

test('switching account creation to login removes all setup UI and resets secrets and password visibility', async () => {
  const { wrapper } = fixture(views.AuthGate, () => ({}), { setup: true })
  try {
    await wrapper.get('#entry-password').setValue('creation-secret')
    await wrapper.get('.entry-reveal').trigger('click')
    assert.equal(wrapper.get('#entry-password').attributes('type'), 'text')
    await wrapper.setProps({ setup: false })
    assert.equal(wrapper.find('.entry-setup').exists(), false)
    assert.equal(wrapper.find('.entry-steps').exists(), false)
    assert.equal(wrapper.get('#entry-password').element.value, '')
    assert.equal(wrapper.get('#entry-password').attributes('type'), 'password')
    assert.doesNotMatch(wrapper.text(), /首次|初始化|创建管理员/)
  } finally { wrapper.unmount() }
})

test('connection checks and recovery never display either account form or first-use steps', async () => {
  const { wrapper } = fixture(views.AuthGate, () => ({}), { setup: true, checking: true })
  try {
    for (const props of [
      { checking: true },
      { checking: false, checkFailed: true, error: '连接失败' },
      { checkFailed: false, recovering: true, error: '加载失败' },
    ]) {
      await wrapper.setProps(props)
      assert.equal(wrapper.find('form').exists(), false)
      assert.equal(wrapper.find('.entry-steps').exists(), false)
      assert.equal(wrapper.find('.entry-setup').exists(), false)
      assert.equal(wrapper.find('.entry-login').exists(), false)
      assert.doesNotMatch(wrapper.text(), /首次|初始化/)
    }
  } finally { wrapper.unmount() }
})

test('creating the first administrator then signing out returns to regular login in the same session', async () => {
  const { createRouter, createMemoryHistory } = await import('vue-router')
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/b/accounts', component: { template: '<p>account workspace</p>' } }] })
  await router.push('/b/accounts')
  const f = fixture(views.App, () => ({}), {}, [router], [], { setupStatus: () => ({ hasAccounts: false }) })
  const logins = []
  f.host.state.user = null
  f.host.logout = async () => { f.host.state.user = null; f.host.state.token = '' }
  f.host.login = async (...args) => {
    logins.push(args)
    f.host.state.token = 'session'
    f.host.state.user = { username: args[0], usergroup: 'superadmin' }
  }
  try {
    await flushPromises()
    assert.equal(f.wrapper.find('.entry-setup').exists(), true)
    await f.wrapper.get('#entry-username').setValue('admin')
    await f.wrapper.get('#entry-password').setValue('first-password')
    await f.wrapper.get('#entry-confirmation').setValue('first-password')
    await f.wrapper.get('form').trigger('submit')
    await flushPromises()
    assert.equal(logins[0][2], true)
    assert.equal(f.wrapper.find('.shell').exists(), true)
    await f.wrapper.get('button[title="退出登录"]').trigger('click')
    await flushPromises()
    assert.equal(f.wrapper.find('.entry-login').exists(), true)
    assert.doesNotMatch(f.wrapper.text(), /首次|初始化|创建管理员/)
    await f.wrapper.get('#entry-username').setValue('admin')
    await f.wrapper.get('#entry-password').setValue('first-password')
    await f.wrapper.get('form').trigger('submit')
    await flushPromises()
    assert.equal(logins[1][2], false)
    assert.equal(logins.length, 2)
  } finally { f.wrapper.unmount() }
})

test('administrator creation in another window switches the app to login without retaining setup fields', async () => {
  const { createRouter, createMemoryHistory } = await import('vue-router')
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/b/accounts', component: {} }] })
  await router.push('/b/accounts')
  const f = fixture(views.App, () => ({}), {}, [router], [], { setupStatus: () => ({ hasAccounts: false }) })
  f.host.state.user = null
  f.host.logout = async () => { f.host.state.user = null; f.host.state.token = '' }
  f.host.login = async () => { throw Object.assign(new Error('conflict'), { status: 409 }) }
  try {
    await flushPromises()
    await f.wrapper.get('#entry-username').setValue('admin')
    await f.wrapper.get('#entry-password').setValue('first-password')
    await f.wrapper.get('#entry-confirmation').setValue('first-password')
    await f.wrapper.get('form').trigger('submit')
    await flushPromises()
    assert.equal(f.wrapper.find('.entry-login').exists(), true)
    assert.equal(f.wrapper.find('#entry-confirmation').exists(), false)
    assert.equal(f.wrapper.get('#entry-password').element.value, '')
    assert.match(f.wrapper.get('[role="alert"]').text(), /其他窗口创建/)
  } finally { f.wrapper.unmount() }
})
test('accounts without the preset update action keep legacy snapshots but disable direct edits', async () => {
  const f = accountWizardFixture({ respond(url) {
    if (url === '/api/auth/permission-presets') return { presets: [{ id: 'old', name: '旧版', role: 'admin' }] }
  } })
  try {
    f.host.canAction = id => id !== 'accounts.presets.update'
    await flushPromises()
    await f.wrapper.findAll('.directory-tabs button')[1].trigger('click')
    assert.equal(f.wrapper.get('.accounts-toolbar button.primary').element.disabled, true)
    assert.equal(f.wrapper.get('[aria-label="编辑预设 旧版"]').element.disabled, true)
    assert.match(f.wrapper.get('.preset-note').text(), /更新账户核心/)
    await f.wrapper.findAll('.directory-tabs button')[0].trigger('click')
    assert.equal(f.wrapper.get('.accounts-toolbar button.primary').element.disabled, false)
  } finally { f.wrapper.unmount() }
})

test('permission preset editor saves an independent full snapshot and keeps a failed edit open', async () => {
  const preset = { id: 'one', name: '值班', role: 'subadmin', globalPermissions: [], serverPermissions: { alpha: ['fixture.baseline'] } }
  let fail = true
  const f = accountWizardFixture({ respond(url, options) {
    if (url === '/api/auth/permission-presets') return { presets: [preset] }
    if (url === '/api/auth/permission-presets/one' && options.method === 'PUT') {
      if (fail) throw Error('写入失败')
      return { preset: { ...preset, ...options.json } }
    }
  } })
  try {
    await flushPromises()
    await f.wrapper.findAll('.directory-tabs button')[1].trigger('click')
    await f.wrapper.get('[aria-label="编辑预设 值班"]').trigger('click')
    await flushPromises()
    const dialog = () => document.document.querySelector('[aria-label="编辑权限预设"]')
    const submit = () => dialog().querySelector('button[type="submit"]')
    assert.equal(submit().disabled, true)
    const name = dialog().querySelector('[aria-label="预设名称"]')
    name.value = '  日常巡查  '
    name.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()
    assert.equal(submit().disabled, false)
    dialog().querySelector('[data-permission="fixture.extra"] input').click()
    await flushPromises()
    submit().click()
    await flushPromises()
    assert.match(dialog().textContent, /写入失败/)
    assert.equal(name.value, '  日常巡查  ')
    assert.deepEqual(preset.globalPermissions, [])
    fail = false
    submit().click()
    await flushPromises()
    assert.equal(dialog(), null)
    const writes = f.calls.filter(([, options]) => options.method === 'PUT')
    assert.equal(writes.length, 2)
    assert.equal(writes[1][0], '/api/auth/permission-presets/one')
    assert.deepEqual(writes[1][1].json, {
      name: '日常巡查', role: 'subadmin', globalPermissions: ['fixture.extra'], serverPermissions: preset.serverPermissions,
    })
  } finally { f.wrapper.unmount() }
})

test('account export requires an explicit overwrite target, preserves its name and sends grants only', async () => {
  const account = { username: 'Source', role: 'subadmin', linkedTo: 'Player', qq: '12345678', globalPermissions: ['global'], serverPermissions: { alpha: ['tools'] } }
  const preset = { id: 'original', name: '轮班', role: 'admin' }
  let fail = true
  const f = fixture(views.Accounts, (url, opt) => {
    if (opt.method === 'PUT') {
      if (fail) throw Error('保存失败')
      return { preset }
    }
    return { accounts: [account], presets: [preset, { ...preset, id: 'second' }], modules: [] }
  })
  try {
    await flushPromises()
    await f.wrapper.get('[aria-label="将 Source 的权限存为预设"]').trigger('click')
    const dialog = document.document.querySelector('[role="dialog"]')
    assert.equal(dialog.getAttribute('aria-label'), '导出为预设')
    const submit = dialog.querySelector('button[type="submit"]')
    dialog.querySelectorAll('.export-mode button')[1].click()
    await flushPromises()
    assert.equal(submit.disabled, true)
    const select = dialog.querySelector('[aria-label="目标预设"]')
    select.click()
    await flushPromises()
    const options = document.document.querySelectorAll('[role="option"]')
    assert.equal(options.length, 2)
    assert.notEqual(options[0].textContent, options[1].textContent)
    document.document.dispatchEvent(new Event('scroll'))
    await flushPromises()
    assert.equal(select.getAttribute('aria-expanded'), 'true')
    select.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await flushPromises()
    assert.equal(document.document.querySelector('[role="listbox"]'), null)
    assert.ok(dialog.isConnected)
    await chooseAccountOption(select, preset.id)
    assert.match(dialog.textContent, /原权限.*覆盖后.*轮班/s)
    submit.click()
    await flushPromises()
    assert.equal(dialog.querySelector('[role="alert"]').textContent, '保存失败')
    assert.equal(select.value, preset.id)
    fail = false
    submit.click()
    await flushPromises()
    assert.equal(document.document.querySelector('[role="dialog"]'), null)
    const writes = f.calls.filter(([, opt]) => opt.method)
    assert.equal(writes.length, 2)
    assert.deepEqual(writes[1], ['/api/auth/permission-presets/original', { method: 'PUT', json: {
      name: '轮班', role: account.role, globalPermissions: account.globalPermissions, serverPermissions: account.serverPermissions,
    } }])
  } finally { f.wrapper.unmount() }
})

test('QQ password dialog confirms a new credential without logging out the acting superadmin', async () => {
  const account = { username: 'Player', role: 'admin', qq: '12345678', linkedTo: 'NewName', qqPasswordAvailable: true }
  const f = fixture(views.Accounts, (url, opt) => opt.method ? { success: true, pendingServers: 1 } : { accounts: [account], presets: [], modules: [] })
  let logout = false
  f.host.logout = () => { logout = true }
  try {
    await flushPromises()
    await f.wrapper.get('[aria-label="修改 Player 的密码"]').trigger('click')
    await flushPromises()
    const dialog = document.document.querySelector('[role="dialog"]')
    assert.match(dialog.textContent, /NewName.*12345678/)
    assert.equal(dialog.querySelector('[name="oldPassword"]'), null)
    const submit = dialog.querySelector('button[type="submit"]')
    function fill(key, value) {
      const input = dialog.querySelector('[name="' + key + '"]')
      input.value = value
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    for (const [a, b] of [['short','short'], ['新'.repeat(25),'新'.repeat(25)], ['testing','mismatch']]) {
      fill('newPassword', a); fill('confirmation', b)
      await flushPromises()
      assert.equal(submit.disabled, true)
    }
    fill('confirmation', 'testing')
    await flushPromises()
    submit.click()
    await flushPromises()
    assert.deepEqual(f.calls.filter(([,opt]) => opt.method), [['/api/auth/accounts/Player/qq-password', {
      method: 'POST', json: { qq: account.qq, linkedTo: account.linkedTo, newPassword: 'testing' },
    }]])
    assert.equal(logout, false)
    assert.match(f.host.state.notice, /1 台服务器待同步/)
    assert.equal(document.document.querySelector('[role="dialog"]'), null)
  } finally { f.wrapper.unmount() }
})

test('account reset and deletion use dialogs, allow cancellation and guard pending requests', async t => {
  const confirm = t.mock.method(globalThis, 'confirm', () => false)
  let finish
  const f = fixture(views.Accounts, (url, options) => {
    if (options.method === 'DELETE') throw Error('删除失败')
    if (url.endsWith('reset-password')) return new Promise(resolve => { finish = resolve })
    return { accounts: [{ username: 'River', role: 'admin' }], modules: [], presets: [{ id: 'one', name: '夜班', role: 'admin' }] }
  })
  const dialog = () => document.document.querySelector('[role="dialog"]')
  const submit = () => dialog().querySelector('button[type="submit"]').click()
  const cancel = () => dialog().querySelector('footer button[type="button"]').click()
  const writes = () => f.calls.filter(([, opt]) => opt.method)
  try {
    await flushPromises()
    const reset = f.wrapper.get('[aria-label="重置 River 的密码"]')
    await reset.trigger('click')
    assert.match(dialog().textContent, /重置密码.*River.*失效/s)
    cancel(); await flushPromises()
    assert.equal(dialog(), null)
    assert.equal(writes().length, 0)
    await reset.trigger('click')
    submit(); submit(); await flushPromises()
    assert.equal(writes().length, 1)
    dialog().querySelector('[aria-label="关闭"]').click(); await flushPromises()
    assert.ok(dialog())
    finish({ username: 'River', plainPassword: 'fixture-only' })
    await flushPromises()
    assert.equal(dialog().querySelector('input[readonly]').value, 'fixture-only')
    submit(); await flushPromises()
    assert.equal(dialog(), null)
    await f.wrapper.get('[aria-label="删除账户 River"]').trigger('click')
    assert.equal(writes().length, 1)
    submit(); await flushPromises()
    assert.equal(dialog().querySelector('[role="alert"]').textContent, '删除失败')
    cancel(); await flushPromises()
    await f.wrapper.findAll('.directory-tabs button')[1].trigger('click')
    await f.wrapper.get('[aria-label="删除预设 夜班"]').trigger('click')
    assert.match(dialog().textContent, /已授权账户/)
    cancel(); await flushPromises()
    assert.equal(writes().length, 2)
    assert.equal(confirm.mock.calls.length, 0)
  } finally { f.wrapper.unmount() }
})

test('balance visual: money is denominated in summary, backpack, source and tooltip while raw amounts stay intact', async () => {
  const record = { itemId: 71, itemName: '铜币', detail: '物品：铜币；ID：71；前缀：0；净变化：+1000000（铜币当量）；来源：背包/装备/银行槽 4：-10203；背包/装备/银行槽 99：+1010203；结算：结束' };
  const f = fixture(views.ItemBalanceVisual, () => ({}), { record });
  try {
    const tile = f.wrapper.find('[data-slot="4"] .delta-tile');
    assert.match(tile.attributes('aria-label'), /−1 金币 2 银币 3 铜币/);
    assert.match(tile.find('img').attributes('src'), /Item_73.png$/);
    assert.equal(tile.find('.delta-stack').text(), '1…');
    assert.ok(f.wrapper.find('.bag-changes').text().includes('−1 金币 2 银币 3 铜币'));
    assert.ok(f.wrapper.find('.source-card').text().includes('+1 铂金币 1 金币 2 银币 3 铜币'));
    assert.equal(f.wrapper.find('.raw-balance-detail p').text(), record.detail);
    await f.wrapper.setProps({ summary: true });
    assert.match(f.wrapper.find('.balance-summary').text(), /钱币净变化.*\+1 铂金币/s);
    assert.match(f.wrapper.find('img').attributes('src'), /Item_74.png$/);
    assert.doesNotMatch(f.wrapper.text(), /1000000|堆叠/);
  } finally { f.wrapper.unmount(); }
});

test('overview shows 12 live over 9 sampled, retains the peak, and respects server time, gaps and server switches', async () => {
  const originalInterval = globalThis.setInterval
  const originalClear = globalThis.clearInterval
  let tick, f
  globalThis.setInterval = (fn, ms) => { if (ms === 10000) tick = fn; return Symbol() }
  globalThis.clearInterval = () => {}
  let live = 12, sampled = 9, stamp = 2026121918
  const names = n => Array.from({length:n}, (_,i) => i === 0 ? 'Red Fox' : 'P' + i)
  try {
    f = fixture(views.Overview, url => {
      if (url.includes('/status')) return {playercount: live, players:names(live)}
      if (url.includes('/hourly')) return {
        server_hour_ts: stamp,
        hours: url.endsWith('2026-12-19') ? [
          { hour_ts: 2026121916, online_players: [], count:0, legacy:false },
          { hour_ts: 2026121918, online_players: names(sampled), count:sampled, legacy:false },
        ] : [],
      }
      return {total:0, bans:[], ranking:[], Bosses:[]}
    })
    await flushPromises()
    assert.equal(f.wrapper.get('input[type="date"]').element.value,'2026-12-19')
    const points = () => f.wrapper.findAll('.bar-target')
    assert.equal(points().length,19)
    assert.match(points()[16].attributes('aria-label'), /0 人在线/)
    assert.match(points()[17].attributes('aria-label'), /暂无采样/)
    assert.match(points()[18].attributes('aria-label'), /12 人在线/)
    assert.equal(f.wrapper.get('.peak b').text(), '12')
    await points()[18].trigger('focus')
    assert.equal(document.document.querySelector('.tooltip-count').textContent,'12人在线')
    assert.match(document.document.querySelector('.tooltip-ids').textContent,/Red Fox/)
    live = 4
    tick(); await flushPromises()
    assert.equal(f.wrapper.get('.peak b').text(), '12')
    sampled = 14
    tick(); await flushPromises()
    assert.equal(f.wrapper.get('.peak b').text(), '14')
    live = 2; sampled = 1
    f.host.state.serverId = 'beta'
    await flushPromises()
    assert.equal(f.wrapper.get('.peak b').text(), '2')
    stamp = 2026122000
    live = 1
    tick(); await flushPromises()
    assert.equal(f.wrapper.get('input[type="date"]').element.value,'2026-12-20')
    assert.equal(f.wrapper.get('.peak b').text(), '1')
    await f.wrapper.get('input[type="date"]').setValue('2026-12-18')
    await flushPromises()
    assert.equal(f.wrapper.find('.peak').exists(), false)
    assert.match(f.wrapper.text(),/当天暂无在线记录/)
  } finally {
    f?.wrapper.unmount()
    globalThis.setInterval = originalInterval
    globalThis.clearInterval = originalClear
  }
})
