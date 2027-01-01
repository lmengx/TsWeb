import test from 'node:test'
import assert from 'node:assert/strict'
import { Worker, isMainThread, workerData } from 'node:worker_threads'
import { once } from 'node:events'
import { CenterCoordinator } from '../../plugins/dimensions/center-service.js'

async function fixture(mode = 'shared', kind = 'proxy') {
  const { management } = await import('../admin.mjs')
  const target = { id: 'a', serverId: 'one', sscMode: mode, archiveGroupId: mode === 'shared' ? 'group' : '' }
  const events = []
  const service = {
    ctx: { paths: { dataOf: () => '.' } },
    state: { config: { identity: { enabled: true }, targets: [target] } },
    supervisor: {},
    async remote(id, route, body) {
      assert.equal(id, 'one')
      assert.equal(route, '/data/dimensions/session/flush')
      events.push('flush:' + body.kick)
      if (mode === 'local') return { local: { ...session, serverId: id, localId: 5, digest: 'a'.repeat(64) } }
      return { revision: 0, data: { hp: 123 } }
    },
    async ackArchive() {
      assert.equal(center.archive('group', id).data.hp, 123)
      events.push('ack')
    },
  }
  const accounts = new CenterCoordinator(service)
  const { center } = accounts
  center.storage = { commit: async () => {}, removeJournal: async () => {} }
  center.atomicWrite = async () => {}
  const { id } = await center.create({ name: 'Ada' })
  await center.map('one', id, 5)
  const session = { sessionId: 'login', targetId: 'a', accountId: id, kind, fence: 3 }
  center.sessions.set(id, session)
  const state = { targetId: 'a', fence: 3 }
  accounts.observations = new Map(kind === 'proxy' ? [['login', state]] : [])
  const meta = { networkReady: true, preparing: false }
  const client = { connected: true, ingame: true, socket: {}, server: { socket: { writable: true } } }
  const runtime = {
    clients: new Map([['login', client]]),
    meta: () => meta,
    setSessionBans() {},
    kick: (sid) => events.push('kick:' + sid),
    disconnect: () => events.push('disconnect'),
  }
  const barrier = async ({ sessionId }, closing) => {
    assert.equal(sessionId, 'login')
    assert.equal(closing, true)
    assert.equal(meta.preparing, true)
    events.push('barrier')
  }
  const manage = management(service, accounts, runtime, [], barrier)
  const update = (body, actor = { usergroup: 'superadmin' }) =>
    manage({ actor, action: 'accounts.update', body: { id, ...body } })
  return { center, id, update, events, state, meta, session, service, accounts, manage }
}

const checks = {
  async '已停用路由可按原管理范围读取和保存人数设置，已删除路由不可操作'() {
    const { service, manage } = await fixture()
    const actor = { dimensionGrant: true, serverIds: ['one'] }
    const read = { action: 'admission.read', body: { targetId: 'a' }, actor }
    const settings = { revision: 'c'.repeat(64), maxSlots: 42, reservedSlots: 1, serverFullReason: '已满' }
    const save = { action: 'admission.save', body: { ...settings, targetId: 'a' }, actor }
    const calls = []
    service.state.config.targets[0].enabled = false
    service.remote = async (id, route, body) => {
      assert.equal(id, 'one')
      assert.equal(route, '/data/dimensions/settings')
      calls.push(body)
      return settings
    }
    assert.deepEqual(await manage(read), settings)
    assert.deepEqual(await manage(save), settings)
    await assert.rejects(manage({ ...save, actor: { ...actor, serverIds: [] } }), /管理权限/)
    await assert.rejects(manage({ ...save, body: { ...save.body, maxSlots: 0 } }), /人数上限/)
    service.state.config.targets = []
    await assert.rejects(manage(read), /子服不存在/)
    assert.deepEqual(calls, [undefined, settings])
  },
  async '在线同名编辑及无名称编辑保留原会话'() {
    const { center, id, update, events, session } = await fixture()
    const { account } = await update({ name: 'Ada', group: 'vip' })
    assert.equal(account.group, 'vip')
    assert.equal((await update({ password: 'new-password' })).account.hasPassword, true)
    assert.equal(center.sessions.get(id), session)
    assert.deepEqual(events, [])
  },
  async '在线更名等待原服收包、共享角色提交、回执，最后结束入口会话'() {
    const { center, id, update, events, meta, state } = await fixture()
    const { account } = await update({ name: 'NewAda' })
    assert.equal(account.name, 'NewAda')
    assert.deepEqual(events, ['barrier', 'flush:false', 'ack', 'kick:login'])
    assert.equal(center.sessions.has(id), false)
    assert.equal(meta.preparing, false)
    assert.equal(state.maintenancePending, undefined)
  },
  async '独立角色交档凭证不符时保留原名及原会话等待复核'() {
    const { center, id, update, events, session, service } = await fixture('local')
    service.remote = async () => ({ local: { ...session, localId: 8, serverId: 'one' } })
    await assert.rejects(update({ name: 'NewAda' }), /离服存档未确认/)
    assert.equal(center.account(id).name, 'Ada')
    assert.equal(center.sessions.get(id), session)
    assert.deepEqual(events, ['barrier', 'disconnect'])
  },
  async '原服明确保留角色时改名失败且不结束会话'() {
    const { center, id, update, events, session, service, meta } = await fixture('local')
    service.remote = async () => { throw Object.assign(Error('配装未应用'), { sourceRetained: true }) }
    await assert.rejects(update({ name: 'NewAda' }), /配装未应用/)
    assert.equal(center.account(id).name, 'Ada')
    assert.equal(center.sessions.get(id), session)
    assert.equal(meta.preparing, false)
    assert.deepEqual(events, ['barrier'])
  },
  async '直连改名由子服关闭旧会话并确认本地角色'() {
    const { center, id, update, events } = await fixture('local', 'direct')
    await update({ name: 'NewAda' })
    assert.equal(center.account(id).name, 'NewAda')
    assert.equal(center.sessions.has(id), false)
    assert.deepEqual(events, ['flush:true'])
  },
  async '越出管理范围、非法名称、冲突名称和未关箱子均不触发交档'() {
    const { center, id, update, events, state } = await fixture()
    await center.create({ name: 'Used' })
    await assert.rejects(update({ name: 'NewAda' }, { dimensionGrant: true, serverIds: [] }), /管理权限/)
    await assert.rejects(update({ name: '*' }), /用户名被拒绝/)
    await assert.rejects(update({ name: 'Used' }), /已被占用/)
    state.chest = 0
    await assert.rejects(update({ name: 'NewAda' }), /关闭箱子/)
    assert.equal(center.account(id).name, 'Ada')
    assert.deepEqual(events, [])
  },
}

// admin.mjs imports the replicated clock and effects, which run in workers.
if (isMainThread) {
  for (const name of Object.keys(checks)) test(name, async () => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { name, started: Date.now() } })
    assert.deepEqual(await once(worker, 'exit'), [0])
  })
} else await checks[workerData.name]()
