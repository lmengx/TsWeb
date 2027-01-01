import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createGameOps } from '../gameOps.js'

test('player-data preserves unknown statistics instead of inventing zero', async () => {
  let data = { found: true, deaths: null, fishing_quests: null }
  const ops = createGameOps({ ctx: { tshock: { fetchFor: async () => ({ ok: true, data }) } } })
  const unknown = await ops.playerData({ id: 'test' }, 'Hero')
  assert.equal(unknown.deaths, null); assert.equal(unknown.fishing_quests, null)
  data = { found: true, deaths: 0, fishing_quests: 8 }
  const known = await ops.playerData({ id: 'test' }, 'Hero')
  assert.equal(known.deaths, 0); assert.equal(known.fishing_quests, 8)
})

test('actual C# profile endpoint reads local or shared statistics and managed identity without Users backup', { timeout: 120000 }, async t => {
  const root = fileURLToPath(new URL('../../../../', import.meta.url))
  const dir = await fs.mkdtemp(path.join(root, 'tmp/qq-profile-sqlite-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const source = await fs.readFile(path.join(root, 'plugins/qq-serve/plugin/QqEndpoints.cs'), 'utf8')
  const start = source.indexOf('        public static object PlayerData(')
  const end = source.indexOf('        /// <summary>注册时间', start)
  assert.ok(start > 0 && end > start)
  await fs.writeFile(path.join(dir, 'Endpoint.cs'), 'using TsWeb.Identity;\npublic static partial class QqEndpoints {\n' + source.slice(start, end) + '\n}')
  const fixture = path.join(root, 'plugins/qq-serve/bind/test/fixtures/player-data.cs')
  const directory = path.join(root, 'shared/DimensionAccountDirectory.cs')
  await fs.writeFile(path.join(dir, 'Checks.csproj'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup><Compile Include="${fixture}"/><Compile Include="${directory}"/><PackageReference Include="Microsoft.Data.Sqlite" Version="9.0.0"/></ItemGroup></Project>`)
  const { stdout } = await promisify(execFile)('dotnet', ['run', '--project', path.join(dir, 'Checks.csproj'), '-c', 'Release', '--nologo'], { timeout: 110000, windowsHide: true })
  assert.match(stdout, /profile SQL checks passed: 6/)
})
