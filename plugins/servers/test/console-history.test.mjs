/**
 * 控制台历史分页（servers 插件 ConnectionService.getLogPage）单元测试。
 *
 * 背景：控制台原先只能看到 SSE 建连时重放的最近 200 条，更早的记录永远取不到
 * （用户反馈「历史信息呢 / 上下翻页」）。后端每服环形缓冲其实有 2000 条，
 * 所以补了 GET /api/servers/:id/console/history 按 offset 翻页。
 *
 * 直接使用 ConnectionService 的实际缓存和分页逻辑。锁住下面这些语义：
 *   - offset 是「从最新往前数已取过多少条」，offset=0 即最新一页
 *   - 分页拼接后不重不漏（逐页往前拼 == 整个缓冲）
 *   - 环形缓冲超上限从队首淘汰，且淘汰后翻页仍然自洽（hasMore 收敛为 false）
 *   - 空缓冲与缺省 serverId 都不抛异常
 *
 * 运行：node test/console-history.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { ConnectionService } from '../index.js'

const LOG_BUFFER_LIMIT = 2000
const LOG_REPLAY_LIMIT = 200
function makeService() {
  return new ConnectionService(new Context())
}
/** 模拟前端「逐页往前翻再前插」的取数流程，返回拼好的完整列表 */
function pageAllTheWayBack(svc, serverId, limit = 200) {
  let acc = []
  let offset = 0
  let guard = 0
  for (;;) {
    const p = svc.getLogPage(serverId, offset, limit)
    acc = p.logs.concat(acc)
    offset = p.nextOffset
    if (!p.hasMore) break
    if (guard++ > 50) throw new Error('翻页未收敛，hasMore 一直是 true')
  }
  return acc
}

test('常量与后端真实上限一致（2000 缓冲 / 200 重放）', () => {
  const svc = makeService()
  for (let i = 0; i < 2100; i++) svc.pushLog('s', String(i))
  assert.equal(svc.getLogPage('s').total, LOG_BUFFER_LIMIT)
  assert.equal(svc.getRecentLogs('s').length, LOG_REPLAY_LIMIT)
})

test('空缓冲：返回空页且 hasMore=false，不抛异常', () => {
  const svc = makeService()
  const p = svc.getLogPage('s1', 0, 200)
  assert.deepEqual(p.logs, [])
  assert.equal(p.total, 0)
  assert.equal(p.hasMore, false)
})

test('offset=0 拿到最新一页，且页内按从旧到新排列', () => {
  const svc = makeService()
  for (let i = 1; i <= 500; i++) svc.pushLog('s1', 'L' + i)
  const p = svc.getLogPage('s1', 0, 200)
  assert.equal(p.total, 500)
  assert.equal(p.logs.length, 200)
  assert.equal(p.logs[0], 'L301')
  assert.equal(p.logs[199], 'L500')
  assert.equal(p.hasMore, true)
  assert.equal(p.nextOffset, 200)
})

test('越界 offset 返回空页且 hasMore=false（重复点「加载更早」不应死循环）', () => {
  const svc = makeService()
  for (let i = 1; i <= 50; i++) svc.pushLog('s1', 'L' + i)
  const p = svc.getLogPage('s1', 500, 200)
  assert.deepEqual(p.logs, [])
  assert.equal(p.hasMore, false)
  assert.equal(p.total, 50)
})

test('分页拼接不重不漏：逐页往前拼回来 == 整个缓冲', () => {
  const svc = makeService()
  const all = []
  for (let i = 1; i <= 500; i++) {
    svc.pushLog('s1', 'L' + i)
    all.push('L' + i)
  }
  assert.deepEqual(pageAllTheWayBack(svc, 's1'), all)
})

test('页大小不整除时也不丢行（limit=137 翻 500 条）', () => {
  const svc = makeService()
  const all = []
  for (let i = 1; i <= 500; i++) {
    svc.pushLog('s1', 'L' + i)
    all.push('L' + i)
  }
  assert.deepEqual(pageAllTheWayBack(svc, 's1', 137), all)
})

test('环形淘汰后翻页自洽：只留最近 2000 条，最早停在 L301', () => {
  const svc = makeService()
  for (let i = 1; i <= 2300; i++) svc.pushLog('s1', 'L' + i)
  const p0 = svc.getLogPage('s1', 0, 200)
  assert.equal(p0.total, LOG_BUFFER_LIMIT)
  assert.equal(p0.logs[199], 'L2300')
  const acc = pageAllTheWayBack(svc, 's1')
  assert.equal(acc.length, LOG_BUFFER_LIMIT)
  assert.equal(acc[0], 'L301', 'L1..L300 已被环形缓冲淘汰')
  assert.equal(acc[acc.length - 1], 'L2300')
})

test('多服互不串台', () => {
  const svc = makeService()
  for (let i = 1; i <= 260; i++) svc.pushLog('s1', 'A' + i)
  for (let i = 1; i <= 10; i++) svc.pushLog('s2', 'B' + i)
  const a = svc.getLogPage('s1', 0, 200)
  const b = svc.getLogPage('s2', 0, 200)
  assert.equal(a.total, 260)
  assert.equal(b.total, 10)
  assert.equal(a.logs[0], 'A61')
  assert.equal(b.logs[0], 'B1')
})

test('getRecentLogs 与 getLogPage(0, 200) 取到的尾部一致（SSE 重放路径未漂移）', () => {
  const svc = makeService()
  for (let i = 1; i <= 300; i++) svc.pushLog('s1', 'L' + i)
  assert.deepEqual(svc.getRecentLogs('s1'), svc.getLogPage('s1', 0, LOG_REPLAY_LIMIT).logs)
})

test('serverId 缺省归到 default 分桶，pushLog 与 getLogPage 一致', () => {
  const svc = makeService()
  svc.pushLog(undefined, 'X1')
  svc.pushLog(null, 'X2')
  const p = svc.getLogPage(undefined, 0, 200)
  assert.deepEqual(p.logs, ['X1', 'X2'])
  assert.equal(p.total, 2)
  assert.deepEqual(svc.getRecentLogs('default'), ['X1', 'X2'])
})

test('大日志按 UTF-8 字节淘汰，清空后可以重新记录', () => {
  const svc = makeService()
  const line = '中'.repeat(1024 * 1024)
  for (let i = 0; i < 5; i++) svc.pushLog('s', i + line)
  assert.deepEqual(svc.getRecentLogs('s').map(row => row[0]), ['3', '4'])
  svc.clearLogs('s')
  svc.pushLog('s', 'new')
  assert.deepEqual(svc.getRecentLogs('s'), ['new'])
})
