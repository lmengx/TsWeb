import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { assemblyIdentity, prepareReceiverFiles } from '../receiver-files.js'
import { copyHostDll } from '../index.js'

const source = new URL('../../tsweb-host/bin/Release/net9.0/TsWebHost.dll', import.meta.url)
const baseFile = new URL('../../base/plugin/Base.dll', import.meta.url)
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tsweb-receiver-files-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const pluginDir = path.join(root, 'ServerPlugins')
  await fs.mkdir(pluginDir)
  return { root, pluginDir }
}
test('reads real .NET assembly identity without loading it and rejects malformed/native images', async () => {
  const bytes = await fs.readFile(source), identity = assemblyIdentity(bytes)
  assert.equal(identity.name, 'TsWebHost')
  assert.equal(identity.version, '2.3.5.0')
  assert.match(identity.moduleId, /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/)
  for (const data of [Buffer.alloc(0), Buffer.from('MZ'), Buffer.alloc(4096), bytes.subarray(0, 1024)]) assert.equal(assemblyIdentity(data), null)
})
test('archives renamed/duplicate receivers outside ServerPlugins and preserves unrelated Base DLL', async t => {
  const { root, pluginDir } = await fixture(t)
  await fs.mkdir(path.join(pluginDir, 'old'))
  const original = await fs.readFile(source)
  await fs.writeFile(path.join(pluginDir, 'TsWebHost.dll'), original)
  await fs.writeFile(path.join(pluginDir, 'old/receiver-backup.dll'), original)
  const base = await fs.readFile(baseFile)
  await fs.writeFile(path.join(pluginDir, 'Base.dll'), base)
  const result = await prepareReceiverFiles(pluginDir, source)
  assert.equal(result.status, 'replaced')
  assert.equal(result.retired.length, 2)
  assert.ok(result.backup.startsWith(path.join(root, '.tsweb-backups')))
  assert.deepEqual(await fs.readFile(path.join(result.backup, 'old/receiver-backup.dll')), original)
  assert.deepEqual(await fs.readFile(path.join(pluginDir, 'Base.dll')), base)
  assert.deepEqual(await fs.readFile(path.join(pluginDir, 'TsWebHost.dll')), original)
  assert.equal((await prepareReceiverFiles(pluginDir, source)).status, 'exists')
})
test('refuses unknown canonical DLL and invalid source without overwriting files', async t => {
  const { root, pluginDir } = await fixture(t), target = path.join(pluginDir, 'TsWebHost.dll')
  await fs.writeFile(target, 'unknown')
  await assert.rejects(prepareReceiverFiles(pluginDir, source), /拒绝覆盖/)
  assert.equal(await fs.readFile(target, 'utf8'), 'unknown')
  const bad = path.join(root, 'bad.dll')
  await fs.writeFile(bad, 'bad')
  await assert.rejects(prepareReceiverFiles(pluginDir, bad), /有效/)
})
test('replacement failure restores all archived receiver DLLs', async t => {
  const { pluginDir } = await fixture(t), bytes = await fs.readFile(source)
  const target = path.join(pluginDir, 'TsWebHost.dll'), old = path.join(pluginDir, 'old.dll')
  await fs.writeFile(target, bytes); await fs.writeFile(old, bytes)
  const io = { ...fs, rename: async (from, to) => {
    if (String(from).endsWith('.pending')) throw new Error('simulated locked target')
    return fs.rename(from, to)
  } }
  await assert.rejects(prepareReceiverFiles(pluginDir, source, io), /原文件已保留或恢复/)
  assert.deepEqual(await fs.readFile(target), bytes); assert.deepEqual(await fs.readFile(old), bytes)
  assert.ok((await fs.readdir(pluginDir)).every(name => !name.endsWith('.pending')))
})
test('rejects a symlink destination and root, leaving external content untouched', async t => {
  const { root, pluginDir } = await fixture(t), external = path.join(root, 'external')
  await fs.mkdir(external)
  const linked = path.join(root, 'linked')
  await fs.symlink(external, linked, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(prepareReceiverFiles(linked, source), /符号链接/)
  assert.deepEqual(await fs.readdir(external), [])
  // Directory junctions also test the canonical-path guard without admin privileges.
  await fs.symlink(external, path.join(pluginDir, 'TsWebHost.dll'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(prepareReceiverFiles(pluginDir, source), /符号链接/)
})
test('serializes repeated local setup and automatically retires renamed receivers', async t => {
  const { pluginDir } = await fixture(t)
  await fs.copyFile(source, path.join(pluginDir, 'old-renamed.dll'))
  const results = await Promise.all([copyHostDll(pluginDir), copyHostDll(pluginDir)])
  assert.deepEqual(results.map(r => r.status), ['replaced', 'exists'])
})
