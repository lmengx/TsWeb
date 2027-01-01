/**
 * 宿主前端投放回归（`POST /api/market/host-ui` → `MarketService.applyHostUi`）。
 *
 * 这条通道解决的是：向导与初始化弹窗都在**宿主 bundle**里（web 插件的 public/），
 * 而 `canUpdate('web')` 为 false——换掉自带插件的后端半会打断正在跑的静态服务。
 * 所以只替换静态资源。这里锁住四件事：
 *   1. 只把包内 `public/**` 落到目标目录，包里的后端文件（index.js 等）一律不落盘；
 *   2. 清单不完整（缺 index.html / sdk.js / assets 入口）时拒绝，且**不动现有前端**；
 *   3. 成功时旧目录被改名备份，版本与 sha256 记在配置里；
 *   4. 同一版本重复投放直接拒（避免每次都重写一遍磁盘）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, mkdir, writeFile, readFile, readdir } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { Header } from 'tar'
import os from 'node:os'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { MarketService } from '../index.js'

/** 造一个 tgz：顶层 web/，含 public/ 与一个不该落盘的后端文件 */
async function makeHostUiPackage({ version = '2.0.2', complete = true, link = false } = {}) {
  if (link) {
    const header = Buffer.alloc(512)
    new Header({ path: 'web/public/unsafe.js', type: 'SymbolicLink', linkpath: '../index.js', size: 0 }).encode(header)
    return gzipSync(Buffer.concat([header, Buffer.alloc(1024)]))
  }
  const { c } = await import('tar')
  const src = await mkdtemp(path.join(os.tmpdir(), 'tsweb-hostui-src-'))
  const root = path.join(src, 'web')
  await mkdir(path.join(root, 'public', 'assets'), { recursive: true })
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'web', version }))
  await writeFile(path.join(root, 'index.js'), '// 后端半：不该被投放\n')
  if (complete) {
    await writeFile(path.join(root, 'public', 'index.html'), '<div id="app"></div><script type="module" src="/assets/index-NEW.js"></script>')
    await writeFile(path.join(root, 'public', 'sdk.js'), '// sdk\n')
    await writeFile(path.join(root, 'public', 'assets', 'index-NEW.js'), '// app\n')
  } else {
    await writeFile(path.join(root, 'public', 'index.html'), '<div id="app"></div>')
  }
  const out = path.join(src, 'web.tgz')
  await c({ gzip: true, file: out, cwd: src }, ['web'])
  const buf = await readFile(out)
  await rm(src, { recursive: true, force: true })
  return buf
}

async function service() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tsweb-market-hostui-'))
  const pluginsDir = path.join(dir, 'plugins')
  const webPublic = path.join(pluginsDir, 'web', 'public')
  await mkdir(path.join(webPublic, 'assets'), { recursive: true })
  await writeFile(path.join(webPublic, 'index.html'), '<div id="app"></div><script type="module" src="/assets/index-OLD.js"></script>')
  await writeFile(path.join(webPublic, 'sdk.js'), '// old sdk\n')
  await writeFile(path.join(webPublic, 'assets', 'index-OLD.js'), '// old app\n')
  await writeFile(path.join(pluginsDir, 'web', 'index.js'), '// original backend\n')
  await writeFile(path.join(pluginsDir, 'web', 'package.json'), '{"name":"web","version":"2.0.1"}')

  const ctx = new Context()
  const updates = []
  const entries = [{ name: 'web', version: '2.0.1', source: 'builtin' }]
  ctx.provide('plugins', { pluginsDir, entries, dirExists: async () => true,
    async updateFromTgz(name, bytes) {
      updates.push({ name, bytes })
      throw new Error('must never update web backend')
    } })
  const svc = new MarketService(ctx, { dataDir: path.join(dir, 'market') })
  svc.fetchIndex = async () => ({
    schema: 2,
    packages: [
      { name: 'web', version: '2.0.2', size: 4096, url: 'packages/web-2.0.2.tgz', sha256: 'a'.repeat(64) },
    ],
  })
  return { svc, dir, webPublic, updates, entries }
}

