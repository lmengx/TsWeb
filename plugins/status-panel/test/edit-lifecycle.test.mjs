import test from 'node:test'
import assert from 'node:assert/strict'
import { StatusPanelService } from '../index.js'
import { defaultConfig } from '../config.js'
import { makeGameHalf } from './support/fake-host.mjs'

const deferred = () => {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}
function service(game = makeGameHalf({ serverIds: ['one'] })) {
  const ctx = {
    servers: { list: async () => [{ id: 'one', name: 'one' }], getRaw: () => ({ id: 'one' }) },
    tshock: { fetchFor: (...args) => game.fetchFor(...args) },
  }
  const instance = new StatusPanelService({ ctx, auditFile: 'unused', push: { retryIntervalMs: 0 } })
  instance.audit = { append: async () => {} }
  return { instance, game }
}

test('concurrent partial edits merge the latest game configuration', async t => {
  const { instance, game } = service()
  t.after(() => instance.dispose())
  await Promise.all([
    instance.applyUpdates('one', { enabled: true }),
    instance.applyUpdates('one', { spacerWidth: 80 }),
    instance.applyUpdates('one', { 'panelSpacers.default': 45 }),
    instance.applyUpdates('one', { logLevel: 'DEBUG' }),
  ])
  const current = (await instance.readConfig('one')).config
  assert.equal(current.enabled, true)
  assert.equal(current.spacerWidth, 80)
  assert.equal(current.logLevel, 'DEBUG')
  assert.deepEqual(current.panelSpacers, { default: 45 })
  game.setConfig('one', { spacerWidth: 95 })
  await instance.applyUpdates('one', { 'panelSpacers.default': null })
  assert.equal((await instance.readConfig('one')).config.spacerWidth, 95)
})

test('hot unload drains an in-flight save, cancels queued edits and cannot overwrite its replacement', async () => {
  const { instance: old, game } = service()
  const entered = deferred(), release = deferred()
  const save = old.gameOps.saveConfig.bind(old.gameOps)
  let writes = 0
  old.gameOps.saveConfig = async (...args) => {
    writes++
    entered.resolve()
    await release.promise
    return save(...args)
  }
  const first = assert.rejects(old.setConfig('one', { ...defaultConfig(), spacerWidth: 75 }), { status: 503 })
  await entered.promise
  const queued = assert.rejects(old.setConfig('one', { ...defaultConfig(), spacerWidth: 65 }), { status: 503 })
  let finished = false
  const unloading = old.dispose().then(() => { finished = true })
  await Promise.resolve()
  assert.equal(finished, false)
  await assert.rejects(old.applyUpdates('one', { enabled: true }), { status: 503 })
  release.resolve()
  await Promise.all([unloading, first, queued])
  assert.equal(writes, 1)
  const { instance: replacement } = service(game)
  assert.equal((await replacement.readConfig('one')).config.spacerWidth, 75)
  await replacement.setConfig('one', { ...defaultConfig(), spacerWidth: 95 })
  await old.dispose()
  assert.equal((await replacement.readConfig('one')).config.spacerWidth, 95)
  await replacement.dispose()
})

test('an in-flight read completing after disposal cannot begin saving', async () => {
  const { instance } = service()
  const entered = deferred(), release = deferred()
  let writes = 0
  instance.gameOps.fetchConfig = async () => {
    entered.resolve()
    await release.promise
    return { config: defaultConfig() }
  }
  instance.gameOps.saveConfig = async () => { writes++ }
  const saving = assert.rejects(instance.setConfig('one', defaultConfig()), { status: 503 })
  await entered.promise
  const unloading = instance.dispose()
  release.resolve()
  await Promise.all([saving, unloading])
  assert.equal(writes, 0)
})
