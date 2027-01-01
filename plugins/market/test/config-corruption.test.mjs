/**
 * 回归：market 损坏配置不得被静默覆盖（A7）
 *
 * 老写法是裸 `catch { await this.saveConfig() }`，把"文件不存在"（全新安装，
 * 落一份默认配置是对的）和"文件损坏"（写一半崩溃/磁盘满/手工改错一个逗号）
 * 一视同仁 —— 于是用户辛苦攒的收藏列表与镜像偏好被静默清空并覆写，
 * 无备份、无提示，原文件不可恢复。
 *
 * 本仓既有范式见 task-scheduler/index.js:194-205（对旧版缺陷 D29 的修法）：
 * 另存为 .corrupt-<ts>、按默认值运行、把原因回显给管理员、**不覆盖原文件**。
 *
 * 运行：node test/config-corruption.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'

import { MarketService } from '../index.js'

async function svcIn(dir) {
  const ctx = new Context()
  return new MarketService(ctx, { dataDir: dir })
}

const tmp = () => mkdtemp(path.join(os.tmpdir(), 'tsweb-market-cfg-'))

test('[A7] 文件不存在（全新安装）→ 落一份默认配置，无错误', async () => {
  const dir = await tmp()
  try {
    const svc = await svcIn(dir)
    await svc.loadConfig()
    assert.equal(svc.loadError, '', '全新安装不该报错')
    assert.ok(await readFile(path.join(dir, 'config.json'), 'utf8'), '应写入默认配置')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('[A7] 配置损坏 → 另存备份、按默认运行、**不覆盖原文件**（关键回归）', async () => {
  const dir = await tmp()
  try {
    const cfgPath = path.join(dir, 'config.json')
    const broken = '{ "favorites": ["a","b"], 打错了 '
    await writeFile(cfgPath, broken, 'utf8')

    const svc = await svcIn(dir)
    await svc.loadConfig()

    // 1) 原文件必须原样保留：用户仍有救回来的机会
    assert.equal(
      await readFile(cfgPath, 'utf8'),
      broken,
      '损坏的配置不得被默认值覆写（老缺陷：静默覆盖导致收藏丢失且不可恢复）',
    )

    // 2) 必须留下备份，且内容与损坏文件一致
    const entries = await readdir(dir)
    const backup = entries.find((f) => f.startsWith('config.json.corrupt-'))
    assert.ok(backup, `应另存 .corrupt-<ts> 备份，实际目录内容: ${entries.join(', ')}`)
    assert.equal(await readFile(path.join(dir, backup), 'utf8'), broken)

    // 3) 原因必须可回显给管理员（否则只看到"收藏没了"而无从排查）
    assert.match(svc.loadError, /无法解析/)
    assert.match(svc.loadError, /corrupt-/, '错误信息里应带上备份路径')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('[A7] 配置正常 → 正常读取，且不改动磁盘文件', async () => {
  const dir = await tmp()
  try {
    const cfgPath = path.join(dir, 'config.json')
    const good = JSON.stringify({ favorites: ['keep-me'], mirrorOrder: ['github'] })
    await writeFile(cfgPath, good, 'utf8')

    const svc = await svcIn(dir)
    await svc.loadConfig()

    assert.equal(svc.loadError, '')
    assert.deepEqual(svc.config.favorites, ['keep-me'], '用户收藏必须读回来')
    assert.equal(await readFile(cfgPath, 'utf8'), good, '正常路径不得改写文件')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('[A7] 修复损坏文件后重新加载 → 错误清空、配置恢复', async () => {
  const dir = await tmp()
  try {
    const cfgPath = path.join(dir, 'config.json')
    await writeFile(cfgPath, 'not json at all', 'utf8')

    const svc = await svcIn(dir)
    await svc.loadConfig()
    assert.notEqual(svc.loadError, '', '损坏时应报错')

    // 管理员把文件修好，重新加载（不重启）
    await writeFile(cfgPath, JSON.stringify({ favorites: ['restored'] }), 'utf8')
    await svc.loadConfig()
    assert.equal(svc.loadError, '', '修好后错误应清空')
    assert.deepEqual(svc.config.favorites, ['restored'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
