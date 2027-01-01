import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import express from 'express'
import { Context } from '@deepseek-ai/cordis'
import { apply, inject } from '../index.js'

/**
 * 合并后的装配顺序是显式的：组合根先建 mode 域（提供 qqServe），再把 OneBot 适配器挂上去。
 * 本测试按该顺序验证两件事：
 *   1. qqServe 已就位时，适配器在 apply 期间立刻注册，dispose 时注销；
 *   2. 没有任何 settings 属主时，传输件仍能独立挂载运行（单域装配/测试场景）。
 */
test('transport registers with the mode owner during setup and unregisters on dispose', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'onebot-lifecycle-'))
  const ctx = new Context(), app = express()
  ctx.provide('webServer', { app })
  ctx.provide('auth', { access: { policyApp: () => app } })
  ctx.provide('paths', { dataOf: () => directory })
  for (const name of ['servers', 'tshock']) ctx.provide(name, {})
  let nativeAdapter, nativeRemoved = false
  ctx.provide('qqBind', { registerAdapter(adapter) { nativeAdapter = adapter; return () => { nativeRemoved = true } } })
  let registered, removed = false
  ctx.provide('qqServe', { registerAdapter(name, service) {
    registered = name
    service.configure({ enabled: true, endpoint: 'http://127.0.0.1:12345', accessToken: 'test-only' })
    return () => { removed = true }
  } })
  let fork
  t.after(async () => { await fork?.dispose(); await rm(directory, { recursive: true, force: true }) })
  fork = await ctx.plugin({ name: 'onebot-lifecycle', inject, apply })
  assert.ok(ctx.get('onebotBridge'), 'transport service remains available after setup')
  assert.equal(registered, 'onebot', 'apply 期间就该把适配器交给模式属主，不再等晚到的服务')
  assert.equal(ctx.onebotBridge.status().enabled, true)
  assert.equal(ctx.onebotBridge.status().configured, true)
  assert.deepEqual(await ctx.onebotBridge.handleEvent({ post_type: 'meta_event' }), { ok: true, ignored: true })
  await fork.dispose()
  assert.equal(ctx.get('onebotBridge'), undefined)
  assert.equal(nativeAdapter.name, 'onebot')
  assert.equal(nativeRemoved, true)
  assert.equal(removed, true, 'the mode owner must not retain the old adapter')
})

test('transport still mounts standalone when no mode owner exists', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'onebot-standalone-'))
  const ctx = new Context(), app = express()
  ctx.provide('webServer', { app })
  ctx.provide('auth', { access: { policyApp: () => app } })
  ctx.provide('paths', { dataOf: () => directory })
  for (const name of ['servers', 'tshock']) ctx.provide(name, {})
  let nativeAdapter, nativeRemoved = false
  ctx.provide('qqBind', { registerAdapter(adapter) { nativeAdapter = adapter; return () => { nativeRemoved = true } } })
  let fork
  t.after(async () => { await fork?.dispose(); await rm(directory, { recursive: true, force: true }) })
  fork = await ctx.plugin({ name: 'onebot-standalone', inject, apply })
  assert.ok(ctx.get('onebotBridge'))
  assert.equal(ctx.onebotBridge.status().enabled, false)
  assert.equal(ctx.onebotBridge.status().configured, false)
  await fork.dispose()
  assert.equal(ctx.get('onebotBridge'), undefined)
  assert.equal(nativeAdapter.name, 'onebot')
  assert.equal(nativeRemoved, true)
})
