import fs from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
// V1 of this contract only accepts releases that can coexist with their
// predecessor. Never wait for a game thread while its center callback is paused.
export function rollout(home, backends) {
  const file = path.join(home, 'handover.json')
  async function request([id, b], action, version) {
    const url = new URL('/data/dimensions/release', b.endpoint)
    url.searchParams.set('token', b.token)
    const res = await fetch(url, {
      method: 'POST',
      body: new URLSearchParams({ action, version }),
      redirect: 'error',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      signal: AbortSignal.timeout(5000),
    })
    const row = await res.json()
    if (!res.ok || Number(row.status) !== 200) throw Error(id + ' bridge rejected ' + action)
    return row
  }
  async function each(fn) {
    const results = await Promise.allSettled(Object.entries(backends).map(fn))
    const failed = results.find((r) => r.status === 'rejected')
    if (failed) throw failed.reason
    return results.map((r) => r.value)
  }
  async function activate(version) {
    return each(async (peer) => {
      for (let i = 0; i < 15; i++) {
        try {
          const row = await request(peer, 'activate', version)
          if (row.active === version) return row
        } catch {
          const status = await request(peer, 'status', version)
          if (status.active === version) return status
          if (status.candidate !== version) throw Error('bridge lost prepared release')
          await delay(40)
        }
      }
      throw Error('bridge busy')
    })
  }
  async function recover(version) {
    const pending = await fs
      .readFile(file, 'utf8')
      .then(JSON.parse)
      .catch((e) => {
        if (e.code !== 'ENOENT') throw e
      })
    if (!pending) return
    if (![pending.from, pending.version].includes(version)) throw Error('更新记录与生效版本冲突')
    await each(async (peer) => {
      const s = await request(peer, 'status', version)
      if (s.candidate && s.candidate !== version) await request(peer, 'abort', s.candidate)
      if (s.active !== version) await request(peer, 'prepare', version)
    })
    await activate(version)
    await fs.unlink(file)
  }
  return {
    recover,
    inspect: () =>
      Promise.all(
        Object.entries(backends).map(async (peer) => {
          try {
            return await request(peer, 'status', '')
          } catch {
            return { active: null, ready: false }
          }
        }),
      ),
    status: () => each((peer) => request(peer, 'status', '')),
    async prepare(task) {
      const handle = await fs.open(file + '.tmp', 'w', 0o600)
      try {
        await handle.writeFile(JSON.stringify(task))
        await handle.sync()
      } finally {
        await handle.close()
      }
      await fs.rename(file + '.tmp', file)
      await each(async (peer) => {
        const row = await request(peer, 'prepare', task.version)
        if (row.active !== task.from || row.candidate !== task.version) throw Error('bridge not ready')
      })
    },
    activate,
    finish: () => fs.unlink(file),
  }
}
