// Client-edge codec. The routing engine and every child connection remain 326;
// only this per-socket adapter ever sees 329. Never mutate broadcast buffers.
import { inventory319 } from './slots319.js'
import { parsePacket } from './netmodules.js'

export const PROTOCOL_HINT = 32702
const NINTENDO_PLATFORM = 5
const PLATFORM_COUNT_329 = 12
const utf8 = new TextDecoder('utf-8', { fatal: true })
const framed = (type: number, body: Buffer) => {
  const result = Buffer.alloc(body.length + 3)
  result.writeUInt16LE(result.length); result[2] = type; body.copy(result, 3)
  return result
}
function valid(data: Buffer) {
  if (data.length < 3 || data.length > 65535 || data.readUInt16LE() !== data.length) throw new Error('网络帧长度无效')
}
function skipString(data: Buffer, start: number, limit = 1024) {
  let length = 0, pos = start
  for (let i = 0; i < 5 && pos < data.length; i++) {
    const b = data[pos++]
    if (i === 4 && b > 7) break
    length += (b & 127) * 2 ** (i * 7)
    if (b & 128) continue
    if (length > limit || pos + length > data.length) break
    utf8.decode(data.subarray(pos, pos + length))
    return pos + length
  }
  throw new Error('字符串长度无效')
}
function string(value: string) {
  const data = Buffer.from(value), head: number[] = []; let n = data.length
  do { head.push((n & 127) | (n > 127 ? 128 : 0)); n >>>= 7 } while (n)
  return Buffer.concat([Buffer.from(head), data])
}
export function itemTweaker329(data: Buffer) {
  valid(data)
  if (data[2] !== 88 || data.length < 6) throw new Error('物品属性包不完整')
  let pos = 6
  const advance = (n: number) => { if (pos + n > data.length) throw new Error('物品属性字段越界'); pos += n }
  const flags = data[5]
  for (const [bit, width] of [4, 2, 4, 2, 2, 2, 4].entries()) if (flags & 1 << bit) advance(width)
  if (!(flags & 128)) { if (pos !== data.length) throw new Error('物品属性包尾部无效'); return data }
  const flagPos = pos; advance(1); const second = data[flagPos]
  if (second & 1) advance(2)
  if (second & 2) advance(2)
  const tail = pos
  for (const [bit, width] of [4, 2, 2, 1].entries()) if (second & 1 << (bit + 2)) advance(width)
  if (pos !== data.length) throw new Error('物品属性包尾部无效')
  const result = Buffer.concat([data.subarray(0, flagPos + 1), data.subarray(tail)])
  result[flagPos] &= ~3; result.writeUInt16LE(result.length)
  return result
}
export function emote329(data: Buffer, projectileKey: (index: number) => number | undefined) {
  valid(data)
  if (data[2] !== 91 || data.length < 8) throw new Error('表情包不完整')
  const anchor = data[7]
  if (anchor === 255) { if (data.length !== 8) throw new Error('表情删除包长度无效'); return data }
  if (![13, 15].includes(data.length)) throw new Error('表情包长度无效')
  if (data.length === 15) { const remove = Buffer.from(data.subarray(0, 8)); remove.writeUInt16LE(8); remove[7] = 255; return remove }
  const index = data.readUInt16LE(8)
  let target: Buffer
  if (anchor === 0) target = Buffer.from([0, index & 255, index >>> 8])
  else if (anchor === 1) { if (index >= 255) throw new Error('表情玩家索引越界'); target = Buffer.from([1, index]) }
  else if (anchor === 2) {
    const key = projectileKey(index)
    if (key === undefined) return null // Expired/unknown anchors are never guessed.
    target = Buffer.alloc(5); target[0] = 2; target.writeInt32LE(key, 1)
  } else target = Buffer.from([3])
  return framed(91, Buffer.concat([data.subarray(3, 7), target, data.subarray(10, 13)]))
}
export class Protocol329 {
  backend326 = false
  get compactInventory() { return this.backend326 && this.clientVersion === 'Terraria319' }
  clientVersion = 'unknown'
  playerId: number | null = null
  private animation = new Map<number, number>()
  private projectileAnchors = new Map<number, number>()
  private inputAnimation: { data: Buffer, maximum: number, at: number } | null = null
  resolveAnimation: (data: Buffer) => number | undefined = () => undefined
  info = { port: 0, worldName: '维度', hostName: 'TSWeb Dimensions', width: 8400, crimson: false, gameMode: 0, maximumPlayers: 255, currentPlayers: 0 }
  resetBackend() { this.animation.clear(); this.projectileAnchors.clear(); this.inputAnimation = null }
  inputMaximum(data: Buffer) {
    const input = this.inputAnimation
    return input && Date.now() - input.at < 5000 && input.data.equals(data) ? input.maximum : undefined
  }
  get active() { return this.clientVersion === 'Terraria329' }
  serverInfo() {
    const { port, worldName, hostName, width, crimson, gameMode, maximumPlayers, currentPlayers } = this.info
    const p = Buffer.alloc(4); p.writeInt32LE(port)
    const tail = Buffer.alloc(9); tail.writeUInt16LE(Math.min(65535, Math.max(0, width))); tail[2] = +crimson; tail.writeInt32LE(gameMode, 3); tail[7] = Math.max(1, Math.min(255, maximumPlayers)); tail[8] = Math.max(0, Math.min(255, currentPlayers))
    return framed(163, Buffer.concat([p, string(worldName), string(hostName), tail, Buffer.from([0, 0])]))
  }
  ingress(data: Buffer, reply: (packet: Buffer) => void): Buffer | null {
    valid(data)
    if (data[2] === 1) {
      const end = skipString(data, 3, 32)
      if (end !== data.length) throw new Error('连接版本格式无效')
      const version = utf8.decode(data.subarray(4, end))
      if (this.clientVersion !== 'unknown' && version !== this.clientVersion) throw new Error('连接版本不允许改变')
      this.clientVersion = version
      if (!this.active) return data
      reply(this.serverInfo())
      return framed(1, string('Terraria326'))
    }
    if (this.compactInventory && data[2] === 5) return inventory319(data,true)
    if (!this.active) return data
    switch (data[2]) {
      case 41: {
        if (data.length !== 12 || data[3] >= 255 || (this.playerId !== null && data[3] !== this.playerId)) throw new Error('持物动画数据无效')
        const maximum = data.readInt16LE(10)
        if (maximum < 0) throw new Error('持物动画时长无效')
        this.animation.set(data[3], maximum)
        const result = Buffer.from(data.subarray(0, 10)); result.writeUInt16LE(10)
        this.inputAnimation = { data: Buffer.from(result), maximum, at: Date.now() }; return result
      }
      case 27: {
        if (data.length < 26) throw new Error('弹幕数据不完整')
        const type = data.readInt16LE(23), key = data.readInt32LE(3)
        if (type === 1136 && (this.playerId === null || (key & 255) === this.playerId) && ((key >>> 8) & 1023) < 1000) { reply(framed(29, data.subarray(3, 15))); return null }
        if (type < 0 || type >= 1136) throw new Error('旧服务端不支持此弹幕类型')
        return data
      }
      case 163: if (data.length !== 3) throw new Error('服务器信息请求无效'); reply(this.serverInfo()); return null
      case 164: {
        if (data.length < 7 || data[3] >= 255 || (this.playerId !== null && data[3] !== this.playerId) || data[4] >= PLATFORM_COUNT_329) throw new Error('平台信息无效')
        let pos = skipString(data, 5)
        if (data[4] === NINTENDO_PLATFORM) pos = skipString(data, pos)
        if (pos !== data.length - 1 || data[pos] > 1) throw new Error('平台信息尾部无效')
        return null // Platform/host fields never confer game permissions.
      }
      case 165:
        if (data.length < 4 || data.length > 8) throw new Error('确认消息无效')
        for (let i = 3; i < data.length; i++) {
          const b = data[i]
          if (i === 7 && b > 15) break
          if (!(b & 128)) { if (i === data.length - 1) return null; break }
        }
        throw new Error('确认消息无效')
      default: if (data[2] > 165) throw new Error('不支持的网络消息'); return data
    }
  }
  hint(data: Buffer) {
    if (!this.active || data.length < 6 || data.readInt16LE(3) !== PROTOCOL_HINT) return
    if (data[5] === 1 && data.length === 9 && data[6] < 255 && data.readInt16LE(7) >= 0) this.animation.set(data[6], data.readInt16LE(7))
    else if (data[5] === 2 && data.length === 12 && data.readUInt16LE(6) < 1000) {
      this.projectileAnchors.clear(); this.projectileAnchors.set(data.readUInt16LE(6), data.readInt32LE(8))
    }
  }
  outbound(data: Buffer): Buffer | null {
    valid(data)
    if (data[2] === 3 && data.length === 5) this.playerId = data[3]
    if (this.compactInventory && data[2] === 5) return inventory319(data,false)
    if (!this.active) return data
    if (data[2] === 7) {
      const parsed = parsePacket(data, true, 'Terraria326')
      if (parsed.TAG === 'Ok' && parsed._0.TAG === 'WorldInfo') {
        const world = parsed._0._0 as any
        Object.assign(this.info, { worldName: world.worldName, width: world.maxTilesX, crimson: !!world.eventInfo?.crimson, gameMode: world.gameMode })
      }
    }
    if (data[2] === 41) {
      if (data.length !== 10) throw new Error('子服持物动画长度无效')
      const result = Buffer.alloc(12); data.copy(result); result.writeUInt16LE(12)
      result.writeInt16LE(Math.max(0, this.resolveAnimation(data) ?? this.animation.get(data[3]) ?? data.readInt16LE(8)), 10); return result
    }
    if (data[2] === 88) return itemTweaker329(data)
    if (data[2] === 91) return emote329(data, index => { const key = this.projectileAnchors.get(index); this.projectileAnchors.delete(index); return key })
    return data
  }
  outboundBatch(data: Buffer) {
    const frames: Buffer[] = []; let offset = 0
    while (offset < data.length) {
      if (data.length - offset < 3) throw new Error('出站数据包被截断')
      const length = data.readUInt16LE(offset)
      if (length < 3 || length > data.length - offset) throw new Error('出站数据包长度无效')
      const result = this.outbound(data.subarray(offset, offset + length)); if (result) frames.push(result)
      offset += length
    }
    return frames.length === 1 ? frames[0] : Buffer.concat(frames)
  }
}
