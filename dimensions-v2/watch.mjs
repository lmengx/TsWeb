import { spawn } from 'node:child_process'
import { once } from 'node:events'
import net from 'node:net'
import fs from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
const home = path.dirname(fileURLToPath(import.meta.url))
const name = createHash('sha256')
  .update(await fs.realpath(home))
  .digest('hex')
  .slice(0, 32)
const lock = net.createServer((s) => s.destroy())
lock.listen(
  process.platform === 'win32' ? '\\\\.\\pipe\\dimensions-' + name : path.join(home, 'monitor.sock'),
)
try {
  await once(lock, 'listening')
} catch (e) {
  if (e.code === 'EADDRINUSE') process.exit(0)
  throw e
}
const log = path.join(home, 'service.log')
const visible = process.platform === 'win32' && process.env.TSWEB_DIMENSIONS_CONSOLE === '1'
let delay = 1000
for (;;) {
  const { size } = await fs.stat(log).catch(() => ({ size: 0 }))
  if (size > 8 * 1024 * 1024) await fs.rename(log, log + '.old')
  const fd = await fs.open(log, 'a', 0o600)
  const start = Date.now()
  await fd.write(new Date().toISOString() + ' start\n')
  const child = spawn(process.execPath, ['kernel.mjs'], {
    cwd: home,
    windowsHide: !visible,
    detached: visible,
    stdio: ['ignore', fd.fd, fd.fd],
  })
  await fd.close()
  const [code] = await once(child, 'exit')
  if (code === 0) break
  if (Date.now() - start > 60000) delay = 1000
  await sleep(delay)
  delay = Math.min(30000, delay * 2)
}
lock.close()
