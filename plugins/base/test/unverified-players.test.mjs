import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'

test('actual game-side unverified query distinguishes authentication, registration and pre-spawn connections', { timeout: 120000 }, async t => {
  await mkdir('tmp', { recursive: true })
  const dir = await mkdtemp(path.resolve('tmp/unverified-players-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const project = path.join(dir, 'Checks.csproj')
  const sources = ['plugins/base/plugin/UnverifiedPlayers.cs', 'plugins/base/plugin/SessionLogin.cs', 'plugins/base/plugin/SessionWork.cs', 'plugins/registration/plugin/OrdinaryLogin.cs', 'shared/LoginProviders.cs', 'shared/SessionPolicies.cs', 'shared/DimensionAccountDirectory.cs', 'plugins/base/test/fixtures/unverified-players.cs']
  await writeFile(project, `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable><EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup><ItemGroup>${sources.map(file => `<Compile Include="${path.resolve(file)}" />`).join('')}</ItemGroup></Project>`)
  const result = spawnSync('dotnet', ['run', '--project', project, '-c', 'Release'], { encoding: 'utf8', timeout: 90000 })
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /Unverified session checks passed \(\d+ checks\)/)
})
