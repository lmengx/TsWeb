import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { t as listTar } from 'tar'
import { compareVersions } from '../../src/plugin-contract.js'

// Only these reviewed service implementations may load unattended. A new service
// requires explicit review in market. Dictionaries and sprites can evolve independently.
const services = {
  'data-items': '92a3f993f2194870a34f145ee9800d296894561334a7acefb97d317eef878080',
  'data-projectiles': '1f341ba65e02ffb690d1926d4ab1dd38fea816b7be101b9fe654b95177de7dcb',
}
const names = Object.keys(services)
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const contract = { autoload: true, bundled: true, accessApi: 1, publish: true }
const requireValid = ok => { if (!ok) throw new Error('基础资源包与已审核的结构不符，停止自动同步') }

export async function inspectCatalog(file, { name, version }) {
  const item = name === 'data-items'
  const dictionary = item ? 'client/ID.json' : 'client/ProjectileData.json'
  const files = new Map(), icons = new Map()
  const seen = new Set()
  let total = 0, rejected = false
  await listTar({ file, strict: true, onReadEntry(entry) {
    const relative = entry.path.slice(name.length + 1)
    const key = relative.toLowerCase()
    total += entry.size
    if (rejected || total > 64 * 1024 * 1024 || seen.size > 15000 || seen.has(key) ||
        !entry.path.startsWith(name + '/') || !/^[\w./-]*$/.test(relative) ||
        relative.includes('..') || relative.includes('//') || relative.startsWith('/')) {
      rejected = true
    } else if (entry.type === 'Directory') {
      if (!/^(?:client\/(?:img\/(?:\w+\/)?)?)?$/.test(relative)) rejected = true
    } else if (entry.type !== 'File') {
      rejected = true
    } else if (['index.js', 'package.json', 'client/catalog.json', dictionary, ...(!item ? ['client/ProjectileSources.json'] : [])].includes(relative)) {
      const chunks = []
      entry.on('data', bytes => chunks.push(bytes))
      entry.on('end', () => files.set(relative, Buffer.concat(chunks)))
    } else if (!/^client\/img\/(?:img|Boss|proj)\/[\w-]+\.(?:png|webp|ico)$/.test(relative)) {
      rejected = true
    } else {
      const hash = createHash('sha256')
      entry.on('data', bytes => hash.update(bytes))
      entry.on('end', () => icons.set(relative.slice('client/img/'.length), hash.digest('hex')))
    }
    seen.add(key)
    entry.resume()
  } })
  requireValid(!rejected && Object.hasOwn(services, name) && digest(files.get('index.js')) === services[name])
  const pkg = JSON.parse(files.get('package.json'))
  requireValid(pkg.name === name && pkg.version === version && pkg.type === 'module' && pkg.main === 'index.js' &&
    isDeepStrictEqual(pkg.tsweb, contract) && Object.keys(pkg).every(k =>
      ['name', 'version', 'type', 'main', 'description', 'releaseNotes', 'tsweb', 'private'].includes(k)))
  const meta = JSON.parse(files.get('client/catalog.json'))
  requireValid(meta.schema === 1 && meta.version === version && meta.sha256 === digest(files.get(dictionary)))
  const images = createHash('sha256')
  for (const key of [...icons.keys()].sort()) images.update(key).update(icons.get(key))
  requireValid(icons.size > 0 && images.digest('hex') === meta.iconsSha256)
  const data = JSON.parse(files.get(dictionary))
  requireValid(data.list.length === meta.count && data.dict && meta.count > 0)
  if (!item) {
    const bytes = files.get('client/ProjectileSources.json')
    const map = JSON.parse(bytes)
    requireValid(meta.sourcesSha256 === digest(bytes) && map.projectilesSha256 === meta.sha256 &&
      map.version === version && map.gameVersion === meta.gameVersion && map.schema === 1 &&
      map.byProjectile && map.compatible && map.roles && map.origins)
    meta.itemsSha256 = map.itemsSha256
  }
  return meta
}

