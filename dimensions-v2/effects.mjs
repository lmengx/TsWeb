// One execution of each agreed external operation. No business worker
// can issue an independent request or advance a database revision by itself.
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { SessionBans } from '../plugins/dimensions/session-bans.js'
export async function loadBans(home) {
  const bans = new SessionBans(home)
  await bans.init()
  return bans.list()
}
import bcrypt from 'bcryptjs'
import { storage } from './storage.mjs'

export function executor(home, backends) {
  const db = storage(home, null, false)
  const dir = path.join(home, 'pending-archives')
  async function execute({ op, data }) {
    if (op === 'storeBans') return new SessionBans(home).persist(data)
    if (op === 'archiveFile') {
      const { id, action, bytes } = data
      if (!/^[a-f0-9-]{36}$/.test(id)) throw Error('无效备份编号')
      const folder = path.join(home, 'archive-backups')
      const file = path.join(folder, id + '.json')
      if (action === 'read' || action === 'digest')
        return fs.readFile(action === 'read' ? file : file + '.sha256', 'utf8')
      if (action !== 'backup') throw Error('未知备份操作')
      await fs.mkdir(folder, { recursive: true })
      // Never overwrite an earlier task's backup, including after an interrupted commit.
      for (const [name, body] of [
        [file, bytes],
        [file + '.sha256', createHash('sha256').update(bytes).digest('hex')],
      ]) {
        try {
          await fs.writeFile(name, body, { mode: 0o600, flag: 'wx', flush: true })
        } catch (e) {
          if (e.code !== 'EEXIST' || (await fs.readFile(name, 'utf8')) !== body) throw e
        }
      }
      return true
    }
    if (op === 'commit') return db.apply(data)
    if (op === 'hash') return bcrypt.hash(...data)
    if (op === 'compare') return bcrypt.compare(...data)
    if (op === 'write' || op === 'remove') {
      if (!/^[a-f0-9]{64}\.json$/.test(data.name)) throw Error('invalid intent')
      const file = path.join(dir, data.name)
      if (op === 'remove') return fs.rm(file, { force: true })
      await fs.mkdir(dir, { recursive: true })
      const tmp = file + '.' + randomUUID() + '.tmp'
      try {
        const handle = await fs.open(tmp, 'wx', 0o600)
        try {
          await handle.writeFile(data.bytes)
          await handle.sync()
        } finally {
          await handle.close()
        }
        await fs.rename(tmp, file)
      } catch (e) {
        await fs.rm(tmp, { force: true }).catch(() => {})
        throw e
      }
      return
    }
    if (op !== 'bridge' || !Object.hasOwn(backends, data.id) || !data.route.startsWith('/data/dimensions/'))
      throw Error('invalid request')
    const backend = backends[data.id]
    const url = new URL(data.route, backend.endpoint)
    if (url.origin !== new URL(backend.endpoint).origin) throw Error('invalid endpoint')
    url.searchParams.set('token', backend.token)
    const response = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
      ...(data.body
        ? {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams(data.body),
          }
        : {}),
    })
    const result = await response.json()
    if (
      data.route === '/data/dimensions/session/flush' &&
      data.body?.expectedLoadout !== undefined &&
      Number(result.status) === 409 &&
      result.code === 'loadout-in-flight'
    )
      return { loadoutPending: true }
    if (!response.ok || Number(result.status) >= 400)
      throw Object.assign(Error('子服操作失败'), { status: Number(result.status) || 502 })
    return result
  }
  return { execute, read: db.read, verify: db.verify, close: db.close }
}
