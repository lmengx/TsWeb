import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { OperationAudit } from '../../base/operation-audit.js'
import { createAuditService } from '../../base/audit-events.js'
import { beginProtectionAudit, planChanges } from '../audit.js'
import { initial } from '../penalties.js'
import { itemPlanRequest } from '../item-plans.js'

const dict = { 74: { chinese: '铂金币' }, 75: { chinese: '坠落之星' } }
const server = { id: 'one' }
const ctx = { get: () => ({ load: async () => ({ dict }) }) }
const event = 'anti-cheat.post.anticheat.'
const item = (target, limit, stage = '', action = 'tier:severe') => ({
  target,
  limit,
  stage,
  action,
  duration: 1440,
  command: '',
})
const plan = (name, rules) => ({ name, enabled: true, cover: 75, rules })
const original = {
  settings: { enabled: true, interval: 4, held: true, auto: true, confiscate: true },
  groups: {},
  plans: [
    plan('原版开荒 Boss 物品', [item(74, 9999, '', '记录')]),
    plan('超量物品', [item(74, 9998), item(75, 500, '史莱姆王'), item(75, 2000, '骷髅王', 'tier:item')]),
  ],
}
async function start(action, body = {}, query = {}, context = ctx) {
  const req = { body, query }
  const hook = createAuditService({}).request(req, event + action)
  await beginProtectionAudit(context, server, req)
  return { req, hook }
}

