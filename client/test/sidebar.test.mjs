import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PluginManager } from '../core/plugin-manager.js';
import { sidebarDefinition, sidebarTree, pageSidebar, activeSidebarKey } from '../core/sidebar.js';
import { SYSTEM_NAV_ORDER } from '../../plugins/web/navigation-model.js';

const group = (owner, id, extra = {}) => sidebarDefinition(owner, { id, type: 'group', title: id, section: 'server', ...extra });
const page = (owner, id, extra = {}) => ({ owner, id, key: `${owner}:${id}`, title: id, path: `/s/${owner}-${id}`, section: 'server', component: {}, ...extra });
const manifest = name => ({ name, enabled: true, clientApi: 2, client: '/' + name });

test('dimensions uses standard server navigation ordering and permission filtering', () => {
  const dimensions = page('dimensions', 'dimensions', { path: '/b/dimensions', sidebar: { order: -100 } });
  const overview = page('host', 'overview');
  const tree = sidebarTree([], [overview, dimensions]);
  assert.equal(tree[0].key, 'dimensions:dimensions');
  assert.equal(tree[0].section, 'server');
  assert.equal(tree[0].route.path, '/b/dimensions');
  assert.equal(tree.filter(node => node.key === 'dimensions:dimensions').length, 1);
  assert.equal(sidebarTree([], [overview, dimensions], {}, p => p.owner !== 'dimensions').some(node => node.key === 'dimensions:dimensions'), false);
});

test('插件市场固定排在后端设置最上方', () => {
  const market = page('market', 'market', { section: 'backend', sidebar: { order: SYSTEM_NAV_ORDER.MARKET } });
  const accounts = page('host', 'accounts', { section: 'backend', sidebar: { order: SYSTEM_NAV_ORDER.ACCOUNTS } });
  const backendPlugin = page('example', 'settings', { section: 'backend' });
  assert.equal(sidebarTree([], [accounts, backendPlugin, market])[0].key, 'market:market');
});
const makeManager = importModule => {
  const registry = { pages: [], sidebar: [], sections: [], columns: [], overviewPanels: [] }, errors = [], routes = new Set();
  const manager = new PluginManager({ registry, importModule, loadStyle: async () => () => {},
    context: { addRoute: page => { routes.add(page.key); return () => routes.delete(page.key); } },
    onError: (owner, error) => errors.push([owner, error.message]),
  });
  return { registry, manager, errors, routes };
};

test('shared groups are deduplicated and survive owner removal without losing administrator moves', async () => {
  const f = makeManager(async url => ({ default(ctx) {
    ctx.page(page(url.slice(1), 'logs', { sidebar: false }));
    const parent = ctx.navigation.ensureGroup({ key: 'shared:more-plugins', title: 'ignored' });
    ctx.navigation.link({ id: 'logs', page: 'logs', parent });
  } }));
  const tree = config => sidebarTree(f.registry.sidebar, f.registry.pages, config);
  await f.manager.sync([manifest('a'), manifest('b')]);
  assert.equal(tree()[0].key, 'shared:more-plugins');
  assert.equal(tree()[0].title, '更多插件');
  assert.equal(tree()[0].children.length, 2);
  const layout = { schema: 2, revision: 0, nodes: { 'custom:group': { type: 'group', title: '常用', parent: null } }, overrides: { 'a:logs': { parent: 'custom:group' }, 'shared:more-plugins': { title: '扩展' } }, childrenOrder: {} };
  assert.equal(tree(layout).find(n => n.key === 'custom:group').children[0].key, 'a:logs');
  await f.manager.sync([manifest('b')]);
  assert.equal(tree()[0].children.length, 1);
  await f.manager.sync([manifest('b'), manifest('a')]);
  assert.equal(tree(layout).find(n => n.key === 'custom:group').children[0].key, 'a:logs');
  assert.equal(tree(layout).find(n => n.key === 'shared:more-plugins').title, '扩展');
  await f.manager.clear();
  assert.equal(f.registry.sidebar.length, 0);
  assert.deepEqual(f.errors, []);
});

test('visibility and sibling order apply globally without changing routes or permission filtering', () => {
  const pages = [page('a', 'one'), page('b', 'one'), page('b', 'hidden', { hidden: true })];
  const entries = pages.map(pageSidebar);
  assert.deepEqual(sidebarTree(entries, pages).map(n => n.key), ['a:one', 'b:one']);
  const config = { schema: 2, overrides: { 'b:one': { order: -10 }, 'b:hidden': { visible: true }, 'a:one': { visible: false } } };
  assert.deepEqual(sidebarTree(entries, pages, config).map(n => n.key), ['b:one', 'b:hidden']);
  assert.equal(pages[0].path, '/s/a-one');
  assert.deepEqual(sidebarTree(entries, pages, config, p => p.id !== 'hidden').map(n => n.key), ['b:one']);
  assert.equal(activeSidebarKey(page('b', 'detail', { navId: 'one' })), 'b:one');
  assert.equal(pageSidebar(page('a', 'detail', { path: '/s/players/:username' })), null);
  assert.equal(pageSidebar(page('a', 'one', { sidebar: false })), null);
});

