import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const pluginDir = fileURLToPath(new URL('../plugin/', import.meta.url))
const dllPath = path.join(pluginDir, 'AntiCheat.dll')

test('反作弊不包含或初始化独立状态面板，也不清理它的命令和路由', () => {
  const files = readdirSync(pluginDir).filter(name => name.endsWith('.cs'))
  assert.ok(files.includes('Main.cs'))
  assert.ok(files.includes('AntiCheat.cs'))
  assert.ok(!files.includes('StatusPanel.cs'))
  for (const name of files) {
    const source = readFileSync(path.join(pluginDir, name), 'utf8')
    assert.doesNotMatch(source, /StatusPanel|statuspanel|statustext|"st"/, name)
  }
})

test('可下发的 AntiCheat.dll 已移除状态面板类型、命令和旧推送通道', {
  skip: !existsSync(dllPath),
}, () => {
  const dll = readFileSync(dllPath)
  const metadata = dll.toString('latin1')
  assert.ok(metadata.includes('AntiCheat'))
  assert.ok(!metadata.includes('StatusPanel'))
  const strings = [dll.toString('utf16le'), dll.subarray(1).toString('utf16le')]
  for (const text of strings) {
    assert.ok(!text.includes('/data/statuspanel/'))
    assert.ok(!text.includes('/tsweb/statuspanel'))
    assert.ok(!text.includes('statustext'))
  }
})
