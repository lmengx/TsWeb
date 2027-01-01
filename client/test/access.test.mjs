import test from 'node:test'
import assert from 'node:assert/strict'
import { PluginManager } from '../core/plugin-manager.js'

test('one backend projection controls routes, player extensions and panels through grants, server switches and revocation', async () => {
  let allowed = false,
    serverId = 'a',
    cleanupCount = 0
  const registry = {
      pages: [],
      sidebar: [],
      sections: [],
      columns: [],
      overviewPanels: [],
    },
    routes = new Set()
  const manager = new PluginManager({
    registry,
    loadStyle: async () => () => {},
    context: {
      canFeature: (id) => id === 'fixture:page' && allowed,
      accessSignature: () => `${serverId}:${allowed}`,
      addRoute: (page) => {
        routes.add(page.path)
        return () => routes.delete(page.path)
      },
    },
    importModule: async () => ({
      default: (ctx) => {
        const definition = {
          id: 'page',
          feature: 'fixture:page',
          component: {},
        }
        ctx.page({
          ...definition,
          path: '/s/fixture',
          title: 'Fixture',
          section: 'server',
        })
        ctx.playerSection(definition)
        ctx.playerColumn(definition)
        ctx.overviewPanel(definition)
        ctx.onDispose(() => cleanupCount++)
      },
    }),
  })
  const manifests = [
    { name: 'fixture', enabled: true, clientApi: 2, client: '/fixture.js' },
  ]
  await manager.sync(manifests)
  assert.equal(registry.pages.length, 0)
  assert.equal(routes.size, 0)
  allowed = true
  await manager.sync(manifests)
  for (const kind of ['pages', 'sections', 'columns', 'overviewPanels'])
    assert.equal(registry[kind].length, 1)
  assert.deepEqual([...routes], ['/s/fixture'])
  serverId = 'b'
  allowed = false
  await manager.sync(manifests)
  for (const kind of ['pages', 'sections', 'columns', 'overviewPanels'])
    assert.equal(registry[kind].length, 0)
  assert.equal(routes.size, 0)
  assert.equal(cleanupCount, 2)
  await manager.clear()
})

test('a plugin without an explicit feature reference cannot mount a page', async () => {
  const errors = [],
    registry = {
      pages: [],
      sidebar: [],
      sections: [],
      columns: [],
      overviewPanels: [],
    }
  const manager = new PluginManager({
    registry,
    loadStyle: async () => () => {},
    context: { canFeature: () => true },
    onError: (_name, error) => errors.push(error.message),
    importModule: async () => ({
      default: (ctx) =>
        ctx.page({ id: 'page', component: {}, path: '/s/fixture' }),
    }),
  })
  await manager.sync([
    { name: 'fixture', enabled: true, clientApi: 2, client: '/fixture.js' },
  ])
  assert.equal(registry.pages.length, 0)
  assert.match(errors[0], /未声明权限/)
})
