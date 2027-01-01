import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { VoteRenderingConfig, validateRendering } from '../render-config.js'

test('vote style configuration only reads its own file, saves atomically and rejects stale writers', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vote-style-')); t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(path.join(dir, 'config.json'), '{broken legacy file')
  const store = new VoteRenderingConfig(dir); await store.load()
  const { config, revision } = store.publicConfig()
  assert.equal(config.theme, 'pixel'); assert.equal(config.optionsPerPage, 20)
  assert.equal(await readFile(path.join(dir, 'config.json'), 'utf8'), '{broken legacy file')
  const saved = await store.save({ ...config, theme: 'cream', accent: '#123456' }, revision)
  const reload = new VoteRenderingConfig(dir); await reload.load(); assert.deepEqual(reload.publicConfig(), saved)
  await assert.rejects(store.save(config, revision), { status: 409 })
  await writeFile(store.file, '{invalid own file')
  await assert.rejects(new VoteRenderingConfig(dir).load())
  assert.equal(await readFile(store.file, 'utf8'), '{invalid own file')
})
test('invalid render options cannot inject SVG or evade page bounds', () => {
  for (const theme of ['mist', 'cream', 'space', 'pixel']) assert.equal(validateRendering({ theme }).theme, theme)
  for (const value of [{ accent: 'red"/><script/>' }, { theme: 'unknown' }, { optionsPerPage: 0 }, { optionsPerPage: 31 }, { optionsPerPage: 6.5 }, { enabled: 'false' }, { showDescription: 1 }]) assert.throws(() => validateRendering(value), { status: 400 })
})