test('hidden groups hide all children; cycles and wrong sections safely fall back to root', () => {
  const pages = [page('a', 'one', { sidebar: { parent: 'tools' } })];
  const entries = [group('a', 'tools'), pageSidebar(pages[0])];
  assert.equal(sidebarTree(entries, pages, { schema: 2, overrides: { 'a:tools': { visible: false }, 'a:one': { visible: true } } }).length, 0);
  assert.equal(sidebarTree(entries, pages, {}, undefined, true)[0].children.length, 1);
  const cycles = [group('a', 'one', { parent: 'b:two' }), group('b', 'two', { parent: 'a:one' }), group('c', 'three', { section: 'backend', parent: 'a:one' })];
  const all = sidebarTree(cycles, [], {}, undefined, true);
  assert.equal(all.length, 3);
  assert.ok(all.every(n => n.parentKey === null));
});

test('duplicate or invalid sidebar registrations roll back only their owning plugin', async () => {
  const f = makeManager(async url => ({ default(ctx) {
    ctx.page(page(url.slice(1), 'one'));
    if (url === '/bad') ctx.sidebar({ id: 'broken', title: 'broken', type: 'group' });
    if (url === '/duplicate') ctx.sidebar({ id: 'one', title: 'one', type: 'group', section: 'server' });
  } }));
  await f.manager.sync([manifest('good'), manifest('bad'), manifest('duplicate')]);
  assert.deepEqual(f.registry.sidebar.map(n => n.key), ['good:one']);
  assert.deepEqual([...f.routes], ['good:one']);
  assert.equal(f.errors.length, 2);
});

test('equal default orders are stable across registration order; explicit global order still wins', () => {
  const pages = [page('z', 'logs'), page('a', 'logs')];
  const entries = pages.map(pageSidebar);
  const first = sidebarTree(entries, pages).map(n => n.key);
  const second = sidebarTree([...entries].reverse(), pages).map(n => n.key);
  assert.deepEqual(first, ['a:logs', 'z:logs']);
  assert.deepEqual(second, first);
  assert.deepEqual(sidebarTree(entries, pages, { schema: 2, overrides: { 'z:logs': { order: -1 } } }).map(n => n.key), ['z:logs', 'a:logs']);
});

test('multiple links keep one page, fixed backend pages ignore layout and custom links cannot expose them', () => {
  const pages = [page('a', 'logs'), page('system', 'settings', { section: 'backend' })];
  const layout = { schema: 2, revision: 0, nodes: {
    'custom:group': { type: 'group', title: '工具', parent: null },
    'custom:copy': { type: 'link', page: 'a:logs', parent: 'custom:group' },
    'custom:bad': { type: 'link', page: 'system:settings', parent: null },
  }, overrides: { 'system:settings': { visible: false, title: 'fake', parent: 'custom:group' } }, childrenOrder: {} };
  const tree = sidebarTree(pages.map(pageSidebar), pages, layout);
  assert.equal(tree.find(n => n.key === 'custom:group').children[0].page, 'a:logs');
  assert.ok(tree.some(n => n.key === 'a:logs'));
  assert.equal(tree.some(n => n.key === 'custom:bad'), false);
  assert.equal(tree.find(n => n.key === 'system:settings').title, 'settings');
  assert.equal(tree.find(n => n.key === 'system:settings').parentKey, null);
});

test('single-level layout promotes legacy nested groups and missing parents, without bypassing hidden groups', () => {
  const pages = [page('a', 'logs')];
  const entries = [group('a', 'parent'), group('a', 'child', { parent: 'parent' }), pageSidebar(pages[0])];
  const layout = { schema: 2, revision: 0, nodes: {}, overrides: { 'a:logs': { parent: 'a:child' } }, childrenOrder: {} };
  const tree = sidebarTree(entries, pages, layout);
  assert.equal(tree[0].key, 'a:child');
  assert.equal(tree[0].children[0].key, 'a:logs');
  layout.overrides['a:child'] = { visible: false };
  assert.equal(sidebarTree(entries, pages, layout).length, 0);
  const withoutParent = sidebarTree(entries.filter(e => e.key !== 'a:child'), pages, layout);
  assert.equal(withoutParent[0].key, 'a:logs');
});

test('explicit order wins, new entries append, and failed shared registration rolls back its contribution only', async () => {
  const pages = [page('a', 'one'), page('a', 'two'), page('a', 'three')];
  const layout = { schema: 2, revision: 0, nodes: {}, overrides: {}, childrenOrder: { '$root': ['a:two', 'a:one'] } };
  assert.deepEqual(sidebarTree(pages.map(pageSidebar), pages, layout).map(n => n.key), ['a:two', 'a:one', 'a:three']);
  const f = makeManager(async url => ({ default(ctx) {
    const parent = ctx.navigation.ensureGroup({ key: 'shared:more-plugins', title: '更多插件' });
    if (url === '/bad') throw Error('failed');
    ctx.page(page('good', 'logs', { sidebar: false }));
    ctx.navigation.link({ id: 'logs', page: 'logs', parent });
  } }));
  await f.manager.sync([manifest('good'), manifest('bad')]);
  assert.equal(f.registry.sidebar.filter(n => n.key === 'shared:more-plugins').length, 1);
  assert.equal(f.errors.length, 1);
  await f.manager.clear();
});