for (const method of ['applyHostUi', 'update', 'runUpdate']) test(method + ' 只投放前端并备份，不更换后端或登记版本', async () => {
  const { svc, dir, webPublic, updates, entries } = await service()
  try {
    const buf = await makeHostUiPackage()
    svc.fetchPackage = async () => ({ buf, from: 'test', size: buf.length })

    const result = await (method === 'applyHostUi' ? svc.applyHostUi() : svc[method]('web'))
    assert.equal(result.version, '2.0.2')
    assert.equal(result.channel, 'host-ui')
    assert.equal(result.refreshRequired, true)
    assert.equal(updates.length, 0)
    assert.equal(entries[0].version, '2.0.1')

    const files = await readdir(webPublic)
    assert.deepEqual(files.sort(), ['assets', 'index.html', 'sdk.js'])
    assert.match(await readFile(path.join(webPublic, 'index.html'), 'utf8'), /index-NEW\.js/)
    assert.equal(await readFile(path.join(webPublic, '..', 'index.js'), 'utf8'), '// original backend\n')
    assert.equal(await readFile(path.join(webPublic, '..', 'package.json'), 'utf8'), '{"name":"web","version":"2.0.1"}')

    assert.match(await readFile(path.join(result.backup, 'index.html'), 'utf8'), /index-OLD\.js/)
    assert.equal(svc.hostUiState().version, '2.0.2')
    assert.equal(svc.hostUiState().sha256, 'a'.repeat(64))
    assert.equal(JSON.parse(await readFile(path.join(dir, 'market', 'config.json'))).hostUi.version, '2.0.2')
    await assert.rejects(svc.applyHostUi(), /无需重复投放/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('保存配置失败时恢复前端、内存记录及原配置文件', async () => {
  const { svc, dir, webPublic, updates } = await service()
  try {
    await svc.saveConfig()
    const configFile = path.join(dir, 'market', 'config.json')
    const before = await readFile(configFile, 'utf8')
    const previous = svc.config.hostUi
    const buf = await makeHostUiPackage()
    svc.fetchPackage = async () => ({ buf, from: 'test' })
    svc.saveConfig = async () => { throw new Error('fixture disk full') }
    await assert.rejects(svc.applyHostUi(), /disk full/)
    assert.equal(svc.config.hostUi, previous)
    assert.equal(await readFile(configFile, 'utf8'), before)
    assert.match(await readFile(path.join(webPublic, 'index.html'), 'utf8'), /index-OLD\.js/)
    assert.equal(updates.length, 0)
    assert.deepEqual((await readdir(path.dirname(webPublic))).filter(n => n.startsWith('public.bak-') || n.startsWith('.host-ui-stage-')), [])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('拒绝 public 内的链接，现有前端保持不变', async () => {
  const { svc, dir, webPublic } = await service()
  try {
    const buf = await makeHostUiPackage({ link: true })
    svc.fetchPackage = async () => ({ buf, from: 'test' })
    await assert.rejects(svc.applyHostUi(), /不安全的路径或链接/)
    assert.match(await readFile(path.join(webPublic, 'index.html'), 'utf8'), /index-OLD\.js/)
    assert.equal(svc.hostUiState(), null)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('包不完整时拒绝，且现有前端一个字节都不动', async () => {
  const { svc, dir, webPublic } = await service()
  try {
    const buf = await makeHostUiPackage({ complete: false })
    svc.fetchPackage = async () => ({ buf, from: 'test', size: buf.length })
    await assert.rejects(svc.applyHostUi(), /前端包不完整/)
    assert.match(await readFile(path.join(webPublic, 'index.html'), 'utf8'), /index-OLD\.js/)
    assert.equal(svc.hostUiState(), null)
    const siblings = (await readdir(path.join(webPublic, '..'))).filter((n) => n.startsWith('public.bak-'))
    assert.deepEqual(siblings, [], '失败不应留下备份目录')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('索引里没有 web 条目时明确报错，不会去猜别的包', async () => {
  const { svc, dir } = await service()
  try {
    svc.fetchIndex = async () => ({ schema: 2, packages: [{ name: 'history', version: '2.6.0' }] })
    await assert.rejects(svc.applyHostUi(), /市场中不存在插件: web/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})
