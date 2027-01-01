import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { effects } from './effects.mjs'

process.chdir(fileURLToPath(new URL('../../', import.meta.url)))
const check = process.argv.includes('--check')
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const outputs = new Map()
const output = (file, data) => outputs.set(file, JSON.stringify(data) + '\n')
fs.mkdirSync('tmp', { recursive: true })
const dump = 'tmp/terraria-catalog.json'
execFileSync('dotnet', ['run', '--project', 'scripts/terraria-data/Catalog.csproj', '-c', 'Release', '--', dump], { stdio: 'inherit' })
const { gameVersion, release, items, projectiles, pairs } = read(dump)
assert.equal(gameVersion, '1.4.5.8', '新游戏版本须先复核选弹、衍生效果和图标别名')
assert.equal(release, 326)
const itemDir = 'plugins/data-items/client/'
const projDir = 'plugins/data-projectiles/client/'

function catalog(dir, file, expected, image, skipped = []) {
  const { list, dict } = read(dir + file)
  const { version } = read(dir + '../package.json')
  const ids = list.map(x => x.id)
  assert.deepEqual(ids.filter(Number.isInteger), expected.map(x => x.id), file)
  assert.equal(new Set(ids).size, ids.length)
  for (const row of list) {
    const entry = dict[row.id]
    for (const field of ['internal', 'chinese', 'english']) {
      assert.equal(row[field], entry[field], file + '#' + row.id)
      assert.ok(!row[field]?.includes('{$'), file + '#' + row.id)
    }
  }
  const files = fs.readdirSync(dir + 'img', { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => path.relative(dir + 'img', path.join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
    .sort()
  const icons = new Set(files)
  for (const id of ids) {
    if (!skipped.includes(id)) assert.ok(icons.has(image(id)), '缺图 ' + image(id))
  }
  const hash = createHash('sha256')
  for (const name of files) hash.update(name).update(digest(fs.readFileSync(dir + 'img/' + name)))
  const meta = { schema: 1, gameVersion, release, version, count: list.length,
    dictionary: file, sha256: digest(fs.readFileSync(dir + file)), iconsSha256: hash.digest('hex'), skipped }

  return meta
}

const item = catalog(itemDir, 'ID.json', items, id => 'img/Item_' + id + '.png', [3705, 3706])
const proj = catalog(projDir, 'ProjectileData.json', projectiles, id => 'proj/proj_' + id + '.png')
assert.equal(item.version, proj.version, '两份资源包须同版发布')
output(itemDir + 'catalog.json', item)
proj.iconAliases = { 1130: 555 } // 冲刺贴图在游戏里是透明占位，沿用对应悠悠球。
const byProjectile = {}, compatible = {}, roles = {}
const origins = { 108: '环境机关', 164: '环境机关', 181: '也可由蜂巢产生', 302: '敌方狙击弹',
  610: '未实装', 857: '未实装', 1047: '环境机关' }
function add(index, shot, id) {
  const x = items[id - 1]
  assert.ok(x && x.type === id && projectiles[shot - 1], '无效映射 ' + id + '/' + shot)
  const group = index[shot] ??= []
  if (!group.includes(id)) group.push(id)
  roles[id] = x.ammo ? 'ammo' : x.accessory ? 'accessory' : x.armor ? 'armor' :
    [580, 937, 5514].includes(id) ? 'tile' : x.damage > 0 ? 'weapon' : 'item'
}
for (const x of items) {
  if (!x.shoot || x.ammo) continue
  // 需要弹药的武器用真实选弹结果。下列额外弹幕是武器本体。
  if (!x.useAmmo || [2797, 3475, 3540, 3854, 3930].includes(x.id)) add(byProjectile, x.shoot, x.id)
}
for (const [id, shots] of Object.entries(effects)) for (const shot of shots) add(byProjectile, shot, +id)

// Player.ItemCheck_Shoot 中的二次替换，不能直接使用 Item.shoot 或 PickAmmo 的中间值。
const forced = { 682: 117, 725: 120, 2223: 357, 2796: 442, 3859: 710, 5117: 968 }
for (const [weapon, ammo, picked] of pairs) {
  if (weapon === 3546) continue // 喜庆弹射器随机发射四种烟花
  const w = items[weapon - 1], a = items[ammo - 1]
  let shot = forced[weapon] ?? picked
  if (shot === 14 && [1254, 1255, 1265].includes(weapon)) shot = 242
  if (shot === 1 && weapon === 120) shot = 2
  // 通用箭、子弹、飞镖只在兼容列表中列出枪弓。专属转化不会反推成通用弹药。
  const common = [40, 97, 283].includes(w.useAmmo) && shot === a.shoot && !forced[weapon] && ![3052, 4381].includes(weapon)
  add(common ? compatible : byProjectile, shot, weapon)
  if (common || [771, 780].includes(w.useAmmo) && !forced[weapon] || w.useAmmo === 71 || w.useAmmo === 169 || shot === a.shoot) {
    add(byProjectile, shot, ammo)
  }
}
for (const x of items) {
  if (x.ammo && x.shoot && ![771, 780].includes(x.ammo)) add(byProjectile, x.shoot, x.id)
}
for (const x of items) if (x.shoot > 0) assert.ok(roles[x.id], '遗漏可发射物品 #' + x.id)
for (const ids of Object.values(byProjectile)) ids.sort((a, b) => Number(roles[a] === 'ammo') - Number(roles[b] === 'ammo') || a - b)
for (const p of projectiles) if (p.hostile && !p.friendly && !byProjectile[p.id]) origins[p.id] ??= '敌对弹幕'
const data = { schema: 1, gameVersion, release, version: proj.version,
  itemsSha256: item.sha256, projectilesSha256: proj.sha256, byProjectile, compatible, roles, origins }
const sourceFile = projDir + 'ProjectileSources.json'
output(sourceFile, data)
proj.sourcesSha256 = digest(outputs.get(sourceFile))
output(projDir + 'catalog.json', proj)
for (const [file, bytes] of outputs) {
  if (check) assert.ok(fs.existsSync(file) && fs.readFileSync(file, 'utf8') === bytes, '资源清单已过期 ' + file)
  else fs.writeFileSync(file, bytes)
}
console.log('Mapped', Object.keys(roles).length, 'items,', Object.keys(byProjectile).length, 'projectiles,', outputs.get(sourceFile).length, 'characters')
