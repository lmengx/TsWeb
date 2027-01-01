/** Regression: current defaults never import the old qq-bind promotion block. */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

import { apply } from '../index.js'
import { defaultConfig, normalizeConfig } from '../config.js'
import { optionalService, qqBindAvailability } from '../availability.js'
const LEGACY_SOURCE_PLUGIN = 'qq-bind'
import { makeFakeHost } from './support/fake-host.mjs'

let dir
let seq = 0

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'promotion-seed-'))
})

after(async () => {
  await rm(dir, { recursive: true, force: true })
})

/** 本件数据目录 / 配置文件 / 审计文件；假宿主的 dataOf(n) = <dataDir>/n */
function ownConfigFile(dataDir) {
  return path.join(dataDir, 'promotion', 'config.json')
}
function ownAuditFile(dataDir) {
  return path.join(dataDir, 'promotion', 'audit.jsonl')
}
function legacyConfigFile(dataDir) {
  return path.join(dataDir, LEGACY_SOURCE_PLUGIN, 'config.json')
}

/** 读 JSON 文件；不存在返回 null（"文件没被写出来"本身是要断言的事实） */
async function readJsonOrNull(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
}

/** 读审计行（不存在 → 空数组） */
async function readAudit(file) {
  try {
    const raw = await readFile(file, 'utf8')
    return raw.split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l))
  } catch (err) {
    if (err.code === 'ENOENT') return []
    throw err
  }
}

/**
 * 起一个宿主并 await apply。
 *   qqBind：false = 模拟"qq-bind 未安装"（ctx.get('qqBind') 取不到）；
 *           对象 = 模拟服务已注册（真实宿主里由 qq-bind 的 Service 注册）
 *   legacy：写进 qq-bind 配置文件的内容（外层对象原样写；promotion 块由调用方给出或省略）
 *   ownConfig：预置本件自己的配置文件内容（模拟"不是首次运行"）
 *
 * 捕获 apply 期间的 console 输出：本用例要断言"迁移日志写了 / 没写"，
 * 而 _seedFromLegacyQqBind 在 init 内同步 await 完成，所以 apply 返回时日志已经产出。
 */
async function boot({ legacy, qqBind = {}, ownConfig } = {}) {
  seq += 1
  const dataDir = path.join(dir, `case-${seq}`)

  if (legacy !== undefined) {
    await mkdir(path.dirname(legacyConfigFile(dataDir)), { recursive: true })
    await writeFile(legacyConfigFile(dataDir), JSON.stringify(legacy, null, 2), 'utf8')
  }
  if (ownConfig !== undefined) {
    await mkdir(path.dirname(ownConfigFile(dataDir)), { recursive: true })
    await writeFile(ownConfigFile(dataDir), JSON.stringify(ownConfig, null, 2), 'utf8')
  }

  const services = qqBind === false ? {} : { qqBind: qqBind === true ? {} : qqBind }
  // 没有启用中的服务器：本用例只关心 seed，不关心下发（去掉异步下发的噪声）
  const host = makeFakeHost({ dataDir, servers: [], services, fetchFor: async () => ({ ok: true, status: 200, data: {} }) })

  const logs = []
  const origLog = console.log
  const origErr = console.error
  console.log = (...a) => logs.push(a.map(String).join(' '))
  console.error = (...a) => logs.push(a.map(String).join(' '))
  let dispose
  try {
    dispose = await apply(host.ctx)
  } finally {
    console.log = origLog
    console.error = origErr
  }
  await new Promise((r) => setTimeout(r, 20)) // 让启动对账走到"没有服务器"的结论

  return { dataDir, host, dispose, logs }
}

test('startup ignores old promotion config and leaves its bytes untouched', async () => {
  const legacy = { promotion: { enabled: true, targetGroup: 'gold', mode: 'force', ignoreGroups: ['helper'] } }
  const { dataDir, host, dispose } = await boot({ legacy })
  try {
    assert.equal(await readJsonOrNull(ownConfigFile(dataDir)), null)
    assert.deepEqual(await readJsonOrNull(legacyConfigFile(dataDir)), legacy)
    assert.deepEqual(await readAudit(ownAuditFile(dataDir)), [])
  } finally { await dispose?.() }
})
test('current promotion configuration remains authoritative', async () => {
  const ownConfig = normalizeConfig({ ...defaultConfig(), qqBind: { enabled: true, targetGroup: 'silver', mode: 'auto' } })
  const { dataDir, dispose } = await boot({ legacy: { promotion: { targetGroup: 'gold' } }, ownConfig })
  try { assert.deepEqual(await readJsonOrNull(ownConfigFile(dataDir)), ownConfig) }
  finally { await dispose?.() }
})
