import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'

const planFile = process.argv[2]
const { game, root, platform } = JSON.parse(fs.readFileSync(planFile, 'utf8'))
const work = path.dirname(planFile)
const payload = path.join(work, 'payload')
const backup = path.join(work, 'backup')
const windows = platform.startsWith('win-')
const report = message => console.error(`[TSWebInstaller] ${message}`)

function info(file) {
  return fs.lstatSync(file, { throwIfNoEntry: false })
}

function files(directory, prefix = '') {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const relative = path.join(prefix, entry.name)
    if (entry.isDirectory()) return files(path.join(directory, entry.name), relative)
    if (!entry.isFile()) throw new Error(`发现链接或特殊文件：${relative}`)
    return [relative]
  })
}

function inspect(relative) {
  const target = path.join(root, relative)
  for (let parent = path.dirname(target); parent !== root; parent = path.dirname(parent)) {
    const current = info(parent)
    if (current && !current.isDirectory()) throw new Error(`目标目录不可用：${parent}`)
    if (current) fs.accessSync(parent, fs.constants.W_OK)
  }
  const current = info(target)
  if (current && !current.isFile()) throw new Error(`目标文件不可替换：${target}`)
  return { relative, target, existed: Boolean(current) }
}

function restart() {
  if (!windows && typeof process.execve === 'function') {
    try {
      process.execve(game.executable, [game.executable, ...game.arguments], process.env)
    } catch (error) {
      report(`原位启动失败：${error.message}`)
    }
  }
  const child = spawn(game.executable, game.arguments, {
    cwd: game.directory,
    stdio: 'inherit',
    windowsHide: false,
  })
  if (!windows) {
    process.on('SIGTERM', () => child.kill('SIGTERM'))
    process.on('SIGINT', () => {})
  }
  child.on('error', error => {
    report(`启动 TShock 失败：${error.message}`)
    process.exitCode = 1
  })
  child.on('exit', code => { process.exitCode = code ?? 1 })
}

function applyUpdate(changes) {
  for (const item of changes) {
    const source = path.join(payload, item.relative)
    if (!windows && !item.relative.includes(path.sep) && item.relative.startsWith('TShock.'))
      fs.chmodSync(source, 0o755)
  }
  fs.mkdirSync(backup, { mode: 0o700 })
  fs.writeFileSync(path.join(work, 'backup-manifest.json'),
    JSON.stringify(changes.map(({ relative, existed }) => ({ relative, existed })), null, 2), { mode: 0o600 })
  const applied = []
  try {
    for (const item of changes) {
      const saved = path.join(backup, item.relative)
      fs.mkdirSync(path.dirname(item.target), { recursive: true })
      if (item.existed) {
        fs.mkdirSync(path.dirname(saved), { recursive: true })
        fs.renameSync(item.target, saved)
      }
      const operation = { ...item, saved, installed: false }
      applied.push(operation)
      fs.renameSync(path.join(payload, item.relative), item.target)
      operation.installed = true
    }
  } catch (error) {
    const failures = []
    for (const item of applied.reverse()) {
      try {
        if (item.installed) fs.unlinkSync(item.target)
        if (item.existed) fs.renameSync(item.saved, item.target)
      } catch (rollbackError) {
        failures.push(rollbackError.message)
      }
    }
    if (failures.length) {
      report(`恢复未完成，请检查备份 ${backup}。${failures.join('。')}`)
      return false
    }
    report(`更新失败，已恢复原程序：${error.message}`)
    restart()
    return false
  }
  return true
}

const check = process.argv[3] === '--check'
try {
  if (!check && !info(path.join(work, 'committed'))) throw new Error('未收到保存完成标记。')
  if (path.dirname(game.executable) !== root || path.dirname(work) !== root ||
      !path.basename(work).startsWith('.tsweb-tshock-update-'))
    throw new Error('更新目录与启动文件不匹配。')
  if (!info(work)?.isDirectory() || !info(payload)?.isDirectory() || info(backup))
    throw new Error('更新目录状态无效。')
  fs.accessSync(root, fs.constants.W_OK)
  const changes = files(payload).sort().map(inspect)
  if (!check && applyUpdate(changes)) {
    report(`已应用 TShock 6.2.1。旧程序备份位于 ${backup}`)
    restart()
  }
} catch (error) {
  report(error.message)
  if (check) process.exitCode = 1
  else restart()
}
