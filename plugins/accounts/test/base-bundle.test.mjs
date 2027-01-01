import test from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import { AccessControl } from '../access-control.js'
import base from '../../base/access.js'
import web from '../../web/access.js'
import servers from '../../servers/access.js'
import onlineStats from '../../online-stats/access.js'

test('base-only bundle exposes overview and player management without online-statistics', () => {
  const access = new AccessControl({ canAccessServer: (_user, id) => id === 'game', serverExists: id => id === 'game' })
  const mount = (contract, ctx) => {
    const app = access.policyApp(express(), contract, ctx)
    for (const action of contract.actions) app[action.method.toLowerCase()](action.path, () => {})
  }
  for (const contract of [base, web, servers]) mount(contract)
  const admin = { usergroup: 'superadmin' }
  for (const role of ['superadmin', 'admin']) {
    const context = access.context({ usergroup: role }, 'game')
    for (const feature of ['web:overview', 'base:players', 'base:player-detail', 'base:terminal', 'base:groups'])
      assert.equal(context.features[feature], true, `${role} ${feature}`)
  }
  assert.equal(access.context(admin, 'game').actions['online-stats.get.online.stats.hourly'], undefined)
  const viewer = { usergroup: 'subadmin', serverPermissions: { game: ['web.ui.overview'] } }
  const overview = access.context(viewer, 'game')
  assert.equal(overview.features['web:overview'], true)
  assert.equal(overview.features['base:terminal'], false)
  assert.equal(overview.actions['base.get.base.chat'], true)
  assert.equal(access.context(viewer, 'other').actions['base.get.base.chat'], false)
  for (const id of ['servers.get.servers.id.console.logs', 'servers.get.servers.id.console.history',
    'servers.post.servers.id.command', 'servers.post.servers.id.broadcast', 'base.get.base.worlds'])
    assert.equal(overview.actions[id], false, id)
  assert.equal(access.context({ usergroup: 'subadmin' }, 'game').features['base:players'], false)
  assert.equal(access.context({ usergroup: 'admin' }, 'other').features['base:players'], false)
  let dispose
  mount(onlineStats, { effect: fn => { dispose = fn() } })
  assert.equal(access.context(admin, 'game').actions['online-stats.get.online.stats.hourly'], true)
  dispose()
  const after = access.context(admin, 'game')
  assert.equal(after.actions['online-stats.get.online.stats.hourly'], undefined)
  assert.equal(after.features['web:overview'], true)
  assert.equal(after.features['base:players'], true)
})
