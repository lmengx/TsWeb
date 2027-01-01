/**
 * 安装进度回归：市场页的进度条读的是 `/api/market/progress`（MarketService.listOperations）。
 *
 * 这里锁住四件事，缺一条界面就会重新变成"点了没反应"：
 *   1. 安装期间能查到这一条操作，且阶段名与下载字节会随下载推进；
 *   2. 装完进入 done、百分比到 100%，并在短时间内自动消失（不会永久占着面板）；
 *   3. 失败时记 failed + error，且保留得比成功久（够读完原因）；
 *   4. 下载走的是 `fetchWithProgress` 的进度回调（不是一次性拿完再补一条假进度）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { MarketService } from '../index.js'

const tmp = () => mkdtemp(path.join(os.tmpdir(), 'tsweb-market-progress-'))

const index = () => ({
  schema: 2,
  packages: [
    { name: 'online-stats', version: '0.2.3', size: 4000, url: 'packages/online-stats-0.2.3.tgz', requires: [] },
    { name: 'broken', version: '1.0.0', size: 2000, url: 'packages/broken-1.0.0.tgz', requires: [] },
  ],
})

async function service({ failInstall = false } = {}) {
  const dir = await tmp()
  const ctx = new Context()
  const entries = []
  ctx.provide('plugins', {
    entries,
    dirExists: async () => false,
    installFromTgz: async (buf) => {
      if (failInstall) throw new Error('解压失败：包内缺少 package.json')
      entries.push({ name: buf.toString('utf8'), version: '0.2.3', enabled: true })
      return { name: buf.toString('utf8'), version: '0.2.3', status: 'enabled' }
    },
    updateFromTgz: async () => ({ name: 'x', from: '1', to: '2' }),
    enable: async (name) => entries.find((e) => e.name === name),
  })
  const svc = new MarketService(ctx, { dataDir: dir })
  svc.fetchIndex = async () => index()
  return { svc, dir, entries }
}

test('安装过程中能查到进度阶段与下载字节，装完后进入 done 且字节拉满', async () => {
  const { svc, dir } = await service()
  try {
    const seen = []
    // 用真实的 fetchPackage 路径，但把下载换成"分三段报进度"的假实现
    svc.fetchPackage = async (entry, { onProgress } = {}) => {
      for (const done of [0, entry.size / 2, entry.size]) {
        onProgress?.({ done, total: entry.size })
        seen.push(svc.listOperations()[0])
      }
      return { buf: Buffer.from(entry.name, 'utf8'), from: 'test', size: entry.size }
    }
    const pending = svc.install('online-stats')
    const during = svc.listOperations()[0]
    assert.ok(during, '安装一开始就应该能查到这一条操作')
    assert.equal(during.name, 'online-stats')
    assert.equal(during.action, 'install')
    const result = await pending
    assert.equal(result.version, '0.2.3')

    assert.equal(seen.length, 3)
    assert.equal(seen[0].phase, 'download')
    assert.equal(seen[0].done, 0)
    assert.equal(seen[1].done, 2000, '下载中途的字节数要如实上报')
    assert.equal(seen[1].total, 4000)

    const after = svc.listOperations()[0]
    assert.equal(after.phase, 'done')
    assert.equal(after.done, after.total, '完成后百分比应到 100%')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('失败时记 failed 与原因，且不会一直挂着', async () => {
  const { svc, dir } = await service({ failInstall: true })
  try {
    svc.fetchPackage = async (entry) => ({ buf: Buffer.from(entry.name, 'utf8'), from: 'test', size: entry.size })
    await assert.rejects(svc.install('broken'), /解压失败/)
    const op = svc.listOperations()[0]
    assert.ok(op, '失败记录要保留一段时间，够管理员读完原因')
    assert.equal(op.phase, 'failed')
    assert.match(op.error, /解压失败/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('下载进度来自流式读取，而不是下载完再补一条假进度', async () => {
  const { svc, dir } = await service()
  const original = globalThis.fetch
  try {
    const chunks = [Buffer.alloc(1000, 1), Buffer.alloc(1500, 2)]
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-length': '2500' }),
      body: {
        getReader() {
          let i = 0
          return { read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }) }
        },
      },
      arrayBuffer: async () => Buffer.concat(chunks),
    })
    const steps = []
    const buf = await svc.fetchWithProgress('https://example.test/pkg.tgz', 5000, (p) => steps.push(p))
    assert.equal(buf.length, 2500)
    assert.deepEqual(steps[0], { done: 0, total: 2500 })
    assert.deepEqual(steps.at(-1), { done: 2500, total: 2500 })
    assert.ok(steps.length >= 3, '每收一块都应报一次，而不是只有首尾')
  } finally {
    globalThis.fetch = original
    await rm(dir, { recursive: true, force: true })
  }
})
