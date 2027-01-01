import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import path from 'node:path'

test('matching native TShock parser requires a prefix before the command name', { timeout: 300000 }, async t => {
  const root = process.cwd(), api = (process.env.TsWebApiDir || process.env.TSWEB_API_DIR || path.resolve(root, '../../TsWeb/plugin/api'))
  const dir = await mkdtemp(path.join(root, 'tmp/native-console-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const references = ['TShockAPI', 'OTAPI', 'TerrariaServer', 'HttpServer', 'ModFramework']
    .map(name => `<Reference Include="${name}"><HintPath>${path.join(api, name + '.dll')}</HintPath></Reference>`).join('')
  const project = path.join(dir, 'Probe.csproj')
  await writeFile(project, `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup><ItemGroup>${references}<Compile Include="${path.join(root, 'plugins/servers/test/fixtures/native-command-parser.cs')}" /><PackageReference Include="Newtonsoft.Json" Version="13.0.3" /><PackageReference Include="GetText.NET" Version="8.0.5" /></ItemGroup></Project>`)
  const result = spawnSync('dotnet', ['run', '--project', project, '-c', 'Release'], { encoding: 'utf8', timeout: 240000, cwd: dir })
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /help -> elp; \/help -> help; \.help -> help/)
})
