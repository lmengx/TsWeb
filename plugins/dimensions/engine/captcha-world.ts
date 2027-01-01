import { deflateRawSync, deflateSync } from 'node:zlib'
import { decodeBuilding, parseBuildingDocument, MAX_BUILDING_BYTES } from '../../world-preview/building-codec.js'
import properties from '../../world-preview/assets/world-v1/properties.json' with { type: 'json' }

export { MAX_BUILDING_BYTES }
const tiles = new Map(properties.tiles.map(tile => [tile.id, tile]))
// Terraria 1.4.5.8 Main.Initialize_TileAndNPCData1 marks GiantTiki (753)
// as frame-important; the shared preview catalog currently ends at 752.
tiles.set(753, { id: 753, isFramed: true, color: '#BF8E6FFF' } as any)
const walls = new Map(properties.walls.map(wall => [wall.id, wall]))
const bad = (message: string) => Object.assign(new Error(message), { status: 422 })
const AIR = Buffer.from([0]), STONE = Buffer.from([2, 1])

function encodeTile(raw: Buffer, offset: number) {
  const id = raw.readUInt16LE(offset), wall = raw.readUInt16LE(offset + 2)
  const s = raw.readUInt16LE(offset + 5), b = raw[offset + 7], c = raw[offset + 9], liquid = raw[offset + 4]
  let h1 = 0, h2 = 0, h3 = 0, h4 = 0
  const values: number[] = []
  if (s & 0x20) {
    h1 |= 2; values.push(id & 255)
    if (id > 255) { h1 |= 0x20; values.push(id >> 8) }
    if (tiles.get(id)?.isFramed) values.push(...raw.subarray(offset + 10, offset + 14))
    if (s & 31) { h3 |= 8; values.push(s & 31) }
  }
  if (wall) {
    h1 |= 4; values.push(wall & 255)
    if (b & 31) { h3 |= 16; values.push(b & 31) }
  }
  if (liquid) {
    const kind = (b >> 5) & 3
    h1 |= kind === 1 ? 16 : kind === 2 ? 24 : 8
    if (kind === 3) h3 |= 128
    values.push(liquid)
  }
  if (s & 0x80) h2 |= 2
  if (s & 0x100) h2 |= 4
  if (s & 0x200) h2 |= 8
  h2 |= s & 0x400 ? 16 : ((s >> 12) & 7) ? ((((s >> 12) & 7) + 1) << 4) : 0
  if (s & 0x800) h3 |= 2
  if (s & 0x40) h3 |= 4
  if (b & 0x80) h3 |= 32
  if (wall > 255) { h3 |= 64; values.push(wall >> 8) }
  if (c & 0x20) h4 |= 2
  if (c & 0x40) h4 |= 4
  if (c & 0x80) h4 |= 8
  if (s & 0x8000) h4 |= 16
  if (h4) h3 |= 1
  if (h3) h2 |= 1
  if (h2) h1 |= 1
  return Buffer.from([h1, ...(h1 & 1 ? [h2] : []), ...(h2 & 1 ? [h3] : []), ...(h3 & 1 ? [h4] : []), ...values])
}

function png(width: number, height: number, rgba: Buffer) {
  const crc = (bytes: Buffer) => {
    let result = 0xffffffff
    for (const byte of bytes) { result ^= byte; for (let i = 0; i < 8; i++) result = (result >>> 1) ^ (result & 1 ? 0xedb88320 : 0) }
    return (result ^ 0xffffffff) >>> 0
  }
  const chunk = (name: string, data: Buffer) => {
    const out = Buffer.alloc(data.length + 12); out.writeUInt32BE(data.length)
    out.write(name, 4); data.copy(out, 8); out.writeUInt32BE(crc(out.subarray(4, -4)), out.length - 4); return out
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6
  const scan = Buffer.alloc(height * (width * 4 + 1))
  for (let y = 0; y < height; y++) rgba.copy(scan, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4)
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(scan)), chunk('IEND', Buffer.alloc(0))]).toString('base64')
}

