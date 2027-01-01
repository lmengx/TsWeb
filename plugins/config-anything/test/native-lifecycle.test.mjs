import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

test("native config reload uses the real HotReload ledger and cleans up failed loads", { timeout: 300000 }, async t => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const dir = await fs.mkdtemp(path.join(root, "tmp/native-config-reload-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const xml = value => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  const include = file => `<Compile Include="${xml(file)}" />`;
  async function project(folder, name, sources, dependencies = [], extra = "") {
    const target = path.join(dir, folder);
    await fs.mkdir(target);
    const file = path.join(target, "Build.csproj");
    await fs.writeFile(file, `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><AssemblyName>${name}</AssemblyName><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable>${extra}</PropertyGroup><ItemGroup>${sources.map(include).join("")}${dependencies.map(dep => `<ProjectReference Include="${xml(dep)}" />`).join("")}<PackageReference Include="MonoMod.RuntimeDetour" Version="25.2.3" /><PackageReference Include="Newtonsoft.Json" Version="13.0.3" /></ItemGroup></Project>`);
    return file;
  }
  const core = await project("core", "LifecycleApi", [
    "plugins/config-anything/plugin/ReadCatalog.cs",
    "plugins/config-anything/plugin/ReloadSubscriptions.cs",
    "plugins/config-anything/plugin/PluginLifecycle.cs",
    "plugins/config-anything/test/fixtures/native-lifecycle-api.cs",
  ].map(file => path.join(root, file)));
  // Compile the actual local loader source, with only its game API replaced by the fixture.
  const loader = await project("loader", "HotReload", [path.resolve(root, "../../TsWeb/plugin-son/HotReload/Core.cs")], [core]);
  await fs.writeFile(path.join(dir, "loader/Plugin.cs"), `using TerrariaApi.Server;
    namespace HotReload;
    public class LoaderPlugin(Terraria.Main game) : TerrariaPlugin(game) { public override void Initialize() { } }`);
  const plugin = await project("plugin", "NativeFixture", [], [core]);
  await fs.writeFile(path.join(dir, "plugin/Plugin.cs"), `using System.Runtime.CompilerServices;
    using LifecycleFixture; using TerrariaApi.Server; using TShockAPI.Hooks;
    [ApiVersion(2, 1)] public class NativePlugin : TerrariaPlugin {
      public NativePlugin(Terraria.Main game) : base(game) {
        GeneralHooks.ReloadEvent += Callback;
        if (State.FailConstructor) { OpaqueConfiguration.Subscribe(); throw new Exception("fixture failure"); }
      }
      [MethodImpl(MethodImplOptions.NoInlining)] public override void Initialize() {
        GeneralHooks.ReloadEvent += Callback;
        if (State.FailInitialize) { OpaqueConfiguration.Subscribe(); throw new Exception("fixture failure"); }
      }
      private void Callback(ReloadEventArgs args) => State.Calls++;
      protected override void Dispose(bool disposing) {
        if (State.FailDispose) throw new Exception("dispose failure");
        State.Disposed++;
        // Like LazyAPI, this fixture leaves anonymous/static Reload subscriptions to the observer.
      }
    }`);
  const checks = await project("checks", "Checks", [path.join(root, "plugins/config-anything/test/fixtures/native-lifecycle.cs")], [core, loader], "<OutputType>Exe</OutputType>");
  function run(args) {
    const result = spawnSync("dotnet", args, { cwd: root, encoding: "utf8", timeout: 240000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result.stdout;
  }
  run(["build", plugin, "-c", "Release", "-v", "quiet", "--nologo"]);
  run(["build", checks, "-c", "Release", "-v", "quiet", "--nologo"]);
  for (const mode of ["success", "constructor-failure", "initialize-failure", "dispose-failure", "late-consumer"]) {
    assert.match(run([
      path.join(dir, "checks/bin/Release/net9.0/Checks.dll"), path.join(dir, mode),
      path.join(dir, "plugin/bin/Release/net9.0/NativeFixture.dll"), mode,
    ]), /native lifecycle checks passed/);
  }
});
