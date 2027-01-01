import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../../', import.meta.url))
test('actual C# file service and native HTTP: boundaries, atomic upload, cancel, conflict, form payload and lifecycle', { timeout: 300000 }, () => {
  fs.mkdirSync(path.join(root, 'tmp'), { recursive: true })
  const dir = fs.mkdtempSync(path.join(root, 'tmp/file-manager-csharp-'))
  const xml = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  const files = ['../plugin/FileStore.cs', '../plugin/FileManagerPlugin.cs', './fixtures/checks.cs'].map(file => fileURLToPath(new URL(file, import.meta.url)))
  const api = path.resolve(process.env.TsWebApiDir || process.env.TSWEB_API_DIR || path.resolve(root, '../../TsWeb/plugin/api'), 'HttpServer.dll')
  fs.writeFileSync(path.join(dir, 'Checks.csproj'), `<Project Sdk="Microsoft.NET.Sdk">
    <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup>
    <ItemGroup>${files.map(file => `<Compile Include="${xml(file)}" />`).join('')}
      <Reference Include="HttpServer"><HintPath>${xml(api)}</HintPath></Reference>
    </ItemGroup></Project>`)
  const result = spawnSync('dotnet', ['run', '--project', path.join(dir, 'Checks.csproj'), '-c', 'Release', '--verbosity', 'quiet', '--', dir], {
    cwd: root, encoding: 'utf8', timeout: 240000,
  })
  assert.equal(result.error, undefined, String(result.error))
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /file manager checks passed/)
})
