// Default: stage a local market, preserving all unrelated entries. No network.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { inspectCatalog } from '../../plugins/market/catalog-sync.js'
import { compareVersions } from '../../src/plugin-contract.js'

process.chdir(fileURLToPath(new URL('../../', import.meta.url)))
const names = ['data-items', 'data-projectiles']
const source = path.resolve(process.env.TSWEB_MARKET_DIR || '../../tsweb-plugins')
const staging = path.resolve('tmp/terraria-market')
const args = process.argv.slice(2)
assert.ok(!args.length || (args.length === 1 && ['--dry-run', '--upload'].includes(args[0])), '只支持单独使用 --dry-run 或 --upload')
const upload = args[0] === '--upload'
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const run = (...args) => execFileSync(process.execPath, args, { stdio: 'inherit' })
const wrangler = path.resolve('../../mods-market/api/node_modules/wrangler/bin/wrangler.js')
const remote = (action, key, file, ...opts) => run(wrangler, 'r2', 'object', action,
  'tlry-plugins/' + key, '--file=' + file, '--remote', ...opts)
fs.mkdirSync('tmp', { recursive: true })
const directory = fs.mkdtempSync(path.resolve('tmp/catalog-release-'))
const readRemote = key => {
  const file = path.join(directory, 'remote-' + path.basename(key))
  remote('get', key, file)
  return fs.readFileSync(file)
}
run('scripts/terraria-data/build.mjs', '--check')
run('--test', 'plugins/anti-cheat/test/projectile-plan-defaults.test.mjs',
  'plugins/anti-cheat/test/projectile-catalog.test.mjs', 'plugins/market/test/catalog-sync.test.mjs')
fs.mkdirSync(staging, { recursive: true })
run('scripts/publish-plugin.mjs', ...names, '--no-build', '--market', staging)
const staged = JSON.parse(fs.readFileSync(path.join(staging, 'market.json'))).packages
const original = upload ? readRemote('market.json') : fs.readFileSync(path.join(source, 'market.json'))
const index = JSON.parse(original)
assert.equal(index.schema, 2)
const files = []
for (const name of names) {
  assert.ok(!index.delisted?.includes(name), '已下架的资源包不能直接合并 ' + name)
  const version = JSON.parse(fs.readFileSync('plugins/' + name + '/package.json')).version
  const entry = staged.find(x => x.name === name && x.version === version)
  assert.equal(entry.url, 'packages/' + name + '-' + version + '.tgz')
  const file = path.join(staging, entry.url)
  assert.equal(hash(fs.readFileSync(file)), entry.sha256)
  await inspectCatalog(file, entry)
  const old = index.packages.filter(x => x.name === name)
  assert.ok(old.length <= 1, '无法合并多版本索引')
  if (old.length && compareVersions(version, old[0].version) <= 0) {
    assert.equal(old[0].version, entry.version, '禁止降级')
    assert.equal(old[0].sha256, entry.sha256, '禁止覆盖同版本')
    continue
  }
  index.packages = index.packages.filter(x => x.name !== name).concat(entry)
  files.push({ entry, file })
}
index.updated = new Date().toISOString()
const output = path.join(directory, 'market.json')
fs.writeFileSync(output, JSON.stringify(index, null, 2) + '\n')
console.log('Staged', files.length, 'packages,', index.packages.length, 'entries:', output)
if (upload && files.length) {
  // Install locally from the exact staging area before promoting either package.
  run('scripts/terraria-data/local.mjs')
  for (const { entry, file } of files) {
    remote('put', entry.url, file, '--content-type=application/octet-stream',
      '--cache-control=public, max-age=31536000, immutable')
    assert.equal(hash(readRemote(entry.url)), entry.sha256)
  }
  assert.equal(hash(readRemote('market.json')), hash(original), '云端索引已变化，请重新合并')
  remote('put', 'market.json', output, '--content-type=application/json; charset=utf-8', '--cache-control=public, max-age=60')
  assert.equal(hash(readRemote('market.json')), hash(fs.readFileSync(output)))
}
