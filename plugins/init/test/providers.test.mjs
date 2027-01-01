import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import baseContract from '../../base/access.js'
import registrationContract from '../../registration/access.js'
import antiCheatContract from '../../anti-cheat/access.js'
import { createInitSession } from '../ui/flow.js'
let providers
before(async () => {
  const { build } = await import('vite'), { default: vue } = await import('@vitejs/plugin-vue')
  await build({ configFile: false, plugins: [vue()], resolve: { alias: { '@tsweb/client': path.resolve('client/sdk.js') } },
    build: { outDir: 'tmp/init-providers-test', emptyOutDir: true, lib: { entry: path.resolve('plugins/init/test/providers-entry.js'), formats: ['es'], fileName: () => 'providers.mjs' }, rollupOptions: { external: ['vue','vue-router'] } } })
  providers = await import('../../../tmp/init-providers-test/providers.mjs')
})
function collect(register) { const steps = []; register({ initStep: step => steps.push(step) }); return steps }
test('each provider declares only its own real actions, including Base SSC without file-manager', () => {
  for (const [name, contract] of [['base',baseContract],['registration',registrationContract],['antiCheat',antiCheatContract]]) {
    const ids = new Set(contract.actions.map(a => a.id))
    for (const step of collect(providers[name])) assert.ok(step.requires.every(id => ids.has(id)), step.title)
  }
  assert.deepEqual(collect(providers.base).map(step => step.id), ['audience','ssc','groups'])
})
test('Base SSC uses its dedicated API and keeps the read version on save', async () => {
  const ssc = collect(providers.base).find(step => step.id === 'ssc'), calls = []
  const request = async (url, json) => { calls.push({ url, json }); return { enabled: false, runtimeEnabled: false, version: 'hash', needsRestart: true } }
  const data = await ssc.load({ request })
  await ssc.save({ request, draft: true, data })
  assert.deepEqual(calls, [{ url: '/api/base/ssc', json: undefined }, { url: '/api/base/ssc', json: { enabled: true, version: 'hash' } }])
})
test('registration password step preserves the latest administrator message', async () => {
  const password = collect(providers.registration).find(step => step.id === 'password'), calls = []
  await password.save({ request: async (url, json) => { calls.push({ url, json }); return { kickPasswordMessage: '最新自定义文本' } }, draft: true })
  assert.deepEqual(calls.at(-1).json, { enabled: true, kickPasswordMessage: '最新自定义文本' })
})

test('SSC verifies a committed write after its response is lost only when the runtime applied it', async () => {
  const ssc = { ...collect(providers.base).find(step => step.id === 'ssc'), key: 'base:ssc' }
  let enabled = false, runtimeEnabled = false, version = 'old', writes = 0
  const session = createInitSession(async (_, options) => {
    if (!options.json) return { enabled, version, runtimeEnabled, needsRestart: enabled !== runtimeEnabled, applied: enabled === runtimeEnabled }
    assert.equal(options.json.version, version)
    enabled = runtimeEnabled = options.json.enabled; version = 'new'; writes++
    throw new TypeError('connection reset after commit')
  }, 'target', undefined, [ssc])
  await session.load({})
  const result = await session.save({ 'base:ssc': true }, {})
  assert.equal(result.success, true); assert.equal(result.needsRestart, false)
  assert.equal((await session.save({ 'base:ssc': true }, {})).success, true)
  assert.equal(writes, 1)
})

test('SSC recovery rejects a committed file whose runtime flag was not applied', async () => {
  const ssc = { ...collect(providers.base).find(step => step.id === 'ssc'), key: 'base:ssc' }
  let enabled = false, version = 'old'
  const session = createInitSession(async (_, options) => {
    if (!options.json) return { enabled, version, runtimeEnabled: false, needsRestart: enabled, applied: !enabled }
    enabled = options.json.enabled; version = 'new'
    throw new TypeError('connection reset after commit')
  }, 'target', undefined, [ssc])
  await session.load({})
  assert.equal((await session.save({ 'base:ssc': true }, {})).success, false)
})

test('SSC does not silently overwrite a conflicting value and can be explicitly reloaded', async () => {
  const ssc = { ...collect(providers.base).find(step => step.id === 'ssc'), key: 'base:ssc' }
  let enabled = false, version = 'old', writes = 0
  const session = createInitSession(async (_, options) => {
    if (!options.json) return { enabled, version, runtimeEnabled: false, needsRestart: enabled }
    if (options.json.version !== version) throw Object.assign(new Error('SSC conflict'), { status: 409 })
    writes++; enabled = options.json.enabled; version = 'saved'
    return { enabled, version, runtimeEnabled: false, needsRestart: enabled }
  }, 'target', undefined, [ssc])
  await session.load({}); version = 'external-edit'
  assert.equal((await session.save({ 'base:ssc': true }, {})).success, false)
  assert.equal(writes, 0)
  const refreshed = await session.reload(ssc.key, {})
  assert.equal(refreshed.data.version, 'external-edit')
  assert.equal((await session.save({ 'base:ssc': true }, {})).success, true)
  assert.equal(writes, 1)
})

test('SSC recovery preserves the original write error if readback fails and respects cancellation', async () => {
  const ssc = collect(providers.base).find(step => step.id === 'ssc')
  const original = new TypeError('write response missing'), controller = new AbortController()
  await assert.rejects(ssc.save({ request: async (_, json) => { throw json ? original : new Error('read unavailable') },
    draft: true, data: { version: 'old' } }), error => error === original)
  let reads = 0
  await assert.rejects(ssc.save({ request: async (_, json) => { if (!json) reads++; controller.abort(); throw original },
    draft: true, data: { version: 'old' }, signal: controller.signal }), error => error === original)
  assert.equal(reads, 0)
})
test('anti-cheat publishes independent retryable item/projectile/bugfix steps and rejects logical failures', async () => {
  const steps = collect(providers.antiCheat)
  assert.deepEqual(steps.map(step => step.id), ['item','proj','bugfix'])
  await assert.rejects(steps[0].load({ request: async () => ({ config: { status: '500', error: '上游配置失败' } }) }), /上游配置失败/)
  await assert.rejects(steps[1].save({ request: async () => ({ results: { proj: { status: 'error', error: '未同步' } } }), draft: true }), /未同步/)
})
