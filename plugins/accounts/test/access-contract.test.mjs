import test from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import { AccessControl, policyChecked } from '../access-control.js'
import qqContract from '../../qq-serve/access.js'

const action = {
  id: 'fixture.read',
  method: 'GET',
  path: '/api/fixture',
  module: 'fixture.module',
  scope: 'global',
}
const feature = {
  id: 'fixture:page',
  module: 'fixture.module',
  requires: ['fixture.read'],
}
const contract = {
  version: 2,
  owner: 'fixture',
  modules: [
    {
      id: 'fixture.module',
      permission: 'fixture.module',
      title: 'Fixture module',
      roles: ['admin'],
      scope: 'global',
      requires: ['fixture.read'],
    },
  ],
  actions: [action],
  features: [feature],
}
const user = { usergroup: 'subadmin', globalPermissions: [] }

test('a declared page stays unavailable until every real API is mounted and authorized', () => {
  const access = new AccessControl({ canAccessServer: () => true })
  const app = access.policyApp(express(), contract)
  assert.equal(access.context(user).features['fixture:page'], false)
  app.get('/api/fixture', (_req, res) => res.json({ ok: true }))
  assert.equal(
    access.context(user).features['fixture:page'],
    false,
    'an ungranted module cannot expose its page',
  )
  const extra = { ...user, globalPermissions: ['fixture.module'] }
  assert.equal(access.context(extra).features['fixture:page'], true)
  assert.equal(access.context(extra).actions['fixture.read'], true)
  assert.throws(() => app.post('/api/missing', () => {}), /未声明/)
  assert.throws(() => app.get('/api/fixture', () => {}), /重复/)
})

test('one QQ module grants its page, binding controls, column and all required APIs; individual API grants are rejected', () => {
  const access = new AccessControl({ canAccessServer: () => true })
  const app = access.policyApp(express(), qqContract)
  for (const action of qqContract.actions)
    app[action.method.toLowerCase()](action.path, () => {})
  const account = { ...user, globalPermissions: ['qq-bind.ui.qq-bind'] }
  const projection = access.context(account)
  for (const id of ['qq-bind:qq-bind', 'qq-bind:binding', 'qq-bind:qq'])
    assert.equal(projection.features[id], true)
  // 合并契约下 qqContract 含四个模块；授权 qq-bind 模块只应打开它自己的动作
  const bindActions = qqContract.actions.filter(a => a.module === 'qq-bind.qq-bind')
  for (const action of bindActions)
    assert.equal(projection.actions[action.id], true)
  for (const action of qqContract.actions.filter(a => a.module !== 'qq-bind.qq-bind')) {
    assert.equal(projection.actions[action.id], false, `未授权的模块动作不应被打开: ${action.id}`)
  }
  assert.equal(access.context(user).features['qq-bind:qq-bind'], false)
  assert.throws(
    () => access.validateGrants(['qq-bind.post.qq.bind.lookup']),
    /权限/,
  )
  assert.equal(
    access.context({
      ...user,
      globalPermissions: ['qq-bind.post.qq.bind.lookup'],
    }).actions['qq-bind.post.qq.bind.lookup'],
    false,
  )
  assert.equal('actions' in access.catalog(), false)
  // 合并后 QQ 契约含四个模块（模式/台账/官方/OneBot），目录条数与契约一致即可
  assert.equal(access.catalog().modules.length, qqContract.modules.length)
})

test('disposal removes capability projections and denies retained old routes; a fresh contract can mount again', async (t) => {
  let dispose
  const access = new AccessControl({
    canAccessServer: () => true,
    authenticateToken: async () => ({ usergroup: 'admin' }),
  })
  const raw = express()
  const app = access.policyApp(raw, contract, {
    effect: (register) => {
      dispose = register()
    },
  })
  app.get('/api/fixture', (_req, res) => res.json({ ok: true }))
  const http = raw.listen(0, '127.0.0.1')
  await new Promise((resolve) => http.once('listening', resolve))
  t.after(() => new Promise((resolve) => http.close(resolve)))
  const url = `http://127.0.0.1:${http.address().port}/api/fixture`
  assert.equal((await fetch(url)).status, 200)
  dispose()
  assert.equal(access.context(user).features['fixture:page'], undefined)
  assert.equal((await fetch(url)).status, 503)
  assert.throws(() => app.get('/api/fixture', () => {}), /失效/)
  assert.doesNotThrow(() => access.policyApp(express(), contract))
})

test('duplicate names, duplicate HTTP routes and unsupported contract versions fail before mounting', () => {
  const access = new AccessControl({ canAccessServer: () => true })
  access.policyApp(express(), contract)
  assert.throws(
    () => access.policyApp(express(), { ...contract, owner: 'other' }),
    /重复/,
  )
  assert.throws(
    () =>
      access.policyApp(express(), {
        version: 2,
        owner: 'other',
        modules: [
          {
            ...contract.modules[0],
            id: 'other.module',
            permission: 'other.module',
          },
        ],
        actions: [{ ...action, id: 'other.read', module: 'other.module' }],
        features: [],
      }),
    /API/,
  )
  assert.throws(
    () => access.policyApp(express(), { ...contract, version: 99 }),
    /契约/,
  )
})

test('route and page declarations cannot reintroduce independent permissions or roles', () => {
  for (const override of [
    { permission: 'fixture.read' },
    { roles: ['custom'] },
    { module: 'missing' },
  ]) {
    const access = new AccessControl({ canAccessServer: () => true })
    assert.throws(
      () =>
        access.policyApp(express(), {
          ...contract,
          actions: [{ ...action, ...override }],
        }),
      /必须引用模块/,
    )
  }
  const access = new AccessControl({ canAccessServer: () => true })
  assert.throws(
    () =>
      access.policyApp(express(), {
        ...contract,
        features: [{ ...feature, permission: 'fixture.page' }],
      }),
    /必须引用模块/,
  )
})

test('a successful gate cannot be reused for another principal or authorization revision', async (t) => {
  const access = new AccessControl({
    canAccessServer: () => true,
    authenticateToken: async () => ({
      username: 'manager',
      usergroup: 'admin',
      authorizationRevision: 1,
    }),
  })
  const raw = express()
  access.policyApp(raw, contract).get('/api/fixture', (req, res) => {
    assert.equal(policyChecked(req), true)
    req.user = { ...req.user, authorizationRevision: 2 }
    assert.equal(policyChecked(req), false)
    req.user = { ...req.user, authorizationRevision: 1, username: 'other' }
    assert.equal(policyChecked(req), false)
    res.json({ ok: true })
  })
  const http = raw.listen(0, '127.0.0.1')
  await new Promise((resolve) => http.once('listening', resolve))
  t.after(() => new Promise((resolve) => http.close(resolve)))
  assert.equal(
    (await fetch(`http://127.0.0.1:${http.address().port}/api/fixture`)).status,
    200,
  )
})
