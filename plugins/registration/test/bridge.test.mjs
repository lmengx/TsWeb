import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

test('login notifications cross independent collectible plugin assemblies and old disposal preserves replacements', { timeout: 300000 }, async t => {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  await mkdir(path.join(root, 'tmp'), { recursive: true })
  const dir = await mkdtemp(path.join(root, 'tmp/registration-bridge-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const xml = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  for (const name of ['Publisher', 'Receiver']) {
    const project = path.join(dir, name); await mkdir(project)
    await writeFile(path.join(project, name + '.csproj'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup><Compile Include="${xml(path.join(root, 'shared/LoginProviders.cs'))}" /></ItemGroup></Project>`)
    await writeFile(path.join(project, 'Bridge.cs'), `public static class Bridge { public static IDisposable Publish(int claim) => TsWeb.Login.LoginProviders.Publish("qq-bind", _ => claim); public static int Resolve() => TsWeb.Login.LoginProviders.Resolve("Hero"); }`)
  }
  const main = path.join(dir, 'Main'); await mkdir(main)
  await writeFile(path.join(main, 'Main.csproj'), '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><OutputType>Exe</OutputType><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>')
  await writeFile(path.join(main, 'Program.cs'), `
using System.Runtime.Loader;
var publisher = new AssemblyLoadContext("publisher", true);
var receiver = new AssemblyLoadContext("receiver", true);
var a = publisher.LoadFromAssemblyPath(args[0]).GetType("Bridge")!;
var b = receiver.LoadFromAssemblyPath(args[1]).GetType("Bridge")!;
int Resolve() => (int)b.GetMethod("Resolve")!.Invoke(null, null)!;
if (Resolve() != 0) throw new Exception("initial state");
var old = (IDisposable)a.GetMethod("Publish")!.Invoke(null, new object[] { 1 })!;
if (Resolve() != 1) throw new Exception("cross-assembly notification missing");
var replacement = (IDisposable)a.GetMethod("Publish")!.Invoke(null, new object[] { 2 })!;
old.Dispose();
if (Resolve() != 2) throw new Exception("old unload removed new provider");
replacement.Dispose();
if (Resolve() != 0) throw new Exception("unload left callback behind");
publisher.Unload(); receiver.Unload();
Console.WriteLine("cross-assembly cooperation passed");
`)
  async function run(args) {
    const child = spawn('dotnet', args, { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''; child.stdout.on('data', chunk => { output += chunk }); child.stderr.on('data', chunk => { output += chunk })
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve) })
    assert.equal(code, 0, output); return output
  }
  for (const name of ['Publisher', 'Receiver', 'Main']) await run(['build', path.join(dir, name, name + '.csproj'), '--nologo', '-v:q'])
  assert.match(await run([path.join(main, 'bin/Debug/net9.0/Main.dll'), ...['Publisher', 'Receiver'].map(name => path.join(dir, name, 'bin/Debug/net9.0', name + '.dll'))]), /cross-assembly cooperation passed/)
})
