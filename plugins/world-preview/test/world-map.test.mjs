import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { apply } from '../index.js'
import { WorldMapService } from '../world-map.js'

test('WorldPreview native map renders PNG without History, bounds jobs and clears worlds/unload', { timeout: 300000 }, async t => {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  const dir = await mkdtemp(path.join(root, 'tmp/world-preview-map-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const files = ['plugins/world-preview/plugin/WorldMap.cs', 'plugins/world-preview/plugin/Png.cs', 'plugins/world-preview/test/fixtures/world-map.cs']
  const project = path.join(dir, 'Checks.csproj')
  await writeFile(project, `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable><EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup><ItemGroup>${files.map(f => `<Compile Include="${path.join(root, f)}" />`).join('')}</ItemGroup></Project>`)
  const result = spawnSync('dotnet', ['run', '--project', project, '-c', 'Release'], { encoding: 'utf8', timeout: 240000 })
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /WorldPreview checks passed/)
})

test('world-preview provides the worldMap service and forwards owner-trusted requests to its own game-server routes', async t => {
  const ctx = new Context(), calls = []
  ctx.provide('servers', { getRaw: id => ({ id, token: 'test-secret' }) })
  ctx.provide('tshock', { fetchFor: async (...args) => { calls.push(args); return { ok: true, data: { status: '200', taskId: 'a'.repeat(32) } } } })
  const handle = ctx.plugin({ name: 'world-preview-test', inject: ['servers', 'tshock'], apply })
  await handle.await()
  t.after(async () => { await handle.dispose() })
  assert.equal(typeof ctx.worldMap.call, 'function')

  const req = { headers: { 'x-server-id': 'one' }, user: { username: 'reader' } }
  // 浏览器提交的 owner 不可信：必须被服务端按 token 重算
  await ctx.worldMap.call({ ...req, query: { owner: 'forged' } }, undefined)
  assert.equal(calls.at(-1)[1], '/data/world-preview/map')
  const owner = calls.at(-1)[2].owner
  assert.equal(owner.length, 64)
  assert.notEqual(owner, 'forged')

  await ctx.worldMap.call(req, 'a'.repeat(32))
  assert.equal(calls.at(-1)[1], '/data/world-preview/map/task')
  assert.equal(calls.at(-1)[2].owner, owner)

  await assert.rejects(ctx.worldMap.call(req, 'not-a-task'), /地图任务编号无效/)
  await assert.rejects(ctx.worldMap.call({ headers: {}, user: { username: 'reader' } }, undefined), /请先选择服务器/)
  await assert.rejects(ctx.worldMap.call({ headers: { 'x-server-id': 'one' }, user: {} }, undefined), /请重新登录/)
})

test('world-preview discards in-flight map responses after unload', async () => {
  let resolve
  const service = new WorldMapService({ servers: { getRaw: () => ({}) }, tshock: { fetchFor: () => new Promise(r => { resolve = r }) } })
  const pending = service.call({ headers: { 'x-server-id': 'one' }, user: { username: 'reader' } })
  service.disposed = true; resolve({ ok: true, data: { status: '200' } })
  await assert.rejects(pending, /正在卸载/)
})