/** Compile immutable virtual terrain once, never a real server or executable entity logic. */
export function prepareCaptchaBuilding(bytes: Buffer, settings: any = {}, preview = false) {
  const building = decodeBuilding(bytes), { raw, width, height } = building
  if (width > 1024 || height > 1024) throw bad(`验证码建筑尺寸超限：实际 ${width}×${height} 格，宽、高最多各 1024 格；请缩小导出区域`)
  for (let i = 0; i < raw.length; i += 14) {
    if ((raw.readUInt16LE(i + 5) & 0x20) && !tiles.has(raw.readUInt16LE(i))) throw bad(`建筑包含当前客户端不支持的图格 ID ${raw.readUInt16LE(i)}，位置 X=${Math.floor(i / 14 / height)}、Y=${i / 14 % height}（相对建筑左上角）；请使用当前游戏版本的建筑，不支持模组图格`)
    if (raw.readUInt16LE(i + 2) && !walls.has(raw.readUInt16LE(i + 2))) throw bad(`建筑包含当前客户端不支持的墙 ID ${raw.readUInt16LE(i + 2)}，位置 X=${Math.floor(i / 14 / height)}、Y=${i / 14 % height}（相对建筑左上角）；请使用当前游戏版本的建筑，不支持模组墙`)
  }
  const offset = (x: number, y: number) => x < 0 || y < 0 || x >= width || y >= height ? -1 : (x * height + y) * 14
  const solid = (x: number, y: number) => {
    const i = offset(x, y)
    if (i < 0) return false
    const s = raw.readUInt16LE(i + 5), tile = tiles.get(raw.readUInt16LE(i))
    return !!(s & 0x20) && !(s & 0x40) && !!(tile?.isSolid || tile?.isPlatform || tile?.isSolidTop)
  }
  const safeSpawn = (x: number, y: number) => {
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 1 || x >= width - 1 || y < 3 || y >= height - 1 || !solid(x, y + 1)) return false
    for (let dx = -1; dx <= 1; dx++) for (let dy = -3; dy <= 0; dy++) {
      const i = offset(x + dx, y + dy)
      if (solid(x + dx, y + dy) || raw[i + 4]) return false
    }
    return true
  }
  let spawnX = settings.spawnX ?? null, spawnY = settings.spawnY ?? null
  if (spawnX !== null || spawnY !== null) {
    const point = `出生点 X=${spawnX}、Y=${spawnY} 无效`
    if (!Number.isInteger(spawnX) || !Number.isInteger(spawnY)) throw bad(`${point}：X、Y 须同时填写整数，或同时留空使用自动选择`)
    if (spawnX < 1 || spawnX >= width - 1 || spawnY < 3 || spawnY >= height - 1) throw bad(`${point}：建筑 ${width}×${height} 格，手动 X 范围为 1 至 ${width - 2}、Y 范围为 3 至 ${height - 2}；小建筑请使用自动出生点`)
    if (!solid(spawnX, spawnY + 1)) throw bad(`${point}：脚下 X=${spawnX}、Y=${spawnY + 1} 没有可站立的支撑图格，请选择平台上方或使用自动出生点`)
    for (let dx = -1; dx <= 1; dx++) for (let dy = -3; dy <= 0; dy++) {
      const x = spawnX + dx, y = spawnY + dy, i = offset(x, y)
      if (solid(x, y) || raw[i + 4]) throw bad(`${point}：周围 3×4 格空间内的 X=${x}、Y=${y} ${solid(x, y) ? `存在碰撞图格 ID ${raw.readUInt16LE(i)}` : `存在液体（${raw[i + 4]}/255）`}；请腾出无碰撞、无液体空间或使用自动出生点`)
    }
  } else {
    outer: for (let distance = 0; distance < width; distance++) {
      const x = Math.floor(width / 2) + (distance % 2 ? -(distance + 1) / 2 : distance / 2)
      for (let y = 3; y < height - 1; y++) if (safeSpawn(x, y)) { spawnX = x; spawnY = y; break outer }
    }
    // Fully solid/tiny structures remain importable; appear above the building.
    if (spawnX === null) { spawnX = Math.floor(width / 2); spawnY = -2 }
  }
  const originX = 4200 - Math.floor(width / 2), originY = 150
  const area = [Math.floor(originX / 200) - 2, 0, Math.ceil((originX + width) / 200) + 1, Math.ceil((originY + height) / 150) + 1]
  const document = parseBuildingDocument(bytes)
  const signs: { id: number, x: number, y: number, text: string }[] = []
  for (const [index, entity] of (Array.isArray(document.entities) ? document.entities : []).entries()) {
    if (entity?.type !== 'sign') continue
    if (!Number.isInteger(entity.x) || !Number.isInteger(entity.y) || offset(entity.x, entity.y) < 0) throw bad(`标牌 entities[${index}] 坐标无效：X、Y 须为建筑 ${width}×${height} 范围内的整数，请修复标牌位置后重新导出`)
    if (typeof entity.text !== 'string' || Buffer.byteLength(entity.text) > 4096) throw bad(`标牌 entities[${index}] 正文无效：text 须为不超过 4096 字节的 UTF-8 文本，请缩短后重新导出`)
    if (signs.length >= 1000) throw bad('建筑标牌数量超过 1000 个，请缩小导出区域或减少标牌')
    signs.push({ id: signs.length, x: originX + entity.x, y: originY + entity.y, text: entity.text })
  }
  const sections: string[] = []
  const tileAt = (x: number, y: number) => {
    const i = offset(x - originX, y - originY)
    return i >= 0 ? encodeTile(raw, i) : y < originY + height ? AIR : STONE
  }
  const encodeSection = (x: number, y: number, w: number, h: number) => {
    const header = Buffer.alloc(12); header.writeInt32LE(x); header.writeInt32LE(y, 4); header.writeInt16LE(w, 8); header.writeInt16LE(h, 10)
    const parts: Buffer[] = [header]
    let previous: Buffer | null = null, repeats = 0
    const flush = () => {
      if (!previous) return
      const run = Buffer.from(previous)
      if (repeats > 255) { run[0] |= 128; const n = Buffer.alloc(2); n.writeInt16LE(repeats); parts.push(run, n) }
      else if (repeats) { run[0] |= 64; parts.push(run, Buffer.from([repeats])) }
      else parts.push(run)
    }
    for (let row = y; row < y + h; row++) for (let column = x; column < x + w; column++) {
      const tile = tileAt(column, row)
      if (previous?.equals(tile) && repeats < 32767) repeats++
      else { flush(); previous = tile; repeats = 0 }
    }
    flush()
    const localSigns = signs.filter(sign => sign.x >= x && sign.x < x + w && sign.y >= y && sign.y < y + h)
    parts.push(Buffer.alloc(2)) // no interactive chests
    const count = Buffer.alloc(2); count.writeInt16LE(localSigns.length); parts.push(count)
    for (const sign of localSigns) {
      const text = Buffer.from(sign.text), prefix: number[] = []; let n = text.length
      do { prefix.push((n & 127) | (n >= 128 ? 128 : 0)); n >>>= 7 } while (n)
      const position = Buffer.alloc(6); position.writeInt16LE(sign.id); position.writeInt16LE(sign.x, 2); position.writeInt16LE(sign.y, 4)
      parts.push(position, Buffer.from(prefix), text)
    }
    parts.push(Buffer.alloc(2))
    const compressed = deflateRawSync(Buffer.concat(parts))
    if (compressed.length + 3 > 65535) {
      if (h <= 1) throw bad('建筑内容过于复杂，图格包超过协议长度')
      const half = Math.floor(h / 2); encodeSection(x, y, w, half); encodeSection(x, y + half, w, h - half); return
    }
    const frame = Buffer.alloc(compressed.length + 3); frame.writeUInt16LE(frame.length); frame[2] = 10; compressed.copy(frame, 3)
    sections.push(frame.toString('base64'))
  }
  for (let sy = area[1]; sy <= area[3]; sy++) for (let sx = area[0]; sx <= area[2]; sx++) encodeSection(sx * 200, sy * 150, 200, 150)
  const result: any = { width, height, originX, originY, spawnX, spawnY, area, sections }
  if (preview) {
    const rgba = Buffer.alloc(width * height * 4)
    for (let x = 0; x < width; x++) for (let y = 0; y < height; y++) {
      const i = offset(x, y), o = (y * width + x) * 4
      const color = ((raw.readUInt16LE(i + 5) & 0x20) ? tiles.get(raw.readUInt16LE(i))?.color : walls.get(raw.readUInt16LE(i + 2))?.color) || '#6397BAFF'
      for (let channel = 0; channel < 4; channel++) rgba[o + channel] = parseInt(color.slice(1 + channel * 2, 3 + channel * 2), 16)
    }
    result.preview = png(width, height, rgba)
  }
  return result
}
