import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export async function writeJsonAtomic(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try { await fs.writeFile(temporary, JSON.stringify(value, null, 2)); await fs.rename(temporary, file) }
  finally { await fs.rm(temporary, { force: true }).catch(() => {}) }
}

export async function recoverPluginTransactions(pluginsDir, registryFile) {
  const root = path.join(pluginsDir, '.transactions')
  let files
  try { files = await fs.readdir(root) } catch (error) { if (error.code === 'ENOENT') return; throw error }
  for (const file of files.filter(file => file.endsWith('.json'))) {
    const journalFile = path.join(root, file)
    const tx = JSON.parse(await fs.readFile(journalFile, 'utf8'))
    for (const name of [tx.name, tx.backup, tx.stage]) {
      if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) throw new Error('非法插件恢复日志')
    }
    const dir = path.join(pluginsDir, tx.name), backup = path.join(pluginsDir, tx.backup)
    if (!tx.committed) {
      let hasBackup = false
      try { hasBackup = (await fs.stat(backup)).isDirectory() } catch (error) { if (error.code !== 'ENOENT') throw error }
      if (hasBackup) { await fs.rm(dir, { recursive: true, force: true }); await fs.rename(backup, dir) }
      let registry
      try { registry = JSON.parse(await fs.readFile(registryFile, 'utf8')) }
      catch (error) { if (error.code !== 'ENOENT') throw error; registry = { plugins: [] } }
      if (!Array.isArray(registry.plugins)) throw new Error('无法恢复损坏的插件注册表')
      if (tx.snapshot) {
        const i = registry.plugins.findIndex(entry => entry.name === tx.name)
        if (i < 0) registry.plugins.push(tx.snapshot)
        else registry.plugins[i] = tx.snapshot
        await writeJsonAtomic(registryFile, registry)
      }
    }
    await fs.rm(path.join(pluginsDir, tx.stage), { recursive: true, force: true })
    if (tx.committed && !tx.keepBackup) await fs.rm(backup, { recursive: true, force: true })
    await fs.rm(journalFile)
  }
}
