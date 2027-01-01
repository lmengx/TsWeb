/**
 * 回归：审计载荷带 action 时必须抛错，而不是静默覆盖审计动作名。
 *
 * 老写法 `{ action: String(action), ...entry }` 里载荷后展开，
 * 载荷里的 action 会把动作名盖掉——于是按 ACTIONS 前缀过滤再也查不到这类记录，
 * 审计作为"谁做了什么"的证据能力静默丢失。task-scheduler 早已修好，本件为回填。
 *
 * 运行：node test/audit-action-guard.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { AuditLog } from '../audit.js'

const tmp = () => mkdtemp(path.join(os.tmpdir(), 'tsweb-audit-'))

test('载荷含 action → 当场抛错（不写出一条错误归类的审计）', async () => {
  const dir = await tmp()
  try {
    const log = new AuditLog({ file: path.join(dir, 'audit.jsonl') })
    await assert.rejects(
      () => log.append('demo.thing', { actor: 'admin', action: 'create' }),
      /action/,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('正常载荷照常写入，动作名是权威值', async () => {
  const dir = await tmp()
  try {
    const file = path.join(dir, 'audit.jsonl')
    const log = new AuditLog({ file })
    await log.append('demo.thing', { actor: 'admin', op: 'create' })
    const rec = JSON.parse((await readFile(file, 'utf8')).trim().split('\n').pop())
    assert.equal(rec.action, 'demo.thing', '动作名不得被载荷覆盖')
    assert.equal(rec.actor, 'admin')
    assert.equal(rec.op, 'create', '载荷里的 op 原样保留')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('绕过守卫（原型链上的 action）时，action 放最后这层保险仍生效', async () => {
  const dir = await tmp()
  try {
    const file = path.join(dir, 'audit.jsonl')
    const log = new AuditLog({ file })
    const sneaky = Object.create({ action: 'hijacked' })
    sneaky.actor = 'admin'
    await log.append('demo.real', sneaky)
    const rec = JSON.parse((await readFile(file, 'utf8')).trim().split('\n').pop())
    assert.equal(rec.action, 'demo.real')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
