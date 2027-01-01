import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

test('production projectile cleanup deactivates server damage, preserves exact keys and suppresses death effects', { timeout: 120000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dimension-projectiles-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const files = ['../plugin/DimensionProjectiles.cs', './fixtures/ProjectileChecks.cs'].map(p => fileURLToPath(new URL(p, import.meta.url)))
  const project = path.join(dir, 'Checks.csproj')
  await fs.writeFile(project, `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><OutputType>Exe</OutputType><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup>${files.map(p => `<Compile Include="${p.replaceAll('&', '&amp;')}"/>`).join('')}</ItemGroup></Project>`)
  const { stdout } = await promisify(execFile)('dotnet', ['run', '--project', project, '-c', 'Release', '--nologo'], { windowsHide: true, timeout: 100000, maxBuffer: 1048576 })
  assert.match(stdout, /Dimension projectile checks passed: 9/)
  const bridge = await fs.readFile(new URL('../plugin/DimensionsBridge.cs', import.meta.url), 'utf8')
  assert.match(bridge, /ServerJoin.Register\(this, OnEntityJoin, int.MaxValue\)/)
  assert.match(bridge, /OnEntityJoin\(JoinEventArgs args\).*DimensionProjectiles.ClearOwner\(args.Who\)/)
  assert.match(bridge, /OnLeave\(LeaveEventArgs args\).*DimensionProjectiles.ClearOwner\(args.Who\)/)
  assert.match(bridge, /ServerJoin.Deregister\(this, OnEntityJoin\)/)
})