test('按方案隔离相同物品，删除星星两条与铂金币记录，保留另一条铂金币', async () => {
  const { req, hook } = await start('item.config', {}, { plans: '1' })
  const next = structuredClone(original)
  next.plans[0].rules = []
  next.plans[1].rules.length = 1
  req.auditPlans(original, next)
  const d = hook.finish()
  assert.equal(d.state, 'confirmed')
  assert.deepEqual(
    d.changes.map((x) => x.kind),
    ['remove', 'remove', 'remove'],
  )
  assert.match(d.changes[0].label, /原版开荒 Boss 物品.*#74 铂金币/)
  assert.match(d.changes[0].before, /9999.*记录/)
  assert.match(d.changes[1].label, /超量物品.*#75 坠落之星.*史莱姆王/)
  assert.match(d.changes[2].before, /2000.*物品或弹幕违规/)
  assert.doesNotMatch(JSON.stringify(d), /9998/)
})

test('停用方案、命令、时期、排序、自定义组及弹幕伤害都能定位，命令不落盘', async () => {
  const { req } = await start('item.config', {}, { plans: '1' })
  const a = structuredClone(original)
  a.plans[0].enabled = false
  Object.assign(a.plans[0].rules[0], { action: '触发命令', command: '/bc PRIVATE_A' })
  const b = structuredClone(a)
  b.plans[0].rules[0].command = '/bc PRIVATE_B'
  b.plans[1].rules.reverse()
  b.plans[1].rules[1].stage = '血肉墙'
  b.groups.my = { name: '测试组', ids: [75], icon: 75 }
  Object.assign(a.settings, { chest: true, drop: true })
  Object.assign(b.settings, { held: false, chest: false, drop: false })
  const result = JSON.stringify(planChanges(req.operationAudit, 'item', a, b, dict))
  for (const label of ['内容已更新', '测试组', '血肉墙', '顺序', '检测手持', '检测存箱', '检测丢弃']) assert.ok(result.includes(label))
  assert.doesNotMatch(result, /PRIVATE/)
  const c = {
    settings: { enabled: true, damageLimit: 10, damage: { action: '封禁', duration: 60 } },
    plans: [],
    groups: {},
  }
  const d = structuredClone(c)
  d.settings.damageLimit = 20
  d.settings.damage.action = 'tier:severe'
  assert.equal(planChanges(req.operationAudit, 'proj', c, d).length, 2)
})

test('分级处罚与手调次数通过实际回执确认，不记录模板原文和失败调整', async () => {
  const { req, hook } = await start('penalties')
  const a = initial()
  a[1].template = 'PRIVATE_A'
  const b = structuredClone(a)
  b[1].template = 'PRIVATE_B'
  b[1].levels[1].time = 200
  req.auditPolicies(a, b)
  const d = hook.finish()
  assert.equal(d.changes.length, 2)
  assert.doesNotMatch(JSON.stringify(d), /PRIVATE/)
  for (const failed of [true, false]) {
    const run = await start('penalties', { adjust: { player: '测试', id: 'severe', before: 1, count: 0 } })
    run.hook.result({ policies: a }, failed)
    const result = run.hook.finish()
    if (failed) assert.equal(result, undefined)
    else assert.deepEqual([result.changes[0].before, result.changes[0].after], [1, 0])
  }
})

test('旧接口只记录回读结果，重复阈值、分级、保护开关不丢失', async () => {
  const queue = [9999, 10000].map((stack) => ({
    限制列表: [
      {
        进度: '始终生效',
        限制物品: [
          { id: 74, stack, method: 'tier:item' },
          { id: 74, stack: 9998, method: 'tier:severe' },
        ],
      },
    ],
  }))
  const context = { ...ctx, tshock: { fetchFor: async () => ({ ok: true, data: { config: queue.shift() } }) } }
  for (const [action, field] of [
    ['item.config', '铂金币'],
    ['bugfix.set', '宝箱修复'],
    ['item.abuse.set', '每秒丢弃上限'],
  ]) {
    const run = await start(action, {}, {}, context)
    await run.req.finishProtectionAudit()
    const result = run.hook.finish()
    assert.equal(result.state, 'observed')
    assert.equal(result.changes.length, 1)
    assert.ok(result.changes[0].label.includes(field))
    if (action === 'item.config') queue.push({ chestFix: true }, { chestFix: false })
    else queue.push({ dropsPerSecond: 10 }, { dropsPerSecond: 15 })
  }
})

test('保存冲突、游戏端回读不符不能生成成功记录', async () => {
  const { req, hook } = await start('item.config', {}, { plans: '1' })
  const store = { serial: (fn) => fn(), read: () => ({ presets: [] }), write: () => assert.fail('no commit') }
  const read = () => ({
    启用: true,
    自动扫描: true,
    扫描间隔: 4,
    实时审查手持物品: true,
    没收违禁物品: true,
    限制列表: [],
  })
  const { revision } = await itemPlanRequest(store, 'one', read, () => {})
  for (const token of ['stale', revision])
    await assert.rejects(
      itemPlanRequest(store, 'one', read, () => {}, { revision: token, workspace: original }, req.auditPlans),
      /其他窗口|不一致/,
    )
  assert.equal(hook.finish(), undefined)
})

test('批量变更超过 100 项，落盘、重启查询、按操作人和最后一条物品搜索仍为一个事件', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'ac-audit-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new OperationAudit(root)
  const service = createAuditService(store)
  const rows = Array.from({ length: 205 }, (_, i) => item(i + 100, 500))
  rows.push(item(75, 2000, '骷髅王'))
  const changes = planChanges(
    service,
    'item',
    { ...original, plans: [] },
    { ...original, plans: [plan('导入', rows)] },
    dict,
  )
  await service.record({
    event: event + 'item.config',
    actor: '测试管理员',
    serverId: 'one',
    state: 'confirmed',
    changes,
  })
  const other = new OperationAudit(root)
  const response = await other.query({ actor: '测试管理员', serverId: 'one', q: '坠落之星', change: 'changed' })
  assert.equal(response.total, 1)
  assert.equal(response.invalidLines, 0)
  assert.deepEqual(
    response.rows[0].details.changes.map((c) => c.label),
    changes.map((c) => c.label),
  )
  const file = await readFile(path.join(store.dir, (await readdir(store.dir))[0]), 'utf8')
  assert.equal(file.trim().split('\n').length, 3)
})

test('内置组只显示真正移除的成员，恢复默认时反向显示', async () => {
  const { builtIn } = await import('../item-plan-data.js')
  const next = structuredClone(original)
  next.groups.crates = structuredClone(builtIn.crates)
  const id = next.groups.crates.ids.pop()
  const { req } = await start('item.config', {}, { plans: '1' })
  for (const [before, after, kind] of [
    [original, next, 'remove'],
    [next, original, 'add'],
  ]) {
    const changes = planChanges(req.operationAudit, 'item', before, after, dict)
    const members = changes.filter((c) => c.field.includes('.member.'))
    assert.equal(members.length, 1)
    assert.equal(members[0].kind, kind)
    assert.ok(members[0].label.includes('#' + id))
  }
})

test('预设写入成功但游戏服应用失败时不把预设选中状态写为已生效', async () => {
  const old = { name: '旧预设', config: { 启用: false, 限制列表: [] } }
  const next = { name: '新预设', config: { 启用: true, 限制列表: [] } }
  const run = await start('presets.apply', { kind: 'item' }, {}, ctx)
  run.req.auditPreset(old, next, old.name, next.name)
  run.hook.result({ status: 502 }, true)
  const result = run.hook.finish()
  assert.equal(result.state, 'partial')
  assert.equal(result.changes.length, 1)
  assert.equal(result.changes[0].after, true)
})

test('跨类别下发默认配置分别标记成功与失败，保留已生效的变更', async () => {
  let enabled = false
  const run = await start(
    'apply.defaults',
    { item: true, proj: true },
    {},
    {
      ...ctx,
      tshock: {
        fetchFor: async () => ({ ok: true, data: { 启用: enabled, 限制列表: [] } }),
      },
    },
  )
  enabled = true
  await run.req.finishProtectionAudit({ item: { status: 'ok' }, proj: { status: 'error' } })
  const result = run.hook.finish()
  assert.equal(result.state, 'partial')
  assert.equal(result.changes.length, 1)
  assert.equal(result.changes[0].field, 'item.启用')
})
