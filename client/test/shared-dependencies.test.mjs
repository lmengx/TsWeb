import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

test('receiver shares actual plugin/library identities and persists safe dependency leases', { timeout: 300000 }, async t => {
  const root = fileURLToPath(new URL('../../', import.meta.url))
  await mkdir(path.join(root, 'tmp'), { recursive: true })
  const dir = await mkdtemp(path.join(root, 'tmp/shared-dependencies-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const xml = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  const sources = ['plugins/tsweb-host/TsWebHost.cs', 'plugins/tsweb-host/RestTransport.cs', 'client/test/fixtures/rest-api.cs', 'plugins/tsweb-host/PluginSync.cs', 'plugins/tsweb-host/PluginReleaseStore.cs', 'client/test/fixtures/shared-dependencies.cs']
  const stub = await readFile(path.join(root, 'client/test/fixtures/host-sync.cs'), 'utf8')
  await writeFile(path.join(dir, 'Api.cs'), stub.slice(stub.indexOf('namespace Terraria\r\n') >= 0 ? stub.indexOf('namespace Terraria\r\n') : stub.indexOf('namespace Terraria\n')))
  const project = path.join(dir, 'SharedChecks.csproj')
  await writeFile(project, `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable><EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup><ItemGroup><Compile Include="Api.cs" />${sources.map(f => `<Compile Include="${xml(path.join(root, f))}" />`).join('')}<Reference Include="HttpServer"><HintPath>${xml(path.resolve(process.env.TsWebApiDir || process.env.TSWEB_API_DIR || path.resolve(root, '../../TsWeb/plugin/api'), 'HttpServer.dll'))}</HintPath></Reference><PackageReference Include="Newtonsoft.Json" Version="13.0.3" /></ItemGroup></Project>`)
  function run(args) {
    const result = spawnSync('dotnet', args, { encoding: 'utf8', cwd: root, timeout: 240000 })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    return result.stdout
  }
  run(['build', project, '-c', 'Release', '-v', 'quiet', '--nologo'])
  const checkDll = path.join(dir, 'bin/Release/net9.0/SharedChecks.dll')
  const dlls = {}
  async function assembly(folder, name, source, dependencies = []) {
    const target = path.join(dir, folder)
    await mkdir(target)
    await writeFile(path.join(target, 'Build.csproj'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><AssemblyName>${name}</AssemblyName><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup>${[checkDll, ...dependencies].map(f => `<Reference Include="${path.basename(f, '.dll')}"><HintPath>${xml(f)}</HintPath></Reference>`).join('')}</ItemGroup></Project>`)
    await writeFile(path.join(target, 'Code.cs'), source)
    run(['build', path.join(target, 'Build.csproj'), '-c', 'Release', '-v', 'quiet', '--nologo'])
    return path.join(target, 'bin/Release/net9.0', name + '.dll')
  }
  dlls.shared = await assembly('shared', 'Shared', `using TerrariaApi.Server;
    public static class SharedApi { public static readonly object Token = new(); }
    [ApiVersion(2, 1)] public class SharedPlugin(Terraria.Main game) : TerrariaPlugin(game) {
      public override string Name => "Shared";
      public override Version Version => new(1, 2);
      public override void Initialize() { FixtureState.ProviderStarts++; }
    }`)
  dlls.helper = await assembly('helper', 'Helper', 'public static class HelperApi { public static readonly object Token = new(); }')
  dlls.changedHelper = await assembly('changed-helper', 'Helper', 'public static class HelperApi { public static readonly object Token = new(); public const int Changed = 1; }')
  for (const name of ['Provider', 'Consumer', 'Broken']) {
    const entry = name === 'Broken' ? 'Consumer' : name
    dlls[name.toLowerCase()] = await assembly(name.toLowerCase(), entry, `using TerrariaApi.Server;
      [ApiVersion(2, 1)] public class ${entry}Plugin(Terraria.Main game) : TerrariaPlugin(game) {
        private readonly bool constructorObserved = FixtureState.CheckConstruction("${entry}Plugin");
        public override string Name => "${entry}";
        public override void Initialize() {
          FixtureState.Starts++;
          ${entry === 'Consumer' ? 'if (FixtureState.FailNextStart) { FixtureState.FailNextStart = false; throw new Exception("restart failure"); }' : ''}
          FixtureState.Tokens[Name] = SharedApi.Token;
          ${name === 'Broken' ? 'throw new Exception("broken consumer");' : ''}
        }
        public object LazyHelper() => HelperApi.Token;
        protected override void Dispose(bool disposing) { FixtureState.Tokens.Remove(Name); }
      }`, [dlls.shared, dlls.helper])
  }
  dlls.framework = await assembly('framework', 'Framework', `using TerrariaApi.Server;
    public static class FrameworkApi { public static object Token => HelperApi.Token; }
    public abstract class FrameworkBase(Terraria.Main game) : TerrariaPlugin(game) {
      public object LazyHelper() => FrameworkApi.Token;
    }
    [ApiVersion(2, 1)] public class FrameworkPlugin(Terraria.Main game) : TerrariaPlugin(game) {
      public override string Name => "Framework";
      public override void Initialize() { }
    }`, [dlls.helper])
  for (const name of ['First', 'Second']) {
    dlls[name.toLowerCase()] = await assembly(name.toLowerCase(), name, `using TerrariaApi.Server;
      [ApiVersion(2, 1)] public class ${name}Plugin(Terraria.Main game) : FrameworkBase(game) {
        public override string Name => "${name}";
        public override void Initialize() { FixtureState.Tokens[Name] = FrameworkApi.Token; }
        protected override void Dispose(bool disposing) { FixtureState.Tokens.Remove(Name); }
      }`, [dlls.framework])
  }
  const args = [dir, dlls.provider, dlls.consumer, dlls.broken, dlls.shared, dlls.helper, dlls.changedHelper, dlls.framework, dlls.first, dlls.second]
  assert.match(run([checkDll, ...args]), /shared dependency checks passed/)
  // Fresh OS process: real collectible contexts and static state must be reconstructed from disk.
  assert.match(run([checkDll, ...args, 'restart']), /shared dependency restart checks passed/)
})
