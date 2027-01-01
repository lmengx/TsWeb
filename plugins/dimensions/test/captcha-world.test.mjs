import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { randomFillSync } from 'node:crypto'
import { prepareCaptchaBuilding } from '../runtime/captcha-world.mjs'
import { CaptchaWorldAssets } from '../captcha-worlds.js'
import { buildingFile } from '../../world-preview/test/fixtures/building.mjs'

export const arena = (edit = () => {}, width = 20, height = 12) => buildingFile(width, height, (raw, i, x, y) => {
  raw.fill(0, i, i + 14)
  if (y === height - 1) { raw.writeUInt16LE(1, i); raw.writeUInt16LE(0x20, i + 5) }
  edit(raw, i, x, y)
})

// Independent reader follows the client's tile-block layout, rather than using
// the production encoder to verify its own output.
export function readTerrain(prepared, framed = new Set([4, 21, 55, 753])) {
  const found = new Map(), signs = []
  for (const data of prepared.sections) {
    const wire = Buffer.from(data, 'base64'); assert.equal(wire.readUInt16LE(), wire.length); assert.equal(wire[2], 10)
    const b = inflateRawSync(wire.subarray(3)), x = b.readInt32LE(), y = b.readInt32LE(4), w = b.readInt16LE(8), h = b.readInt16LE(10)
    let at = 12, repeats = 0, previous
    for (let row = 0; row < h; row++) for (let column = 0; column < w; column++) {
      if (repeats) repeats--
      else {
        const h1 = b[at++], h2 = h1 & 1 ? b[at++] : 0, h3 = h2 & 1 ? b[at++] : 0, h4 = h3 & 1 ? b[at++] : 0
        let id = -1, fx = -1, fy = -1, paint = 0, wall = 0, wallPaint = 0, liquid = 0
        if (h1 & 2) {
          id = h1 & 32 ? b.readUInt16LE(at) : b[at]; at += h1 & 32 ? 2 : 1
          if (framed.has(id)) { fx = b.readInt16LE(at); fy = b.readInt16LE(at + 2); at += 4 }
          if (h3 & 8) paint = b[at++]
        }
        if (h1 & 4) { wall = b[at++]; if (h3 & 16) wallPaint = b[at++] }
        if (h1 & 24) liquid = b[at++]
        if (h3 & 64) wall |= b[at++] << 8
        repeats = h1 & 128 ? b.readInt16LE(at) : h1 & 64 ? b[at] : 0; at += h1 & 128 ? 2 : h1 & 64 ? 1 : 0
        previous = { id, fx, fy, paint, wall, wallPaint, liquid, liquidKind: h3 & 128 ? 4 : (h1 >> 3) & 3, h2, h3, h4 }
      }
      if (x + column >= prepared.originX && x + column < prepared.originX + prepared.width && y + row >= prepared.originY && y + row < prepared.originY + prepared.height) found.set(`${x + column - prepared.originX},${y + row - prepared.originY}`, previous)
    }
    assert.equal(repeats, 0)
    assert.equal(b.readInt16LE(at), 0); at += 2 // no chest inventory
    const count = b.readInt16LE(at); at += 2
    for (let i = 0; i < count; i++) {
      const id = b.readInt16LE(at), sx = b.readInt16LE(at + 2), sy = b.readInt16LE(at + 4); at += 6
      let length = 0, shift = 0, n
      do { n = b[at++]; length |= (n & 127) << shift; shift += 7 } while (n & 128)
      signs.push({ id, x: sx - prepared.originX, y: sy - prepared.originY, text: b.toString('utf8', at, at + length) }); at += length
    }
    assert.equal(b.readInt16LE(at), 0); at += 2 // no executable tile entities
    assert.equal(at, b.length, 'tile, sign and entity lists must consume the whole block')
  }
  return { found, signs }
}

test('TRB terrain preserves column order, tile zero, frames, wall high byte, liquids, slopes, paint, wires and coatings', () => {
  const input = arena((r, i, x, y) => {
    if (x === 1 && y === 1) r.writeUInt16LE(0x20, i + 5)
    if (x === 2 && y === 2) {
      r.writeUInt16LE(21, i); r.writeUInt16LE(300, i + 2); r[i + 4] = 123
      r.writeUInt16LE(0x20 | 7 | 0x40 | 0x80 | 0x100 | 0x200 | 0x800 | 0x4000 | 0x8000, i + 5)
      r[i + 7] = 11 | 0x60 | 0x80; r[i + 9] = 0xe0; r.writeInt16LE(36, i + 10); r.writeInt16LE(18, i + 12)
    }
  })
  const world = prepareCaptchaBuilding(input.bytes, {}, true), { found } = readTerrain(world)
  assert.equal(found.size, 240); assert.equal(found.get('1,1').id, 0); assert.equal(found.get('1,2').id, -1)
  const t = found.get('2,2')
  assert.equal(t.id, 21); assert.equal(t.fx, 36); assert.equal(t.fy, 18); assert.equal(t.wall, 300)
  assert.equal(t.paint, 7); assert.equal(t.wallPaint, 11); assert.equal(t.liquid, 123); assert.equal(t.liquidKind, 4)
  assert.equal(t.h2 & 0x7e, 0x5e); assert.equal(t.h3 & 0xe6, 0xe6); assert.equal(t.h4, 30)
  assert.equal(world.spawnX, 10); assert.equal(world.spawnY, 10)
  const png = Buffer.from(world.preview, 'base64'); assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.equal(png.readUInt32BE(16), 20); assert.equal(png.readUInt32BE(20), 12)
})

