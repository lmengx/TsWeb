import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import express from 'express'
import { businessAuth } from '../../accounts/test/business-auth.mjs'
import * as vote from '../../vote/index.js'
import * as legacy from '../index.js'
import { parseVotes } from '../modules/votes.js'

const source = () => ({ rounds: [{ id: 'old', title: '历史投票', archived: true, closedAt: '2026-01-01', options: [{ id: 'a', text: '保留方案', type: 'custom', proposer: 'qq:123456', anonymous: true }] }], votes: [{ roundId: 'old', optionId: 'a', username: 'qq:123456', qq: '123456', weight: 2.5, at: '2025-12-31' }] })

test('migration REST discovers the live vote service, previews without a write, imports historical data atomically and refuses overwrite', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vote-import-'))
  const ctx = new Context(), app = express()
  app.use(express.json({ limit: '8mb' }))
  ctx.provide('webServer', { app })
  ctx.provide('paths', { dataOf: name => path.join(dir, name) })
  ctx.provide('auth', businessAuth({ verifyAuth: () => (req, _res, next) => { req.user = { username: 'tester' }; next() }, requireAdmin: () => (_req, _res, next) => next() }))
  const legacyFork = await ctx.plugin(legacy)
  let voteFork
  const server = app.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  t.after(async () => { await voteFork?.dispose(); await legacyFork.dispose(); await ctx.fiber.dispose(); await new Promise(resolve => server.close(resolve)); await rm(dir, { recursive: true, force: true }) })
  const modules = async () => (await (await fetch(origin + '/api/legacy-import/modules')).json()).modules
  assert.equal((await modules()).find(m => m.id === 'votes').available, false)
  voteFork = await ctx.plugin(vote)
  const entry = (await modules()).find(m => m.id === 'votes')
  assert.equal(entry.available, true)
  assert.match(entry.sourceHint, /backend\/data\/votes.json/)
  assert.match(entry.sourceHint, /TSWeb_VOTES_PATH/)
  const run = async (data, dryRun = false) => {
    const response = await fetch(origin + '/api/legacy-import/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ module: 'votes', data, dryRun }) })
    return { status: response.status, data: await response.json() }
  }
  const preview = await run(source(), true)
  assert.equal(preview.status, 200)
  assert.equal(preview.data.applied, false)
  assert.deepEqual(preview.data.counts, { rounds: 1, votes: 1 })
  const file = path.join(dir, 'vote/votes.json')
  await assert.rejects(readFile(file), { code: 'ENOENT' })
  const malformed = source(); malformed.votes[0].optionId = 'missing'
  assert.equal((await run(malformed, true)).status, 400)
  await assert.rejects(readFile(file), { code: 'ENOENT' })
  const imported = await run(source())
  assert.equal(imported.status, 200)
  assert.equal(imported.data.applied, true)
  assert.equal(imported.data.appliedCount, 2)
  const before = await readFile(file, 'utf8'), stored = JSON.parse(before)
  assert.equal(stored.votes[0].weight, 2.5)
  assert.equal(stored.rounds[0].archived, true)
  assert.equal(stored.rounds[0].options[0].anonymous, true)
  assert.equal(stored.audit.at(-1).actor, 'tester')
  assert.equal((await run(source(), true)).status, 409)
  assert.equal((await run(source())).status, 409)
  assert.equal(await readFile(file, 'utf8'), before)
  assert.equal((await fetch(origin + '/api/vote/admin/import', { method: 'POST' })).status, 404)
  await voteFork.dispose()
  assert.equal((await modules()).find(m => m.id === 'votes').available, false)
})

test('vote input accepts a selected JSON file with BOM and gives an actionable error for other files', () => {
  assert.deepEqual(parseVotes({ text: '\uFEFF' + JSON.stringify(source()) }), source())
  assert.throws(() => parseVotes({ data: { records: {} } }), /backend\/data\/votes.json/)
  assert.throws(() => parseVotes({ text: 'broken' }), /合法 JSON/)
})
