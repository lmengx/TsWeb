import { builtIn as itemGroups } from './item-plan-data.js?v=2.7.6'
import { projectileProfile } from './projectile-plan-data.js'

const paths = {
  item: '/data/anticheat/item-config/getitemconfig',
  proj: '/data/anticheat/proj-config/getprojconfig',
  bug: '/data/bugfix',
  abuse: '/data/anticheat/item-abuse',
}
const names = {
  enabled: '防护总开关',
  chestFix: '宝箱修复',
  minionLimit: '仆从上限',
  bossSummonConditions: 'Boss 召唤条件',
  mapRevealDetection: '地图揭示检测',
  autoBuildDetection: '自动建造检测',
  particleBlacklistKick: '粒子黑名单踢出',
  particleWhitelistReview: '粒子白名单复核',
  lightning: '闪电防护',
  multiChest: '多箱保护',
  itemFlood: '物品刷屏',
  dropRateLimit: '丢弃限流',
  fishingReelLimit: '钓鱼收杆限流',
  rangeViolationThreshold: '越界阈值',
  rangeDistanceTiles: '距离限制',
  dropsPerSecond: '每秒丢弃上限',
  luckyCoinDropsPerSecond: '每秒钱币上限',
  fishingReelIntervalMs: '收杆间隔',
  启用: '启用',
  伤害上限: '伤害上限',
  伤害封禁分钟: '伤害封禁分钟',
  自动扫描: '自动扫描',
  实时审查手持物品: '实时审查手持物品',
  检测存箱: '检测存箱',
  检测丢弃: '检测丢弃',
  扫描间隔: '扫描间隔',
  没收违禁物品: '没收违禁物品',
}
function sections(id, body) {
  if (id.endsWith('bugfix.set')) return ['bug']
  if (id.endsWith('abuse.set')) return ['abuse']
  if (id.endsWith('proj.config')) return ['proj']
  if (id.endsWith('item.config')) return ['item']
  if (id.endsWith('presets.apply') || id.endsWith('reset.defaults'))
    return [body.kind === 'item' ? 'item' : 'proj']
  if (id.endsWith('enable') || id.endsWith('apply.defaults'))
    return ['item', 'proj'].filter((k) => body[k] || typeof body[k + 'Enabled'] === 'boolean')
  return []
}

const noun = (kind) => ({ item: '物品', proj: '弹幕', bug: '漏洞防护', abuse: '滥用防护' })[kind]
const methods = {
  ban: '封禁',
  kick: '踢出',
  log: '记录',
  'tier:item': '物品或弹幕违规',
  'tier:severe': '严重违规',
  'tier:friendly': '友好提醒',
  'tier:broadcast': '广播盒违规',
}
function method(value) {
  if (Object.hasOwn(methods, value)) return methods[value] + (value.startsWith('tier:') ? ' (' + value + ')' : '')
  if (/^tier:[a-z0-9_-]+$/.test(value)) return value
  return ['记录', '警告', '踢出', '封禁', '永久封禁'].includes(value) ? value : '触发命令'
}

