import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import * as tar from 'tar'
import { pluginCompatibility } from '../../src/plugin-contract.js'

const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex')

/** Cache a pinned dependency closure without touching installed plugins. */
export async function prepareUpdate(service, job, progress) {
  const index = await service.fetchIndex()
  const target = service.findEntry(index, job.name)
  if (target.version !== job.version || target.sha256 !== job.sha256)
    throw new Error('市场版本已变化，请重新预约以确认目标版本。')
  const closure = job.name === 'web' ? [] : service.dependencyClosure(index, job.name)
  const entries = [...closure, target].map(entry => structuredClone(entry))
  const directory = path.join(service.dataDir, 'prepared', job.id)
  await fs.mkdir(directory, { recursive: true })
  for (const entry of entries.filter(entry => entry.url)) {
    if (!/^[a-f0-9]{64}$/i.test(entry.sha256 || '')) throw new Error(`${entry.name} 缺少有效的 SHA-256，不能预约更新`)
    const incompatible = pluginCompatibility({ tsweb: { accessApi: entry.accessApi, client: entry.hasClient ? './dist/index.js' : null, clientApi: entry.clientApi, receiverProtocol: entry.receiverProtocol } })
    if (incompatible) throw new Error(`${entry.name} 与当前宿主不兼容：${incompatible}`)
    const { buf } = await service.fetchPackage(entry, { onProgress: value => progress?.({ ...value, label: `预下载 ${entry.name}` }) })
    if (digest(buf) !== entry.sha256.toLowerCase()) throw new Error(`${entry.name} 预下载校验失败`)
    const file = path.join(directory, entry.sha256.toLowerCase() + '.tgz')
    const temporary = file + '.tmp'
    try { await fs.writeFile(temporary, buf); await fs.rename(temporary, file) }
    finally { await fs.rm(temporary, { force: true }).catch(() => {}) }
    const metadata = []
    let metadataCount = 0, invalid = ''
    await tar.t({ file, strict: true, onReadEntry(item) {
      const pathname = item.path.replaceAll('\\', '/')
      if (pathname.startsWith('/') || /^[A-Za-z]:/.test(pathname) || pathname.split('/').includes('..') || ['SymbolicLink', 'Link'].includes(item.type)) invalid = '发行包包含链接或越界路径'
      if (/^(?:[^/]+\/)?package\.json$/.test(pathname)) {
        metadataCount++
        if (item.size > 1024 * 1024) { invalid = 'package.json 超过大小限制'; item.resume(); return }
        item.on('data', bytes => { metadata.push(bytes) })
      } else item.resume()
    } })
    if (invalid) throw new Error(invalid)
    let pkg
    try { pkg = JSON.parse(Buffer.concat(metadata).toString('utf8')) } catch { throw new Error(`${entry.name} 的发行包缺少有效 package.json`) }
    if (metadataCount !== 1 || pkg.name !== entry.name || pkg.version !== entry.version) throw new Error(`${entry.name} 的包名或版本与索引不一致`)
    const packageError = pluginCompatibility(pkg)
    if (packageError) throw new Error(`${entry.name}：${packageError}`)
    const expectedDeps = [...(entry.requires || [])].sort()
    if (JSON.stringify([...(pkg.tsweb?.requires || [])].sort()) !== JSON.stringify(expectedDeps)) throw new Error(`${entry.name} 的包内依赖与索引不一致，请重新检查市场`)
  }
  return { index: { packages: entries }, directory }
}

/** Installation must only use the exact bytes downloaded for this reservation. */
export async function readPreparedPackage(entry, prepared) {
  if (!/^[a-f0-9]{64}$/i.test(entry.sha256 || '')) throw new Error('预约包缺少完整性摘要，请重新预约')
  const file = path.join(prepared.directory, entry.sha256.toLowerCase() + '.tgz')
  const buf = await fs.readFile(file).catch(() => { throw new Error(`${entry.name} 的预下载包丢失，请重新预约`) })
  if (digest(buf) !== entry.sha256.toLowerCase()) throw new Error(`${entry.name} 的预下载包校验失败，请重新预约`)
  return { buf, from: '预约缓存', size: buf.length }
}

export async function verifyPreparedUpdate(prepared) {
  for (const entry of prepared.index.packages.filter(entry => entry.url)) await readPreparedPackage(entry, prepared)
}

export function validateMarketUrl(value) {
  const text = String(value ?? '').trim()
  if (!text) return ''
  let url
  try { url = new URL(text) } catch { throw new Error('请输入完整的 HTTP 或 HTTPS 市场地址') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new Error('市场地址仅支持 HTTP / HTTPS，不能包含账号密码、查询参数或锚点')
  if (url.pathname.endsWith('/market.json')) url.pathname = url.pathname.slice(0, -12)
  return url.toString().replace(/\/+$/, '')
}