// Fetch and inspect both before changing either. The standard installer rechecks
// the prepared bytes, retains backups and rolls back a failed individual reload.
export async function syncCatalogs(service) {
  const { taskQueue, config } = service
  const busy = () => service.loadError || taskQueue.paused || taskQueue.service !== service ||
    service.listOperations().some(op => !['done', 'failed'].includes(op.phase)) || taskQueue.jobs.some(j => ['active', 'waiting', 'preparing', 'scheduled'].includes(j.state))
  if (config.catalogSync === false || config.mirrorOverride || busy()) return []
  const current = names.map(name => ({ ...service.ctx.plugins.get(name) }))
  if (current.some(x => x?.source !== 'builtin' || !x.enabled)) return []
  const index = await service.fetchIndex(true)
  const entries = names.map(name => index.packages.find(x => x.name === name))
  if (names.some(name => index.delisted?.includes(name))) return []
  if (entries.some((e, i) => !e || e.version !== entries[0].version || !/^\d+\.\d+\.\d+$/.test(e.version) ||
    compareVersions(e.version, '1.1.0') < 0 || compareVersions(e.version, current[i].version) < 0 ||
    e.url !== 'packages/' + e.name + '-' + e.version + '.tgz' || !/^[a-f0-9]{64}$/.test(e.sha256) ||
    e.dll?.length || e.requires?.length || !e.bundled || e.hasClient || !(e.size > 0 && e.size <= 16777216))) return []
  const changed = entries.filter((e, i) => compareVersions(e.version, current[i].version) > 0)
  if (!changed.length) return []
  // A partially installed pair can be repaired only against the exact same release.
  if (entries.some((entry, i) => current[i].version === entry.version &&
      current[i].packageHash && current[i].packageHash !== entry.sha256)) return []
  const directory = path.join(service.dataDir, 'catalog-' + randomUUID())
  await fs.mkdir(directory, { recursive: true })
  try {
    const metadata = []
    for (const entry of entries) {
      const { buf } = await service.fetchPackage(entry)
      requireValid(buf.length === entry.size && digest(buf) === entry.sha256)
      const file = path.join(directory, entry.sha256 + '.tgz')
      await fs.writeFile(file, buf, { flag: 'wx' })
      metadata.push(await inspectCatalog(file, entry))
    }
    requireValid(metadata[0].gameVersion === metadata[1].gameVersion && metadata[0].sha256 === metadata[1].itemsSha256)
    const updated = []
    for (const entry of changed) {
      // The queue or the *other* library can change during a download or reload.
      const stable = names.every((name, i) => {
        const state = service.ctx.plugins.get(name)
        const expected = updated.includes(name) ? entries[i] : current[i]
        return state?.enabled && state.source === 'builtin' && state.version === expected.version &&
          (!state.packageHash || state.packageHash === (expected.sha256 ?? expected.packageHash))
      })
      if (busy() || service.config.catalogSync === false || service.config.mirrorOverride ||
          service.config.localDir !== config.localDir || !stable) break
      await service.update(entry.name, { prepared: { index: { packages: entries }, directory } })
      updated.push(entry.name)
    }
    return updated
  } finally {
    for (const entry of entries) await fs.rm(path.join(directory, entry.sha256 + '.tgz'), { force: true })
    await fs.rmdir(directory)
  }
}

export function scheduleCatalogSync(service) {
  // A local test mirror is only used by an explicit syncCatalogs call.
  if (service.config.localDir || service.config.mirrorOverride || service.config.catalogSync === false) return
  let closed = false, timer
  const check = async () => {
    try { await syncCatalogs(service) }
    catch (error) { console.warn('[market] 基础资源同步未完成，下次检查时重试', error.message) }
    if (!closed) timer = setTimeout(check, 6 * 60 * 60 * 1000).unref()
  }
  timer = setTimeout(check, 60_000).unref()
  service.ctx.on('dispose', () => { closed = true; clearTimeout(timer) })
}