// Private strings exist only for the lifetime of this comparison. Never send their contents or hashes to Base.
const hidden = new WeakMap()
function fields() {
  const data = { result: Object.create(null), labels: Object.create(null) }
  hidden.set(data, new Map())
  return data
}
function put(data, key, label, value, privateText) {
  if (value == null) return
  data.labels[key] = label
  data.result[key] = value
  if (privateText) hidden.get(data).set(key, privateText)
}
function compare(audit, a, b, complete = true) {
  const changes = audit.compare(a?.result, b.result, { ...a?.labels, ...b.labels }, { complete })
  if (a) {
    const changed = new Map(changes.map((c) => [c.field, c]))
    for (const [key, value] of hidden.get(b)) {
      if (!hidden.get(a).has(key) || value === hidden.get(a).get(key)) continue
      const after = b.result[key] + '（内容已更新）'
      if (changed.has(key)) changed.get(key).after = after
      else changes.push({ field: key, label: b.labels[key], kind: 'set', before: a.result[key], after })
    }
  }
  return changes
}
function describe(kind, id, dict) {
  const entry = dict?.[id]
  return noun(kind) + ' #' + id + ' ' + (entry?.chinese || entry?.english || '')
}
function stageName(stage) {
  return !stage || stage === '始终生效' || stage === '始终'
    ? '全时期'
    : stage.endsWith('前')
      ? stage
      : stage + '前'
}
export function project(kind, config, dict) {
  for (let depth = 0; depth < 5 && config?.config; depth++) config = config.config
  if (!config || config.error || config.success === false || Number(config.status) >= 400) return
  const data = fields(),
    title = noun(kind)
  for (const [k, label] of Object.entries(names)) {
    const value = config[k] ?? (k === '伤害上限' ? config.damageLimit : undefined)
    if (typeof value === 'boolean' || Number.isFinite(value))
      put(data, kind + '.' + k, title + ' · ' + label, value)
  }
  if (kind === 'proj' && typeof config.伤害处理方式 === 'string') {
    const action = method(config.伤害处理方式)
    put(data, 'proj.伤害处理方式', '弹幕 · 伤害处理方式', action, action === '触发命令' && config.伤害处理方式)
  }
  const seen = new Map()
  for (const group of Array.isArray(config.限制列表) ? config.限制列表 : []) {
    const rules = kind === 'item' ? group?.限制物品 : group?.限制弹幕
    if (typeof group?.进度 !== 'string' || !Array.isArray(rules)) continue
    for (const rule of rules) {
      if (!Number.isInteger(rule?.id)) continue
      const base = [kind, group.进度, rule.id].join('.'),
        n = (seen.get(base) || 0) + 1
      seen.set(base, n)
      const key = base + '.' + n,
        label = describe(kind, rule.id, dict) + ' · ' + stageName(group.进度) + (n > 1 ? ' · 第 ' + n + ' 条' : '')
      if (Number.isFinite(rule.stack)) put(data, key + '.stack', label + ' · 阈值', rule.stack)
      if (typeof rule.method === 'string') {
        const action = method(rule.method)
        put(data, key + '.method', label + ' · 处理方式', action, action === '触发命令' && rule.method)
      }
      if (Number.isFinite(rule.banDurationMinutes))
        put(data, key + '.time', label + ' · 封禁分钟', rule.banDurationMinutes)
    }
  }
  return Object.keys(data.labels).length || Array.isArray(config.限制列表) ? data : undefined
}

function planFields(kind, w, dict, groupIds) {
  const data = fields(),
    title = noun(kind),
    s = w.settings
  for (const [key, label] of Object.entries({
    enabled: '启用检测',
    auto: '自动扫描',
    held: '检测手持',
    chest: '检测存箱',
    drop: '检测丢弃',
    interval: '扫描间隔（秒）',
    confiscate: '没收违禁品',
    damageLimit: '伤害上限',
  }))
    put(data, kind + '.' + key, title + ' · ' + label, s[key])
  if (s.damage) {
    put(data, 'proj.damage', '弹幕 · 伤害处理方式', method(s.damage.action), s.damage.command)
    put(data, 'proj.duration', '弹幕 · 伤害封禁分钟', s.damage.duration)
  }
  const builtIn = kind === 'item' ? itemGroups : projectileProfile.builtIn
  for (const id of groupIds) {
    const g = w.groups?.[id] || builtIn[id]
    if (!g) continue
    const key = 'group.' + id,
      label = title + '组 · ' + g.name
    if (builtIn[id]) put(data, key + '.override', label + ' · 使用自定义设置', !!w.groups?.[id])
    put(data, key, label, g.name)
    put(data, key + '.icon', label + ' · 图标', g.icon)
    for (const member of g.ids)
      put(data, key + '.member.' + member, label + ' · ' + describe(kind, member, dict), '成员')
  }
  const orders = new Map()
  const plans = new Map()
  orders.set(kind + '.plans', plans)
  for (const plan of w.plans) {
    const p = JSON.stringify([kind, plan.name]),
      name = title + '方案 · ' + plan.name
    plans.set(p, name)
    put(data, p, name, plan.enabled)
    put(data, p + '.cover', name + ' · 图标', plan.cover)
    const order = new Map()
    orders.set(p, order)
    for (const r of plan.rules) {
      const key = JSON.stringify([kind, plan.name, r.stage, r.target])
      const g = w.groups?.[r.target] || builtIn[r.target]
      const target = g ? title + '组 · ' + g.name : describe(kind, r.target, dict)
      const label = plan.name + ' · ' + target.trim() + ' · ' + stageName(r.stage)
      const value = [
        r.limit != null ? '单格 ≥ ' + r.limit : '',
        method(r.action),
        r.action === '封禁' ? (r.duration ? r.duration + ' 分钟' : '永久') : '',
      ]
        .filter(Boolean)
        .join(' · ')
      put(data, key, label, value, r.command)
      order.set(key, label)
    }
  }
  return { data, orders }
}

