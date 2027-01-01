import { randomInt } from 'node:crypto'
import { deflateRawSync } from 'node:zlib'
import { Parser, WorldInfoPacket, PlayerSpawnPacket } from 'terraria-packet'
import PacketWriter from '@popstarfreas/packetfactory/packetwriter'
import NetworkText from '@popstarfreas/packetfactory/networktext'
import ClientState from './upstream/dimensions/clientstate.js'
import { PacketSource } from './upstream/dimensions/terrariaserverpackethandler.js'
import { parsePacket } from './netmodules.js'
import { projectileRemoval } from './entityprotocol.js'
import { ProjectileTracker } from './projectile-tracker.js'

const TIMEOUT = 20000
// Initialise the client's section manager at the vanilla large-world capacity.
// It is not recreated on a proxy switch, so a tiny advertised world would leave
// its section array too small for a later real world. Send only a local area.
const WIDTH = 8400, HEIGHT = 2400, SPAWN_X = 4200, SPAWN_Y = 248, FLOOR_Y = 250
const SECTION_X = 18, SECTION_COLUMNS = 6, SECTION_ROWS = 4
export const captchaRoute = { name: '__captcha__', serverIP: '127.0.0.1', serverPort: 0, isVanilla: false, hidden: true }

function frame(type: number, data: Buffer) {
  const packet = Buffer.alloc(data.length + 3)
  packet.writeUInt16LE(packet.length); packet[2] = type; data.copy(packet, 3)
  return packet
}

function worldInfo(spawnX = SPAWN_X, spawnY = SPAWN_Y, worldName = '维度 · 入服验证') {
  const fields = `time dayAndMoonInfo moonPhase maxTilesX maxTilesY spawnX spawnY worldSurface rockLayer worldId gameMode moonType treeBackground treeBackground2 treeBackground3 treeBackground4 corruptionBackground jungleBackground snowBackground hallowBackground crimsonBackground desertBackground oceanBackground mushroomBackground underworldBackground iceBackStyle jungleBackStyle hellBackStyle windSpeedSet cloudNumber tree1 tree2 tree3 treeStyle1 treeStyle2 treeStyle3 treeStyle4 caveBack1 caveBack2 caveBack3 caveBackStyle1 caveBackStyle2 caveBackStyle3 caveBackStyle4 forest1TreeTopStyle forest2TreeTopStyle forest3TreeTopStyle forest4TreeTopStyle corruptionTreeTopStyle jungleTreeTopStyle snowTreeTopStyle hallowTreeTopStyle crimsonTreeTopStyle desertTreeTopStyle oceanTreeTopStyle glowingMushroomTreeTopStyle underworldTreeTopStyle rain sundialCooldown moondialCooldown copperOreTier ironOreTier silverOreTier goldOreTier cobaltOreTier mythrilOreTier adamantiteOreTier invasionType sandstormSeverity`.split(' ')
  const result = WorldInfoPacket.toBuffer({ ...Object.fromEntries(fields.map(key => [key, 0])),
    time: 27000, dayAndMoonInfo: 1, maxTilesX: WIDTH, maxTilesY: HEIGHT,
    spawnX, spawnY, worldSurface: Math.max(300, spawnY + 50), rockLayer: Math.max(400, spawnY + 150),
    worldId: 2147483000, worldName, gameMode: 0,
    worldUniqueId: [84, 83, 87, 101, 98, 67, 97, 112, 116, 99, 104, 97, 0, 0, 0, 1],
    worldGeneratorVersion: 0n, lobbyId: 0n, eventInfo: {}, lowTiles: false, extraSpawnPoints: [],
  } as any)
  if (result.TAG !== 'Ok') throw new Error('无法创建隔离验证世界')
  return result._0
}

