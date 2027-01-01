import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import express from 'express'
import { Context } from '@deepseek-ai/cordis'
import { businessAuth } from '../../accounts/test/business-auth.mjs'
import * as canonical from '../mode.js'
import { testConnection, validateMode } from '../connection.js'

const configured = () => ({ mode: 'onebot', official: { appId: '123', appSecret: 'test-secret' }, onebot: { endpoint: 'http://localhost:5700', accessToken: 'saved-secret', botQq: '123456' } })
test('mode readiness requires both official fields and valid OneBot address', () => {
  for (const mode of ['official', 'hybrid']) {
    const config = configured(); config.mode = mode; config.official.appSecret = ''
    assert.throws(() => validateMode(config), /AppSecret/)
    config.official.appSecret = 'test-secret'; config.official.appId = ''
    assert.throws(() => validateMode(config), /AppID/)
  }
  const config = configured(); config.onebot.endpoint = 'http://user:secret@localhost'
  assert.throws(() => validateMode(config), /Endpoint/)
  config.onebot.endpoint = 'ws://localhost:5700'; config.onebot.accessToken = ''
  assert.doesNotThrow(() => validateMode(config), 'OneBot authentication can be disabled by its operator')
})
test('official credential check uses token API and never exposes remote secrets', async () => {
  let request
  const config = configured()
  const result = await testConnection(config, 'official', { fetchImpl: async (url, options) => {
    request = { url, body: JSON.parse(options.body) }; return { ok: true, json: async () => ({access_token:'must-not-expose'}) }
  } })
  assert.equal(result.ok, true)
  assert.equal(request.url, 'https://bots.qq.com/app/getAppAccessToken')
  assert.deepEqual(request.body, { appId:'123',clientSecret:'test-secret' })
  assert.equal(JSON.stringify(result).includes('must-not-expose'), false)
  const failure = await testConnection(config, 'official', { fetchImpl: async () => { throw new Error('upstream echoed test-secret') } })
  assert.equal(failure.ok, false); assert.equal(JSON.stringify(failure).includes('test-secret'), false)
})
test('OneBot checks authenticated login, exact QQ and online state without messages', async () => {
  const calls = []
  let online = true
  const fetchImpl = async (url, options) => {
    calls.push(new URL(url).pathname)
    assert.equal(options.headers.Authorization, 'Bearer saved-secret')
    return { ok: true, status: 200, json: async () => ({ status:'ok',retcode:0,data:url.endsWith('get_login_info') ? {user_id:123456} : {online,good:true} }) }
  }
  assert.equal((await testConnection(configured(), 'onebot', {fetchImpl})).ok, true)
  assert.deepEqual(calls, ['/get_login_info','/get_status'])
  online = false
  assert.equal((await testConnection(configured(), 'onebot', {fetchImpl})).ok, false)
  const config = configured(); config.onebot.botQq = '654321'
  assert.match((await testConnection(config, 'onebot', {fetchImpl})).message, /不一致/)
})
test('HTTP mode changes reject incomplete bots, preserve disk and merge saved secrets for draft tests', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'qq-mode-'))
  const app = express(); app.use(express.json())
  const remote = express(); remote.use(express.json())
  remote.post('/:action', (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer saved-secret')
    res.json({status:'ok',retcode:0,data:req.params.action === 'get_login_info' ? {user_id:123456} : {online:true,good:true}})
  })
  const remoteServer = remote.listen(0, '127.0.0.1'); await new Promise(resolve => remoteServer.once('listening',resolve))
  t.after(() => { remoteServer.closeAllConnections(); remoteServer.close() })
  const ctx = new Context()
  ctx.provide('webServer',{app}); ctx.provide('auth',businessAuth()); ctx.provide('paths',{dataOf:name=>path.join(directory,name)})
  ctx.provide('plugins',{get:()=>null})
  const fork = await ctx.plugin({...canonical,name:'test-qq-config'})
  ctx.qqServe.config = configured(); ctx.qqServe.config.official = {appId:'',appSecret:''}
  ctx.qqServe.config.onebot.endpoint = 'http://127.0.0.1:' + remoteServer.address().port
  await ctx.qqServe.save()
  const server = app.listen(0,'127.0.0.1'); await new Promise(resolve=>server.once('listening',resolve))
  t.after(async()=>{ await fork.dispose(); server.closeAllConnections(); remoteServer.closeAllConnections(); await Promise.all([new Promise(r=>server.close(r)),new Promise(r=>remoteServer.close(r))]); await rm(directory,{recursive:true,force:true}) })
  const file = path.join(directory,'qq-serve/config.json'), before = await readFile(file,'utf8')
  const post = (route,body) => fetch('http://127.0.0.1:'+server.address().port+'/api/qq-serve/'+route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
  for (const mode of ['official','hybrid']) {
    const response = await post('config',{mode})
    assert.equal(response.status,400); assert.match((await response.json()).error,/AppID/)
    assert.equal(ctx.qqServe.config.mode,'onebot'); assert.equal(await readFile(file,'utf8'),before)
  }
  const response = await post('test',{provider:'onebot',onebot:{botQq:'123456'}})
  assert.equal(response.status,200); assert.equal((await response.json()).ok,true)
  assert.equal(await readFile(file,'utf8'),before)
  const invalid = await post('test',{provider:'official'})
  assert.equal(invalid.status,400)
  const incomplete = await post('config',{mode:'hybrid',official:{appId:'123'}})
  assert.equal(incomplete.status,400); assert.match((await incomplete.json()).error,/AppSecret/)
  const saved = await post('config',{mode:'hybrid',official:{appId:'123',appSecret:'test-secret'}})
  assert.equal(saved.status,200); const body = await saved.text()
  assert.equal(body.includes('test-secret'),false); assert.equal(body.includes('saved-secret'),false)
  assert.equal(ctx.qqServe.config.mode,'hybrid'); assert.equal(ctx.qqServe.config.onebot.accessToken,'saved-secret')
  const behavior = { lotteryEnabled: true, lotteryAdminsOnly: false, welcomeEnabled: true, welcomeText: '欢迎来到测试群', recallPasswordEnabled: true }
  const settings = await post('config', { onebot: { behavior } })
  assert.equal(settings.status, 200); assert.deepEqual((await settings.json()).onebot.behavior, behavior)
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).onebot.behavior, behavior)
  const partial = await post('config', { onebot: { behavior: { lotteryEnabled: false } } })
  assert.deepEqual((await partial.json()).onebot.behavior, { ...behavior, lotteryEnabled: false })
  const stored = await readFile(file, 'utf8')
  for (const behavior of [{ welcomeEnabled: true, welcomeText: '' }, { lotteryEnabled: 'true' }, { welcomeText: '长'.repeat(501) }]) {
    assert.equal((await post('config', { onebot: { behavior } })).status, 400)
    assert.equal(await readFile(file, 'utf8'), stored)
  }
  await ctx.qqServe.load(); assert.deepEqual(ctx.qqServe.config.onebot.behavior, { ...behavior, lotteryEnabled: false })
  assert.equal(ctx.qqServe.config.onebot.accessToken, 'saved-secret')
})