// Compare only surviving entries for order. Deleting one rule must not produce hundreds of spurious moves.
export function planChanges(audit, kind, before, after, dict) {
  const groupIds = new Set([...Object.keys(before.groups || {}), ...Object.keys(after.groups || {})])
  const a = planFields(kind, before, dict, groupIds),
    b = planFields(kind, after, dict, groupIds)
  const changes = compare(audit, a.data, b.data)
  for (const [group, order] of b.orders) {
    const old = a.orders.get(group)
    if (!old) continue
    const common = [...old.keys()].filter((k) => order.has(k))
    const positions = new Map([...old.keys()].map((key, i) => [key, i + 1]))
    let n = 0,
      index = 0
    for (const [key, label] of order) {
      index++
      if (old.has(key) && common[n++] !== key)
        changes.push({
          field: key + '.position',
          label: label + ' · 顺序',
          kind: 'set',
          before: positions.get(key),
          after: index,
        })
    }
  }
  return changes
}

function policyFields(policies) {
  const data = fields()
  for (const [i, p] of policies.entries()) {
    const key = 'policy.' + p.id,
      title = '分级 · ' + p.name
    put(data, key + '.order', title + ' · 排序', i + 1)
    for (const [k, label] of Object.entries({
      name: '名称',
      color: '颜色',
      icon: '图标',
      scope: '累计范围',
      period: '累计周期',
      group: '共享计数',
      days: '天数',
      merge: '合并秒数',
      showCount: '显示累计次数',
      showNext: '告知下次后果',
    }))
      put(data, key + '.' + k, title + ' · ' + label, p[k])
    put(data, key + '.template', title + ' · 消息模板', p.template ? '自定义（内容隐藏）' : '默认', p.template)
    for (const [j, l] of p.levels.entries()) {
      const level = title + ' · 第 ' + (j + 1) + ' 级 · '
      for (const [k, label] of Object.entries({
        start: '起始次数',
        time: '封禁分钟',
        action: '处理方式',
        loot: '物品处理',
        announce: '公告',
        whisper: '私聊',
      }))
        put(
          data,
          key + '.' + j + '.' + k,
          level + label,
          k === 'action' ? method(l[k]) : l[k],
          k === 'action' && l.command,
        )
      for (const k of ['icon', 'color'])
        put(data, key + '.' + j + '.' + k, level + (k === 'icon' ? '图标' : '颜色'), l[k] ?? '默认')
    }
  }
  return data
}

async function dictionary(ctx, kind) {
  if (!['item', 'proj'].includes(kind)) return
  try {
    const service = ctx.get?.(kind === 'item' ? 'itemData' : 'projectileData')
    const data = await service?.load()
    return data?.dict ?? data
  } catch {
    /* Optional data pack. IDs are always available. */
  }
}

