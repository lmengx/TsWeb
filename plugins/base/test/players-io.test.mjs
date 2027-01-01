/* base 插件：玩家详情页「已知 IP」展示 + 角色数据（JSON）导入导出的纯逻辑测试
 *
 * 跑法（本机 node --test 目录会 spawn EPERM，直接跑文件）：
 *   node plugins/base/test/players-io.test.mjs
 *
 * 被测对象是真实代码 `client/io-logic.js`（现役 Vue 前端 ui/PlayerTools.vue 与
 * ui/original/utils/player-api.js 都从这里 import，生产路径就是它；老原生客户端的
 * players.js 已随 client/ 清理一并移除，本文件只涉及这个仍在使用的纯逻辑模块），
 * 不是复制品：这里断言的是"界面上到底显示成什么样、导入会写出哪些 ops"。
 *
 * 为什么单独测这一层：本次修复的原始缺陷正是"已知 IP 用逗号把所有 IP 拼成一行"，
 * 而这类拼字符串的错误在真实浏览器里要手工点开详情页才能看到；
 * 抽成纯函数后可以直接断言，回归时一眼就能看出是哪一条坏了。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  buildExportData,
  buildImportOps,
  docHasCharacter,
  fmtSize,
  ipLocationText,
  ipSummaryHtml,
  isLocalIp,
  knownIps,
  num,
  parseImportText,
} from '../client/io-logic.js'

// ═══════════════ 无 SSC 角色数据的判定（详情页整页报错的根因）═══════════════

test('无角色判定：服务端回 exists=false 时判为无角色（详情页只提示，不再整页报错）', () => {
  // 真实形态：账号信息照常回，只是没有 stats/inventory
  const doc = {
    account: { id: 7, username: 'bob', group: 'guest', registered: '1700000000', lastAccess: '', uuid: '', knownIPs: ['1.2.3.4'] },
    exists: false,
    online: false,
    source: 'none',
  }
  assert.equal(docHasCharacter(doc), false)
})

test('无角色判定：有 stats 就是有角色（在线/离线两种来源都算）', () => {
  assert.equal(docHasCharacter({ exists: true, stats: { health: 100 }, source: 'memory' }), true)
  assert.equal(docHasCharacter({ exists: true, stats: {}, source: 'database' }), true)
})

test('无角色判定：兼容不带 exists 字段的老响应（没有 stats 即无角色，不能去读 doc.stats 崩掉）', () => {
  assert.equal(docHasCharacter({ account: { username: 'bob' } }), false)
  assert.equal(docHasCharacter(null), false)
  assert.equal(docHasCharacter(undefined), false)
  // 老响应里有 stats 时照常判为有角色
  assert.equal(docHasCharacter({ stats: { health: 1 } }), true)
})

test('无角色文档：导出不会崩，stats/inventory 为空（按钮在这种情况下本来就是禁用的）', () => {
  const data = buildExportData({ account: { username: 'bob' }, exists: false }, '2026-01-01T00:00:00.000Z')
  assert.deepEqual(data.stats, {})
  assert.deepEqual(data.inventory, [])
})

// ═══════════════ 已知 IP：展示形态（本次修复的核心）═══════════════

test('多个 IP：摘要行只显示首个 IP，并给出 +N 计数与折叠箭头', () => {
  const html = ipSummaryHtml(['1.2.3.4', '5.6.7.8', '9.9.9.9'])
  // 主显示位是第一个 IP，而不是"1.2.3.4, 5.6.7.8, 9.9.9.9"这样拼在一行
  assert.match(html, /<span class="tswp-ip-primary">1\.2\.3\.4<\/span>/)
  assert.match(html, /<span class="tswp-ip-count">\+2<\/span>/)
  assert.match(html, /id="tswp-ip-chev"/)
  // 旧的错误形态：逗号拼接。任何一个 IP 后面紧跟逗号都说明退回了老样式
  assert.doesNotMatch(html, /1\.2\.3\.4, /)
})

test('多个 IP：折叠面板里列出全部 IP，每行带归属地位与查询按钮', () => {
  const html = ipSummaryHtml(['1.2.3.4', '5.6.7.8'])
  assert.match(html, /id="tswp-ip-popover"/)
  assert.match(html, /所有已知 IP/)
  assert.match(html, />2 个</)
  for (const ip of ['1.2.3.4', '5.6.7.8']) {
    assert.ok(html.includes(`data-ip-row="${ip}"`), `面板里应有 ${ip} 这一行`)
    assert.ok(html.includes(`data-ip-query="${ip}"`), `${ip} 应有查询按钮`)
  }
  // 面板默认收起（hidden），点摘要行才展开
  assert.match(html, /tswp-ip-popover hidden/)
})

test('只有一个 IP：不显示计数与折叠面板（点了也没东西可展开）', () => {
  const html = ipSummaryHtml(['1.2.3.4'])
  assert.match(html, /<span class="tswp-ip-primary">1\.2\.3\.4<\/span>/)
  assert.doesNotMatch(html, /tswp-ip-count/)
  assert.doesNotMatch(html, /tswp-ip-popover/)
})

test('没有 IP：显示不可点的「无」（旧版同）', () => {
  const html = ipSummaryHtml([])
  assert.match(html, /class="tswp-ip-summary empty">无</)
  assert.doesNotMatch(html, /tswp-ip-popover/)
})

test('IP 值进 HTML 会被转义（防注入，且不能把引号带进属性）', () => {
  const html = ipSummaryHtml(['"><img src=x onerror=1>', '1.2.3.4'])
  assert.doesNotMatch(html, /<img/)
  assert.match(html, /&quot;&gt;&lt;img/)
})

test('IP 列表解析兼容三种入库形态（数组 / JSON 字符串 / 分隔符串）', () => {
  assert.deepEqual(knownIps(['1.2.3.4', '5.6.7.8']), ['1.2.3.4', '5.6.7.8'])
  // TShock 写入时 JsonConvert.SerializeObject 带缩进，DB 里长这样
  assert.deepEqual(knownIps('[\r\n  "1.2.3.4",\r\n  "5.6.7.8"\r\n]'), ['1.2.3.4', '5.6.7.8'])
  assert.deepEqual(knownIps('1.2.3.4, 5.6.7.8'), ['1.2.3.4', '5.6.7.8'])
  // 坏 JSON（被截断）不能把方括号/引号带进 IP
  assert.deepEqual(knownIps('[1.2.3.4, 5.6.7.8'), ['1.2.3.4', '5.6.7.8'])
  assert.deepEqual(knownIps(''), [])
  assert.deepEqual(knownIps(null), [])
  assert.deepEqual(knownIps('[]'), [])
})

test('内网/本机地址不发查询请求（判为本地）', () => {
  for (const ip of ['127.0.0.1', '::1', 'localhost', '10.0.0.5', '192.168.1.5', '172.16.0.1', '172.31.255.1', '']) {
    assert.equal(isLocalIp(ip), true, `${ip} 应判为本地`)
  }
  for (const ip of ['100.64.0.1','169.254.1.2','::ffff:c0a8:1','::ffff:127.0.0.1','fd20::2','fe80::1%1','2001:db8::1','invalid']) {
    assert.equal(isLocalIp(ip), true, ip)
  }
  for (const ip of ['1.2.3.4', '172.15.0.1', '172.32.0.1', '8.8.8.8','::ffff:8.8.8.8','2606:4700:4700::1111']) {
    assert.equal(isLocalIp(ip), false, `${ip} 应判为公网`)
  }
})

test('归属地文案：省份与城市同名时只显示一次（旧版 formatIpLocation 同规则）', () => {
  assert.equal(ipLocationText({ pro: '北京', city: '北京', addr: '北京市朝阳区xx路' }), '北京 市朝阳区xx路')
  // 注意残留的「省市」二字：旧版就是"从 addr 里把 pro/city 整串删掉"，
  // 删完会剩下行政级别字（`广东省深圳市南山区` 去掉 广东/深圳 → `省市南山区`）。
  // 这里**刻意保持与旧版逐字一致**，不在本次修复里顺手改文案规则。
  assert.equal(ipLocationText({ pro: '广东', city: '深圳', addr: '广东省深圳市南山区' }), '广东 深圳 省市南山区')
  assert.equal(ipLocationText({ pro: '', city: '', addr: '' }), '未知')
  assert.equal(ipLocationText(null), '未知')
})

test('体积格式化', () => {
  assert.equal(fmtSize(512), '512 B')
  assert.equal(fmtSize(2048), '2.0 KB')
  assert.equal(fmtSize(3 * 1024 * 1024), '3.00 MB')
})

test('num 容忍旧/新字段名混用，取第一个可解析值', () => {
  assert.equal(num(undefined, 5), 5)
  assert.equal(num(0), 0)
  assert.equal(num('', 7), 7)
  assert.equal(num('12'), 12)
  assert.equal(num(undefined, null), null)
})

// ═══════════════ 导出 ═══════════════

const DOC = {
  stats: { health: 100, questsCompleted: 3, extraSlot: false },
  inventory: [
    { slot: 0, netID: 0, prefix: 0, stack: 0, favorited: false },
    { slot: 1, netID: 99, prefix: 3, stack: 5, favorited: true },
  ],
}

test('导出：空格子不导出，非空格子带上 slot/netId/netID/stack/prefix/favorited', () => {
  const data = buildExportData(DOC, '2026-01-01T00:00:00.000Z')
  assert.equal(data.exportedAt, '2026-01-01T00:00:00.000Z')
  assert.deepEqual(data.stats, { health: 100, questsCompleted: 3, extraSlot: false })
  assert.equal(data.inventory.length, 1, '空格子（netID=0）不导出')
  assert.deepEqual(data.inventory[0], { slot: 1, netId: 99, netID: 99, stack: 5, prefix: 3, favorited: true })
})

test('导出：空文档不抛错（详情还没加载完就点导出）', () => {
  const data = buildExportData(null, '2026-01-01T00:00:00.000Z')
  assert.deepEqual(data.stats, {})
  assert.deepEqual(data.inventory, [])
})

// ═══════════════ 导入：解析与校验 ═══════════════

const NOW = Date.parse('2026-01-10T00:00:00.000Z')

test('解析：合法数据给出摘要与时间', () => {
  const r = parseImportText(JSON.stringify({
    exportedAt: '2026-01-09T00:00:00.000Z',
    stats: { health: 20 },
    inventory: [{ slot: 1, netId: 5, stack: 2 }],
  }), NOW)
  assert.equal(r.error, undefined)
  assert.equal(r.daysAgo, 1)
  assert.equal(r.warn, '')
  assert.match(r.summary, /属性 1 项/)
  assert.match(r.summary, /物品 1 件/)
})

test('解析：超过 7 天给出过期提示（旧版同样提示）', () => {
  const r = parseImportText('{"exportedAt":"2026-01-01T00:00:00.000Z","inventory":[]}', NOW)
  assert.equal(r.daysAgo, 9)
  assert.match(r.warn, /9 天前/)
})

test('解析：各类非法输入都给出可读错误，且不抛错', () => {
  assert.match(parseImportText('', NOW).error, /请先粘贴/)
  assert.match(parseImportText('{oops', NOW).error, /JSON 格式错误/)
  assert.match(parseImportText('[1,2]', NOW).error, /顶层必须是对象/)
  assert.match(parseImportText('{}', NOW).error, /至少需要 stats 或 inventory/)
  assert.match(parseImportText('{"stats":[]}', NOW).error, /stats 必须是对象/)
  assert.match(parseImportText('{"stats":{},"inventory":{}}', NOW).error, /inventory 必须是数组/)
  assert.match(parseImportText('{"stats":{}}', NOW).error, /缺少 exportedAt/)
  assert.match(parseImportText('{"stats":{},"exportedAt":"不是时间"}', NOW).error, /不是合法时间/)
})

// ═══════════════ 导入：ops 构造 ═══════════════

test('导入 ops：属性只写文档里存在的键（白名单外的跳过，避免服务端 400）', () => {
  const ops = buildImportOps(DOC, { stats: { health: 50, bogus: 1 } }, false)
  assert.deepEqual(ops, [{ op: 'replace', path: '/stats/health', value: 50 }])
})

test('导入 ops：布尔字段强制成布尔，数字字段解析成整数', () => {
  const ops = buildImportOps(DOC, { stats: { extraSlot: 1, questsCompleted: '7' } }, false)
  // ops 之间互不依赖，顺序按数据里的键序（这里只断言内容，不锁定顺序）
  const byPath = Object.fromEntries(ops.map((o) => [o.path, o.value]))
  assert.deepEqual(byPath, { '/stats/extraSlot': true, '/stats/questsCompleted': 7 })
})

test('导入 ops：背包是整格 replace（不用 remove，避免数组下标前移）', () => {
  const ops = buildImportOps(DOC, { inventory: [{ slot: 1, netId: 5, stack: 2, prefix: 1 }] }, false)
  assert.deepEqual(ops, [{
    op: 'replace',
    path: '/inventory/1',
    value: { slot: 1, netID: 5, prefix: 1, stack: 2, favorited: true },
  }])
})

test('导入 ops：文件没写 favorited 时保留当前收藏状态（旧版导出格式没有这个字段）', () => {
  const ops = buildImportOps(DOC, { inventory: [{ slot: 1, netID: 5, stack: 2 }] }, false)
  assert.equal(ops[0].value.favorited, true, '当前是收藏，不能被静默清掉')
  const explicit = buildImportOps(DOC, { inventory: [{ slot: 1, netID: 5, stack: 2, favorited: false }] }, false)
  assert.equal(explicit[0].value.favorited, false, '文件明确写了 false 就按文件来')
})

test('导入 ops：越界或非法 slot 被跳过（不能构造出指向不存在的格子）', () => {
  const ops = buildImportOps(DOC, { inventory: [{ slot: 999, netId: 5 }, { slot: -1, netId: 5 }, { netId: 5 }, null] }, false)
  assert.deepEqual(ops, [])
})

test('导入 ops：清空未指定格子只针对当前非空的格子', () => {
  const doc = {
    stats: {},
    inventory: [
      { slot: 0, netID: 0, stack: 0, prefix: 0, favorited: false },   // 本来空 → 不发操作
      { slot: 1, netID: 99, stack: 5, prefix: 0, favorited: true },   // 非空 → 清掉
      { slot: 2, netID: 42, stack: 1, prefix: 0, favorited: false },  // 数据里指定了 → 保留
    ],
  }
  const ops = buildImportOps(doc, { inventory: [{ slot: 2, netId: 42, stack: 1 }] }, true)
  assert.equal(ops.length, 2)
  assert.deepEqual(ops[0], {
    op: 'replace', path: '/inventory/2',
    value: { slot: 2, netID: 42, prefix: 0, stack: 1, favorited: false },
  })
  assert.deepEqual(ops[1], {
    op: 'replace', path: '/inventory/1',
    value: { slot: 1, netID: 0, prefix: 0, stack: 0, favorited: false },
  })
})

test('导入 ops：清空选项关闭时不动未指定的格子', () => {
  const doc = { stats: {}, inventory: [{ slot: 1, netID: 99, stack: 5, prefix: 0, favorited: true }] }
  const ops = buildImportOps(doc, { stats: {} }, false)
  assert.deepEqual(ops, [])
})

test('导入 ops：空数据不产出任何操作（界面据此提示"没有需要写入的内容"）', () => {
  assert.deepEqual(buildImportOps(DOC, {}, false), [])
  assert.deepEqual(buildImportOps(DOC, null, true).length, 1, '清空模式下仍会清掉非空格子 1')
})

// ═══════════════ 往返一致性 ═══════════════

test('导出再导入：属性与背包回到同一状态（往返闭环）', () => {
  const exported = buildExportData(DOC, '2026-01-01T00:00:00.000Z')
  const ops = buildImportOps(DOC, exported, false)
  const health = ops.find((o) => o.path === '/stats/health')
  assert.equal(health.value, 100)
  const slot1 = ops.find((o) => o.path === '/inventory/1')
  assert.deepEqual(slot1.value, { slot: 1, netID: 99, prefix: 3, stack: 5, favorited: true })
  // 空格子不在导出内容里，因此不会产生 ops（清空模式才需要）
  assert.equal(ops.filter((o) => o.path === '/inventory/0').length, 0)
})
