import test from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import { Context } from '@deepseek-ai/cordis'
import { AsyncLocalStorage } from 'node:async_hooks'
import { ensureUpdateGuard, updatePlugin } from '../builtin-update.js'
import { LoaderService } from '../../../src/loader.js'
import { PluginRegistryService } from '../../../src/registry.js'
import { UPDATABLE_BUILTIN } from '../../../src/plugin-gates.js'
const signal = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
test('完整更新桥拒绝 Web，避免绕过前端投放通道', async () => {
  await assert.rejects(updatePlugin({}, 'web', Buffer.from('unused')), /宿主前端必须通过前端投放通道更新/)
})
async function server(t, app) {
  const http = app.listen(0, '127.0.0.1'); await new Promise(r => http.once('listening',r))
  t.after(async () => { http.closeAllConnections(); await new Promise(r => http.close(r)) })
  return 'http://127.0.0.1:' + http.address().port
}
test('repeated Cordis loader lookups and market reloads share a single response guard', async t => {
  const app = express(), ctx = new Context()
  ctx.provide('webServer', { app })
  ctx.provide('terminal', { register() {} })
  ctx.provide('paths', { dataDir: '.', pluginsDir: '.', incomingDir: '.' })
  new LoaderService(ctx, { pluginsDir: '.' })
  const registry = new PluginRegistryService(ctx, {})
  registry.loader = ctx.loader
  const before = app.router.stack.length
  const first = ensureUpdateGuard(ctx.plugins.loader)
  const reloaded = await import('../builtin-update.js?reload=listener-regression')
  const guards = Array.from({ length: 20 }, () => reloaded.ensureUpdateGuard(ctx.plugins.loader))
  assert.equal(app.router.stack.length, before + 1)
  for (const guard of guards) assert.equal(guard, first)
  assert.notEqual(ensureUpdateGuard({ app: express() }), first)
  app.post('/api/automation/agent-poll', (req, res) => res.json({ tracked: first.requests.has(req) }))
  const origin = await server(t, app)
  for (let i = 0; i < 3; i++) {
    const res = await fetch(origin + '/api/automation/agent-poll', { method: 'POST' })
    assert.deepEqual(await res.json(), { tracked: true })
    assert.equal(first.requests.size, 0)
  }
})
test('guard retains disconnected async writes until the handler settles and blocks API during replacement', async t => {
  const app = express(), loader = { app }, started = signal(), complete = signal()
  const state = ensureUpdateGuard(loader)
  assert.equal(ensureUpdateGuard(loader),state)
  app.post('/api/write', async (req,res) => { started.resolve(); await complete.promise; if(!res.destroyed) res.json({ok:true}) })
  app.get('/api/read', (req,res) => res.json({ok:true}))
  const origin = await server(t,app), controller = new AbortController()
  const request = fetch(origin+'/api/write',{method:'POST',signal:controller.signal}).catch(() => null)
  await started.promise; controller.abort(); await request
  await new Promise(r => setImmediate(r))
  assert.equal(state.requests.size,1)
  state.blocked=true
  const denied = await fetch(origin+'/api/read')
  assert.equal(denied.status,503); assert.equal(denied.headers.get('Retry-After'),'2')
  const pending=[...state.requests.values()]
  complete.resolve(); await Promise.all(pending)
  assert.equal(state.requests.size,0)
  state.blocked=false
  assert.equal((await fetch(origin+'/api/read')).status,200)
})
test('managed update serializes host operations, restores lifecycle and temporary gates after failure', async t => {
  const app=express(), entered=signal(), complete=signal(), events=[]
  const fiber={config:{},parent:{plugin(){events.push('restore');return{await:async() => {}}}},dispose:async() => {events.push('dispose')}}
  const loader={app,loaded:new Map(),baseCtx:{registry:{get:() => ({fibers:[fiber]})}}}
  const registry={loader,_operations:new Map(),_operationScope:new AsyncLocalStorage(),
    runExclusive:async(name,fn) => fn(),
    async updateFromTgz(name){ return this.runExclusive(name,async() => {entered.resolve();await complete.promise;throw Error('rejected test package')}) }}
  const original=registry.runExclusive, previously=UPDATABLE_BUILTIN.has('accounts')
  UPDATABLE_BUILTIN.delete('accounts')
  t.after(() => {if(previously)UPDATABLE_BUILTIN.add('accounts')})
  const origin=await server(t,app)
  const task=updatePlugin(registry,'accounts',Buffer.from('test')); const rejected=assert.rejects(task,/rejected test package/)
  await entered.promise
  assert.equal(UPDATABLE_BUILTIN.has('accounts'),true)
  await assert.rejects(registry.runExclusive('other',async() => {}),/事务正在执行/)
  await assert.rejects(updatePlugin(registry,'servers',Buffer.from('test')),/另一个插件/)
  assert.equal((await fetch(origin+'/api/read')).status,503)
  complete.resolve();await rejected
  assert.deepEqual(events,['dispose','restore'])
  assert.equal(UPDATABLE_BUILTIN.has('accounts'),false)
  assert.equal(registry.runExclusive,original)
  assert.equal(ensureUpdateGuard(loader).blocked,false)
})