// Plan and policy writers give us the exact snapshots under their existing lock.
// Legacy game routes are recorded as observations, never as confirmed field changes.
export async function beginProtectionAudit(ctx, server, req) {
  const audit = req.operationAudit
  if (!audit) return
  const body = req.body || {},
    event = audit.event
  const record = (detail) => audit.record({ serverId: server.id, ...detail })
  if (event.endsWith('.penalties')) {
    if (body.adjust) {
      audit.onResult((data, failed) => {
        if (failed) return
        const { player, id, before, count } = body.adjust
        const policy = data?.policies?.find((p) => p.id === id)
        record({
          state: 'confirmed',
          target: player,
          note: '游戏端已校验调整前次数',
          changes: [
            {
              field: 'count.' + id,
              label: player + ' · ' + (policy?.name || id) + ' · 累计违规次数',
              kind: 'set',
              before,
              after: count,
            },
          ],
        })
      })
    } else
      req.auditPolicies = (before, after) =>
        record({
          state: 'confirmed',
          target: '分级处罚',
          changes: compare(audit, policyFields(before), policyFields(after)),
        })
    return
  }
  if (event.endsWith('presets.create')) {
    const dict = await dictionary(ctx, body.kind)
    audit.onResult((data, failed) => {
      if (failed) return
      const created = data?.library?.presets?.find((p) => p.id === data.library.createdId)
      if (!created) return
      const current = project(body.kind, created.config, dict)
      record({
        state: 'confirmed',
        target: created.name,
        changes: [
          { field: 'preset', label: noun(body.kind) + '预设', kind: 'add', after: created.name },
          ...(current ? compare(audit, fields(), current) : []),
        ],
      })
    })
    return
  }
  const kinds = sections(event, body)
  if (!kinds.length) {
    audit.onResult((data, failed) => {
      if (!failed)
        record({ state: 'event', note: Number.isSafeInteger(data?.total) ? '涉及 ' + data.total + ' 项' : '' })
    })
    return
  }
  const dictionaries = Object.fromEntries(await Promise.all(kinds.map(async (k) => [k, await dictionary(ctx, k)])))
  if (req.query?.plans === '1' && /\.(item|proj)\.config$/.test(event)) {
    const kind = kinds[0]
    req.auditPlans = (before, after) =>
      record({
        state: 'confirmed',
        target: noun(kind) + '方案',
        changes: planChanges(audit, kind, before, after, dictionaries[kind]),
        note: '已保存方案，包含停用方案及自定义组',
      })
    return
  }
  const read = async (kind) => {
    try {
      const r = await ctx.tshock.fetchFor(server, paths[kind], {}, { timeoutMs: 3000 })
      if (r && r.ok !== false && !(Number(r.status) >= 400)) return project(kind, r.data, dictionaries[kind])
    } catch {
      /* A read failure cannot retry or cancel a write. */
    }
  }
  const prior = await Promise.all(kinds.map(read))
  const presetChanges = []
  if (event.endsWith('presets.apply'))
    req.auditPreset = (before, after, selected, nextSelected) => {
      if (selected !== nextSelected)
        presetChanges.push({
          field: 'preset.selected',
          label: '当前预设',
          kind: 'set',
          before: selected,
          after: nextSelected,
        })
      if (!before || !after) return
      const old = project(body.kind, before.config, dictionaries[body.kind])
      const next = project(body.kind, after.config, dictionaries[body.kind])
      if (old && next)
        presetChanges.push(
          ...compare(audit, old, next).map((c) => ({ ...c, label: '预设 ' + after.name + ' · ' + c.label })),
        )
      record({
        state: 'partial',
        target: after.name,
        changes: presetChanges.filter((c) => c.field !== 'preset.selected'),
        note: '预设已保存，游戏服应用未确认',
      })
    }
  req.finishProtectionAudit = async (results = {}) => {
    const changes = [...presetChanges]
    let missing = false,
      failed = 0
    for (const [i, k] of kinds.entries()) {
      if (results[k]?.status === 'error') {
        failed++
        continue
      }
      const old = prior[i],
        current = await read(k)
      if (!current || !old) missing = true
      const next = current || (kinds.length === 1 ? project(k, body.config || body, dictionaries[k]) : null)
      if (next) changes.push(...compare(audit, old, next, !!current && !!old))
    }
    record({
      changes,
      state: failed ? (failed === kinds.length ? 'failed' : 'partial') : missing ? 'submitted' : 'observed',
      note: missing ? '无法取得完整前后值，请核对游戏服' : '所选游戏服保存前后读数',
    })
  }
}
