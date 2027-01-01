import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const pluginDir = path.join(root, 'plugins/anti-cheat/plugin')
const dllPath = path.join(pluginDir, 'AntiCheat.dll')
const foreignTypes = /\b(?:LoginFix|OnlineData|PromotionManager|PromotionConfig|QQBind|AccountSync|HouseCore|ShopUICore|AutoBackup|CrossTransfer|TransferProtocol|FileManager|AutoRegister|BossTimeLock|WebRestServer|RiskControl|Curfew|UserAdmin|PersonalPermissionManager|SSELogger)\b/
const foreignRoutes = /\/data\/(?:tasks|promotion|qq)\/|\/data\/online\/(?:hourly|ranking|player|all-stat)|\/tsweb\/qqsync/

test('反作弊源码不再包含或启动独立插件的业务模块', () => {
  const files = readdirSync(pluginDir).filter(name => name.endsWith('.cs'))
  for (const removed of ['OnlineData.cs', 'TaskScheduler.cs', 'PromotionConfig.cs', 'QQ.cs', 'AccountSync.cs']) {
    assert.ok(!files.includes(removed), removed)
  }
  for (const file of files) {
    const source = readFileSync(path.join(pluginDir, file), 'utf8')
    assert.doesNotMatch(source, foreignTypes, file)
    assert.doesNotMatch(source, foreignRoutes, file)
    // 风控使用的是 .NET 的任务调度器，并非已移除的旧自动任务模块。
    assert.doesNotMatch(source.replaceAll('System.Threading.Tasks.TaskScheduler', ''), /\bTaskScheduler\b/, file)
    assert.doesNotMatch(source, /daily_min\s*=\s*daily_min\s*\+\s*1/, file)
  }
})

test('可下发 DLL 不含无关管理、玩法、跨服及旧 REST 接管实现', {
  skip: !existsSync(dllPath),
}, () => {
  const dll = readFileSync(dllPath)
  const metadata = dll.toString('latin1')
  assert.ok(metadata.includes('AntiCheat'))
  for (const type of ['LoginFix', 'HouseCore', 'ShopUICore', 'AutoBackup', 'CrossTransfer', 'FileManager', 'AutoRegister', 'BossTimeLock', 'WebRestServer', 'RiskControl', 'Curfew', 'UserAdmin', 'PersonalPermissionManager', 'SSELogger', 'OnlineData', 'PromotionManager', 'PromotionConfig', 'QQBind', 'AccountSync', 'AutoTask', 'OnSecondTick']) {
    assert.ok(!metadata.includes(type), type)
  }
  for (const text of [dll.toString('utf16le'), dll.subarray(1).toString('utf16le')]) {
    assert.doesNotMatch(text, foreignRoutes)
    assert.doesNotMatch(text, /daily_min\s*=\s*daily_min\s*\+\s*1/)
    assert.ok(!text.includes('task_execution_logs'))
    assert.ok(!text.includes('promotion_config.json'))
  }
})

test('C# 实际清理方法保留其它实例的同 URL 路由', { timeout: 300000 }, () => {
  const main = readFileSync(path.join(pluginDir, 'Main.cs'), 'utf8')
  const marker = '        private readonly HashSet<Rests.RestCommand> _registeredRestRoutes'
  const start = main.indexOf(marker)
  const end = main.lastIndexOf('    }')
  assert.ok(start > 0 && end > start)
  const tmpRoot = path.join(root, 'tmp')
  mkdirSync(tmpRoot, { recursive: true })
  const dir = mkdtempSync(path.join(tmpRoot, 'anti-cheat-isolation-'))
  const xml = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  writeFileSync(path.join(dir, 'Checks.csproj'), `<Project Sdk="Microsoft.NET.Sdk">
    <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup>
    <ItemGroup>
      <Compile Include="${xml(fileURLToPath(new URL('./fixtures/plugin-isolation.cs', import.meta.url)))}" />
    </ItemGroup>
  </Project>`)
  writeFileSync(path.join(dir, 'RouteOwner.cs'), `using System.Reflection;
using TShockAPI;
public class RouteOwner {
  public void Register(Rests.RestCommand command) => RegisterRestRoute(command);
  public void Unload() => CleanupRestApiRoutes();
${main.slice(start, end)}
}`)
  const result = spawnSync('dotnet', ['run', '--project', path.join(dir, 'Checks.csproj'), '-c', 'Release', '--verbosity', 'quiet', '--', dir], {
    encoding: 'utf8', timeout: 240000, cwd: root,
  })
  assert.equal(result.error, undefined, String(result.error))
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /isolation checks passed/)
})