test('TRB validates checksum, supported tile IDs, dimensions and manual spawn; tiny solid buildings spawn above the roof', () => {
  const good = arena()
  assert.equal(prepareCaptchaBuilding(good.bytes, { spawnX: 4, spawnY: 10 }).spawnX, 4)
  for (const settings of [{ spawnX: 0, spawnY: 10 }, { spawnX: 4, spawnY: 11 }, { spawnX: 4, spawnY: null }]) assert.throws(() => prepareCaptchaBuilding(good.bytes, settings), /出生点/)
  assert.throws(() => prepareCaptchaBuilding(arena((r, i) => r.writeUInt16LE(65534, i)).bytes), /图格 ID/)
  assert.throws(() => prepareCaptchaBuilding(arena(() => {}, 1025, 2).bytes), /1024/)
  const doc = structuredClone(good.doc); doc.tile.checksum = '0'.repeat(64)
  assert.throws(() => prepareCaptchaBuilding(Buffer.from(JSON.stringify(doc))), /校验/)
  const tiny = prepareCaptchaBuilding(buildingFile(1, 1).bytes)
  assert.equal(tiny.spawnY, -2)
})

test('TRB signs remain local decoration; chest inventories and executable entity fields are omitted', () => {
  const doc = arena().doc
  doc.entities = [{ type: 'sign', x: 1, y: 1, text: '欢迎 · 输入验证码' }, { type: 'chest', x: 2, y: 2, items: [{ name: 'private-items-must-not-run' }] }, { type: 'tileEntity', command: 'never-run-this-command' }]
  const world = prepareCaptchaBuilding(Buffer.from(JSON.stringify(doc))), { signs } = readTerrain(world)
  assert.deepEqual(signs, [{ id: 0, x: 1, y: 1, text: '欢迎 · 输入验证码' }])
  assert.ok(!Buffer.concat(world.sections.map(s => inflateRawSync(Buffer.from(s, 'base64').subarray(3)))).toString('utf8').includes('never-run-this-command'))
})

test('legacy Hero TRB jsonSize/jsonTile/jsonEntities become valid private captcha terrain and signs', () => {
  const file = arena(), legacy = structuredClone(file.doc)
  legacy.entities = [{ type: 'sign', x: 2, y: 3, text: '旧版 Hero 验证场景' }]
  for (const key of ['size', 'tile', 'meta', 'entities']) { legacy['json' + key[0].toUpperCase() + key.slice(1)] = legacy[key]; delete legacy[key] }
  legacy.thumb = 'data:image/png;base64,ignore-this-embedded-image'
  const world = prepareCaptchaBuilding(Buffer.from(JSON.stringify(legacy)), {}, true)
  const canonical = prepareCaptchaBuilding(Buffer.from(JSON.stringify({ ...file.doc, entities: legacy.jsonEntities })), {}, true)
  assert.deepEqual(world, canonical)
  assert.deepEqual(readTerrain(world).signs, [{ id: 0, x: 2, y: 3, text: '旧版 Hero 验证场景' }])
  assert.equal(world.spawnX, 10); assert.equal(world.spawnY, 10)
})

test('high-entropy TRB sections split into protocol-sized frames without losing or transposing tiles', () => {
  const file = arena((r, i) => {
    randomFillSync(r, i, 14); r.writeUInt16LE(21, i); r.writeUInt16LE(366, i + 2)
    r.writeUInt16LE(0x20 | (r[i + 5] & 31), i + 5)
  }, 200, 150)
  const world = prepareCaptchaBuilding(file.bytes), { found } = readTerrain(world)
  assert.equal(found.size, 30000)
  assert.ok(world.sections.every(frame => Buffer.from(frame, 'base64').length <= 65535))
  assert.ok(world.sections.length > (world.area[2] - world.area[0] + 1) * (world.area[3] - world.area[1] + 1), 'exercise actual splitting, not just small compressible packets')
  for (const [x, y] of [[0, 0], [31, 56], [199, 149]]) {
    const i = (x * 150 + y) * 14, tile = found.get(`${x},${y}`)
    assert.equal(tile.fx, file.raw.readInt16LE(i + 10)); assert.equal(tile.fy, file.raw.readInt16LE(i + 12)); assert.equal(tile.wall, 366)
  }
})

