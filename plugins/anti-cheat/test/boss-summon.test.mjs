import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { Context } from '@deepseek-ai/cordis'
import { businessAuth } from '../../accounts/test/business-auth.mjs'
import { apply } from '../index.js'

test('Boss protection forwards its own false switch without modifying other switches', async () => {
  const ctx = new Context(), routes = new Map(), writes = []
  ctx.auth = businessAuth({ verifyAuth: () => (_req, _res, next) => next(), requireServerManager: () => (_req, _res, next) => next() })
  ctx.webServer = { app: { get() {}, post: (url, ...handlers) => routes.set(url, handlers.at(-1)) } }
  ctx.servers = { list: async () => [{ id: 'test' }], getRaw: () => ({ id: 'test' }) }
  ctx.tshock = { postFor: async (...args) => { writes.push(args); return { ok: true, status: 200, data: { status: '200' } } } }
  await apply(ctx)
  for (const value of [false, true]) {
    const res = { status() { return this }, json(body) { this.body = body } }
    await routes.get('/api/anticheat/bugfix/set')({ headers: { 'x-server-id': 'test' }, body: { bossSummonConditions: value } }, res)
    assert.equal(res.body.status, '200')
    const params = new URL(writes.at(-1)[1], 'http://localhost').searchParams
    assert.deepEqual([...params], [['bossSummonConditions', String(value)]])
  }
})

test('actual Boss guard replays summon packets, fish packets, world transitions and spawn fallback', { timeout: 300000 }, () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  const xml = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  fs.mkdirSync(path.join(root, 'tmp'), { recursive: true })
  const dir = fs.mkdtempSync(path.join(root, 'tmp/boss-summon-checks-'))
  // NPCID constants come from the same API used by the production DLL; game state and hooks are isolated.
  const api = path.resolve(process.env.TsWebApiDir || process.env.TSWEB_API_DIR || path.resolve(root, '../../TsWeb/plugin/api'), 'OTAPI.dll')
  const source = path.join(root, 'plugins/anti-cheat/plugin/BossSummonGuard.cs')
  const fixture = path.join(root, 'plugins/anti-cheat/test/fixtures/boss-summon.cs')
  fs.writeFileSync(path.join(dir, 'Checks.csproj'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable><NoWarn>CS0436</NoWarn></PropertyGroup><ItemGroup><Reference Include="OTAPI"><HintPath>${xml(api)}</HintPath></Reference><Compile Include="${xml(source)}"/><Compile Include="${xml(fixture)}"/></ItemGroup></Project>`)
  const result = spawnSync('dotnet', ['run', '--project', path.join(dir, 'Checks.csproj'), '-c', 'Release', '--verbosity', 'quiet'], { cwd: root, encoding: 'utf8', timeout: 240000 })
  assert.equal(result.error, undefined, String(result.error))
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /boss summon checks passed/)
})

test('Boss biome validation scans actual OTAPI tiles and uses vanilla thresholds', { timeout: 300000 }, () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  const xml = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  fs.mkdirSync(path.join(root, 'tmp'), { recursive: true })
  const dir = fs.mkdtempSync(path.join(root, 'tmp/boss-biome-native-'))
  const api = (process.env.TsWebApiDir || process.env.TSWEB_API_DIR || path.resolve(root, '../../TsWeb/plugin/api'))
  const source = path.join(root, 'plugins/anti-cheat/plugin/BossSummonGuard.cs')
  const fixture = path.join(root, 'plugins/anti-cheat/test/fixtures/boss-biome-native.cs')
  fs.writeFileSync(path.join(dir, 'Checks.csproj'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable><NoWarn>CS0436</NoWarn></PropertyGroup><ItemGroup><PackageReference Include="Newtonsoft.Json" Version="13.0.3"/><Reference Include="OTAPI"><HintPath>${xml(path.join(api, 'OTAPI.dll'))}</HintPath></Reference><Reference Include="ModFramework"><HintPath>${xml(path.join(api, 'ModFramework.dll'))}</HintPath></Reference><Compile Include="${xml(source)}"/><Compile Include="${xml(fixture)}"/></ItemGroup></Project>`)
  const result = spawnSync('dotnet', ['run', '--project', path.join(dir, 'Checks.csproj'), '-c', 'Release', '--verbosity', 'quiet'], { cwd: root, encoding: 'utf8', timeout: 240000 })
  assert.equal(result.error, undefined, String(result.error))
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /native boss biome checks passed: 18/)
})
