import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { businessAuth } from '../../accounts/test/business-auth.mjs'
import { apply } from '../index.js'

async function fixture(read = { ok: true, status: 200, data: { 限制列表: [{ 限制物品: [1], 限制弹幕: [1] }] } }, write = { ok: true, status: 200, data: { status: '200' } }) {
  const ctx = new Context(), routes = new Map(), calls = []
  ctx.auth = businessAuth({ verifyAuth: () => () => {}, requireServerManager: () => () => {} })
  ctx.webServer = { app: { get() {}, post: (url, ...handlers) => routes.set(url, handlers.at(-1)) } }
  ctx.servers = { list: async () => [{ id: 'target' }], getRaw: id => id === 'target' ? { id } : null }
  ctx.tshock = {
    fetchFor: async (...args) => { calls.push(['read', ...args]); return read },
    postFor: async (...args) => { calls.push(['write', ...args]); return write },
  }
  await apply(ctx)
  return { calls, async request(body) {
    const res = { code: 200, status(code) { this.code = code; return this }, json(body) { this.body = body; return this } }
    await routes.get('/api/anticheat/enable')({ body, headers: { 'x-server-id': 'target' } }, res)
    return res
  } }
}
test('initialization can disable both checks without reading or overwriting rule lists', async () => {
  const f = await fixture()
  assert.equal((await f.request({ itemEnabled: false, projEnabled: false })).code, 200)
  assert.deepEqual(f.calls.map(([operation, server, url]) => [operation, server.id, url]), [
    ['write', 'target', '/data/anticheat/enable?itemEnabled=false'],
    ['write', 'target', '/data/anticheat/enable?projEnabled=false'],
  ])
  for (const body of [{ itemEnabled: 'false' }, { item: true, itemEnabled: false }, {}])
    assert.equal((await f.request(body)).code, 400)
})
test('existing enable requests and new true flags preserve configured restrictions', async () => {
  const f = await fixture()
  assert.equal((await f.request({ item: true })).code, 200)
  assert.equal((await f.request({ projEnabled: true })).code, 200)
  assert.ok(f.calls.filter(call => call[0] === 'write').every(call => call[2].startsWith('/data/anticheat/enable?')))
})
test('failed reads cannot trigger default overwrites, and failed writes cannot report success', async () => {
  for (const failure of [{ ok: false, status: 503, data: {} }, { ok: true, status: 200, data: { status: '500' } },
    { ok: true, status: 200, data: { config: { status: '500', error: '读取失败' } } }]) {
    const f = await fixture(failure)
    assert.equal((await f.request({ itemEnabled: true })).code, 500)
    assert.equal(f.calls.some(call => call[0] === 'write'), false)
    const off = await fixture(undefined, failure)
    assert.equal((await off.request({ itemEnabled: false })).code, 500)
  }
})

test('向导只对明确标记为首次初始化的空配置下发默认规则，保留其他空配置',async()=>{
 for (const kind of ['item','proj']){
  const fresh={启用:false,限制列表:[],等待初始化:true,...(kind==='item'
    ?{自动扫描:true,扫描间隔:10,实时审查手持物品:false,没收违禁物品:false}
    :{伤害上限:20000,伤害处理方式:'ban',伤害封禁分钟:0})}
  const custom=kind==='item'?{扫描间隔:123}:{伤害上限:12345,伤害处理方式:'log'}
  for (const config of [fresh,{...fresh,等待初始化:false},{...fresh,等待初始化:undefined},{...fresh,...custom}]){
   const f=await fixture({ok:true,status:200,data:{config:{config}}})
   const r=await f.request({[kind+'Enabled']:true})
   assert.equal(r.code,200)
   const writes=f.calls.filter(([op])=>op==='write')
   assert.equal(writes.length,1)
   const url=new URL(writes[0][2],'http://test')
   if (config===fresh) assert.ok(JSON.parse(url.searchParams.get('config')).限制列表.length>0)
   else assert.equal(url.pathname,'/data/anticheat/enable')
  }
 }
})
