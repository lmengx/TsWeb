import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { nameRejection } from '../../dimensions/name-policy.js'

const here = fileURLToPath(new URL('.', import.meta.url))
test('center and game admission obey the same name cases, including the historical multiline ID', { timeout: 120000 }, async t => {
  const cases = JSON.parse(await fs.readFile(path.join(here, 'cases.json'), 'utf8'))
  for (const row of cases) assert.equal(!!nameRejection(row.name), row.rejected, JSON.stringify(row.name))
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'name-guard-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const project = path.join(dir, 'Checks.csproj')
  const files = ['../plugin/Main.cs', '../../../shared/PlayerNamePolicy.cs', '../../dimensions/plugin/DimensionNameGuard.cs', 'Checks.cs'].map(file => path.resolve(here, file))
  await fs.writeFile(project, `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><OutputType>Exe</OutputType><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable><EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup><ItemGroup>${files.map(file => `<Compile Include="${file}" />`).join('')}</ItemGroup></Project>`)
  const { stdout } = await promisify(execFile)('dotnet', ['run', '--project', project, '-c', 'Release', '--', path.join(here, 'cases.json')], { timeout: 100000 })
  assert.match(stdout, /NameGuard admission checks passed/)
})