test('managed TRB assets survive reload, remain immutable, require explicit selection and protect saved selections from deletion', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'captcha-world-')); t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const store = new CaptchaWorldAssets(dir), body = { name: '验证建筑.trb', data: arena().bytes.toString('base64') }
  const { asset } = await store.upload(body)
  assert.equal((await store.list()).assets.length, 1)
  const settings = { source: 'trb', assetId: asset.id, spawnX: 4, spawnY: 10 }
  assert.equal((await new CaptchaWorldAssets(dir).prepare(settings)).spawnX, 4)
  assert.ok((await store.describe(asset.id)).preview)
  await assert.rejects(store.remove(asset.id, settings), { status: 409 })
  await assert.rejects(store.read('../state'), { status: 400 })
  await assert.rejects(store.upload({ ...body, name: '../world.trb' }), { status: 400 })
  await assert.rejects(store.upload({ ...body, data: 'not base64' }), { status: 400 })
  await fs.writeFile(path.join(dir, asset.id + '.trb'), '{}')
  await assert.rejects(store.prepare(settings), /损坏/)
  await store.remove(asset.id, { source: 'builtin', assetId: asset.id })
  assert.equal((await store.list()).assets.length, 0)
})

test('legacy saved TSB resources stay usable and canonical TRB uploads never duplicate or bypass deletion protection', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'captcha-legacy-')); t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const store = new CaptchaWorldAssets(dir), bytes = arena().bytes
  const { asset } = await store.upload({ name: '旧建筑.trb', data: bytes.toString('base64') })
  await fs.rename(path.join(dir, asset.id + '.trb'), path.join(dir, asset.id + '.tsb'))
  await fs.writeFile(path.join(dir, asset.id + '.json'), JSON.stringify({ ...asset, name: '旧建筑.tsb' }))
  assert.equal((await store.list()).assets[0].name, '旧建筑.trb')
  assert.ok((await store.describe(asset.id)).preview)
  const settings = { source: 'trb', assetId: asset.id, spawnX: null, spawnY: null }
  assert.equal((await store.prepare(settings)).width, 20)
  await assert.rejects(store.remove(asset.id, settings), { status: 409 })
  await store.upload({ name: '新建筑.TRB', data: bytes.toString('base64') })
  assert.equal((await store.list()).assets.length, 1)
  await store.remove(asset.id, { source: 'builtin' })
  assert.deepEqual(await fs.readdir(dir), [])
})

test('TRB import reports filename, offending field, actual values and recovery instructions without storing invalid files', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'captcha-errors-')); t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const store = new CaptchaWorldAssets(dir), original = arena().doc
  const cases = [
    [d => d.format = 'other', /format.*other.*TRB/],
    [d => d.formatVersion = 9, /formatVersion.*9.*重新导出/],
    [d => d.size.width = 4097, /size.width=4097.*尺寸字段/],
    [d => d.tile.encoding = 'raw12', /tile.encoding.*raw14.*raw12/],
    [d => d.tile.compression = 'zip', /tile.compression.*zip/],
    [d => d.tile.expectedCount = 3, /expectedCount=3.*240/],
    [d => d.tile.data = 'AAAA', /解压失败.*3360 字节.*重新导出/],
    [d => { d.tile.compression = 'none'; d.tile.data = 'AAAA' }, /长度校验失败.*3 字节.*3360/],
    [d => d.tile.checksum = '0'.repeat(64), /SHA-256.*不一致.*重新/],
  ]
  for (const [edit, pattern] of cases) {
    const doc = structuredClone(original); edit(doc)
    await assert.rejects(store.upload({ name: '详细错误.trb', data: Buffer.from(JSON.stringify(doc)).toString('base64') }), error => {
      assert.equal(error.status, 422); assert.match(error.message, /导入「详细错误.trb」失败/); assert.match(error.message, pattern); return true
    })
  }
  await assert.rejects(store.upload({ name: 'broken.trb', data: Buffer.from('{ invalid').toString('base64') }), /JSON.*tsweb-building.*扩展名/)
  await assert.rejects(store.upload({ name: 'wrong.tsb', data: arena().bytes.toString('base64') }), /仅接受 .trb.*旧版 .tsb/)
  assert.equal((await store.list()).assets.length, 0)
})

test('TRB tile and manual spawn errors identify the failing building coordinates and cause', () => {
  const unsupported = arena((r, i, x, y) => { if (x === 2 && y === 3) { r.writeUInt16LE(0x20, i + 5); r.writeUInt16LE(60000, i) } })
  assert.throws(() => prepareCaptchaBuilding(unsupported.bytes), /图格 ID 60000.*X=2、Y=3/)
  const unsupportedWall = arena((r, i, x, y) => { if (x === 4 && y === 6) r.writeUInt16LE(60000, i + 2) })
  assert.throws(() => prepareCaptchaBuilding(unsupportedWall.bytes), /墙 ID 60000.*X=4、Y=6/)
  assert.throws(() => prepareCaptchaBuilding(arena().bytes, { spawnX: 0, spawnY: 10 }), /出生点 X=0、Y=10.*X 范围为 1 至 18/)
  assert.throws(() => prepareCaptchaBuilding(arena().bytes, { spawnX: 4, spawnY: 5 }), /X=4、Y=6.*没有.*支撑/)
  const wet = arena((r, i, x, y) => { if (x === 3 && y === 7) r[i + 4] = 150 })
  assert.throws(() => prepareCaptchaBuilding(wet.bytes, { spawnX: 4, spawnY: 10 }), /X=3、Y=7.*液体（150\/255）/)
})
