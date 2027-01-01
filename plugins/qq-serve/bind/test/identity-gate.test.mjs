/**
 * 身份闸门测试：已绑定短路、已绑定 QQ 不参与竞争、竞争静默、表单写入
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { CorrespondenceEngine } from '../identity/correspond.js'
import { createIdentityGate, IDENTIFY_STATE } from '../identity/gate.js'
import { SubjectStore } from '../identity/store.js'

const OPENID = 'ABCDEF00ABCDEF00ABCDEF0000000001'
const GROUP_ID = '9000000002'

function onebot({ qq, messageId = 1, text = '注册 新角色', groupId = GROUP_ID }) {
  return {
    post_type: 'message',
    message_type: 'group',
    self_id: 9000000004,
    user_id: qq,
    group_id: Number(groupId),
    message_id: messageId,
    time: 1793000000,
    raw_message: text,
    message: [{ type: 'text', data: { text } }],
    sender: { user_id: qq, nickname: 'u', role: 'member' },
  }
}

function read({ text = '注册 新角色', messageId = 'R1', receivedAt = 1000, subject = OPENID } = {}) {
  return {
    platform: 'qq-official',
    botId: '9000000007',
    scene: 'group',
    sceneKey: OPENID,
    subject,
    subjectKind: 'openid',
    messageId,
    receivedAt,
    content: { text, attachmentCount: 0 },
    author: { role: 'member' },
    trust: 'platform-verified',
  }
}

function fakeLedger(rows = []) {
  const records = new Map(rows.map((r) => [r.username, { ...r }]))
  return {
    records,
    list: () => ({ rows: [...records.values()] }),
    getByQq: (qq) => [...records.values()].find((r) => String(r.qq) === String(qq)) || null,
    getByUsername: (n) => records.get(String(n)) || null,
    attachIdentity: async ({ username, identity }) => {
      const rec = records.get(username)
      if (!rec) throw new Error('no record')
      rec.identity = identity
      return rec
    },
    rebind: async ({ username, newQq }) => {
      const rec = records.get(username)
      if (!rec) throw new Error('no record')
      rec.qq = String(newQq)
      return rec
    },
  }
}

async function fixture({ ledgerRows = [], subjectRows = [], boundQq = [] } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'tsweb-gate-'))
  const subjects = new SubjectStore({ file: join(dir, 'subjects.json') })
  await subjects.load()
  for (const row of subjectRows) await subjects.bind(row)
  const ledger = fakeLedger(ledgerRows)
  for (const qq of boundQq) ledger.records.set(`bb-${qq}`, { username: `bb-${qq}`, qq })
  const engine = new CorrespondenceEngine({ now: () => 1000 })
  const gate = createIdentityGate({ engine, subjects, getLedger: () => ledger })
  return { dir, subjects, ledger, engine, gate, cleanup: () => rm(dir, { recursive: true, force: true }) }
}

test('openid 已登记 → 直接短路，不参与竞争、不消耗观测', async () => {
  const f = await fixture({
    ledgerRows: [{ username: '小明', qq: '10001' }],
    subjectRows: [{ platform: 'qq-official', botId: '9000000007', sceneKey: OPENID, subject: OPENID, qq: '10001', username: '小明' }],
  })
  try {
    // 故意放两条竞争观测：若走竞争会判歧义，短路则不受影响
    f.engine.observeOneBot(onebot({ qq: 10001, messageId: 1 }))
    f.engine.observeOneBot(onebot({ qq: 20002, messageId: 2 }))
    const result = await f.gate.identify(read(), { waitMs: 200 })
    assert.equal(result.state, IDENTIFY_STATE.KNOWN)
    assert.equal(result.qq, '10001')
    assert.equal(f.engine.buffered, 2, '短路时不应消耗观测')
  } finally {
    await f.cleanup()
  }
})

test('已绑定的 QQ 不参与竞争：别人的同秒同文不会把自己搅成歧义', async () => {
  const f = await fixture({
    ledgerRows: [{ username: '小明', qq: '10001' }],
    boundQq: ['77777'], // 77777 已绑定 → 从候选里排除
  })
  try {
    f.engine.observeOneBot(onebot({ qq: 77777, messageId: 1 })) // 已绑定者，参与竞争会被排除
    f.engine.observeOneBot(onebot({ qq: 20002, messageId: 2 })) // 未绑定者
    const result = await f.gate.identify(read(), { waitMs: 300 })
    assert.equal(result.state, IDENTIFY_STATE.VERIFIED)
    assert.equal(result.qq, '20002')
  } finally {
    await f.cleanup()
  }
})

test('两个未绑定者竞争 → ambiguous（调用方据此静默）', async () => {
  const f = await fixture()
  try {
    f.engine.observeOneBot(onebot({ qq: 30003, messageId: 1 }))
    f.engine.observeOneBot(onebot({ qq: 40004, messageId: 2 }))
    const result = await f.gate.identify(read(), { waitMs: 300 })
    assert.equal(result.state, IDENTIFY_STATE.AMBIGUOUS)
  } finally {
    await f.cleanup()
  }
})

test('框架没送来 → none（不算竞争）', async () => {
  const f = await fixture()
  try {
    const result = await f.gate.identify(read(), { waitMs: 150 })
    assert.equal(result.state, IDENTIFY_STATE.NONE)
  } finally {
    await f.cleanup()
  }
})

test('writeForm：角色原本无 QQ 时补写台账，并写主体登记', async () => {
  const f = await fixture({ ledgerRows: [{ username: '新角色', qq: '' }] })
  try {
    const written = await f.gate.writeForm(read(), { qq: '20002', username: '新角色', proof: 'verified-command' })
    assert.equal(written.ledger, true)
    assert.equal(written.subjects, true)
    assert.equal(f.ledger.getByUsername('新角色').qq, '20002')
    const row = f.subjects.get({ platform: 'qq-official', botId: '9000000007', sceneKey: OPENID, subject: OPENID })
    assert.equal(row.qq, '20002')
    assert.equal(row.proof, 'verified-command')
  } finally {
    await f.cleanup()
  }
})

test('writeForm：角色已有别的 QQ 时不覆盖', async () => {
  const f = await fixture({ ledgerRows: [{ username: '小明', qq: '10001' }] })
  try {
    const written = await f.gate.writeForm(read(), { qq: '20002', username: '小明' })
    assert.equal(written.ledger, false, '不得覆盖既有绑定')
    assert.equal(f.ledger.getByUsername('小明').qq, '10001')
  } finally {
    await f.cleanup()
  }
})

test('静默转移：已绑定 QQ 但无 openid 登记 → 静默补写', async () => {
  const f = await fixture({ ledgerRows: [{ username: '小明', qq: '10001' }] })
  try {
    f.engine.observeOneBot(onebot({ qq: 10001, text: '菜单' }))
    const result = await f.gate.silentLinkOpenid(read({ text: '菜单' }), { waitMs: 300 })
    assert.equal(result.linked, true)
    const row = f.subjects.get({ platform: 'qq-official', botId: '9000000007', sceneKey: OPENID, subject: OPENID })
    assert.equal(row.qq, '10001')
    assert.equal(row.proof, 'silent-menu-link')
  } finally {
    await f.cleanup()
  }
})

test('静默转移：未绑定的 QQ / 竞争 → 不写任何东西', async () => {
  const f = await fixture({ ledgerRows: [{ username: '小明', qq: '10001' }] })
  try {
    // 未绑定者
    f.engine.observeOneBot(onebot({ qq: 55555, text: '菜单', messageId: 1 }))
    const a = await f.gate.silentLinkOpenid(read({ text: '菜单' }), { waitMs: 200 })
    assert.equal(a.linked, false)
    // 竞争
    f.engine.observeOneBot(onebot({ qq: 10001, text: '菜单', messageId: 2 }))
    f.engine.observeOneBot(onebot({ qq: 10001, text: '菜单', messageId: 3 }))
    const b = await f.gate.silentLinkOpenid(read({ text: '菜单', messageId: 'R2' }), { waitMs: 200 })
    assert.equal(b.linked, false)
    assert.equal(f.subjects.size, 0)
  } finally {
    await f.cleanup()
  }
})

test('已绑定 QQ 单独出现时仍能被识别（第二档，不被排除）', async () => {
  const f = await fixture({ ledgerRows: [{ username: '小明', qq: '10001' }] })
  try {
    f.engine.observeOneBot(onebot({ qq: 10001, messageId: 1 }))
    const result = await f.gate.identify(read(), { waitMs: 300 })
    assert.equal(result.state, IDENTIFY_STATE.VERIFIED)
    assert.equal(result.qq, '10001')
    assert.equal(result.username, '小明')
  } finally {
    await f.cleanup()
  }
})

test('已完全绑定（openid 已登记）的 QQ 被硬排除，不参与竞争', async () => {
  const f = await fixture({
    ledgerRows: [{ username: '小明', qq: '10001' }],
    subjectRows: [{ platform: 'qq-official', botId: '9000000007', sceneKey: OPENID, subject: 'OTHEROPENID00000000000000000000000', qq: '10001', username: '小明' }],
  })
  try {
    // 10001 已完全绑定（别的 openid）→ 硬排除；剩下 20002 唯一 → 未绑定者胜出
    f.engine.observeOneBot(onebot({ qq: 10001, messageId: 1 }))
    f.engine.observeOneBot(onebot({ qq: 20002, messageId: 2 }))
    const result = await f.gate.identify(read({ subject: OPENID }), { waitMs: 300 })
    assert.equal(result.state, IDENTIFY_STATE.VERIFIED)
    assert.equal(result.qq, '20002')
  } finally {
    await f.cleanup()
  }
})

test('writeForm：把官方身份合并进台账记录（面板 complete 状态）', async () => {
  const f = await fixture({ ledgerRows: [{ username: '小明', qq: '10001' }] })
  try {
    const written = await f.gate.writeForm(read(), { qq: '10001', username: '小明', proof: 'verified-command' })
    assert.equal(written.identity, true)
    const rec = f.ledger.getByUsername('小明')
    assert.equal(rec.identity.provider, 'qq-official')
    assert.equal(rec.identity.subject, OPENID)
    assert.equal(rec.identity.appId, '9000000007')
    assert.equal(rec.qq, '10001', '数字 QQ 不被改动')
  } finally {
    await f.cleanup()
  }
})