// Terraria NetMessage.CompressTileBlock: raw DEFLATE, row-major tile RLE,
// followed by empty chest/sign/tile-entity lists. No world file or child server.
function section(x: number, y: number) {
  const header = Buffer.alloc(12)
  header.writeInt32LE(x); header.writeInt32LE(y, 4); header.writeInt16LE(200, 8); header.writeInt16LE(150, 10)
  const tiles: Buffer[] = []
  for (let row = y; row < y + 150; row++) {
    // One empty or solid stone row; 199 repeats after the first tile.
    tiles.push(row < FLOOR_Y ? Buffer.from([0x40, 199]) : Buffer.from([0x42, 1, 199]))
  }
  return frame(10, deflateRawSync(Buffer.concat([header, ...tiles, Buffer.alloc(6)])))
}
const WORLD = worldInfo()
// 326 MessageBuffer case 7 reads dungeonX/Y after the extra-spawn-point list;
// the dependency's world-info encoder omits these two shorts.
const WORLD_326 = frame(7, Buffer.concat([WORLD.subarray(3), Buffer.alloc(4)]))
const SECTIONS = Array.from({ length: SECTION_COLUMNS * SECTION_ROWS }, (_, index) => section((SECTION_X + index % SECTION_COLUMNS) * 200, Math.floor(index / SECTION_COLUMNS) * 150))

export function captchaTerrain(prepared?: any, title?: string) {
  if (!prepared && !title) return { world: WORLD, world326: WORLD_326, sections: SECTIONS, area: [SECTION_X, 0, SECTION_X + SECTION_COLUMNS - 1, SECTION_ROWS - 1], spawnX: SPAWN_X, spawnY: SPAWN_Y }
  const spawnX = prepared ? prepared.originX + prepared.spawnX : SPAWN_X, spawnY = prepared ? prepared.originY + prepared.spawnY : SPAWN_Y
  const world = worldInfo(spawnX, spawnY, title)
  return { world, world326: frame(7, Buffer.concat([world.subarray(3), Buffer.alloc(4)])), sections: prepared ? prepared.sections.map((data: string) => Buffer.from(data, 'base64')) : SECTIONS, area: prepared?.area ?? [SECTION_X, 0, SECTION_X + SECTION_COLUMNS - 1, SECTION_ROWS - 1], spawnX, spawnY }
}

export class CaptchaGate {
  active = true
  private projectiles = new ProjectileTracker()
  private phase: 'greeting' | 'inventory' | 'checking' | 'world' | 'sending' | 'tiles' | 'answer' | 'accepted' | 'closed' = 'greeting'
  private code = ''
  private deadline = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private sectionIndex = 0
  private terrainTask: ReturnType<typeof setImmediate> | null = null
  private drainHandler: (() => void) | null = null
  constructor(private client: any, private passed: () => void, private rejected: (reason: string) => void, private terrain = captchaTerrain(), private maintenance?: { message: string | NetworkText, warm: boolean, command: (text: string) => void, ready: () => void, quiet?: boolean }, private admission?: { check: (resume: () => void) => void, password: (data: Buffer) => void }) {
    // There is deliberately no backend connection during admission.
    client.server.socket.destroy()
    client.server.name = captchaRoute.name
    this.arm('验证世界加载超时，请重新连接')
    if (maintenance?.warm) {
      const world = client.version === 'Terraria326' ? terrain.world326 : terrain.world
      // Reuse the normal SSC -> non-SSC character restore, without forwarding
      // virtual packets to an actual child server or inventing spawn evidence.
      client.server.getPacketHandler().handlePacket(client.server, { packetType: 7, data: world }, PacketSource.Dimensions)
      this.phase = 'sending'; client.sendDirect(world); this.sendTerrain()
    } else if (maintenance && client.version && client.version !== 'unknown') this.beginInventory(client.version)
  }
  private beginInventory(version: string) {
    const client = this.client
    client.version = version
    if (!['Terraria319', 'Terraria326'].includes(client.version)) { this.fail('虚拟世界目前支持 Terraria 1.4.5.6 / 1.4.5.8'); return }
    // An initial real backend may already have consumed the greeting or assigned
    // a slot. Restart inventory admission without requiring a second greeting.
    if (!client.playerIdAssigned) client.player.id = 0
    client.playerIdAssigned = true
    client.player.allowedNameChange = true
    this.phase = 'inventory'
    client.sendDirect(Buffer.from([5, 0, 3, client.player.id, 0]))
  }
  private arm(reason: string) {
    if (this.timer) clearTimeout(this.timer)
    this.deadline = Date.now() + TIMEOUT
    this.timer = setTimeout(() => this.fail(reason), TIMEOUT); this.timer.unref?.()
  }
  close() {
    if (this.timer) clearTimeout(this.timer)
    if (this.terrainTask) clearImmediate(this.terrainTask)
    if (this.drainHandler) this.client.socket.off('drain', this.drainHandler)
    this.terrainTask = null; this.drainHandler = null
    this.timer = null; this.code = ''; this.active = false; this.phase = 'closed'
    for (const projectile of this.projectiles.drain()) this.client.sendDirect(projectileRemoval(projectile, this.client.version))
  }
  lobby(message: string, command: (text: string) => void, ready: () => void = () => {}) {
    this.maintenance = { message, command, ready, warm: false, quiet: true }
    if (this.phase === 'answer') this.client.sendChatMessage(message, 'FFD166')
  }
  resumeWorld() {
    if (!this.active || this.phase !== 'checking') return
    this.phase = 'world'; this.client.sendDirect(this.client.version === 'Terraria326' ? this.terrain.world326 : this.terrain.world)
  }
  setTerrain(terrain: ReturnType<typeof captchaTerrain>) {
    if (this.active && ['greeting', 'inventory', 'checking'].includes(this.phase)) this.terrain = terrain
  }
  waitIdentity() {
    if (this.timer) clearTimeout(this.timer)
    this.deadline = Date.now() + 60000
    this.timer = setTimeout(() => this.fail('60 秒内未完成账号验证，请重新连接'), 60000); this.timer.unref?.()
  }
  challenge() {
    if (!this.active || !this.client.ingame) return
    this.maintenance = undefined; this.phase = 'answer'
    this.code = randomInt(0, 1000000).toString().padStart(6, '0'); this.arm('20 秒内未完成验证码验证，请重新连接')
    this.client.sendChatMessage(`【入服验证】请在 20 秒内直接输入验证码：${this.code}。输入其它聊天或命令将立即断开连接。`, 'FFD166')
  }
  private sendTerrain() {
    const client = this.client, socket = client.socket
    if (!this.active || this.phase !== 'sending' || client.disconnecting || socket.destroyed) return
    try {
      let bytes = 0
      while (this.sectionIndex < this.terrain.sections.length) {
        // Respect the socket's high-water mark instead of filling sendDirect's
        // bounded queue with an entire large building in one event-loop turn.
        if (socket.writableNeedDrain) {
          this.drainHandler = () => { this.drainHandler = null; this.sendTerrain() }
          socket.once('drain', this.drainHandler)
          return
        }
        const data = this.terrain.sections[this.sectionIndex++]
        client.sendDirect(data)
        if (!this.active || client.disconnecting || socket.destroyed) return
        bytes += data.length
        if (bytes >= 256 * 1024) {
          this.terrainTask = setImmediate(() => { this.terrainTask = null; this.sendTerrain() })
          return
        }
      }
      // Do not request spawn until all sections have been queued in order.
      this.phase = 'tiles'
      client.sendDirect(new PacketWriter().setType(11).packInt16(this.terrain.area[0]).packInt16(this.terrain.area[1]).packInt16(this.terrain.area[2]).packInt16(this.terrain.area[3]).data)
      client.sendDirect(Buffer.from([3, 0, 49]))
      if (this.maintenance?.warm) {
        const spawn = PlayerSpawnPacket.toBuffer({ playerId: client.player.id, x: this.terrain.spawnX, y: this.terrain.spawnY, context: 'SpawningIntoWorld', timeRemaining: 0, numberOfDeathsPve: 0, numberOfDeathsPvp: 0, team: 0 })
        if (spawn.TAG !== 'Ok') throw new Error('维护世界出生信息无效')
        client.sendDirect(spawn._0)
      }
    } catch { this.fail('验证世界加载失败，请重新连接') }
  }
  private fail(reason: string) {
    if (!this.active) return
    this.close(); this.rejected(reason)
  }
  handle(packets: any[]) {
    try {
      for (let index = 0; index < packets.length; index++) {
        const packet = packets[index]
        if (!this.active || this.client.disconnecting) {
          // A maintenance command can close this gate synchronously. Its TCP
          // suffix still belongs to the virtual world and must not leave pets
          // behind merely because the switch command preceded their sync.
          if (!this.client.disconnecting) for (const trailing of packets.slice(index)) {
            if (trailing.packetType !== 27) continue
            const parsed = parsePacket(trailing.data, false, this.client.version)
            if (parsed.TAG === 'Ok') this.client.sendDirect(projectileRemoval((parsed._0 as any)._0, this.client.version))
          }
          return
        }
        if (this.timer && Date.now() >= this.deadline) { this.fail('验证码验证超时，请重新连接'); return }
        this.packet(packet)
      }
      // Release only after consuming the entire ingress batch, including any
      // second chat following a correct answer. Nothing in this batch is replayed.
      if (this.active && this.phase === 'accepted') {
        this.close(); this.passed()
      }
    } catch { this.fail('验证数据无效，请重新连接') }
  }
  private packet(packet: any) {
    const client = this.client, type = packet.packetType
    if (type === 38 && this.phase === 'checking' && this.admission) { this.admission.password(packet.data); return }
    if (this.phase === 'greeting') {
      const parsed = Parser.parse(packet.data, false)
      if (parsed.TAG !== 'Ok' || parsed._0.TAG !== 'ConnectRequest') { this.fail('请使用有效的 Terraria 客户端连接'); return }
      this.beginInventory(parsed._0._0.version)
      return
    }
    // Virtual worlds still create local pets. Keep their cleanup separate from
    // real-world tracking so a later player-slot assignment cannot adopt them.
    if (type === 27 || type === 29) {
      const parsed = parsePacket(packet.data, false, client.version)
      if (parsed.TAG !== 'Ok') return
      const projectile = (parsed._0 as any)._0
      if (!this.projectiles.observe(projectile, client.version, type === 29)) this.fail('弹幕同步标识异常')
      return
    }
    // Intercept chat BEFORE all normal commands/handlers. Even malformed chat
    // fails closed; no player text, code or command is sent to another world.
    if (type === 25 || (type === 82 && packet.data.length >= 5 && packet.data.readUInt16LE(3) === 1)) {
      const parsed = Parser.parse(packet.data, false)
      if (this.maintenance) {
        if (this.phase === 'answer' && parsed.TAG === 'Ok' && parsed._0.TAG === 'NetModuleLoad' && parsed._0._0.TAG === 'ClientText' && parsed._0._0._0 === 'Say') this.maintenance.command(parsed._0._0._1)
        return
      }
      if (this.phase !== 'answer' || parsed.TAG !== 'Ok' || parsed._0.TAG !== 'NetModuleLoad' || parsed._0._0.TAG !== 'ClientText' || parsed._0._0._0 !== 'Say' || parsed._0._0._1 !== this.code) {
        this.fail('验证码错误，请重新连接'); return
      }
      this.phase = 'accepted'; return
    }
    if (this.phase === 'inventory' && [4, 5, 16, 42, 68, 76, 147].includes(type)) {
      client.getPacketHandler().handlePacket(client, packet)
      return
    }
    if (type === 6 && this.phase === 'inventory') {
      if (this.admission) { this.phase = 'checking'; this.arm('中心账号验证超时，请重新连接'); this.admission.check(() => this.resumeWorld()); return }
      this.phase = 'world'; client.sendDirect(client.version === 'Terraria326' ? this.terrain.world326 : this.terrain.world); return
    }
    if (type === 8 && this.phase === 'world') {
      this.phase = 'sending'; this.sendTerrain(); return
    }
    if (type === 12 && this.phase === 'tiles') {
      const parsed = Parser.parse(packet.data, false)
      if (parsed.TAG !== 'Ok' || parsed._0.TAG !== 'PlayerSpawn' || parsed._0._0.playerId !== client.player.id) { this.fail('验证世界出生信息无效'); return }
      client.ingame = true; client.state = ClientState.FullyConnected
      this.phase = 'answer'
      if (this.maintenance) { if (this.timer) clearTimeout(this.timer); this.timer = null }
      else { this.code = randomInt(0, 1000000).toString().padStart(6, '0'); this.arm('20 秒内未完成验证码验证，请重新连接') }
      // Mirror the server's response to the first PlayerSpawn (12). Packet 49
      // only calls Player.Spawn; FinishedConnectingToServer (129) advances the
      // client's world preparation state and dismisses the tile-loading screen.
      // Send it before chat so the prompt is displayed in the playable world.
      client.sendDirect(Buffer.from([3, 0, 129]))
      if (this.maintenance) { client.sendChatMessage(this.maintenance.message, 'FFD166'); if (!this.maintenance.quiet) client.sendChatMessage('可输入 /维度 查看其他世界并切服；维护结束后，仍在此场景的玩家将自动返回原世界。'); this.maintenance.ready() }
      else client.sendChatMessage(`【入服验证】请在 20 秒内直接输入验证码：${this.code}。输入其它聊天或命令将立即断开连接。`, 'FFD166')
    }
    // Movement, tile edits, inventory updates and all other gameplay are dropped.
  }
}
